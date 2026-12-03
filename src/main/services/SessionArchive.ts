import { app } from 'electron'
import { mkdir, readdir, stat, utimes, writeFile } from 'fs/promises'
import { join } from 'path'

/** A finished strip on disk, printable from the Loket even when it never went through the print queue. */
export interface SavedStrip {
    sessionId: string
    filePath: string
    createdAt: number
    folder: string // key used to skip sessions already handled
    sourceDevice?: string // set for strips received from another booth
}

export const localSessionsDir = (): string => join(app.getPath('documents'), 'Sebooth', 'Sessions')
// Not inside Sessions: that folder is served over HTTP without the LAN key. Swept by Janitor like Sessions.
export const boothStripsDir = (): string => join(app.getPath('documents'), 'Sebooth', 'BoothSessions')

const SESSION_ID = /^[\w-]{1,64}$/
const BOOTH_FILE = /^(.+)@([\w-]{1,64})\.jpg$/

const list = (dir: string): Promise<string[]> => readdir(dir).catch(() => [])
// null = gone meanwhile (swept or renamed): skip that one, keep the rest of the list
const mtime = (file: string): Promise<number | null> => stat(file).then(s => Math.round(s.mtimeMs), () => null)

async function collect(items: Promise<SavedStrip | null>[]): Promise<SavedStrip[]> {
    return (await Promise.all(items)).filter((s): s is SavedStrip => !!s)
}

/** Strips of sessions taken on this device. Folders in `skip` are not read. */
export async function listLocalStrips(root: string, skip?: Set<string>): Promise<SavedStrip[]> {
    const folders = (await list(root)).filter(f => f.startsWith('Session_') && !skip?.has(f))
    return collect(folders.map(async folder => {
        const name = (await list(join(root, folder))).find(f => /^strip_[\w-]{1,64}\.jpg$/.test(f))
        if (!name) return null
        const filePath = join(root, folder, name)
        const createdAt = await mtime(filePath)
        return createdAt === null ? null : { sessionId: name.slice('strip_'.length, -'.jpg'.length), filePath, createdAt, folder }
    }))
}

/** Strips other booths sent here. The file name carries booth and session, its mtime is the time of the session. */
export async function listBoothStrips(root: string): Promise<SavedStrip[]> {
    return collect((await list(root)).map(async folder => {
        const match = BOOTH_FILE.exec(folder)
        if (!match) return null
        const filePath = join(root, folder)
        const createdAt = await mtime(filePath)
        return createdAt === null ? null : { sessionId: match[2], filePath, createdAt, folder, sourceDevice: match[1] }
    }))
}

/** Store a strip received over the LAN (untrusted input). Returns false when it is not a valid strip. */
export async function saveBoothStrip(
    root: string,
    body: { sessionId?: unknown; deviceName?: unknown; createdAt?: unknown; imageData?: unknown }
): Promise<boolean> {
    if (typeof body.sessionId !== 'string' || !SESSION_ID.test(body.sessionId) || typeof body.imageData !== 'string') return false
    const image = Buffer.from(body.imageData, 'base64')
    if (image[0] !== 0xff || image[1] !== 0xd8) return false // JPEG only, the printer path embeds JPEG
    const device = String(body.deviceName || 'Booth').replace(/[^\w .-]/g, '_').slice(0, 40)
    const taken = Number(body.createdAt)
    const when = new Date(taken > 0 && taken <= Date.now() ? taken : Date.now())
    await mkdir(root, { recursive: true })
    const file = join(root, `${device}@${body.sessionId}.jpg`)
    await writeFile(file, image)
    await utimes(file, when, when)
    return true
}
