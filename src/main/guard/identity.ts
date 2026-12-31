import { app, safeStorage } from 'electron'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'crypto'
import { mkdir, open, readFile, rename, rm } from 'fs/promises'
import { execFile } from 'child_process'
import { hostname } from 'os'
import { dirname, join } from 'path'

// Device identity: an Ed25519 key whose private half is sealed with DPAPI (safeStorage), so copying
// userData to another PC yields an identity that cannot be opened there -> that copy starts as a new,
// pending (locked) device. The fingerprint (MachineGuid hash) catches the rest.

export interface Identity {
    deviceId: string | null
    publicKey: string // SPKI DER base64
    privateKey: KeyObject
    fingerprint: string
    counter: number // last request counter sent; strictly increasing, persisted before each request
}

interface Stored {
    deviceId: string | null
    publicKey: string
    sealedKey: string // "dpapi:<b64>" or "plain:<b64>" where safeStorage is unavailable
    fingerprint: string
    counter: number
}

export const guardDir = (): string => join(app.getPath('userData'), 'guard')
const identityFile = (): string => join(guardDir(), 'identity.json')
// Second copy of the key, written once and sealed by Windows DPAPI directly. identity.json is rewritten on
// every request and needs Chromium's "Local State" to open; a power cut can ruin either one, and losing the
// key means the same PC comes back as a new booth that waits for approval.
const backupFile = (): string => join(guardDir(), 'identity.backup.json')

export async function atomicWrite(path: string, data: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.tmp`
    const file = await open(tmp, 'w')
    try {
        await file.writeFile(data, 'utf-8')
        await file.sync() // without this a power cut can leave the renamed file empty
    } finally {
        await file.close()
    }
    await rename(tmp, path)
}

// A failed read falls back to the hostname, which no longer matches the stored identity: retry (slow boot) first.
function machineGuid(tries = 3): Promise<string> {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') return resolve(hostname())
        execFile('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
            { windowsHide: true, timeout: 5000 },
            (_err, out) => {
                const guid = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(out || '')?.[1]
                resolve(guid || (tries > 1 ? machineGuid(tries - 1) : hostname()))
            })
    })
}

async function machineFingerprint(): Promise<string> {
    return createHash('sha256').update(`${await machineGuid()}|com.sebooth.app`).digest('hex')
}

function seal(pem: string): string {
    return safeStorage.isEncryptionAvailable()
        ? 'dpapi:' + safeStorage.encryptString(pem).toString('base64')
        : 'plain:' + Buffer.from(pem).toString('base64')
}

function unseal(sealed: string): string {
    const [kind, b64] = sealed.split(':')
    if (kind === 'dpapi') return safeStorage.decryptString(Buffer.from(b64, 'base64'))
    if (kind === 'plain') return Buffer.from(b64, 'base64').toString('utf-8')
    throw new Error('unknown key sealing')
}

/** Windows DPAPI for this Windows user, without Chromium's key file. Data goes through stdin, never the command line. */
function dpapi(action: 'Protect' | 'Unprotect', data: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const script = 'Add-Type -AssemblyName System.Security; $b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
            `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${action}($b, $null, 'CurrentUser'))`
        const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
            { windowsHide: true, timeout: 30_000 },
            (err, out) => (err || !out.trim() ? reject(new Error(`DPAPI ${action} failed`)) : resolve(Buffer.from(out.trim(), 'base64'))))
        child.stdin?.on('error', () => { /* reported by the callback */ })
        child.stdin?.end(data.toString('base64'))
    })
}

async function saveBackup(id: Identity): Promise<void> {
    if (process.platform !== 'win32') return
    try {
        const old = await readFile(backupFile(), 'utf-8').then(JSON.parse).catch(() => null)
        if (old?.publicKey === id.publicKey) return
        const sealedKey = (await dpapi('Protect', id.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer)).toString('base64')
        await atomicWrite(backupFile(), JSON.stringify({ publicKey: id.publicKey, fingerprint: id.fingerprint, sealedKey }))
    } catch (err) {
        console.warn('[Guard] Could not back up the identity:', (err as Error).message)
    }
}

async function restoreBackup(fingerprint: string): Promise<Identity | null> {
    try {
        const b = JSON.parse(await readFile(backupFile(), 'utf-8'))
        if (b.fingerprint !== fingerprint) return null
        const privateKey = createPrivateKey({ key: await dpapi('Unprotect', Buffer.from(b.sealedKey, 'base64')), format: 'der', type: 'pkcs8' })
        if (spki(createPublicKey(privateKey)) !== b.publicKey) return null
        // deviceId: registering a known key returns its existing id. counter: the last one sent is lost, so jump
        // past it (seconds since 1970 > any count of requests), or the server would see a step back = clone.
        const identity: Identity = { deviceId: null, publicKey: b.publicKey, privateKey, fingerprint, counter: Math.floor(Date.now() / 1000) }
        await saveIdentity(identity)
        return identity
    } catch (err) {
        console.warn('[Guard] No usable identity backup:', (err as Error).message)
        return null
    }
}

const spki = (key: KeyObject): string => key.export({ format: 'der', type: 'spki' }).toString('base64')

/** Loads this machine's identity, or creates a fresh one. `fresh` is true when a new identity was made. */
export async function loadIdentity(): Promise<{ identity: Identity; fresh: boolean }> {
    const fingerprint = await machineFingerprint()
    try {
        const s: Stored = JSON.parse(await readFile(identityFile(), 'utf-8'))
        if (s.fingerprint === fingerprint) {
            const privateKey = createPrivateKey(unseal(s.sealedKey))
            if (spki(createPublicKey(privateKey)) === s.publicKey) {
                // +100: a power cut can undo the last counter write; sending that counter again looks like a clone
                const identity: Identity = { deviceId: s.deviceId, publicKey: s.publicKey, privateKey, fingerprint, counter: s.counter + 100 }
                void saveBackup(identity) // booths installed before the backup existed
                return { identity, fresh: false }
            }
        }
        console.warn('[Guard] Stored identity belongs to another machine')
    } catch (err) {
        console.warn('[Guard] Stored identity missing or cannot be opened:', (err as Error).message)
    }
    // Keep the unreadable file: it shows what went wrong
    await rename(identityFile(), join(guardDir(), 'identity.broken.json')).catch(() => undefined)
    const restored = await restoreBackup(fingerprint)
    if (restored) {
        console.warn('[Guard] Identity restored from backup')
        return { identity: restored, fresh: false }
    }
    return { identity: await createIdentity(fingerprint), fresh: true }
}

async function createIdentity(fingerprint: string): Promise<Identity> {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const identity: Identity = { deviceId: null, publicKey: spki(publicKey), privateKey, fingerprint, counter: 0 }
    await saveIdentity(identity)
    await saveBackup(identity)
    return identity
}

export async function saveIdentity(id: Identity): Promise<void> {
    const pem = id.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
    const stored: Stored = { deviceId: id.deviceId, publicKey: id.publicKey, sealedKey: seal(pem), fingerprint: id.fingerprint, counter: id.counter }
    await atomicWrite(identityFile(), JSON.stringify(stored))
}

/** Revocation: forget this identity; the next start (or call) creates a new pending one. */
export async function wipeIdentity(): Promise<Identity> {
    await rm(identityFile(), { force: true })
    await rm(backupFile(), { force: true })
    return createIdentity(await machineFingerprint())
}
