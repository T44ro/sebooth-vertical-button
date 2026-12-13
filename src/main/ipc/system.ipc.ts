import { IpcMain, dialog, app } from 'electron'
import { basename, join } from 'path'
import { readFile } from 'fs/promises'
import { existsSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, renameSync, readdirSync } from 'fs'
import { APIResponse } from '@shared/types'
import sharp from 'sharp'
// @ts-ignore - Ignore missing types for fluent-ffmpeg to prevent build failures
import ffmpeg from 'fluent-ffmpeg'
import { getFFmpegPath } from '../lib/paths'
import { getLocalIpAddress } from '../server'
import { getLanKey } from '../lib/lanKey'
import { verifyAdminPin } from '../lib/adminPin'
import { assertReadable, assertWritable, rememberPicked } from '../lib/safePath'
import { enqueueSessionUpload, isCloudUploadReady } from './cloud.ipc'

ffmpeg.setFfmpegPath(getFFmpegPath())

export interface SaveSessionParams {
    sessionId: string
    eventName?: string
    createdAt?: number | string
    stripDataUrl?: string
    gifDataUrl?: string
    qrCodeDataUrl?: string
    photos: { path: string; filename: string }[]
    videos: { path: string; filename: string }[]
    overlay?: { path: string; filename: string }
    mirrorOutput?: boolean
    cameraRotation?: 0 | 90 | 180 | 270
    digitalZoom?: number // centre crop factor for raw clips (photos are already cropped at capture)
    frameConfig?: {
        width: number
        height: number
        slots: { width: number; height: number; x: number; y: number; rotation?: number }[]
        qrSlots?: { width: number; height: number; x: number; y: number }[]
    }
}

/**
 * Register all system-related IPC handlers
 */
// ffmpeg filter that turns the camera's raw video into the upright picture.
// The live view shows the raw stream as CSS rotate(rot) scaleX(-1), so unmirrored it is rotate(-rot), for every camera.
function cameraRotationFilter(rotation: number): string {
    const rot = (360 - rotation) % 360
    if (rot === 90) return 'transpose=1' // 90 deg CW
    if (rot === 270) return 'transpose=2' // 90 deg CCW
    if (rot === 180) return 'hflip,vflip'
    return ''
}

// Digital zoom on a raw clip = centre crop at its own aspect (even size for x264). Same crop as the photo.
function digitalZoomFilter(zoom?: number): string {
    const z = Number(zoom) || 1
    if (z <= 1.001) return ''
    return `crop=trunc(iw/${z}/2)*2:trunc(ih/${z}/2)*2`
}

export function registerSystemHandlers(ipcMain: IpcMain): void {

    // Open file dialog
    ipcMain.handle('system:open-file-dialog', async (_, options: {
        title?: string
        filters?: { name: string; extensions: string[] }[]
        multiple?: boolean
    }): Promise<APIResponse<string[]>> => {
        try {
            const result = await dialog.showOpenDialog({
                title: options.title || 'Select File',
                filters: options.filters || [{ name: 'All Files', extensions: ['*'] }],
                properties: options.multiple ? ['openFile', 'multiSelections'] : ['openFile']
            })

            if (result.canceled) {
                return { success: true, data: [] }
            }

            await rememberPicked(result.filePaths)
            return { success: true, data: result.filePaths }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Get temp folder path
    ipcMain.handle('system:get-temp-path', async (): Promise<APIResponse<string>> => {
        const tempPath = join(app.getPath('userData'), 'temp')

        // Ensure temp folder exists
        if (!existsSync(tempPath)) {
            mkdirSync(tempPath, { recursive: true })
        }

        return { success: true, data: tempPath }
    })

    // Get user data path
    ipcMain.handle('system:get-user-data-path', async (): Promise<APIResponse<string>> => {
        return { success: true, data: app.getPath('userData') }
    })

    // Copy file to destination
    ipcMain.handle('system:copy-file', async (_, source: string, destination: string): Promise<APIResponse<string>> => {
        try {
            await assertReadable(source)
            await assertWritable(destination)
            // Ensure destination directory exists
            const destDir = join(destination, '..')
            if (!existsSync(destDir)) {
                mkdirSync(destDir, { recursive: true })
            }

            copyFileSync(source, destination)
            return { success: true, data: destination }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // system:read-json / write-json / file-exists were removed: nothing in the UI used them and they let
    // the renderer read or write any file on the PC.

    // Read file as base64 string (capture result, flipbook previews): app folders only
    ipcMain.handle('system:read-file-base64', async (_, filePath: string): Promise<APIResponse<string>> => {
        try {
            await assertReadable(filePath)
            if (!existsSync(filePath)) {
                return { success: false, error: `File not found: ${filePath}` }
            }
            const buffer = await readFile(filePath)
            return { success: true, data: buffer.toString('base64') }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Generate High-Quality GIF using FFmpeg
    const generateHqGif = async (_: unknown, framesBase64: string[], delayMs: number): Promise<APIResponse<string>> => {
        try {
            const tempPath = join(app.getPath('userData'), 'temp', `hq_gif_${Date.now()}`)
            if (!existsSync(tempPath)) {
                mkdirSync(tempPath, { recursive: true })
            }

            // Save all frames
            const framePaths: string[] = []
            for (let i = 0; i < framesBase64.length; i++) {
                const matches = framesBase64[i].match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
                if (matches) {
                    const buffer = Buffer.from(matches[2], 'base64')
                    const framePath = join(tempPath, `frame_${i}.jpg`)
                    writeFileSync(framePath, buffer)
                    framePaths.push(framePath)
                }
            }

            if (framePaths.length === 0) {
                return { success: false, error: 'No valid frames provided' }
            }

            const outputPath = join(tempPath, 'output.gif')
            const fps = 1000 / delayMs

            await new Promise<void>((resolve, reject) => {
                const filterComplex = [
                    '[0:v]split[v1][v2]',
                    '[v1]palettegen=stats_mode=diff[pal]',
                    '[v2][pal]paletteuse=dither=bayer:bayer_scale=5[outv]'
                ].join(';')

                ffmpeg()
                    .input(join(tempPath, 'frame_%d.jpg'))
                    .inputOptions([`-framerate ${fps}`])
                    .complexFilter(filterComplex)
                    .outputOptions([
                        '-map [outv]',
                        '-loop 0'
                    ])
                    .save(outputPath)
                    .on('end', () => resolve())
                    .on('error', (err: Error) => reject(err))
            })

            // Read output gif as base64
            const resultBuffer = readFileSync(outputPath)
            const resultBase64 = `data:image/gif;base64,${resultBuffer.toString('base64')}`

            // Cleanup temp folder (background)
            setTimeout(() => {
                try {
                    rmSync(tempPath, { recursive: true, force: true })
                } catch (e) {
                    console.error('Failed to cleanup temp gif folder', e)
                }
            }, 5000)

            return { success: true, data: resultBase64 }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    }
    ipcMain.handle('system:generate-hq-gif', generateHqGif)

    // Save data URL as file
    ipcMain.handle('system:save-data-url', async (_, dataUrl: string, filename: string): Promise<APIResponse<string>> => {
        try {
            const tempPath = join(app.getPath('userData'), 'temp')

            // Ensure temp folder exists
            if (!existsSync(tempPath)) {
                mkdirSync(tempPath, { recursive: true })
            }

            // Parse data URL
            const matches = dataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
            if (!matches) {
                return { success: false, error: 'Invalid data URL format' }
            }

            const base64Data = matches[2]
            const buffer = Buffer.from(base64Data, 'base64')

            // basename: a "../" filename used to write anywhere on disk
            const filePath = join(tempPath, basename(String(filename)))
            writeFileSync(filePath, buffer)

            return { success: true, data: filePath }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Save processed frame overlay permanently in userData/frames
    ipcMain.handle('system:save-frame-overlay', async (_, dataUrl: string, filename: string): Promise<APIResponse<string>> => {
        try {
            const framesDir = join(app.getPath('userData'), 'frames')
            if (!existsSync(framesDir)) {
                mkdirSync(framesDir, { recursive: true })
            }

            const matches = dataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
            if (!matches) {
                return { success: false, error: 'Invalid data URL format' }
            }

            const base64Data = matches[2]
            const buffer = Buffer.from(base64Data, 'base64')

            const filePath = join(framesDir, basename(String(filename)))
            writeFileSync(filePath, buffer)

            return { success: true, data: filePath }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Helper to resolve or create session folder name with event name and timestamp
    const getSessionFolderPath = (sessionsRoot: string, sessionId: string, eventName?: string, createdAt?: number | string): string => {
        if (existsSync(sessionsRoot)) {
            const folders = readdirSync(sessionsRoot)
            const existing = folders.find(f => f.includes(sessionId))
            if (existing) {
                return join(sessionsRoot, existing)
            }
        }

        const d = createdAt ? new Date(createdAt) : new Date()
        const pad = (n: number) => String(n).padStart(2, '0')
        const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
        const rawEventName = (eventName && eventName.trim()) ? eventName.trim() : 'Event'
        const safeEventName = rawEventName.replace(/[<>:"/\\|?*]/g, '_').trim().replace(/\s+/g, '_')

        return join(sessionsRoot, `Session_${safeEventName}_${dateStr}_${sessionId}`)
    }

    // Save entire session locally for backup
    const saveSessionLocally = async (_: unknown, params: SaveSessionParams
    ): Promise<APIResponse<{ path: string; filename: string; mimeType: string }[]>> => {
        try {
            const sessionsRoot = join(app.getPath('documents'), 'Sebooth', 'Sessions')
            const baseDir = getSessionFolderPath(sessionsRoot, params.sessionId, params.eventName, params.createdAt)

            if (!existsSync(baseDir)) {
                mkdirSync(baseDir, { recursive: true })
            }

            const savedFiles: { path: string; filename: string; mimeType: string }[] = []

            let qrCodePath: string | null = null;

            // Save strip from base64
            if (params.stripDataUrl) {
                const matches = params.stripDataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
                if (matches) {
                    const buffer = Buffer.from(matches[2], 'base64')
                    const filename = `strip_${params.sessionId}.jpg`
                    const destPath = join(baseDir, filename)
                    writeFileSync(destPath, buffer)
                    savedFiles.push({ path: destPath, filename, mimeType: 'image/jpeg' })
                }
            }

            // Save GIF from base64
            if (params.gifDataUrl) {
                const matches = params.gifDataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
                if (matches) {
                    const buffer = Buffer.from(matches[2], 'base64')
                    const filename = `gif_${params.sessionId}.gif`
                    const destPath = join(baseDir, filename)
                    writeFileSync(destPath, buffer)
                    savedFiles.push({ path: destPath, filename, mimeType: 'image/gif' })
                }
            }

            // Save QR from base64 (if provided)
            if (params.qrCodeDataUrl) {
                const matches = params.qrCodeDataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
                if (matches) {
                    const buffer = Buffer.from(matches[2], 'base64')
                    const filename = `temp_session_qr.png`
                    const destPath = join(baseDir, filename)
                    writeFileSync(destPath, buffer)
                    qrCodePath = destPath
                    savedFiles.push({ path: destPath, filename, mimeType: 'image/png' })
                }
            }

            // Copy photos (could be data URLs from webcam or file paths from DSLR)
            for (const photo of params.photos) {
                if (photo.path.startsWith('data:')) {
                    const matches = photo.path.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
                    if (matches) {
                        let buffer = Buffer.from(matches[2], 'base64')
                        const destPath = join(baseDir, photo.filename)
                        if (params.mirrorOutput) {
                            try {
                                buffer = Buffer.from(await sharp(buffer).rotate().flop().jpeg({ quality: 95 }).toBuffer()) // rotate() = apply EXIF orientation before the EXIF is dropped
                            } catch (sharpErr) {
                                console.error('Failed to mirror webcam photo base64:', sharpErr)
                            }
                        }
                        writeFileSync(destPath, buffer)
                        savedFiles.push({ path: destPath, filename: photo.filename, mimeType: 'image/jpeg' })
                    }
                } else {
                    // Strip file:/// if present
                    const cleanUrl = photo.path.startsWith('file:///') ? decodeURIComponent(new URL(photo.path).pathname.substring(process.platform === 'win32' ? 1 : 0)) : decodeURIComponent(photo.path)
                    if (existsSync(cleanUrl)) {
                        const destPath = join(baseDir, photo.filename)
                        if (params.mirrorOutput) {
                            try {
                                await sharp(cleanUrl).rotate().flop().jpeg({ quality: 95 }).toFile(destPath)
                            } catch (sharpErr) {
                                console.error('Failed to mirror local photo with sharp:', sharpErr)
                                copyFileSync(cleanUrl, destPath)
                            }
                        } else {
                            copyFileSync(cleanUrl, destPath)
                        }
                        savedFiles.push({ path: destPath, filename: photo.filename, mimeType: 'image/jpeg' })
                    } else {
                        console.warn(`Local save: Photo source not found: ${cleanUrl}`)
                    }
                }
            }

            // Copy videos (and compose WebM to MP4 strip)
            if (params.videos.length > 0 && params.frameConfig && params.overlay) {
                try {
                    const overlayUrl = params.overlay.path.startsWith('file:///') ? decodeURIComponent(new URL(params.overlay.path).pathname.substring(process.platform === 'win32' ? 1 : 0)) : decodeURIComponent(params.overlay.path)
                    const stripFilename = `live_video_${params.sessionId}.mp4`
                    const destPath = join(baseDir, stripFilename)

                    const validInputs: { path: string; slot: { width: number; height: number; x: number; y: number; rotation?: number }; index: number; fromPhoto?: boolean }[] = []
                    for (let i = 0; i < params.videos.length; i++) {
                        const v = params.videos[i]
                        const slot = params.frameConfig!.slots[i]
                        if (!slot) continue;

                        if (v.path) {
                            const cleanUrl = v.path.startsWith('file:///') ? decodeURIComponent(new URL(v.path).pathname.substring(process.platform === 'win32' ? 1 : 0)) : decodeURIComponent(v.path)
                            if (existsSync(cleanUrl)) {
                                validInputs.push({ path: cleanUrl, slot, index: validInputs.length })
                                continue
                            }
                        }

                        // Fallback: If video is missing but photo exists for this slot, generate a static video
                        const photoForSlot = params.photos[i]
                        if (photoForSlot && photoForSlot.path) {
                            let photoPath = ''
                            if (photoForSlot.path.startsWith('data:')) {
                                // Save base64 photo to temp file first
                                const matches = photoForSlot.path.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
                                if (matches) {
                                    const tempPhotoPath = join(baseDir, `temp_fallback_photo_${i}.jpg`)
                                    writeFileSync(tempPhotoPath, Buffer.from(matches[2], 'base64'))
                                    photoPath = tempPhotoPath
                                }
                            } else {
                                const cleanPhotoUrl = photoForSlot.path.startsWith('file:///') ? decodeURIComponent(new URL(photoForSlot.path).pathname.substring(process.platform === 'win32' ? 1 : 0)) : decodeURIComponent(photoForSlot.path)
                                if (existsSync(cleanPhotoUrl)) {
                                    photoPath = cleanPhotoUrl
                                }
                            }

                            if (photoPath) {
                                // Generate a 3-second static video from the photo using FFmpeg
                                const fallbackVideoPath = join(baseDir, `fallback_video_${i}.mp4`)
                                try {
                                    await new Promise<void>((resolveFF, rejectFF) => {
                                        ffmpeg()
                                            .input(photoPath)
                                            .inputOptions(['-loop 1', '-t 3'])
                                            .outputOptions(['-c:v libx264', '-preset veryfast', '-crf 28', '-pix_fmt yuv420p', '-t 3'])
                                            .save(fallbackVideoPath)
                                            .on('end', () => resolveFF())
                                            .on('error', (err: Error) => rejectFF(err))
                                    })
                                    if (existsSync(fallbackVideoPath)) {
                                        console.log(`[SaveSession] Generated fallback static video for slot ${i} from photo`)
                                        validInputs.push({ path: fallbackVideoPath, slot, index: validInputs.length, fromPhoto: true })
                                    }
                                } catch (ffErr) {
                                    console.warn(`[SaveSession] Failed to generate fallback video for slot ${i}:`, ffErr)
                                }
                            }
                        }
                    }

                    console.log('DEBUG validInputs length:', validInputs.length, 'slots configured:', params.frameConfig?.slots?.length)

                    if (validInputs.length > 0 && existsSync(overlayUrl)) {
                        await new Promise<void>((resolve, reject) => {
                            let command = ffmpeg()

                            // Input 0: Create dynamic blank background
                            command = command.input(`color=c=black@0.0:s=${params.frameConfig!.width}x${params.frameConfig!.height}`)
                                .inputFormat('lavfi')

                            // Inputs 1..N: the videos
                            validInputs.forEach(input => {
                                command = command.input(input.path).inputOption('-stream_loop -1') // loop videos infinitely until shortest ends
                            })

                            // Input N+1: the overlay
                            command = command.input(overlayUrl)

                            // Resolve QR slots list for video
                            let activeQrSlots: { width: number; height: number; x: number; y: number }[] = []
                            if (params.frameConfig!.qrSlots && params.frameConfig!.qrSlots.length > 0) {
                                activeQrSlots = params.frameConfig!.qrSlots
                            } else if ((params.frameConfig as any).qrSlot && (params.frameConfig as any).qrSlot.enabled) {
                                activeQrSlots = [(params.frameConfig as any).qrSlot]
                            }

                            const hasQrSlots = qrCodePath && existsSync(qrCodePath) && activeQrSlots.length > 0
                            if (hasQrSlots) {
                                command = command.input(qrCodePath!)
                            }

                            // Construct complex filter graph
                            let filterGraph = ''

                            const camRotFilter = cameraRotationFilter(params.cameraRotation || 0)
                            const shouldMirror = !!params.mirrorOutput

                            validInputs.forEach((input, i) => {
                                const w = Math.round(input.slot.width)
                                const h = Math.round(input.slot.height)
                                const rot = input.slot.rotation || 0
                                const rotRad = `(${rot}*PI/180)`

                                // 1. Rotate raw video by camera physical tilt if mounted sideways
                                // 2. Scale video so it fills W x H straight (object-fit: cover)
                                // 3. Apply mirror if requested
                                // 4. Rotate by frame slot rotation
                                const rotFilter = rot ? `rotate=${rotRad}:ow='iw*abs(cos(${rotRad}))+ih*abs(sin(${rotRad}))':oh='iw*abs(sin(${rotRad}))+ih*abs(cos(${rotRad}))':c=black@0.0` : ''

                                let inputPipeline = `[${i + 1}:v]format=yuva420p`
                                // Photo-made fallback clips are already cropped at capture
                                const zoomFilter = input.fromPhoto ? '' : digitalZoomFilter(params.digitalZoom)
                                if (zoomFilter) {
                                    inputPipeline += `,${zoomFilter}`
                                }
                                if (camRotFilter) {
                                    inputPipeline += `,${camRotFilter}`
                                }
                                inputPipeline += `,scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`
                                if (shouldMirror) {
                                    inputPipeline += `,hflip`
                                }
                                if (rotFilter) {
                                    inputPipeline += `,${rotFilter}`
                                }
                                filterGraph += `${inputPipeline}[v${i}];`
                            })

                            // 2. Begin overlaying videos onto background [0:v]
                            let lastOverlayNode = '[0:v]'
                            validInputs.forEach((input, i) => {
                                const w = Math.round(input.slot.width)
                                const h = Math.round(input.slot.height)
                                const rot = input.slot.rotation || 0
                                const rotRad = rot * Math.PI / 180

                                // Calculate the newly expanded bounding box width/height of the rotated frame
                                const wRot = w * Math.abs(Math.cos(rotRad)) + h * Math.abs(Math.sin(rotRad))
                                const hRot = w * Math.abs(Math.sin(rotRad)) + h * Math.abs(Math.cos(rotRad))

                                // The origin of the CSS rotated box shifts from the top-left to maintain the same center point
                                const offsetX = (wRot - w) / 2
                                const offsetY = (hRot - h) / 2

                                const finalX = Math.round(input.slot.x - offsetX)
                                const finalY = Math.round(input.slot.y - offsetY)

                                const nextNode = `[bg${i}]`
                                // Use shortest=1 in the FIRST overlay to restrict the infinite duration of lavfi and camera loops to the shortest real video length
                                filterGraph += `${lastOverlayNode}[v${i}]overlay=${finalX}:${finalY}:shortest=${i === 0 ? 1 : 0}${nextNode};`
                                lastOverlayNode = nextNode
                            })

                            // 3. Overlay the final frame image template
                            let finalNode = 'out'
                            if (hasQrSlots) {
                                finalNode = 'bg_with_frame'
                            }
                            filterGraph += `${lastOverlayNode}[${validInputs.length + 1}:v]overlay=0:0[${finalNode}]`

                            if (hasQrSlots) {
                                filterGraph += ';'
                                const qrInputIndex = validInputs.length + 2
                                const numQrSlots = activeQrSlots.length

                                // Split the QR input for reuse in overlaying multiple times
                                filterGraph += `[${qrInputIndex}:v]split=${numQrSlots}`
                                for (let i = 0; i < numQrSlots; i++) {
                                    filterGraph += `[qr_split${i}]`
                                }
                                filterGraph += ';'

                                // Scale and overlay each QR slot
                                let currentLastNode = 'bg_with_frame'
                                for (let i = 0; i < numQrSlots; i++) {
                                    const slot = activeQrSlots[i]
                                    const w = Math.round(slot.width)
                                    const h = Math.round(slot.height)
                                    const x = Math.round(slot.x)
                                    const y = Math.round(slot.y)

                                    // Scale the split QR input
                                    filterGraph += `[qr_split${i}]scale=${w}:${h}[qr_scaled${i}];`

                                    // Overlay scaled QR onto current background
                                    const nextBG = i === numQrSlots - 1 ? 'out' : `bg_qr${i}`
                                    filterGraph += `[${currentLastNode}][qr_scaled${i}]overlay=${x}:${y}[${nextBG}]`
                                    if (i < numQrSlots - 1) {
                                        filterGraph += ';'
                                    }
                                    currentLastNode = nextBG
                                }
                            }

                            command
                                // The graph always ends in [out]; with QR slots 'bg_with_frame' is an intermediate label
                                .complexFilter(filterGraph, 'out')
                                .outputOptions('-c:v libx264')
                                .outputOptions('-preset veryfast')
                                .outputOptions('-crf 28')
                                .outputOptions('-pix_fmt yuv420p')
                                .outputOptions('-movflags +faststart')
                                .outputOptions('-t 5') // Fallback safety limit (5s max)
                                .output(destPath)
                                .on('end', () => {
                                    savedFiles.push({ path: destPath, filename: stripFilename, mimeType: 'video/mp4' })
                                    resolve()
                                })
                                .on('error', (err: Error) => {
                                    console.error('FFmpeg strip conversion error:', err)
                                    // On error, let the frontend know (but we still resolve so photo copying succeeds)
                                    resolve()
                                })
                                .run()
                        })
                    }
                } catch (e) {
                    console.error('Failed to parse paths for video composite', e)
                }
            } else {
                // Fallback to legacy copy (if no frame template available)
                for (const video of params.videos) {
                    // Ignore blob urls since they can't be copied via fs
                    if (video.path.startsWith('blob:')) continue;

                    const cleanUrl = video.path.startsWith('file:///') ? decodeURIComponent(new URL(video.path).pathname.substring(process.platform === 'win32' ? 1 : 0)) : decodeURIComponent(video.path)

                    if (existsSync(cleanUrl)) {
                        // Force final filename to be .mp4 regardless of what frontend thinks
                        const mp4Filename = video.filename.replace(/\.webm$/, '.mp4')
                        const destPath = join(baseDir, mp4Filename)

                        const camRotFilter = cameraRotationFilter(params.cameraRotation || 0)

                        let videoFilter = digitalZoomFilter(params.digitalZoom)
                        if (camRotFilter) videoFilter += videoFilter ? `,${camRotFilter}` : camRotFilter
                        if (params.mirrorOutput) {
                            videoFilter += videoFilter ? ',hflip' : 'hflip'
                        }

                        // If source is mp4 and needs no transformation, copy directly
                        if (cleanUrl.endsWith('.mp4') && !videoFilter) {
                            copyFileSync(cleanUrl, destPath)
                            savedFiles.push({ path: destPath, filename: mp4Filename, mimeType: 'video/mp4' })
                        } else {
                            // Convert/Rotate webm or mp4 using ffmpeg
                            await new Promise<void>((resolve) => {
                                let command = ffmpeg(cleanUrl)
                                    .outputOptions('-c:v libx264')
                                    .outputOptions('-preset veryfast') // speed up conversion
                                    .outputOptions('-crf 28') // acceptable quality, smaller size
                                    .outputOptions('-pix_fmt yuv420p') // maximize compatibility

                                if (videoFilter) {
                                    command = command.outputOptions(`-vf ${videoFilter}`)
                                }

                                command.output(destPath)
                                    .on('end', () => {
                                        savedFiles.push({ path: destPath, filename: mp4Filename, mimeType: 'video/mp4' })
                                        resolve()
                                    })
                                    .on('error', (err: Error) => {
                                        console.error('FFmpeg conversion error:', err)
                                        // Fallback: just copy the original file, rename to .webm
                                        const fallbackDest = join(baseDir, video.filename)
                                        copyFileSync(cleanUrl, fallbackDest)
                                        savedFiles.push({ path: fallbackDest, filename: video.filename, mimeType: 'video/webm' })
                                        resolve() // Don't crash the whole save process
                                    })
                                    .run()
                            })
                        }
                    } else {
                        console.warn(`Local save: Video source not found: ${cleanUrl}`)
                    }
                }
            }

            // Overlay (frame template) is no longer exported as a standalone empty file

            return { success: true, data: savedFiles }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    }
    ipcMain.handle('system:save-session-locally', saveSessionLocally)

    // Fire-and-forget: GIF + local save + cloud enqueue run in the background so the booth
    // never waits on FFmpeg or the network. Jobs run one at a time to keep CPU free for capture.
    let finalizeChain: Promise<void> = Promise.resolve()
    ipcMain.handle('system:finalize-session', async (_, params: {
        save: SaveSessionParams
        gifFrames?: string[]
        upload?: { eventName: string; frameName: string }
    }): Promise<APIResponse<void>> => {
        finalizeChain = finalizeChain.then(async () => {
            const { save } = params
            try {
                let gifDataUrl = save.gifDataUrl
                if (!gifDataUrl && params.gifFrames && params.gifFrames.length > 0) {
                    const gif = await generateHqGif(null, params.gifFrames, 500)
                    if (gif.success) gifDataUrl = gif.data
                }
                const result = await saveSessionLocally(null, { ...save, gifDataUrl })
                if (!result.success || !result.data) {
                    console.error(`[Finalize] Local save failed for ${save.sessionId}:`, result.error)
                    return
                }
                console.log(`[Finalize] Session ${save.sessionId} saved locally (${result.data.length} files)`)

                if (params.upload && isCloudUploadReady()) {
                    const files: Parameters<typeof enqueueSessionUpload>[0]['files'] = []
                    for (const f of result.data) {
                        if (f.filename.startsWith('strip_')) files.push({ path: f.path, destName: 'strip.jpg', mimeType: f.mimeType, type: 'photo', isStrip: true })
                        else if (f.filename.startsWith('gif_')) files.push({ path: f.path, destName: 'animation.gif', mimeType: f.mimeType, type: 'gif' })
                        else if (f.filename.startsWith('live_video_')) files.push({ path: f.path, destName: 'live.mp4', mimeType: f.mimeType, type: 'live' })
                        else if (/^photo_\d+\.jpg$/.test(f.filename)) files.push({ path: f.path, destName: f.filename, mimeType: f.mimeType, type: 'photo' })
                    }
                    enqueueSessionUpload({ sessionId: save.sessionId, ...params.upload, files })
                }
            } catch (e) {
                console.error(`[Finalize] Background job failed for ${save.sessionId}:`, e)
            }
        })
        return { success: true }
    })

    // LAN server key, for the phone/monitor links shown in Admin
    ipcMain.handle('system:get-lan-key', async (): Promise<APIResponse<string>> => {
        return { success: true, data: await getLanKey() }
    })

    ipcMain.handle('system:verify-admin-pin', async (_, pin: string): Promise<APIResponse<{ ok: boolean; retryInSec?: number }>> => {
        return { success: true, data: await verifyAdminPin(String(pin || '')) }
    })

    // Get local machine IP address for local offline sharing
    ipcMain.handle('system:get-local-ip', async (): Promise<APIResponse<string | null>> => {
        try {
            const ip = getLocalIpAddress()
            return { success: true, data: ip }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message, data: null }
        }
    })

    // Rename session folder to include the email address
    ipcMain.handle('system:rename-session-folder', async (_, params: {
        sessionId: string
        email: string
    }): Promise<APIResponse<string>> => {
        try {
            const sessionsRoot = join(app.getPath('documents'), 'Sebooth', 'Sessions')
            if (!existsSync(sessionsRoot)) return { success: false, error: 'Sessions folder not found' }

            const folders = readdirSync(sessionsRoot)
            const match = folders.find(f => f.includes(params.sessionId))
            if (!match) return { success: false, error: 'Session folder not found' }

            const oldFolder = join(sessionsRoot, match)
            const safeEmail = params.email.replace(/@/g, '_at_').replace(/[^a-zA-Z0-9._-]/g, '_')

            if (match.includes(safeEmail)) {
                return { success: true, data: match }
            }

            const newFolderName = `${match}_${safeEmail}`
            const newFolder = join(sessionsRoot, newFolderName)

            if (!existsSync(newFolder)) {
                renameSync(oldFolder, newFolder)
                console.log(`Renamed session folder: ${newFolderName}`)
            }

            return { success: true, data: newFolderName }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })

    // Find strip file path from session folder (for printing)
    ipcMain.handle('system:find-session-strip', async (_, sessionId: string): Promise<APIResponse<string>> => {
        try {
            const sessionsRoot = join(app.getPath('documents'), 'Sebooth', 'Sessions')
            let sessionPath: string | null = null

            // Try exact match first
            const exactPath = join(sessionsRoot, `Session_${sessionId}`)
            if (existsSync(exactPath)) {
                sessionPath = exactPath
            } else if (existsSync(sessionsRoot)) {
                // Scan for folder containing the sessionId
                const folders = readdirSync(sessionsRoot)
                const match = folders.find(f => f.includes(sessionId))
                if (match) sessionPath = join(sessionsRoot, match)
            }

            if (!sessionPath) {
                return { success: false, error: 'Session folder not found' }
            }

            // Find strip file
            const files = readdirSync(sessionPath)
            const stripFile = files.find(f => f.startsWith('strip_'))
            if (!stripFile) {
                return { success: false, error: 'Strip file not found in session folder' }
            }

            return { success: true, data: join(sessionPath, stripFile) }
        } catch (error) {
            const err = error as Error
            return { success: false, error: err.message }
        }
    })
}
