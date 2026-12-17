import { exec, spawn, ChildProcess } from 'child_process'
import { promisify } from 'util'
import { existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, statSync, rmSync, copyFileSync } from 'fs'
// @ts-ignore - Ignore missing types for fluent-ffmpeg to prevent build failures
import ffmpeg from 'fluent-ffmpeg'
import { getFFmpegPath } from '../lib/paths'

ffmpeg.setFfmpegPath(getFFmpegPath())
import { dirname, join } from 'path'
import { mkdir, readdir } from 'fs/promises'
import { app } from 'electron'
import { CameraHandler } from './CameraHandler'
import { CameraDevice, CaptureResult } from '@shared/types'
import { CANON_AV, CANON_ISO, CANON_SHUTTER, DEFAULT_EXPOSURE_PRESETS } from '@shared/canonExposure'
import { configService } from '../services/ConfigService'

const execAsync = promisify(exec)

/**
 * Canon EDSDK Camera Handler
 * 
 * Uses Canon's proprietary EDSDK (via Canon.Eos.Framework.dll) for direct
 * camera communication. This is the same engine used by dslrBooth and provides
 * the most reliable trigger mechanism for Canon cameras.
 * 
 * Architecture:
 *   Node.js → PowerShell → .NET Assembly (Canon.Eos.Framework.dll) → EDSDK.dll → Camera
 * 
 * Supported cameras: All Canon EOS DSLR/Mirrorless including:
 *   - Canon EOS 1300D (Rebel T6) ← PRIMARY TARGET
 *   - Canon EOS 60D, 70D, 80D, 90D
 *   - Canon EOS 5D series, 6D series
 *   - Canon EOS R series (mirrorless)
 * 
 * Requirements:
 *   - EDSDK.dll, EdsImage.dll, Canon.Eos.Framework.dll in lib/canon/
 *   - Camera connected via USB in PTP mode
 *   - No other camera software holding USB lock (EOSUtility, EOS Webcam Utility)
 */
export class CanonEDSDKCamera extends CameraHandler {
    private canonLibPath: string
    private liveViewActive: boolean = false
    private liveViewTempPath: string
    private detectedCameraName: string = ''
    private helperProcess: ChildProcess | null = null
    private connectPromise: Promise<boolean> | null = null
    private scanPromise: Promise<CameraDevice[]> | null = null
    private isShutdown = false
    private recovering = false
    private keepAliveTimer: NodeJS.Timeout | null = null

    constructor() {
        super()
        // Determine the path to Canon DLLs
        // In development: src/main/lib/canon/
        // In production: resources/lib/canon/ (bundled)
        const isDev = !app.isPackaged
        if (isDev) {
            this.canonLibPath = join(__dirname, '..', 'lib', 'canon')
        } else {
            this.canonLibPath = join(process.resourcesPath, 'lib', 'canon')
        }

        // Fallback: check if files exist at the dev source path
        if (!existsSync(join(this.canonLibPath, 'Canon.Eos.Framework.dll'))) {
            // Try absolute path during development
            const devPath = join(app.getAppPath(), 'src', 'main', 'lib', 'canon')
            if (existsSync(join(devPath, 'Canon.Eos.Framework.dll'))) {
                this.canonLibPath = devPath
            }
        }

        // Live View temp file path
        this.liveViewTempPath = join(app.getPath('userData'), 'temp', 'edsdk_liveview.jpg')
        const lvDir = dirname(this.liveViewTempPath)
        if (!existsSync(lvDir)) {
            mkdirSync(lvDir, { recursive: true })
        }

        console.log(`[CanonEDSDK] Lib path: ${this.canonLibPath}`)
    }

    /**
     * Run a PowerShell script by writing it to a temporary .ps1 file.
     * This avoids Windows command-line length limits that can occur with very large
     * inline scripts used by the Canon capture flow.
     */
    private async runPowerShell(script: string, timeout = 30000): Promise<string> {
        const scriptDir = join(app.getPath('userData'), 'temp', 'canon_scripts')
        if (!existsSync(scriptDir)) {
            mkdirSync(scriptDir, { recursive: true })
        }

        const scriptPath = join(scriptDir, `canon_${Date.now()}_${Math.random().toString(16).slice(2)}.ps1`)
        writeFileSync(scriptPath, script, 'utf8')

        try {
            const { stdout, stderr } = await execAsync(
                `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`,
                { timeout, maxBuffer: 50 * 1024 * 1024 } // 50MB buffer for image data
            )
            if (stderr) {
                console.warn('[CanonEDSDK] PowerShell stderr:', stderr.trim())
            }
            return stdout.trim()
        } catch (error: any) {
            console.error('[CanonEDSDK] PowerShell Execution Error:', error.message)
            if (error.stdout) console.error('[CanonEDSDK] stdout:', error.stdout)
            if (error.stderr) console.error('[CanonEDSDK] stderr:', error.stderr)
            throw error
        } finally {
            try {
                unlinkSync(scriptPath)
            } catch {
                // Ignore cleanup errors
            }
        }
    }

    /**
     * Kill conflicting camera applications that hold USB lock.
     * We intentionally include EOS Webcam Utility as well because it can keep the camera
     * session busy and cause the Canon SDK to fail with "Comm Port Is In Use".
     */
    private async killConflictingApps(): Promise<void> {
        const appsToKill = [
            'EOSUtility.exe',
            'EOS Utility.exe',
            'EOSWebcamUtility.exe',
            'CanonCameraWindow.exe',
            'CameraWindow.exe',
            'RemoteShooting.exe',
            'WiaDriverTool.exe',
            'digiCamControl.exe',
            'CameraControl.exe',
            'CameraControlCmd.exe',
            'CanonHelper.exe'
        ]

        // One taskkill for all names (was 11 sequential spawns on every connect). It exits non-zero
        // when some names aren't running, so read stdout from the error too.
        let killed = ''
        try {
            killed = (await execAsync(`taskkill /f ${appsToKill.map(a => `/im "${a}"`).join(' ')}`, { timeout: 5000 })).stdout
        } catch (e: any) {
            killed = e?.stdout || ''
        }
        if (/SUCCESS/i.test(killed)) {
            console.log(`[CanonEDSDK] Killed conflicting apps: ${killed.trim()}`)
            await new Promise(resolve => setTimeout(resolve, 500))
        }

        try {
            await execAsync('powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -match \"(EOS|Canon|CameraControl|digiCam|Wia)\" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"', { timeout: 10000 })
            console.log('[CanonEDSDK] Cleared extra Canon-related Windows processes')
        } catch {
            // Ignore cleanup errors
        }
    }

    private isPortInUseError(message: string): boolean {
        const normalized = message.toLowerCase()
        return normalized.includes('comm port is in use')
            || normalized.includes('failed to open session')
            || normalized.includes('device is in use')
            || normalized.includes('already open')
    }

    private async waitForCameraRelease(retries = 3, resetUsb = false): Promise<void> {
        for (let attempt = 1; attempt <= retries; attempt++) {
            await this.killConflictingApps()
            if (resetUsb) {
                await this.resetCanonUsbDevice()
            }
            if (attempt < retries) {
                await new Promise(resolve => setTimeout(resolve, 1500 * attempt))
            }
        }
    }

    private async resetCanonUsbDevice(): Promise<void> {
        try {
            // Attempt to reset Canon-related USB devices via Windows Device Manager
            await execAsync(`powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-PnpDevice -Class Camera | Where-Object { $_.FriendlyName -match 'Canon|EOS|USB' } | ForEach-Object { try { Disable-PnpDevice -InstanceId $_.InstanceId -Confirm:$false -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500; Enable-PnpDevice -InstanceId $_.InstanceId -Confirm:$false -ErrorAction SilentlyContinue } catch {} }"`, { timeout: 20000 })
            console.log('[CanonEDSDK] Reset Canon USB device via PnP')
            
            // Additional: Force re-enumerate USB devices
            try {
                await execAsync(`powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-PnpDevice -FriendlyName '*Canon*' | ForEach-Object { Restart-PnpDevice -InstanceId $_.InstanceId -Confirm:$false -ErrorAction SilentlyContinue }"`, { timeout: 10000 })
                console.log('[CanonEDSDK] USB device re-enumeration attempted')
            } catch {
                // Ignore if restart not available
            }
        } catch (error: any) {
            console.warn('[CanonEDSDK] USB reset attempt failed (may not have admin rights):', error.message)
        }
    }

    /**
     * Get the common PowerShell preamble that loads EDSDK assemblies
     */
    private getEdsdkPreamble(): string {
        const frameworkDll = join(this.canonLibPath, 'Canon.Eos.Framework.dll').replace(/\\/g, '\\\\')
        const edsdkDll = join(this.canonLibPath, 'EDSDK.dll').replace(/\\/g, '\\\\')
        const edsImageDll = join(this.canonLibPath, 'EdsImage.dll').replace(/\\/g, '\\\\')

        return `
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms

# Ensure EDSDK.dll and EdsImage.dll are in the same directory
# Canon.Eos.Framework.dll will P/Invoke EDSDK.dll from its own directory
$canonDir = '${this.canonLibPath.replace(/\\/g, '\\\\')}'

# Set DLL search path to include Canon lib directory
[System.Environment]::SetEnvironmentVariable('PATH', "$canonDir;$env:PATH")

# Load the .NET wrapper assembly
try {
    [System.Reflection.Assembly]::LoadFrom('${frameworkDll}') | Out-Null
    [Console]::WriteLine("===EDSDK_LOADED===")
} catch {
    [Console]::WriteLine("===EDSDK_LOAD_ERROR===$($_.Exception.Message)")
    exit
}
`
    }

    /**
     * List available Canon cameras via EDSDK
     * If the helper process is already connected, return cached camera info
     * to avoid opening a second EDSDK session that would lock the COM port.
     */
    async listCameras(): Promise<CameraDevice[]> {
        // The scan opens its own EDSDK session: overlapping the helper's connect makes one of them
        // fail with "Comm Port Is In Use". Wait out a connect, share a running scan.
        if (this.connectPromise) await this.connectPromise.catch(() => {})

        // If the helper is already running and connected, return cached info
        // to avoid COM port conflicts from multiple EDSDK sessions
        if (this.connected && this.helperProcess && this.currentCamera) {
            console.log('[CanonEDSDK] Returning cached camera info (helper already connected)')
            return [this.currentCamera]
        }

        if (!this.scanPromise) {
            this.scanPromise = this.scanCameras().finally(() => { this.scanPromise = null })
        }
        return this.scanPromise
    }

    private async scanCameras(): Promise<CameraDevice[]> {
        console.log('[CanonEDSDK] Scanning for Canon cameras...')

        // Verify DLLs exist
        const frameworkDll = join(this.canonLibPath, 'Canon.Eos.Framework.dll')
        if (!existsSync(frameworkDll)) {
            console.error(`[CanonEDSDK] Canon.Eos.Framework.dll not found at: ${frameworkDll}`)
            return [{
                id: 'canon_edsdk_0',
                name: 'Canon DSLR (EDSDK DLL tidak ditemukan)',
                port: 'USB',
                connected: false
            }]
        }

        try {
            const result = await this.runPowerShell(`
${this.getEdsdkPreamble()}

try {
    $framework = New-Object Canon.Eos.Framework.EosFramework
    $cameras = $framework.GetCameraCollection()
    $count = $cameras.Count

    if ($count -eq 0) {
        [Console]::WriteLine("===CANON_NO_CAMERA===")
    } else {
        for ($i = 0; $i -lt $count; $i++) {
            $cam = $null
            $retryCount = 0
            while ($retryCount -lt 3) {
                try {
                    [System.GC]::Collect()
                    [System.GC]::WaitForPendingFinalizers()
                    $cam = $cameras.Item($i)
                    break
                } catch {
                    $retryCount++
                    if ($retryCount -eq 3) { throw }
                    Start-Sleep -Milliseconds 500
                }
            }
            $name = $cam.DeviceDescription
            $port = $cam.PortName
            [Console]::WriteLine("===CANON_CAMERA===$i|$name|$port")
        }
    }
    
    # Cleanup
    $framework.Dispose()
} catch {
    [Console]::WriteLine("===CANON_ERROR===$($_.Exception.Message)")
}
`, 15000)

            console.log('[CanonEDSDK] Scan result:', result)

            if (result.includes('===EDSDK_LOAD_ERROR===')) {
                const errMatch = result.match(/===EDSDK_LOAD_ERROR===(.*)/m)
                return [{
                    id: 'canon_edsdk_0',
                    name: `Canon DSLR (EDSDK error: ${errMatch?.[1] || 'unknown'})`,
                    port: 'USB',
                    connected: false
                }]
            }

            if (result.includes('===CANON_NO_CAMERA===')) {
                return [{
                    id: 'canon_edsdk_0',
                    name: 'Canon DSLR (Tidak ada kamera terdeteksi — pastikan USB terhubung & kamera ON)',
                    port: 'USB',
                    connected: false
                }]
            }

            const cameraLines = result.match(/===CANON_CAMERA===(.+)/gm)
            if (cameraLines && cameraLines.length > 0) {
                return cameraLines.map(line => {
                    const data = line.replace('===CANON_CAMERA===', '')
                    const [index, name, port] = data.split('|')
                    return {
                        id: `canon_edsdk_${index}`,
                        name: `${name || 'Canon Camera'} (Canon EDSDK)`,
                        port: port || 'USB',
                        connected: false
                    }
                })
            }

            if (result.includes('===CANON_ERROR===')) {
                const errMatch = result.match(/===CANON_ERROR===(.*)/m)
                return [{
                    id: 'canon_edsdk_0',
                    name: `Canon DSLR (Error: ${errMatch?.[1] || 'unknown'})`,
                    port: 'USB',
                    connected: false
                }]
            }
        } catch (error: any) {
            console.error('[CanonEDSDK] listCameras error:', error.message)
        }

        return [{
            id: 'canon_edsdk_0',
            name: 'Canon DSLR (Canon EDSDK — scanning...)',
            port: 'USB',
            connected: false
        }]
    }

    async connect(cameraId: string): Promise<boolean> {
        // Concurrent callers (startup auto-connect, startLiveView, Landing) share one spawn:
        // two CanonHelper.exe processes = "Comm Port Is In Use".
        if (this.connectPromise) return this.connectPromise
        this.connectPromise = this.connectInternal(cameraId).finally(() => { this.connectPromise = null })
        return this.connectPromise
    }

    private async connectInternal(cameraId: string): Promise<boolean> {
        console.log(`[CanonEDSDK] Connecting to camera: ${cameraId}`)

        if (this.scanPromise) await this.scanPromise.catch(() => {})

        if (this.connected && this.helperProcess) {
            console.log('[CanonEDSDK] Camera already connected and helper is running, reusing session')
            return true
        }

        this.connected = false
        this.currentCamera = null
        this.detectedCameraName = ''
        
        // Clean up any existing helper process
        await this.disconnect()

        await this.killConflictingApps()
        await new Promise(resolve => setTimeout(resolve, 500))

        if (this.isShutdown) {
            console.log('[CanonEDSDK] Handler was shut down while connecting. Not spawning helper.')
            return false
        }

        const exePath = join(this.canonLibPath, 'CanonHelper.exe')
        console.log(`[CanonEDSDK] Spawning helper process: ${exePath}`)

        const helperArgs = ['--live-view', this.liveViewTempPath]
        console.log(`[CanonEDSDK] Helper args: ${JSON.stringify(helperArgs)}`)

        return new Promise<boolean>((resolve, reject) => {
            try {
                const helper = spawn(exePath, helperArgs, {
                    cwd: this.canonLibPath,
                    stdio: ['pipe', 'pipe', 'pipe'] // pipe stderr, stdout, stdin
                })

                this.helperProcess = helper
                let isResolved = false
                let buffer = ''

                helper.stderr?.on('data', (data) => {
                    console.error(`[CanonHelper stderr] ${data.toString().trim()}`)
                })

                // EDSDK can block forever (camera asleep / device held by another app) without
                // printing anything; never let connect() hang the capture page.
                setTimeout(() => {
                    if (isResolved) return
                    isResolved = true
                    console.warn('[CanonEDSDK] Helper did not report CONNECTED within 15s. Killing it.')
                    try { helper.kill() } catch (e) {}
                    reject(new Error('Kamera Canon tidak merespons (timeout 15 dtk)'))
                }, 15000)

                helper.stdout.on('data', (data) => {
                    buffer += data.toString()
                    let index = buffer.indexOf('\n')
                    while (index > -1) {
                        const line = buffer.substring(0, index).trim()
                        buffer = buffer.substring(index + 1)
                        index = buffer.indexOf('\n')

                        console.log(`[CanonHelper] stdout: ${line}`)

                        if (line.startsWith('STATUS:CONNECTED:')) {
                            const name = line.substring(17).trim()
                            this.detectedCameraName = name
                            this.connected = true
                            this.currentCamera = {
                                id: cameraId,
                                name: `${this.detectedCameraName} (Canon EDSDK)`,
                                port: 'USB',
                                connected: true
                            }
                            isResolved = true
                            this.startKeepAlive()
                            this.applyExposurePreset().catch(e => console.warn('[CanonEDSDK] Exposure preset failed:', e.message))
                            resolve(true)
                        } else if (line.startsWith('ERROR:')) {
                            const err = line.substring(6).trim()
                            if (!isResolved) {
                                isResolved = true
                                reject(new Error(err))
                            }
                        }

                        // Camera power-cycled / auto-off / USB blip: the EDSDK session is dead for good
                        // (0x61 = EDS_ERR_INVALID_HANDLE). Respawn the helper instead of failing forever.
                        if (isResolved && this.helperProcess === helper &&
                            (line.includes('Invalid Handle') || line.includes('KEEPALIVE err=0x61'))) {
                            this.recoverStaleHelper(cameraId)
                        }
                    }
                })

                helper.on('error', (err) => {
                    console.error('[CanonEDSDK] Helper process failed to start:', err)
                    if (!isResolved) {
                        isResolved = true
                        reject(err)
                    }
                })

                helper.on('close', (code) => {
                    console.log(`[CanonEDSDK] Helper process exited with code ${code}`)
                    // An old helper exiting must not wipe the state of a newer one.
                    if (this.helperProcess === helper) {
                        this.stopKeepAlive()
                        this.connected = false
                        this.currentCamera = null
                        this.helperProcess = null
                    }
                    if (!isResolved) {
                        isResolved = true
                        reject(new Error(`Helper process exited unexpectedly with code ${code}`))
                    }
                })
            } catch (err) {
                reject(err)
            }
        })
    }

    private recoverStaleHelper(cameraId: string): void {
        if (this.recovering || this.isShutdown) return
        this.recovering = true
        const restartLiveView = this.liveViewActive
        console.warn('[CanonEDSDK] Camera session lost (Invalid Handle). Reconnecting helper...')
        setTimeout(async () => {
            try {
                await this.disconnect()
                await new Promise(resolve => setTimeout(resolve, 1500)) // let the old helper release the COM port
                const ok = await this.connect(cameraId)
                if (ok && restartLiveView) await this.startLiveView()
                console.log(`[CanonEDSDK] Reconnect ${ok ? 'succeeded' : 'failed'}`)
            } catch (e: any) {
                console.error('[CanonEDSDK] Reconnect failed:', e.message)
            } finally {
                this.recovering = false
            }
        }, 0)
    }

    /**
     * Ping the body every 45 s (EdsSendCommand ExtendShutDownTimer) so auto power-off never kicks in
     * while the booth waits for the next customer. Skipped while USB frames are being recorded.
     */
    private startKeepAlive(): void {
        this.stopKeepAlive()
        this.keepAliveTimer = setInterval(() => {
            if (!this.helperProcess || !this.connected || this.recordingTimer) return
            try {
                this.helperProcess.stdin?.write('KEEPALIVE\n')
            } catch (e) {
                console.warn('[CanonEDSDK] Keep-alive write failed:', e)
            }
        }, 45000)
    }

    private stopKeepAlive(): void {
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer)
            this.keepAliveTimer = null
        }
    }

    async disconnect(): Promise<void> {
        this.stopKeepAlive()
        if (this.helperProcess) {
            console.log('[CanonEDSDK] Disconnecting helper process...')
            try {
                this.helperProcess.stdin?.write('EXIT\n')
            } catch (e) {}
            
            const processToKill = this.helperProcess
            setTimeout(() => {
                try {
                    processToKill.kill()
                } catch (e) {}
            }, 1000)
            
            this.helperProcess = null
        }
        this.connected = false
        this.currentCamera = null
        this.detectedCameraName = ''
        this.liveViewActive = false
        console.log('[CanonEDSDK] Disconnected')
    }

    /**
     * Capture a photo using Canon EDSDK with timeout guarantee
     * 
     * Flow:
     * 1. Initialize EDSDK framework with retry on COM port lock
     * 2. Get camera → SavePicturesToHost (RAM mode)
     * 3. Register PictureTaken event handler
     * 4. TakePictureNoAf() — trigger shutter without autofocus (faster)
     * 5. Wait for PictureTaken event → receive image bytes
     * 6. Save to outputPath
     */
    async capture(outputPath: string, options?: { allowLiveViewFallback?: boolean }): Promise<CaptureResult> {
        // Wrap entire capture in timeout promise race to guarantee response
        return Promise.race([
            this.captureInternal(outputPath, options),
            new Promise<CaptureResult>((_, reject) =>
                setTimeout(() => reject(new Error('Capture timeout: PowerShell script did not complete within 65 seconds')), 65000)
            )
        ]).catch((error: Error) => ({
            success: false,
            error: error.message || 'Unknown capture error',
            timestamp: Date.now()
        }))
    }

    private async captureInternal(outputPath: string, options?: { allowLiveViewFallback?: boolean }): Promise<CaptureResult> {
        if (!this.helperProcess) {
            // Helper died or is being respawned after a lost session: wait for / start a connect.
            try { await this.connect('canon_edsdk_0') } catch (e: any) {
                console.warn('[CanonEDSDK] Auto-connect before capture failed:', e.message)
            }
        }
        const helper = this.helperProcess
        if (!helper) {
            return {
                success: false,
                error: 'Canon EDSDK: Helper process is not connected',
                timestamp: Date.now()
            }
        }

        try {
            console.log(`[CanonEDSDK] Capturing to: ${outputPath}`)

            const dir = dirname(outputPath)
            if (!existsSync(dir)) {
                mkdirSync(dir, { recursive: true })
            }

            return new Promise<CaptureResult>((resolve, reject) => {
                let resolved = false
                const stdoutListener = (data: Buffer) => {
                    const lines = data.toString().split('\n')
                    for (const line of lines) {
                        const trimmed = line.trim()
                        console.log(`[CanonHelper capture] stdout: ${trimmed}`)
                        if (trimmed.startsWith('SUCCESS:')) {
                            resolved = true
                            cleanup()
                            this.fetchPendingMovie()
                            resolve({
                                success: true,
                                imagePath: outputPath,
                                timestamp: Date.now()
                            })
                            break
                        } else if (trimmed.startsWith('ERROR:')) {
                            resolved = true
                            cleanup()
                            resolve({
                                success: false,
                                error: trimmed.substring(6).trim(),
                                timestamp: Date.now()
                            })
                            break;
                        }
                    }
                }

                const cleanup = () => {
                    helper.stdout?.removeListener('data', stdoutListener)
                }

                helper.stdout?.on('data', stdoutListener)

                // 20 seconds capture timeout
                setTimeout(() => {
                    if (!resolved) {
                        resolved = true
                        cleanup()
                        resolve({
                            success: false,
                            error: 'Capture timeout waiting for C# helper response',
                            timestamp: Date.now()
                        })
                    }
                }, 20000)

                // Send capture command
                console.log(`[CanonEDSDK] Sending CAPTURE command to helper: ${outputPath}`)
                helper.stdin?.write(`CAPTURE ${outputPath}\n`)
            })

        } catch (error: any) {
            console.error('[CanonEDSDK] Capture exception:', error.message)
            return {
                success: false,
                error: `Canon EDSDK Capture Error: ${error.message}`,
                timestamp: Date.now()
            }
        }
    }

    /** Flipbook burst: helper holds the shutter for `durationMs` and writes burst-000.jpg... into outDir. */
    async burst(durationMs: number, outDir: string): Promise<string[]> {
        if (!this.helperProcess) {
            try { await this.connect('canon_edsdk_0') } catch (e: any) {
                console.warn('[CanonEDSDK] Auto-connect before burst failed:', e.message)
            }
        }
        const helper = this.helperProcess
        if (!helper) throw new Error('Canon EDSDK: Helper process is not connected')
        await mkdir(outDir, { recursive: true })

        await new Promise<void>((resolve, reject) => {
            const stdoutListener = (data: Buffer) => {
                for (const line of data.toString().split('\n')) {
                    const trimmed = line.trim()
                    if (trimmed.startsWith('BURST_DONE:')) { cleanup(); resolve() }
                    else if (trimmed.startsWith('ERROR:')) { cleanup(); reject(new Error(trimmed.substring(6).trim())) }
                }
            }
            // hold time + buffer flush (helper waits up to 30 s) + download
            const timer = setTimeout(() => { cleanup(); reject(new Error('Burst timeout waiting for C# helper')) }, durationMs + 90000)
            const cleanup = () => { clearTimeout(timer); helper.stdout?.removeListener('data', stdoutListener) }
            helper.stdout?.on('data', stdoutListener)
            helper.stdin?.write(`BURST ${Math.round(durationMs)} ${outDir}\n`)
        })

        return (await readdir(outDir)).filter(f => /^burst-\d+\.jpg$/i.test(f)).sort().map(f => join(outDir, f))
    }

    // ══════════════════════════════════════════════════════════
    // Camera Settings API
    // ══════════════════════════════════════════════════════════

    /** ISO/shutter/aperture by label ('3200', '1/100', '4') through the running helper. False if the body refuses (e.g. dial not on M). */
    private setExposureProp(property: 'iso' | 'shutterspeed' | 'aperture', label: string): Promise<boolean> {
        const code = (property === 'iso' ? CANON_ISO : property === 'aperture' ? CANON_AV : CANON_SHUTTER)[label]
        const helper = this.helperProcess
        if (code === undefined || !helper || !this.connected) return Promise.resolve(false)
        const name = property === 'iso' ? 'iso' : property === 'aperture' ? 'av' : 'tv'

        return new Promise<boolean>((resolve) => {
            const finish = (ok: boolean) => {
                clearTimeout(timer)
                helper.stdout?.removeListener('data', stdoutListener)
                resolve(ok)
            }
            const stdoutListener = (data: Buffer) => {
                const text = data.toString()
                if (text.includes(`STATUS:PROP_OK:${name}`)) finish(true)
                else if (text.includes(`WARNING:PROP_FAIL:${name}`)) {
                    console.warn(`[CanonEDSDK] ${text.trim()}`)
                    finish(false)
                }
            }
            const timer = setTimeout(() => finish(false), 5000)
            helper.stdout?.on('data', stdoutListener)
            helper.stdin?.write(`SET_PROP ${name} ${code}\n`)
        })
    }

    private async applyExposurePreset(): Promise<void> {
        const { exposurePreset, exposurePresets } = configService.getConfig()
        if (exposurePreset !== 'indoor' && exposurePreset !== 'outdoor') return
        const preset = exposurePresets?.[exposurePreset] ?? DEFAULT_EXPOSURE_PRESETS[exposurePreset]
        const iso = await this.setExposureProp('iso', preset.iso)
        const shutter = await this.setExposureProp('shutterspeed', preset.shutter)
        const av = preset.aperture ? await this.setExposureProp('aperture', preset.aperture) : true
        console.log(`[CanonEDSDK] Exposure ${exposurePreset}: ISO ${preset.iso} ${iso ? 'ok' : 'FAILED'}, ${preset.shutter} ${shutter ? 'ok' : 'FAILED'}, f/${preset.aperture || 'camera'} ${av ? 'ok' : 'FAILED'}`)
    }

    /**
     * Set a camera property (iso, shutterspeed, aperture, etc.)
     * EDSDK uses its own property enums — we map common names
     */
    async setProperty(property: string, value: string): Promise<boolean> {
        // Aspect goes through the running helper: a second EDSDK session would lock the camera.
        if (property === 'aspect') {
            if (!this.helperProcess || !this.connected) return false
            this.helperProcess.stdin?.write(`SET_ASPECT ${parseInt(value, 10)}\n`)
            return true
        }
        if (property === 'iso' || property === 'shutterspeed' || property === 'aperture') return this.setExposureProp(property, value)
        try {
            const result = await this.runPowerShell(`
${this.getEdsdkPreamble()}

try {
    $framework = New-Object Canon.Eos.Framework.EosFramework
    $cameras = $framework.GetCameraCollection()
    if ($cameras.Count -eq 0) {
        [Console]::WriteLine("===SET_ERROR===No camera")
        $framework.Dispose()
        exit
    }
    $cam = $cameras.Item(0)
    
    $property = '${property}'
    $value = '${value}'

    switch ($property) {
        'iso' { $cam.SetProperty(0x00000102, [int]$value) }
        'shutterspeed' { $cam.SetProperty(0x00000106, [int]$value) }
        'aperture' { $cam.SetProperty(0x00000103, [int]$value) }
        default { [Console]::WriteLine("===SET_ERROR===Unknown property: $property") }
    }
    
    [Console]::WriteLine("===SET_OK===")
    $framework.Dispose()
} catch {
    [Console]::WriteLine("===SET_ERROR===$($_.Exception.Message)")
}
`, 10000)

            return result.includes('===SET_OK===')
        } catch (error: any) {
            console.error(`[CanonEDSDK] Failed to set ${property}:`, error.message)
            return false
        }
    }

    /**
     * Get a camera property value
     */
    async getProperty(property: string): Promise<string | null> {
        try {
            const result = await this.runPowerShell(`
${this.getEdsdkPreamble()}

try {
    $framework = New-Object Canon.Eos.Framework.EosFramework
    $cameras = $framework.GetCameraCollection()
    if ($cameras.Count -eq 0) {
        [Console]::WriteLine("===GET_ERROR===No camera")
        $framework.Dispose()
        exit
    }
    $cam = $cameras.Item(0)
    
    $property = '${property}'
    $val = ""

    switch ($property) {
        'camera.name' { $val = $cam.DeviceDescription }
        'battery' { $val = $cam.BatteryLevel.ToString() }
        default { $val = "unsupported" }
    }
    
    [Console]::WriteLine("===GET_VALUE===$val")
    $framework.Dispose()
} catch {
    [Console]::WriteLine("===GET_ERROR===$($_.Exception.Message)")
}
`, 10000)

            const match = result.match(/===GET_VALUE===(.*)/m)
            return match?.[1]?.trim() || null
        } catch (error: any) {
            console.error(`[CanonEDSDK] Failed to get ${property}:`, error.message)
            return null
        }
    }

    /**
     * Get available values for a camera property
     */
    async getAvailableValues(property: string): Promise<{ current: string; available: string[] }> {
        const current = await this.getProperty(property) || ''
        return { current, available: [] }
    }

    // ══════════════════════════════════════════════════════════
    // Live View
    // ══════════════════════════════════════════════════════════

    /**
     * Start EDSDK Live View
     */
    async startLiveView(): Promise<boolean> {
        // Fast path: if live view is already active on the running helper, skip re-initialization.
        // This makes retake navigation instant instead of waiting for START_LV + HDMI stabilization.
        if (this.liveViewActive && this.helperProcess) {
            console.log('[CanonEDSDK] Live view already active on running helper — skipping re-init (retake fast path)')
            return true
        }

        if (!this.helperProcess) {
            console.log('[CanonEDSDK] Helper process not running in startLiveView. Attempting to auto-connect...')
            try {
                const connected = await this.connect('canon_edsdk_0')
                if (!connected) {
                    console.warn('[CanonEDSDK] Auto-connect failed in startLiveView')
                    return false
                }
            } catch (err: any) {
                console.error('[CanonEDSDK] Auto-connect threw exception in startLiveView:', err.message)
                return false
            }
        }
        
        return new Promise<boolean>((resolve) => {
            const helper = this.helperProcess!
            let resolved = false
            const hasCaptureCard = !!configService.getConfig().selectedCameraId
            const expectedStatus = hasCaptureCard ? 'STATUS:LV_STARTED_TFT' : 'STATUS:LV_STARTED'
            
            const stdoutListener = (data: Buffer) => {
                const lines = data.toString().split('\n')
                for (const line of lines) {
                    const trimmed = line.trim()
                    console.log(`[CanonHelper liveview] stdout: ${trimmed}`)
                    if (trimmed === expectedStatus) {
                        resolved = true
                        cleanup()
                        resolve(true)
                        break
                    } else if (trimmed.startsWith('ERROR:')) {
                        resolved = true
                        cleanup()
                        resolve(false)
                        break
                    }
                }
            }

            const cleanup = () => {
                helper.stdout?.removeListener('data', stdoutListener)
            }

            helper.stdout?.on('data', stdoutListener)

            // 5 seconds timeout
            setTimeout(() => {
                if (!resolved) {
                    resolved = true
                    cleanup()
                    console.warn(`[CanonEDSDK] Timeout waiting for live view start (${expectedStatus})`)
                    resolve(false)
                }
            }, 5000)

            if (hasCaptureCard) {
                console.log('[CanonEDSDK] Starting live view in TFT (Camera/HDMI) mode (capture card active)...')
                helper.stdin?.write('START_LV_TFT\n')
            } else {
                console.log('[CanonEDSDK] Starting live view in Host (USB) mode...')
                helper.stdin?.write('START_LV\n')
            }
            this.liveViewActive = true
        })
    }

    async stopLiveView(): Promise<boolean> {
        if (!this.helperProcess) return false
        
        return new Promise<boolean>((resolve) => {
            const helper = this.helperProcess!
            let resolved = false
            
            const stdoutListener = (data: Buffer) => {
                const lines = data.toString().split('\n')
                for (const line of lines) {
                    const trimmed = line.trim()
                    console.log(`[CanonHelper liveview] stdout: ${trimmed}`)
                    if (trimmed === 'STATUS:LV_STOPPED') {
                        resolved = true
                        cleanup()
                        resolve(true)
                        break
                    } else if (trimmed.startsWith('ERROR:')) {
                        resolved = true
                        cleanup()
                        resolve(false)
                        break
                    }
                }
            }

            const cleanup = () => {
                helper.stdout?.removeListener('data', stdoutListener)
            }

            helper.stdout?.on('data', stdoutListener)

            // 5 seconds timeout
            setTimeout(() => {
                if (!resolved) {
                    resolved = true
                    cleanup()
                    console.warn('[CanonEDSDK] Timeout waiting for live view stop')
                    resolve(false)
                }
            }, 5000)

            console.log('[CanonEDSDK] Stopping live view...')
            helper.stdin?.write('STOP_LV\n')
            this.liveViewActive = false
        })
    }

    async startPolling(): Promise<boolean> {
        if (!this.helperProcess) return false

        return new Promise<boolean>((resolve) => {
            const helper = this.helperProcess!
            let resolved = false

            const stdoutListener = (data: Buffer) => {
                const lines = data.toString().split('\n')
                for (const line of lines) {
                    const trimmed = line.trim()
                    console.log(`[CanonHelper polling] stdout: ${trimmed}`)
                    if (trimmed === 'STATUS:POLLING_STARTED') {
                        resolved = true
                        cleanup()
                        resolve(true)
                        break
                    } else if (trimmed.startsWith('ERROR:')) {
                        resolved = true
                        cleanup()
                        resolve(false)
                        break
                    }
                }
            }

            const cleanup = () => {
                helper.stdout?.removeListener('data', stdoutListener)
            }

            helper.stdout?.on('data', stdoutListener)

            setTimeout(() => {
                if (!resolved) {
                    resolved = true
                    cleanup()
                    console.warn('[CanonEDSDK] Timeout waiting for polling start')
                    resolve(false)
                }
            }, 3000)

            console.log('[CanonEDSDK] Starting USB live view polling in helper...')
            helper.stdin?.write('START_POLLING\n')
        })
    }

    async stopPolling(): Promise<boolean> {
        if (!this.helperProcess) return false

        return new Promise<boolean>((resolve) => {
            const helper = this.helperProcess!
            let resolved = false

            const stdoutListener = (data: Buffer) => {
                const lines = data.toString().split('\n')
                for (const line of lines) {
                    const trimmed = line.trim()
                    console.log(`[CanonHelper polling] stdout: ${trimmed}`)
                    if (trimmed === 'STATUS:POLLING_STOPPED') {
                        resolved = true
                        cleanup()
                        resolve(true)
                        break
                    } else if (trimmed.startsWith('ERROR:')) {
                        resolved = true
                        cleanup()
                        resolve(false)
                        break
                    }
                }
            }

            const cleanup = () => {
                helper.stdout?.removeListener('data', stdoutListener)
            }

            helper.stdout?.on('data', stdoutListener)

            setTimeout(() => {
                if (!resolved) {
                    resolved = true
                    cleanup()
                    console.warn('[CanonEDSDK] Timeout waiting for polling stop')
                    resolve(false)
                }
            }, 3000)

            console.log('[CanonEDSDK] Stopping USB live view polling in helper...')
            helper.stdin?.write('STOP_POLLING\n')
        })
    }

    async getLiveViewFrame(): Promise<string | null> {
        if (existsSync(this.liveViewTempPath)) {
            try {
                const size = require('fs').statSync(this.liveViewTempPath).size
                if (size > 100) {
                    return this.liveViewTempPath
                }
            } catch {}
        }
        return null
    }

    /**
     * Get the URL for the live view JPEG frame.
     * For EDSDK, we use a temp file that gets updated by polling.
     */
    getLiveViewUrl(): string {
        return 'http://localhost:5050/api/camera/liveview'
    }

    private recordingTimer: NodeJS.Timeout | null = null
    private recordedFrames: Buffer[] = []
    private recordingSlotId: string | null = null
    // Live photo recorded by the camera itself (movie to SD): clip path to download after the next shot
    private movieRecording = false
    private pendingMovieFetch: string | null = null

    /** Send one helper command and wait for a line starting with `okPrefix` (null on ERROR:/timeout). */
    private sendAndWait(command: string, okPrefix: string, timeoutMs: number): Promise<string | null> {
        const helper = this.helperProcess
        if (!helper) return Promise.resolve(null)
        return new Promise((resolve) => {
            let done = false
            const finish = (v: string | null) => {
                if (done) return
                done = true
                helper.stdout?.removeListener('data', onData)
                clearTimeout(timer)
                resolve(v)
            }
            const onData = (data: Buffer) => {
                for (const line of data.toString().split('\n').map(l => l.trim())) {
                    if (line.startsWith(okPrefix)) return finish(line)
                    if (line.startsWith('ERROR:')) {
                        console.warn(`[CanonEDSDK] ${command} -> ${line}`)
                        return finish(null)
                    }
                }
            }
            const timer = setTimeout(() => {
                console.warn(`[CanonEDSDK] ${command} timed out`)
                finish(null)
            }, timeoutMs)
            helper.stdout?.on('data', onData)
            helper.stdin?.write(`${command}\n`)
        })
    }

    /** After a shot: pull the clip recorded during the countdown off the card (background). */
    private fetchPendingMovie(): void {
        const target = this.pendingMovieFetch
        this.pendingMovieFetch = null
        if (!target) return
        this.sendAndWait(`REC_FETCH ${target}`, 'REC_SAVED:', 60000).then((line) => {
            console.log(line ? `[CanonEDSDK] Live photo clip saved: ${target}` : '[CanonEDSDK] Live photo clip download failed')
        })
    }

    async startRecordingLivePhoto(slotId: string): Promise<boolean> {
        if (!this.helperProcess) return false

        // Preferred: the camera records a real movie (clean sensor video, no HDMI/screen capture)
        this.pendingMovieFetch = null
        const started = await this.sendAndWait('REC_START', 'STATUS:REC_STARTED', 6000)
        if (started) {
            console.log(`[CanonEDSDK] Camera movie recording started for slot: ${slotId}`)
            this.movieRecording = true
            return true
        }

        // Fallback (no capture card only): USB live view polling. Polling with HDMI active drops the HDMI feed.
        const hasCaptureCard = !!configService.getConfig().selectedCameraId
        if (hasCaptureCard) return false
        console.log(`[CanonEDSDK] Starting memory-buffered Live Photo recording for slot: ${slotId}`)

        this.recordedFrames = []
        this.recordingSlotId = slotId
        
        // Start reading the edsdk_liveview.jpg frame to memory unconditionally every 42ms (24 FPS)
        this.recordingTimer = setInterval(() => {
            const liveViewFile = this.liveViewTempPath
            if (existsSync(liveViewFile)) {
                try {
                    const buf = readFileSync(liveViewFile)
                    if (buf.length > 100) {
                        this.recordedFrames.push(buf)
                    }
                } catch (e) {
                    // Ignore transient read locks
                }
            }
        }, 42) // Poll every 42ms (exactly 24 FPS)
        
        return true
    }

    async stopRecordingLivePhoto(slotId: string): Promise<string | null> {
        console.log(`[CanonEDSDK] Stopping Live Photo recording for slot: ${slotId}`)

        if (this.movieRecording) {
            // Fast: stop + locate the clip + back to still mode, so the shutter follows the countdown.
            // The clip is downloaded right after the next capture; the returned path fills in then.
            this.movieRecording = false
            const stopped = await this.sendAndWait('REC_STOP', 'STATUS:REC_STOPPED', 15000)
            if (!stopped) return null
            const target = join(app.getPath('userData'), 'temp', `live_${slotId}_${Date.now()}.mp4`)
            this.pendingMovieFetch = target
            return target
        }

        if (this.recordingTimer) {
            clearInterval(this.recordingTimer)
            this.recordingTimer = null
        }
        
        // Stop helper polling in TFT mode if capture card is active
        const hasCaptureCard = !!configService.getConfig().selectedCameraId
        if (hasCaptureCard) {
            await this.stopPolling()
        }
        
        const frames = this.recordedFrames
        this.recordedFrames = []
        const currentSlotId = this.recordingSlotId || slotId
        this.recordingSlotId = null
        
        const framesCount = frames.length
        if (framesCount === 0) {
            console.warn('[CanonEDSDK] No frames recorded in memory for live photo')
            return null
        }

        console.log(`[CanonEDSDK] Recorded ${framesCount} frames in memory. Writing to disk for compilation...`)
        
        // Ensure clean directory for this slot's frames
        const tempDir = join(app.getPath('userData'), 'temp', `recording_${currentSlotId}`)
        try {
            if (existsSync(tempDir)) {
                rmSync(tempDir, { recursive: true, force: true })
            }
            mkdirSync(tempDir, { recursive: true })
            
            // Batch write frames to disk
            for (let i = 0; i < framesCount; i++) {
                writeFileSync(join(tempDir, `frame_${i}.jpg`), frames[i])
            }
        } catch (e: any) {
            console.error('[CanonEDSDK] Failed to write frames to disk:', e.message)
            return null
        }
        
        // Compile the frames using FFmpeg
        const outputPath = join(app.getPath('userData'), 'temp', `live_photo_${currentSlotId}_${Date.now()}.mp4`)
        
        try {
            await new Promise<void>((resolve, reject) => {
                const fps = 24 // Exactly 24 FPS
                
                ffmpeg()
                    .input(join(tempDir, 'frame_%d.jpg'))
                    .inputOptions([`-framerate ${fps}`])
                    .outputOptions([
                        '-c:v libx264',
                        '-preset veryfast',
                        '-crf 28',
                        '-pix_fmt yuv420p',
                        '-movflags +faststart'
                    ])
                    .save(outputPath)
                    .on('end', () => resolve())
                    .on('error', (err: Error) => reject(err))
            })
            
            console.log(`[CanonEDSDK] Compiled 24fps live photo video to: ${outputPath}`)
            
            // Clean up the temp frames directory asynchronously
            setTimeout(() => {
                try {
                    rmSync(tempDir, { recursive: true, force: true })
                } catch {}
            }, 3000)
            
            return outputPath
        } catch (error: any) {
            console.error('[CanonEDSDK] Failed to compile live photo video:', error.message)
            return null
        }
    }

    /**
     * Check if live view is currently active
     */
    isLiveViewActive(): boolean {
        return this.liveViewActive && !!this.helperProcess
    }

    // ══════════════════════════════════════════════════════════
    // Lifecycle
    // ══════════════════════════════════════════════════════════

    /**
     * Shutdown the Canon EDSDK handler
     */
    async shutdown(): Promise<void> {
        this.isShutdown = true
        await this.disconnect()

        // Clean up temp live view file
        try {
            if (existsSync(this.liveViewTempPath)) {
                unlinkSync(this.liveViewTempPath)
            }
        } catch { /* ignore */ }

        console.log('[CanonEDSDK] Handler shutdown')
    }
}
