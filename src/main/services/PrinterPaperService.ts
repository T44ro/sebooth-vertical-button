import { app } from 'electron'
import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { printQueueService } from './PrintQueueService'
import type { PrinterPaper } from '@shared/types'

const DNP_MEDIA_MARGIN = 50

// Remaining paper of a DNP printer (DS-RX1), read by lib/dnp/DnpStatus.exe through DNP's cspstat64.dll.
// Separate process: a DLL crash only fails one reading. Non-DNP printer or no printer = null.
const POLL_MS = 60_000

function helperPath(): string {
    const dir = app.isPackaged ? join(process.resourcesPath, 'lib', 'dnp') : join(app.getAppPath(), 'src', 'main', 'lib', 'dnp')
    return join(dir, 'DnpStatus.exe')
}

let last: PrinterPaper | null = null
let running = false

function read(): Promise<PrinterPaper | null> {
    const exe = helperPath()
    if (process.platform !== 'win32' || !existsSync(exe)) return Promise.resolve(null)
    return new Promise((resolve) => {
        execFile(exe, { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
            if (err) return resolve(null)
            try {
                const first = (JSON.parse(stdout.trim()) as { status: number; media: number }[])[0]
                // DNP's media counter keeps a 50-print margin (a fresh 700-print DS-RX1 roll reads ~750):
                // printable prints = counter - 50, the number DNP's own status monitor shows.
                resolve(first && first.media >= 0 ? { remaining: Math.max(0, first.media - DNP_MEDIA_MARGIN), status: first.status, at: Date.now() } : null)
            } catch { resolve(null) }
        })
    })
}

export async function refreshPrinterPaper(): Promise<PrinterPaper | null> {
    // Do not talk to the printer over USB while it is printing
    if (running || printQueueService.getQueue().some(j => j.status === 'PRINTING')) return last
    running = true
    try {
        const r = await read()
        if (r) last = r
        else if (last && Date.now() - last.at > 5 * POLL_MS) last = null // printer gone
    } catch (e) {
        console.warn('[PrinterPaper] read failed:', (e as Error).message)
    } finally { running = false }
    return last
}

export const getPrinterPaper = (): PrinterPaper | null => last

export function startPrinterPaperPolling(): void {
    if (process.platform !== 'win32') return
    refreshPrinterPaper()
    setInterval(refreshPrinterPaper, POLL_MS)
}
