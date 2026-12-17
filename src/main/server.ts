import express from 'express'
import cors from 'cors'
import { app } from 'electron'
import { join, basename } from 'path'
import { randomUUID } from 'crypto'
import { existsSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'fs'
import { networkInterfaces } from 'os'
import { printerHandler } from './handlers/PrinterHandler'
import { configService } from './services/ConfigService'
import { printQueueService } from './services/PrintQueueService'
import sharp from 'sharp'
import { getLanKey, sameKey } from './lib/lanKey'
import { isGuardLocked } from './guard/runtime'
import { stat } from 'fs/promises'
import { boothStripsDir, listBoothStrips, listLocalStrips, localSessionsDir, saveBoothStrip, type SavedStrip } from './services/SessionArchive'

// Never sent over HTTP; a value equal to SECRET_MASK in a POST means "unchanged".
const SECRET_FIELDS = ['midtransServerKey', 'dokuSecretKey', 'queueWebhookSecret', 'adminPinHash'] as const
const SECRET_MASK = '••••••••'

let serverInstance: any = null

export function startLocalServer(port = 5050) {
    if (serverInstance) return

    const server = express()
    // Booth Guard lockdown covers the LAN server too: nothing is served while the booth is locked.
    server.use((_req, res, next) => {
        if (isGuardLocked()) return res.status(503).json({ success: false, error: 'LOCKED' })
        next()
    })

    // Remote browsers load the UI from this same origin; only the dev renderer is cross-origin.
    server.use(cors({ origin: ['http://localhost:5173'] }))
    server.use(express.json({ limit: '50mb' })) // Increased limit for base64 image payloads from remote devices

    // LAN key gate: config, sessions, print admin, live view and /monitor need the key (or a loopback
    // caller with no foreign Origin, i.e. the kiosk window). Booth-to-booth print endpoints stay open.
    const lanKeyReady = getLanKey()
    const LAN_OPEN = new Set(['/api/remote-print', '/api/remote-print/status', '/api/remote-print/missing', '/api/remote-print/session', '/api/print/heartbeat'])
    server.use(async (req, res, next) => {
        const key = await lanKeyReady
        const fromQuery = typeof req.query.k === 'string' ? req.query.k : ''
        if (fromQuery && sameKey(fromQuery, key)) {
            res.setHeader('Set-Cookie', `sbk=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`)
        }
        const guarded = req.path === '/monitor' || (req.path.startsWith('/api/') && !LAN_OPEN.has(req.path))
        if (!guarded) return next()

        const cookieKey = /(?:^|;\s*)sbk=([0-9a-f]{32})/.exec(req.headers.cookie || '')?.[1] || ''
        const given = fromQuery || req.get('x-sebooth-key') || cookieKey
        if (given && sameKey(given, key)) return next()

        const addr = req.socket.remoteAddress || ''
        const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
        const origin = req.get('origin')
        const trustedOrigin = !origin || origin === 'null' || origin.startsWith('file://') || /^http:\/\/localhost:\d+$/.test(origin)
        if (loopback && trustedOrigin) return next()

        res.status(401).json({ success: false, error: 'LAN key required. Open the link shown in Admin on this device.' })
    })

    const documentsPath = app.getPath('documents')
    const sessionsDir = join(documentsPath, 'Sebooth', 'Sessions')

    // Serve static files directly from the Sessions folder
    // E.g., http://<ip>:5050/Session_uuid/photo_1.jpg
    server.use(express.static(sessionsDir))
    
    // Serve processed frame overlays
    const framesDir = join(app.getPath('userData'), 'frames')
    if (!existsSync(framesDir)) mkdirSync(framesDir, { recursive: true })
    server.use('/frames', express.static(framesDir))

    // Serve the React Admin Dashboard (Vite Build) statically
    server.use(express.static(join(__dirname, '../renderer')))

    // Endpoint for serving Canon DSLR Live View frames from temp directory
    server.get('/api/camera/liveview', (req, res) => {
        const liveViewPath = join(app.getPath('userData'), 'temp', 'edsdk_liveview.jpg')
        if (existsSync(liveViewPath)) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private')
            res.sendFile(liveViewPath)
        } else {
            res.status(404).send('No live view frame available')
        }
    })

    // Helper: find session folder by sessionId (supports both Session_<id> and Session_<email>_<id>)
    function findSessionFolder(sessionId: string): string | null {
        if (!existsSync(sessionsDir)) return null
        // Compare with real folder names only, so "../" cannot leave the folder. A partial match needs a full id (UUID):
        // /gallery/Session used to open somebody else's photos.
        const folders = readdirSync(sessionsDir)
        const match = folders.find(f => f === `Session_${sessionId}`)
            ?? (sessionId.length >= 36 ? folders.find(f => f.includes(sessionId)) : undefined)
        return match ? join(sessionsDir, match) : null
    }

    // Dynamic Gallery Route
    server.get('/gallery/:sessionId', (req, res) => {
        const { sessionId } = req.params
        const sessionPath = findSessionFolder(sessionId)

        if (!sessionPath) {
            return res.status(404).send('Gallery not found or session does not exist.')
        }

        try {
            const folderName = encodeURIComponent(basename(sessionPath)) // event names can hold # or %
            const files = readdirSync(sessionPath)

            const photoStrip = files.find(f => f.startsWith('strip_'))
            const gif = files.find(f => f.startsWith('gif_'))
            const video = files.find(f => f.startsWith('live_video_'))
            const photos = files.filter(f => f.startsWith('photo_'))

            const queryEvent = String(req.query.event || '')
            const queryDate = String(req.query.date || '')
            const queryTime = String(req.query.time || '')
            // Straight from the URL: escape it, a crafted link could otherwise run a script with the admin's LAN cookie
            const esc = (s: string): string => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
            const eventHeading = esc(queryEvent || 'Your Memories')
            const subHeading = esc([queryDate, queryTime].filter(Boolean).join(' · '))

            // Generate beautifully styled mobile-first HTML Gallery
            const html = `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${eventHeading} - Gallery</title>
    <style>
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; 
            margin: 0; 
            padding: 20px; 
            background-color: #f3f4f6; 
            color: #1f2937;
            text-align: center;
        }
        .container { max-width: 500px; margin: 0 auto; }
        h1 { font-size: 24px; margin-bottom: ${subHeading ? '6px' : '24px'}; font-weight: 700; }
        .sub-header { color: #6b7280; font-size: 14px; margin-bottom: 24px; font-weight: 500; }
        .card { 
            background: white; 
            border-radius: 16px; 
            padding: 16px; 
            box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1); 
            margin-bottom: 24px;
        }
        img, video { 
            width: 100%; 
            border-radius: 8px; 
            background: #e5e7eb;
            display: block; 
            margin-bottom: 12px;
        }
        .btn { 
            display: block; 
            width: 100%; 
            padding: 12px; 
            background: #000; 
            color: white; 
            border: none; 
            border-radius: 8px; 
            font-size: 16px; 
            font-weight: 600;
            text-decoration: none;
            box-sizing: border-box;
            cursor: pointer;
        }
        .header-text { margin-bottom: 10px; font-weight: 600; text-align: left; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    </style>
</head>
<body>
    <div class="container">
        <h1>📸 ${eventHeading}</h1>
        ${subHeading ? `<div class="sub-header">📅 ${subHeading}</div>` : ''}
        
        ${video ? `
        <div class="card">
            <div class="header-text">Live Photo Strip</div>
            <video src="/${folderName}/${video}" autoplay loop muted playsinline controls></video>
            <a href="/${folderName}/${video}" download="${video}" class="btn">Download Video</a>
        </div>
        ` : ''}

        ${photoStrip ? `
        <div class="card">
            <div class="header-text">Photo Strip</div>
            <img src="/${folderName}/${photoStrip}" alt="Photo Strip" />
            <a href="/${folderName}/${photoStrip}" download="${photoStrip}" class="btn">Download Strip</a>
        </div>
        ` : ''}

        ${gif ? `
        <div class="card">
            <div class="header-text">Animated GIF</div>
            <img src="/${folderName}/${gif}" alt="GIF" />
            <a href="/${folderName}/${gif}" download="${gif}" class="btn">Download GIF</a>
        </div>
        ` : ''}

        ${photos.length > 0 ? `
        <div class="card">
            <div class="header-text">Individual Shots</div>
            <div class="grid">
                ${photos.map(p => `
                <div>
                    <img src="/${folderName}/${p}" alt="Photo" />
                    <a href="/${folderName}/${p}" download="${p}" class="btn" style="font-size: 14px; padding: 8px;">Download</a>
                </div>
                `).join('')}
            </div>
        </div>
        ` : ''}
        
        <p style="color: #6b7280; font-size: 14px; margin-top: 30px;">
            Thank you for using Sebooth!
        </p>
    </div>
</body>
</html>`

            res.send(html)

        } catch (err) {
            console.error('Error reading session directory:', err)
            res.status(500).send('Internal Server Error')
        }
    })

    // --- Admin Dashboard API & Routes ---

    // 1. API to list all local sessions
    server.get('/api/sessions', (req, res) => {
        try {
            if (!existsSync(sessionsDir)) {
                return res.json([])
            }

            const folders = readdirSync(sessionsDir)
            const sessions: any[] = []

            for (const folder of folders) {
                if (folder.startsWith('Session_')) {
                    // Extract session UUID (last segment after final underscore group)
                    // Format: Session_<id> or Session_<email>_<id>
                    const parts = folder.replace('Session_', '')
                    // The sessionId is a UUID, so find it by splitting and taking the UUID-shaped part
                    const sessionId = parts
                    const sessionPath = join(sessionsDir, folder)

                    const stat = statSync(sessionPath)
                    const files = readdirSync(sessionPath)

                    const photoStrip = files.find(f => f.startsWith('strip_'))
                    const gif = files.find(f => f.startsWith('gif_'))
                    const video = files.find(f => f.startsWith('live_video_'))
                    const photos = files.filter(f => f.startsWith('photo_'))

                    sessions.push({
                        id: sessionId,
                        folderName: folder,
                        date: stat.birthtime,
                        files: {
                            photoStrip,
                            gif,
                            video,
                            photos
                        }
                    })
                }
            }

            // Sort newest first
            sessions.sort((a, b) => b.date.getTime() - a.date.getTime())

            res.json(sessions)

        } catch (error) {
            console.error('Failed to list sessions API:', error)
            res.status(500).json({ error: 'Failed to fetch sessions' })
        }
    })

    // 1b. Config APIs (Phase 1 Remote Control)
    const redact = (cfg: any) => {
        const out = { ...cfg }
        for (const f of SECRET_FIELDS) if (out[f]) out[f] = SECRET_MASK
        return out
    }

    server.get('/api/config', (req, res) => {
        res.json(redact(configService.getConfig()))
    })

    server.post('/api/config', (req, res) => {
        try {
            const updates = { ...(req.body || {}) }
            for (const f of SECRET_FIELDS) if (updates[f] === SECRET_MASK) delete updates[f]
            const newConfig = configService.updateConfig(updates)
            res.json({ success: true, config: redact(newConfig) })
        } catch (e) {
            res.status(500).json({ error: 'Failed to update config' })
        }
    })

    // Save frame overlay from remote admin browser
    server.post('/api/frames/overlay', (req, res) => {
        try {
            const { dataUrl } = req.body
            // basename + extension whitelist: a "../" filename used to write anywhere on disk
            const filename = basename(String(req.body?.filename || ''))
            if (!/^[\w .()-]+\.(png|jpe?g|webp)$/i.test(filename)) {
                return res.status(400).json({ success: false, error: 'Invalid filename' })
            }
            const targetFramesDir = join(app.getPath('userData'), 'frames')
            if (!existsSync(targetFramesDir)) mkdirSync(targetFramesDir, { recursive: true })
            const matches = dataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/)
            if (!matches) return res.status(400).json({ success: false, error: 'Invalid data URL' })
            const buffer = Buffer.from(matches[2], 'base64')
            const filePath = join(targetFramesDir, filename)
            writeFileSync(filePath, buffer)
            res.json({ success: true, filePath })
        } catch (e: any) {
            res.status(500).json({ success: false, error: e.message })
        }
    })

    // 2. API to get print queue & history
    server.get('/api/print/queue', (req, res) => {
        try {
            res.json(printQueueService.getQueue())
        } catch (e) {
            res.status(500).json({ error: 'Failed' })
        }
    })

    server.get('/api/print/history', (req, res) => {
        try {
            res.json(printQueueService.getHistory())
        } catch (e) {
            res.status(500).json({ error: 'Failed' })
        }
    })

    // --- Pickup counter (/loket) — used by the loket laptop and staff phones/tablets on the LAN ---

    // Booths in Print Client mode report in every 10s with how many prints are still stuck on their side
    const booths = new Map<string, { deviceName: string; boothCode?: string; pending: number; lastSeen: number }>()
    server.post('/api/print/heartbeat', (req, res) => {
        const { deviceName, boothCode, pending } = req.body || {}
        if (!deviceName) return res.status(400).json({ success: false })
        booths.set(deviceName, { deviceName, boothCode, pending: Number(pending) || 0, lastSeen: Date.now() })
        res.json({ success: true })
    })

    // Strips saved on this laptop or received from booths, whether or not they were ever printed
    const savedStrips = new Map<string, SavedStrip>()
    const loadSavedStrips = async (): Promise<SavedStrip[]> => {
        const strips = [...await listLocalStrips(localSessionsDir()), ...await listBoothStrips(boothStripsDir())]
        savedStrips.clear()
        for (const s of strips) savedStrips.set(`session-${s.sessionId}`, s)
        return [...savedStrips.values()]
    }
    const findSavedStrip = async (id: string): Promise<SavedStrip | undefined> => {
        if (id.startsWith('session-') && !savedStrips.has(id)) await loadSavedStrips()
        return savedStrips.get(id)
    }
    const findPrintable = async (id: string): Promise<{ filePath: string } | undefined> => printQueueService.findJob(id) || findSavedStrip(id)

    server.get('/api/print/sessions', async (req, res) => {
        try {
            const deviceName = configService.getConfig().deviceName || 'Local'
            const strips = await loadSavedStrips()
            res.json(strips.filter(s => !printQueueService.hasSession(s.sessionId)).map(s => ({
                id: `session-${s.sessionId}`,
                sessionId: s.sessionId,
                copies: 1,
                status: 'SAVED',
                createdAt: s.createdAt,
                sourceDevice: s.sourceDevice || deviceName
            })))
        } catch (e) {
            console.error('[Loket] Failed to list saved sessions:', e)
            res.status(500).json({ error: 'Failed' })
        }
    })

    server.get('/api/print/status', async (req, res) => {
        const config = configService.getConfig()
        // A new session folder or a strip from a booth changes these, so the Loket knows when to refetch
        const [local, booth] = await Promise.all([localSessionsDir(), boothStripsDir()].map(d => stat(d).then(s => s.mtimeMs, () => 0)))
        res.json({
            serverTime: Date.now(),
            version: `${printQueueService.version}-${local}-${booth}`,
            printServerEnabled: !!config.printServerEnabled,
            printerName: config.printerName || '',
            deviceName: config.deviceName || 'Print Server',
            queueLength: printQueueService.getQueue().length,
            booths: [...booths.values()]
        })
    })

    // Small cached thumbnails so a phone can scroll hundreds of strips
    const thumbCache = new Map<string, Buffer>()
    server.get('/api/print/jobs/:id/thumb', async (req, res) => {
        const job = await findPrintable(req.params.id)
        if (!job || !existsSync(job.filePath)) return res.status(404).end()
        try {
            let buf = thumbCache.get(job.filePath)
            if (!buf) {
                buf = await sharp(job.filePath).rotate().resize({ width: 360, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer()
                if (thumbCache.size > 500) thumbCache.delete(thumbCache.keys().next().value as string)
                thumbCache.set(job.filePath, buf)
            }
            res.type('jpeg').set('Cache-Control', 'max-age=86400').send(buf)
        } catch {
            res.status(500).end()
        }
    })

    server.get('/api/print/jobs/:id/image', async (req, res) => {
        const job = await findPrintable(req.params.id)
        if (!job || !existsSync(job.filePath)) return res.status(404).end()
        res.sendFile(job.filePath)
    })

    // Sheet count from the Loket (1-20); undefined when not sent, null when invalid
    const sheetsFrom = (body: { copies?: unknown } | undefined): number | undefined | null => {
        if (body?.copies === undefined) return undefined
        const n = Number(body.copies)
        return Number.isInteger(n) && n >= 1 && n <= 20 ? n : null
    }

    server.post('/api/print/jobs/:id/reprint', (req, res) => {
        const copies = sheetsFrom(req.body)
        if (copies === null) { res.status(400).json({ success: false, error: 'copies must be 1-20' }); return }
        const job = printQueueService.reprint(req.params.id, copies)
        res.status(job ? 200 : 404).json({ success: !!job, data: job })
    })

    server.post('/api/print/jobs/:id/extra', async (req, res) => {
        const copies = sheetsFrom(req.body)
        if (!copies) { res.status(400).json({ success: false, error: 'copies must be 1-20' }); return }
        let job = printQueueService.printExtra(req.params.id, copies)
        const strip = job ? undefined : await findSavedStrip(req.params.id)
        if (strip && existsSync(strip.filePath)) {
            const config = configService.getConfig()
            job = printQueueService.addJob(strip.sessionId, strip.filePath, config.printerName || 'Print to PDF', copies, strip.sourceDevice || config.deviceName)
        }
        res.status(job ? 200 : 404).json({ success: !!job, data: job })
    })

    server.post('/api/print/jobs/:id/picked-up', (req, res) => {
        const job = printQueueService.setPickedUp(req.params.id, req.body?.pickedUp !== false)
        res.status(job ? 200 : 404).json({ success: !!job, data: job })
    })

    server.post('/api/print/reprint-failed', (req, res) => {
        const jobs = printQueueService.reprintFailed()
        res.json({ success: true, count: jobs.length })
    })

    // 3. API to trigger remote print
    server.post('/api/print/:sessionId', async (req, res) => {
        const { sessionId } = req.params
        const sessionPath = findSessionFolder(sessionId)

        if (!sessionPath) {
            return res.status(404).json({ error: 'Session not found' })
        }

        try {
            const files = readdirSync(sessionPath)
            const photoStrip = files.find(f => f.startsWith('strip_'))

            if (!photoStrip) {
                return res.status(404).json({ error: 'No photo strip found for this session to print.' })
            }

            const stripPath = join(sessionPath, photoStrip)
            
            // Send into queue service
            printQueueService.addJob(sessionId, stripPath, configService.getConfig().printerName || 'Print to PDF', 1)

            // Immediately return success
            res.json({ success: true, message: 'Print job queued in the background!' })

        } catch (error) {
            console.error('Print trigger error:', error)
            res.status(500).json({ error: 'Internal system error during print trigger' })
        }
    })

    // --- Remote Printing (Double Device) Endpoints ---

    // POST /api/remote-print — Receive print job from a remote device
    server.post('/api/remote-print', async (req, res) => {
        const config = configService.getConfig()

        // Only accept remote print jobs if this device is configured as a Print Server
        if (!config.printServerEnabled) {
            return res.status(403).json({
                success: false,
                error: 'This device is not configured as a Print Server. Enable "Print Server Mode" in Admin Dashboard.'
            })
        }

        try {
            const { imageData, copies, sessionId, deviceName, label } = req.body

            if (!imageData) {
                return res.status(400).json({ success: false, error: 'Missing imageData field' })
            }

            // Clients resend until they get a reply, so the same session may arrive twice
            const existing = sessionId ? printQueueService.findActiveBySession(sessionId, boothStripsDir()) : undefined
            if (existing) {
                return res.json({ success: true, jobId: existing.id, duplicate: true })
            }

            // Keep the file (not tmp) so the pickup counter can show a thumbnail
            const base64Data = (imageData as string).replace(/^data:image\/\w+;base64,/, '')
            const buffer = Buffer.from(base64Data, 'base64')
            const jobsDir = join(app.getPath('userData'), 'print_jobs')
            mkdirSync(jobsDir, { recursive: true })
            const tempFilePath = join(jobsDir, `remote_print_${Date.now()}_${randomUUID()}.jpg`) // two booths can send in the same millisecond
            writeFileSync(tempFilePath, buffer)

            console.log(`[RemotePrint] Received job from "${deviceName || 'Unknown'}" | Session: ${sessionId} | Copies: ${copies} | File size: ${buffer.length} bytes`)

            // Queue the print job using the local printer
            const job = printQueueService.addJob(
                sessionId || 'remote_session',
                tempFilePath,
                config.printerName || 'Print to PDF',
                copies || 1,
                deviceName || 'Remote Device',
                label
            )

            res.json({
                success: true,
                jobId: job.id,
                message: `Print job queued successfully from ${deviceName || 'Remote Device'}`
            })
        } catch (error: any) {
            console.error('[RemotePrint] Error processing remote print job:', error)
            res.status(500).json({ success: false, error: error.message || 'Internal server error' })
        }
    })

    // Booths ask which of their finished sessions are not here yet, then send those strips (RemotePrintService.syncSessions)
    server.post('/api/remote-print/missing', async (req, res) => {
        if (!configService.getConfig().printServerEnabled) return res.status(403).json({ success: false })
        const ids: unknown = req.body?.ids
        if (!Array.isArray(ids) || ids.length > 500) return res.status(400).json({ success: false })
        const have = new Set((await listBoothStrips(boothStripsDir())).map(s => s.sessionId))
        res.json({ success: true, missing: ids.filter(id => typeof id === 'string' && !have.has(id) && !printQueueService.hasSession(id)) })
    })

    server.post('/api/remote-print/session', async (req, res) => {
        if (!configService.getConfig().printServerEnabled) return res.status(403).json({ success: false })
        try {
            const ok = await saveBoothStrip(boothStripsDir(), req.body || {})
            res.status(ok ? 200 : 400).json(ok ? { success: true } : { success: false, error: 'INVALID' })
        } catch (e) {
            console.error('[RemotePrint] Failed to store session strip:', e)
            res.status(500).json({ success: false, error: 'Failed to store' })
        }
    })

    // GET /api/remote-print/status — Health check for remote print clients
    server.get('/api/remote-print/status', async (req, res) => {
        const config = configService.getConfig()

        if (!config.printServerEnabled) {
            return res.json({
                online: false,
                error: 'Print Server Mode is not enabled on this device'
            })
        }

        try {
            const queue = printQueueService.getQueue()

            res.json({
                online: true,
                printerName: config.printerName || 'Not configured',
                printerConnected: !!config.printerName && config.printerName.toLowerCase() !== 'print to pdf',
                queueLength: queue.length,
                deviceName: config.deviceName || 'Print Server'
            })
        } catch (error: any) {
            res.json({
                online: true,
                printerName: config.printerName || 'Unknown',
                printerConnected: false,
                queueLength: 0,
                error: error.message
            })
        }
    })

    // 3. Admin Monitor UI Web Interface
    server.get('/monitor', (req, res) => {
        const adminHtml = `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Sebooth Admin Monitor</title>
    <style>
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; 
            margin: 0; 
            padding: 20px; 
            background-color: #111827; 
            color: #f9fafb;
        }
        .container { max-width: 1200px; margin: 0 auto; }
        .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #374151; }
        h1 { font-size: 24px; font-weight: 700; margin: 0; }
        .refresh-btn { background: #3b82f6; color: white; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer; font-weight: 600; }
        .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 20px; }
        .card { background: #1f2937; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.5); display: flex; flex-direction: column; }
        .card-img { width: 100%; height: 280px; object-fit: contain; background: #000; display: block; }
        .card-body { padding: 16px; flex-grow: 1; display: flex; flex-direction: column; }
        .session-id { font-size: 12px; color: #9ca3af; margin-bottom: 4px; font-family: monospace; word-break: break-all; }
        .session-time { font-size: 14px; font-weight: 600; margin-bottom: 16px; color: #e5e7eb; }
        .print-btn { background: #10b981; color: white; border: none; padding: 10px; border-radius: 6px; width: 100%; font-weight: bold; cursor: pointer; margin-top: auto; }
        .print-btn:hover { background: #059669; }
        .print-btn:disabled { background: #4b5563; cursor: not-allowed; }
        .no-data { text-align: center; padding: 40px; color: #9ca3af; grid-column: 1 / -1; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h1>⚙️ Live Admin Monitor</h1>
            <button class="refresh-btn" onclick="fetchSessions()">Refresh</button>
        </div>
        <div id="sessionsGrid" class="grid">
            <div class="no-data">Loading sessions...</div>
        </div>
    </div>

    <script>
        async function fetchSessions() {
            const grid = document.getElementById('sessionsGrid');
            try {
                grid.innerHTML = '<div class="no-data">Loading...</div>';
                const res = await fetch('/api/sessions');
                const sessions = await res.json();
                
                if (sessions.length === 0) {
                    grid.innerHTML = '<div class="no-data">No sessions found yet. Take some photos!</div>';
                    return;
                }

                grid.innerHTML = sessions.map(session => {
                    const date = new Date(session.date).toLocaleString('id-ID');
                    let imgHtml = '<div style="height:280px;display:flex;align-items:center;justify-content:center;background:#000;color:#6b7280;font-size:12px;">No Strip</div>';
                    
                    if (session.files.photoStrip) {
                        imgHtml = '<img src="/' + encodeURIComponent(session.folderName) + '/' + session.files.photoStrip + '" class="card-img" alt="Strip">';
                    }

                    return '<div class="card">' +
                            imgHtml +
                            '<div class="card-body">' +
                                '<div class="session-id">ID: ' + session.id.substring(0,8) + '...</div>' +
                                '<div class="session-time">⏰ ' + date + '</div>' +
                                '<button class="print-btn" data-id="' + encodeURIComponent(session.id) + '" onclick="printSession(this.dataset.id, this)" ' + (!session.files.photoStrip ? 'disabled' : '') + '>' +
                                    '🖨️ Print Remote' +
                                '</button>' +
                            '</div>' +
                        '</div>';
                }).join('');
            } catch (err) {
                grid.innerHTML = '<div class="no-data" style="color:#ef4444;">Failed to load sessions. Ensure server is running.</div>';
            }
        }

        async function printSession(sessionId, btnNode) {
            const originalText = btnNode.innerHTML;
            btnNode.innerHTML = 'Printing...';
            btnNode.disabled = true;

            try {
                const res = await fetch('/api/print/' + sessionId, { method: 'POST' });
                const json = await res.json();
                
                if(json.success) {
                    btnNode.style.background = '#3b82f6';
                    btnNode.innerHTML = '✅ Sent to Printer';
                    setTimeout(() => {
                        btnNode.style.background = '#10b981';
                        btnNode.innerHTML = originalText;
                        btnNode.disabled = false;
                    }, 2000);
                } else {
                    alert('Print Error: ' + json.error);
                    btnNode.innerHTML = originalText;
                    btnNode.disabled = false;
                }
            } catch (e) {
                alert('Failed to connect to printer API.');
                btnNode.innerHTML = originalText;
                btnNode.disabled = false;
            }
        }

        // Auto-refresh every 10 seconds
        fetchSessions();
        setInterval(fetchSessions, 10000);
    </script>
</body>
</html>
        `;
        res.send(adminHtml)
    })

    serverInstance = server.listen(port, (err?: Error) => {
        if (err) { // Express 5 also calls this when the port is taken
            console.error(`Local server could not start on port ${port}:`, err.message)
            serverInstance = null
            return
        }
        console.log(`Local Sharing Server & Admin API running on port ${port}`)
    })
}

export function getLocalIpAddress(): string | null {
    const nets = networkInterfaces()
    const addresses: { name: string, ip: string }[] = []
    
    for (const name of Object.keys(nets)) {
        for (const net of nets[name]!) {
            // Skip over non-IPv4 and internal (i.e. 127.0.0.1) addresses
            if (net.family === 'IPv4' && !net.internal) {
                addresses.push({ name, ip: net.address })
            }
        }
    }

    if (addresses.length === 0) return null

    // Sort to prioritize Wi-Fi or Hotspot interfaces
    addresses.sort((a, b) => {
        const nameA = a.name.toLowerCase()
        const nameB = b.name.toLowerCase()
        
        // Penalize virtual adapters
        const isVirtualA = nameA.includes('vmware') || nameA.includes('virtual') || nameA.includes('veth') || nameA.includes('tailscale') || nameA.includes('zerotier') || nameA.includes('loopback')
        const isVirtualB = nameB.includes('vmware') || nameB.includes('virtual') || nameB.includes('veth') || nameB.includes('tailscale') || nameB.includes('zerotier') || nameB.includes('loopback')
        
        if (isVirtualA && !isVirtualB) return 1
        if (!isVirtualA && isVirtualB) return -1
        
        // Prioritize Wi-Fi and Hotspot
        const isWifiA = nameA.includes('wi-fi') || nameA.includes('wlan') || nameA.includes('wireless') || nameA.includes('hotspot') || nameA.includes('local area connection')
        const isWifiB = nameB.includes('wi-fi') || nameB.includes('wlan') || nameB.includes('wireless') || nameB.includes('hotspot') || nameB.includes('local area connection')
        
        if (isWifiA && !isWifiB) return -1
        if (!isWifiA && isWifiB) return 1
        
        return 0
    })

    return addresses[0].ip
}
