import type { AppConfig } from '@shared/types'

/**
 * Print the finished strip: local printer, or the print server for a client booth. Never throws.
 * `queued` = the print server was unreachable, main keeps the job and sends it later.
 */
export async function printStrip(
    config: AppConfig,
    session: { id: string; compositePath?: string },
    quantity: number,
    label?: string
): Promise<{ success: boolean; queued?: boolean; error?: string }> {
    if (!config.printerEnabled) return { success: false, error: 'Pencetakan dimatikan di pengaturan' }
    if (!config.printClientEnabled && !config.printerName) return { success: false, error: 'Printer belum dipilih di pengaturan' }
    if (!session.compositePath) return { success: false, error: 'Gambar strip tidak ditemukan untuk dicetak' }

    const copies = Math.max(1, Math.round(quantity / 2)) // one sheet = 2 strips
    try {
        const printer = (window as any).api.printer
        if (config.printClientEnabled && config.printServerUrl) {
            console.log(`[printStrip] Sending ${copies} copies to print server ${config.printServerUrl}`)
            const result = await printer.remotePrint({ imageData: session.compositePath, copies, sessionId: session.id, label })
            return result.success
                ? { success: true, queued: !!result.data?.queued }
                : { success: false, error: result.error || 'Cetak jarak jauh gagal. Periksa sambungan ke server cetak.' }
        }
        // Resolves when the OS print spooler accepts the job
        console.log(`[printStrip] Printing ${copies} copies on ${config.printerName}`)
        const result = await printer.printWithOptions({
            printerName: config.printerName,
            data: session.compositePath,
            copies,
            sessionId: session.id,
            options: {}
        })
        return result.success ? { success: true } : { success: false, error: result.error || 'Gagal mencetak' }
    } catch (err) {
        return { success: false, error: 'Gagal mencetak: ' + (err as Error).message }
    }
}
