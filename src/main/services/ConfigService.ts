import fs from 'fs'
import path from 'path'
import { app, ipcMain } from 'electron'
import { AppConfig } from '@shared/types'
import { writeFileAtomic } from '../lib/atomicWrite'

export class ConfigService {
    private configPath: string
    private config: AppConfig | null = null
    
    // Default fallback configurations
    private readonly defaultConfig: AppConfig = {
        countdownDuration: 5,
        previewDuration: 2,
        retakeMode: 'end',
        sessionTimeout: 120,
        activeFrameIds: [],
        timerEnabled: true,
        printerEnabled: false,
        printerName: '',
        frameSelectionTimeout: 180,
        captureTimeout: 300,
        postProcessingTimeout: 180,
        sessionTimerEnabled: true,
        paymentEnabled: false,
        paymentGateway: 'midtrans',
        sessionPrice: 25000,
        additionalPrintPrice: 5000,
        midtransClientKey: '',
        midtransServerKey: '',
        dokuClientId: '',
        dokuSecretKey: '',
        dokuSandbox: true,
        paymentInstructions: 'Scan QR code dengan aplikasi e-wallet atau mobile banking Anda.',
        paymentTimeout: 300,
        sharingMode: 'cloud',
        cloudPortalUrl: '',
        cameraMode: 'mock',
        selectedCameraId: undefined,
        // Queue Integration
        queueEnabled: false,
        queueEventId: '',
        queueWebhookSecret: '',
        queueApiUrl: 'https://www.sebooth.in',
        appOrientation: 'portrait',
        cameraRotation: 0,
        mirrorOutput: true,
        mirrorSelfie: true,
        longTimeouts: true,
        customBgLandscape: '',
        customBgPortrait: '',
        customBgLandscapeType: undefined,
        customBgPortraitType: undefined,
        // Remote Printing (Double Device)
        printServerEnabled: false,
        printClientEnabled: false,
        printServerUrl: '',
        deviceName: 'Booth A',
        concertMode: false,
        concertSessionSeconds: 240,
        concertPrintQuantity: 2,
        boothCode: 'B1',
        concertCounter: 0,
        exposurePreset: 'manual',
        flipbookEnabled: false,
        flipbookPrice: 50000,
        flipbookSheets: 6,
        flipbookDurationSec: 4,
        buttonRailEnabled: true,
        mascotAssistant: false,
        landingArt: { enabled: false, style: 'aurora', colors: ['#ff4500', '#fe6b00', '#5b8cff'], opacity: 0.85, liveOpacity: 0.35, speed: 1 },
        buttonRailPositions: [22, 50, 78],
        // Camera Preview Adjustments
        skipTutorial: false,
        autoStart: false,
        skipViewRequirement: false,
        cameraZoom: 1.0,
        digitalZoom: 1.6, // default view (shared/viewZoom.ts); wide view = 1.0
        homeLiveCamEnabled: true,
        cameraScaleX: 1.0,
        cameraScaleY: 1.0,
        cameraOffsetX: 0,
        cameraOffsetY: 0
    }

    constructor() {
        const userDataPath = app.getPath('userData')
        this.configPath = path.join(userDataPath, 'sebooth_server_config.json')
        this.loadConfig()
        this.registerIpcHandlers()
    }

    public getConfig(): AppConfig {
        if (!this.config) {
            this.loadConfig()
        }
        return this.config || this.defaultConfig
    }

    public updateConfig(updates: Partial<AppConfig>): AppConfig {
        const current = this.getConfig()
        this.config = { ...current, ...updates }
        this.saveConfig()
        if ('autoStart' in updates) applyAutoStart(this.config)
        
        // Broadcast the update to all webContents (the Local Kiosk Electron screens)
        const windows = require('electron').BrowserWindow.getAllWindows()
        for (const win of windows) {
            win.webContents.send('config:updated', this.config)
        }
        
        return this.config
    }

    private loadConfig() {
        try {
            if (fs.existsSync(this.configPath)) {
                const data = fs.readFileSync(this.configPath, 'utf-8')
                const diskConfig = JSON.parse(data)
                // Merge with default to catch any newly added schema fields
                const merged: AppConfig = { ...this.defaultConfig, ...diskConfig }
                this.config = merged
                // One-time fix: the old default aurora (orange blobs over royal blue blend into purple on screen)
                // is switched off; a palette the operator picked is left alone.
                if (!merged.landingArtStudio) {
                    const art = merged.landingArt
                    if (art?.enabled && art.colors?.join() === '#ff4500,#fe6b00,#5b8cff') {
                        merged.landingArt = { ...art, enabled: false }
                    }
                    merged.landingArtStudio = true
                    this.saveConfig()
                }
                // One-time: selfie view became the default. Reads diskConfig because `merged` already has the new flag.
                if (!diskConfig.mirrorSelfie) {
                    merged.mirrorOutput = true
                    this.saveConfig()
                }
                // One-time: guests ran out of time on the old limits. Only values still at the old default change.
                if (!diskConfig.longTimeouts) {
                    if (merged.frameSelectionTimeout === 60) merged.frameSelectionTimeout = this.defaultConfig.frameSelectionTimeout
                    if (merged.captureTimeout === 120) merged.captureTimeout = this.defaultConfig.captureTimeout
                    if (merged.postProcessingTimeout === 90) merged.postProcessingTimeout = this.defaultConfig.postProcessingTimeout
                    this.saveConfig()
                }
            } else {
                this.config = this.defaultConfig
                this.saveConfig()
            }
            console.log('[ConfigService] Loaded configuration from disk successfully.')
        } catch (error) {
            console.error('[ConfigService] Failed to parse config file, falling back to defaults:', error)
            this.config = this.defaultConfig
        }
    }

    private saveConfig() {
        try {
            writeFileAtomic(this.configPath, JSON.stringify(this.config, null, 2))
        } catch (error) {
            console.error('[ConfigService] Failed to write config to disk:', error)
        }
    }

    private registerIpcHandlers() {
        ipcMain.handle('config:get', () => {
            return { success: true, data: this.getConfig() }
        })
        
        ipcMain.handle('config:update', (_, updates: Partial<AppConfig>) => {
            const newConfig = this.updateConfig(updates)
            return { success: true, data: newConfig }
        })
    }
}

/** Windows login item. Only the installed app: in dev it would register the bare electron.exe. */
function applyAutoStart(config: AppConfig): void {
    if (!app.isPackaged) return
    try {
        app.setLoginItemSettings({ openAtLogin: !!config.autoStart })
    } catch (e) {
        console.warn('[ConfigService] Could not set auto-start:', (e as Error).message)
    }
}

// Export a singleton instance
export const configService = new ConfigService()
// Re-apply on every start: an update or reinstall can move the exe the login item points to
app.whenReady().then(() => applyAutoStart(configService.getConfig()))
