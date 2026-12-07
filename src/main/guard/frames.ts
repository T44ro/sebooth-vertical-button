import { app, BrowserWindow, ipcMain } from 'electron'
import { createHash, randomUUID } from 'crypto'
import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import { configService } from '../services/ConfigService'

// Owner `install_frame`: a frame bundle made on a laptop (Admin › Frames › Export), uploaded on the website,
// downloaded here and checked against the sha256 the owner signed, so the server cannot swap the file.
// Frames live in the renderer store (localStorage), so the renderer adds it (see App.tsx `onInstallFrame`).

const MAX_BYTES = 40 * 1024 * 1024
const pending = new Map<string, (ok: boolean) => void>()

export function registerFrameInstallIpc(): void {
    ipcMain.handle('guard:frame-installed', (_e, reqId: unknown, ok: unknown) => {
        if (typeof reqId === 'string') pending.get(reqId)?.(ok === true)
        return { success: true }
    })
}

function dataUrlPng(v: unknown): Buffer | null {
    if (typeof v !== 'string') return null
    const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(v)
    return m ? Buffer.from(m[2], 'base64') : null
}

/** Download, verify and install one frame bundle. Resolves to an ack text, never throws. */
export async function installFrame(
    params: Record<string, unknown>,
    request: (path: string, payload: Record<string, unknown>) => Promise<any | null>
): Promise<string> {
    const { frameId, sha256, activate } = params as { frameId?: unknown; sha256?: unknown; activate?: unknown }
    if (typeof frameId !== 'string' || !/^[0-9a-f-]{36}$/i.test(frameId)) return 'rejected: bad frameId'
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return 'rejected: bad sha256'
    try {
        const res = await request('/api/booth/frame-url', { frameId })
        if (!res?.success || typeof res.url !== 'string') return `failed: ${res?.error || 'no download url'}`
        const dl = await fetch(res.url, { signal: AbortSignal.timeout(120_000) })
        if (!dl.ok) return `failed: download HTTP ${dl.status}`
        const bytes = Buffer.from(await dl.arrayBuffer())
        if (bytes.length > MAX_BYTES) return 'failed: file too large'
        if (createHash('sha256').update(bytes).digest('hex') !== sha256) return 'rejected: file does not match the owner signature'

        const bundle = JSON.parse(bytes.toString('utf8'))
        const f = bundle?.frame
        const overlay = dataUrlPng(bundle?.overlay)
        if (bundle?.kind !== 'sebooth-frame' || !f || !overlay || !Array.isArray(f.slots)) return 'rejected: not a Sebooth frame file'

        const dir = join(app.getPath('userData'), 'frames')
        await mkdir(dir, { recursive: true })
        const overlayPath = join(dir, `${frameId}.png`)
        await writeFile(overlayPath, overlay)
        const original = dataUrlPng(bundle.original)
        let originalOverlayPath: string | undefined
        if (original) {
            originalOverlayPath = join(dir, `${frameId}.original.png`)
            await writeFile(originalOverlayPath, original)
        }
        const frame = {
            id: frameId,
            name: String(f.name || 'Frame').slice(0, 80),
            overlayPath,
            ...(originalOverlayPath ? { originalOverlayPath } : {}),
            slots: f.slots,
            canvasWidth: Number(f.canvasWidth) || 1200,
            canvasHeight: Number(f.canvasHeight) || 1800,
            ...(f.qrSlot ? { qrSlot: f.qrSlot } : {}),
            ...(Array.isArray(f.qrSlots) ? { qrSlots: f.qrSlots } : {}),
            ...(f.chromaKey ? { chromaKey: f.chromaKey } : {})
        }

        const windows = BrowserWindow.getAllWindows()
        if (!windows.length) return 'failed: app window not open'
        const reqId = randomUUID()
        const added = await new Promise<boolean>(resolve => {
            const timer = setTimeout(() => { pending.delete(reqId); resolve(false) }, 15_000)
            pending.set(reqId, ok => { clearTimeout(timer); pending.delete(reqId); resolve(ok) })
            for (const w of windows) w.webContents.send('guard:install-frame', { reqId, frame })
        })
        if (!added) return 'failed: app did not add the frame'

        // An empty list means every frame is shown, so only touch it when the booth already picks frames
        const ids = configService.getConfig().activeFrameIds || []
        if (activate === true && ids.length > 0 && !ids.includes(frameId)) {
            configService.updateConfig({ activeFrameIds: [...ids, frameId] })
        }
        return 'ok'
    } catch (e) {
        return `failed: ${(e as Error).message.slice(0, 100)}`
    }
}
