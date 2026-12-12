// Self-check for the Booth Guard identity store: node scripts/check-guard-identity.mjs (Windows: uses real DPAPI)
// A damaged identity.json or a lost Chromium key must give back the same key, never a new booth.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dir = await mkdtemp(join(tmpdir(), 'guard-id-'))
globalThis.__guardTest = { dir, chromiumKey: 'A' }
const electron = `
const t = globalThis.__guardTest
export const app = { getPath: () => t.dir }
export const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from(t.chromiumKey + s),
    decryptString: b => { const s = b.toString(); if (s[0] !== t.chromiumKey) throw new Error('decrypt failed'); return s.slice(1) }
}`
const outfile = join(dir, 'identity.mjs')
await build({
    entryPoints: ['src/main/guard/identity.ts'], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error',
    plugins: [{ name: 'electron-stub', setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: electron }))
    } }]
})
const { loadIdentity, saveIdentity, wipeIdentity } = await import(pathToFileURL(outfile).href)
const file = join(dir, 'guard', 'identity.json')

try {
    const first = await loadIdentity()
    assert.equal(first.fresh, true)
    const key = first.identity.publicKey
    await saveIdentity({ ...first.identity, deviceId: 'dev-1', counter: 5356 })

    const normal = await loadIdentity()
    assert.deepEqual([normal.fresh, normal.identity.publicKey, normal.identity.deviceId, normal.identity.counter], [false, key, 'dev-1', 5356])

    const backup = await readFile(join(dir, 'guard', 'identity.backup.json'), 'utf-8')
    assert.ok(!backup.includes(first.identity.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')), 'key must be sealed')

    const damage = {
        'file zeroed by a power cut': () => writeFile(file, Buffer.alloc(400)),
        'file missing': () => rm(file),
        'Chromium key lost': () => { globalThis.__guardTest.chromiumKey = 'B' }
    }
    for (const [name, run] of Object.entries(damage)) {
        await run()
        const back = await loadIdentity()
        assert.equal(back.fresh, false, name)
        assert.equal(back.identity.publicKey, key, name)
        assert.ok(back.identity.counter > 5356, name)
        assert.equal((await loadIdentity()).identity.publicKey, key, `${name}: next start`)
    }

    // copied to another PC (other fingerprint in the backup) or revoked by the owner: a new key
    const other = JSON.parse(backup)
    await writeFile(join(dir, 'guard', 'identity.backup.json'), JSON.stringify({ ...other, fingerprint: 'other-pc' }))
    await rm(file)
    const foreign = await loadIdentity()
    assert.equal(foreign.fresh, true)
    assert.notEqual(foreign.identity.publicKey, key)
    const wiped = await wipeIdentity()
    await rm(file)
    assert.equal((await loadIdentity()).identity.publicKey, wiped.publicKey, 'revoked key must not come back')
    console.log('guard identity: ok')
} finally {
    await rm(dir, { recursive: true, force: true })
}
