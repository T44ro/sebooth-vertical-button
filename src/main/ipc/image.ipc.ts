import { IpcMain } from 'electron'
import { ImageProcessor } from '../services/ImageProcessor'
import { buildFlipbookSheets } from '../services/FlipbookSheets'
import { PhotoSlot, APIResponse } from '@shared/types'
import { assertReadable, assertWritable } from '../lib/safePath'
import { configService } from '../services/ConfigService'
import { DEFAULT_EXPOSURE_PRESETS } from '@shared/canonExposure'

/** Noise reduction only while the app drives the exposure ("Atur kamera dari aplikasi") at ISO 800+. */
function highIsoPreset(): boolean {
    const { exposurePreset, exposurePresets } = configService.getConfig()
    if (exposurePreset !== 'indoor' && exposurePreset !== 'outdoor') return false
    const preset = exposurePresets?.[exposurePreset] ?? DEFAULT_EXPOSURE_PRESETS[exposurePreset]
    return Number(preset.iso) >= 800
}

const imageProcessor = new ImageProcessor()

/**
 * Register all image processing IPC handlers
 */
export function registerImageHandlers(ipcMain: IpcMain): void {

    // Composite photos with frame overlay
    ipcMain.handle('image:composite', async (_, options: {
        photos: { path: string; slot: PhotoSlot }[]
        framePath: string
        outputPath: string
        canvasWidth: number
        canvasHeight: number
    }): Promise<APIResponse<string>> => {
        try {
            for (const ph of options.photos) await assertReadable(ph.path)
            await assertReadable(options.framePath)
            await assertWritable(options.outputPath)
            const result = await imageProcessor.composite(
                options.photos,
                options.framePath,
                options.outputPath,
                options.canvasWidth,
                options.canvasHeight
            )
            return { success: true, data: result }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Slot-sized photo for the strip: done here with libvips instead of a 26 MP -> slot canvas downscale
    ipcMain.handle('image:prepare-slot', async (_, options: { src: string; width: number; height: number }): Promise<APIResponse<string>> => {
        try {
            const m = /^data:image\/[a-z+]+;base64,/i.exec(options.src)
            let input: Buffer | string
            if (m) input = Buffer.from(options.src.slice(m[0].length), 'base64')
            else {
                input = options.src.replace(/^file:\/\/\/?/i, '')
                await assertReadable(input)
            }
            return { success: true, data: await imageProcessor.prepareSlot(input, options.width, options.height, highIsoPreset()) }
        } catch (error) {
            return { success: false, error: (error as Error).message }
        }
    })

    // Resize image
    ipcMain.handle('image:resize', async (_, options: {
        inputPath: string
        outputPath: string
        width: number
        height: number
        fit?: 'cover' | 'contain' | 'fill'
    }): Promise<APIResponse<string>> => {
        try {
            await assertReadable(options.inputPath)
            await assertWritable(options.outputPath)
            const result = await imageProcessor.resize(
                options.inputPath,
                options.outputPath,
                options.width,
                options.height,
                options.fit
            )
            return { success: true, data: result }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Apply filter/adjustments
    ipcMain.handle('image:apply-filter', async (_, options: {
        inputPath: string
        outputPath: string
        filter: {
            brightness?: number
            contrast?: number
            saturation?: number
            grayscale?: boolean
            sepia?: boolean
        }
    }): Promise<APIResponse<string>> => {
        try {
            await assertReadable(options.inputPath)
            await assertWritable(options.outputPath)
            const result = await imageProcessor.applyFilter(
                options.inputPath,
                options.outputPath,
                options.filter
            )
            return { success: true, data: result }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Generate GIF from multiple images
    ipcMain.handle('image:generate-gif', async (_, options: {
        imagePaths: string[]
        outputPath: string
        delay?: number
        width?: number
        height?: number
    }): Promise<APIResponse<string>> => {
        try {
            for (const ip of options.imagePaths) await assertReadable(ip)
            await assertWritable(options.outputPath)
            const result = await imageProcessor.generateGif(
                options.imagePaths,
                options.outputPath,
                options.delay,
                options.width,
                options.height
            )
            return { success: true, data: result }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Flipbook: burst frames → 4R sheets (4 pages each) in print order
    ipcMain.handle('image:flipbook-sheets', async (_, options: {
        photoPaths: string[]
        coverPath?: string
        sheets: number
        outDir: string
    }): Promise<APIResponse<{ sheets: string[]; previews: string[] }>> => {
        try {
            for (const ip of options.photoPaths) await assertReadable(ip)
            if (options.coverPath) await assertReadable(options.coverPath)
            await assertWritable(options.outDir)
            return { success: true, data: await buildFlipbookSheets(options) }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Get image metadata
    ipcMain.handle('image:metadata', async (_, imagePath: string): Promise<APIResponse<{
        width: number
        height: number
        format: string
    }>> => {
        try {
            await assertReadable(imagePath)
            const result = await imageProcessor.getMetadata(imagePath)
            return { success: true, data: result }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })
}
