// =====================
// Shared Types for Sebooth Photobooth Application
// =====================

// Camera Types
export interface CameraDevice {
    id: string
    name: string
    port: string
    connected: boolean
}

export interface CaptureResult {
    success: boolean
    imagePath?: string
    error?: string
    timestamp: number
}

export interface CameraSettings {
    iso?: string
    aperture?: string
    shutterSpeed?: string
    whiteBalance?: string
}

export interface ExposurePreset {
    iso: string     // label from CANON_ISO, e.g. '3200'
    shutter: string // label from CANON_SHUTTER, e.g. '1/100'
    aperture?: string // label from CANON_AV, e.g. '4'; empty = leave the camera's aperture
}

export interface CameraPropertyValues {
    current: string
    available: string[]
}

export interface CameraHandler {
    listCameras(): Promise<CameraDevice[]>
    connect(cameraId: string): Promise<boolean>
    disconnect(): Promise<void>
    capture(outputPath: string): Promise<CaptureResult>
    isConnected(): boolean
}

// Printer Types
export interface PrinterDevice {
    name: string
    isDefault: boolean
}

// Remaining prints of a DNP printer (DS-RX1), from lib/dnp/DnpStatus.exe
export interface PrinterPaper {
    remaining: number
    status: number
    at: number
}

export interface PrintResult {
    success: boolean
    error?: string
}

// Frame & Photo Slot Types
export interface PhotoSlot {
    id: string
    x: number
    y: number
    width: number
    height: number
    rotation: number
    duplicateOfSlotId?: string  // If set, this slot uses the same photo as the referenced slot
}

export interface QRSlot {
    id: string
    x: number
    y: number
    width: number
    height: number
    enabled: boolean
}

export interface ChromaKeyConfig {
    enabled: boolean
    color: string        // Hex color e.g. '#00FF00'
    tolerance: number    // 1 - 100
    smoothness: number   // 0 - 50
    originalOverlayPath?: string
    detectedSlotsCount?: number
}

export interface FrameConfig {
    id: string
    name: string
    overlayPath: string
    originalOverlayPath?: string
    slots: PhotoSlot[]
    canvasWidth: number
    canvasHeight: number
    qrSlot?: QRSlot
    qrSlots?: QRSlot[]
    chromaKey?: ChromaKeyConfig
}

// Session Types
export interface CapturedPhoto {
    slotId: string
    imagePath: string
    timestamp: number
    filter?: string
    videoPath?: string  // 5-second video before capture for Live Photo
    
    // Review Session Adjustments
    scale?: number
    panX?: number
    panY?: number
}

export interface SessionData {
    id: string
    frameId: string
    photos: CapturedPhoto[]
    email?: string
    createdAt: number
    compositePath?: string
    cloudSessionId?: string
    printQuantity?: number // Paid print quantity (number of photo strips)
    flipbook?: boolean // Flipbook package: burst capture, printed as config.flipbookSheets sheets
}

export interface SetupConfig {
    supabaseUrl: string
    supabaseAnonKey: string
    driveFolderId?: string
    emailService?: string
}

// Single Button Indicator Item Configuration
export interface ButtonIndicatorItem {
    id: string
    enabled?: boolean
    text?: string
    x?: number // position X in % (0 - 100)
    y?: number // position Y in % (0 - 100)
    width?: number // width in px
    height?: number // height in px
    rotation?: number // angle in degrees (0 - 360)
    bgColor?: string
    textColor?: string
    borderColor?: string
    shape?: 'pill' | 'rectangle' | 'badge' | 'arrow-right' | 'arrow-left' | 'arrow-down' | 'arrow-up'
    pulse?: boolean
    fontSize?: number
}

// Page Button Indicator Configuration (Supports Multiple Indicators per Page)
export interface PageButtonIndicatorConfig {
    enabled?: boolean
    indicators?: ButtonIndicatorItem[] // Array of multiple indicators per page
    // Legacy single-indicator fallbacks
    text?: string
    x?: number
    y?: number
    width?: number
    height?: number
    rotation?: number
    bgColor?: string
    textColor?: string
    borderColor?: string
    shape?: 'pill' | 'rectangle' | 'badge' | 'arrow-right' | 'arrow-left' | 'arrow-down' | 'arrow-up'
    pulse?: boolean
    fontSize?: number
}

// Config Types
export type AmbientStyle = 'aurora' | 'shapes' | 'waves'

export interface AmbientArtSettings {
    enabled: boolean
    style: AmbientStyle
    colors: [string, string, string]
    opacity: number      // 0..1 over the plain background
    liveOpacity: number  // 0..1 over the live camera feed
    speed: number        // 0.25..2
}

export interface AppConfig {
    countdownDuration: number // seconds
    previewDuration: number // seconds
    // When retakes are offered: 'end' = on /photo-review after all shots (default), 'afterShot' = right after
    // each shot (tap/2 = retake, 3 = next pose). Concert mode always uses 'end'.
    retakeMode?: 'end' | 'afterShot'
    sessionTimeout: number // seconds (legacy, kept for compatibility)
    activeFrameIds: string[]  // Multiple frames can be active
    timerEnabled: boolean // Enable/disable countdown timer

    // Printer
    printerEnabled: boolean // Enable/disable auto printing
    printerName: string // Selected printer name

    // Per-session timeouts
    frameSelectionTimeout: number // seconds - timeout for frame selection page
    captureTimeout: number // seconds - timeout for capture session
    postProcessingTimeout: number // seconds - timeout for post processing
    sessionTimerEnabled: boolean // Enable/disable per-session timers
    // Payment Gateway
    paymentEnabled: boolean // Enable/disable payment before capture
    paymentGateway: 'midtrans' | 'doku' // Selected payment gateway
    sessionPrice: number // Base price for 1 session (includes 1 4R print)
    additionalPrintPrice: number // Price per 2 additional prints
    midtransClientKey: string // Midtrans client key for QRIS
    midtransServerKey: string // Midtrans server key for API
    dokuClientId: string // Doku client ID for Checkout API
    dokuSecretKey: string // Doku secret key for signature calculation
    dokuSandbox: boolean // Enable Sandbox Mode for Doku
    paymentInstructions: string // Payment instructions displayed to user
    paymentTimeout: number // seconds - timeout for payment page

    // Camera
    cameraMode: 'mock' | 'dslr' | 'ptp' | 'edsdk' // Mock (webcam), DSLR (CLI), PTP (digiCamControl), or EDSDK (Canon native)
    selectedCameraId?: string // Device ID for USB capture card / specific webcam

    // Sharing
    sharingMode: 'cloud' | 'local' // Cloud (Drive/Supabase) or Local WiFi (DSLRBooth mode)
    cloudPortalUrl: string
    wifiSsid?: string
    wifiPassword?: string
    eventName?: string
    activeFrameId?: string // Legacy support

    // Queue Integration
    queueEnabled: boolean // Toggle Queue Mode
    queueEventId: string // UUID of the active queue event
    queueWebhookSecret: string // Shared secret for webhook auth
    queueApiUrl: string // Base URL of the website (e.g. https://www.sebooth.in)

    // Admin PIN, set by the owner through Booth Guard (set_config). Empty = legacy PIN 123.
    adminPinHash?: string // pbkdf2$<iterations>$<salt b64>$<hash b64>, PBKDF2-SHA256
    adminPinLength?: number // digits entered with the 1/2/3 buttons

    // Layout Settings
    appOrientation: 'landscape' | 'portrait' // Screen/App layout orientation
    cameraRotation?: 0 | 90 | 180 | 270 // Camera physical tilt/rotation angle (0, 90, 180, 270 deg)
    mirrorOutput: boolean // New sessions start mirrored (selfie view); the customer can switch it off after the shots
    longTimeouts?: boolean // set once the per-page time limits were raised on booths saved with the old defaults
    mirrorSelfie?: boolean // set once mirrorOutput was switched on for booths saved before it became the default

    // Custom Background Settings
    customBgLandscape?: string // File path to custom landscape background
    customBgPortrait?: string  // File path to custom portrait background
    customBgLandscapeType?: 'image' | 'video'
    customBgPortraitType?: 'image' | 'video'

    // Remote Printing (Double Device)
    printServerEnabled: boolean   // true = this device acts as a print server (accepts remote jobs)
    printClientEnabled: boolean   // true = this device sends print jobs to a remote print server
    printServerUrl: string        // URL of print server (e.g. "http://192.168.1.100:5050")
    deviceName: string            // Device identity name (e.g. "Booth A", "Booth B")

    // Concert Mode: staff-operated fast flow (frame → capture → finalize → print), no payment/sharing screens
    concertMode?: boolean
    concertSessionSeconds?: number // one budget for capture + retake (default 240)
    concertPrintQuantity?: number  // fixed strips per session (default 2 = 1 sheet)
    boothCode?: string             // short code printed on pickup label, e.g. 'B2'
    concertCounter?: number        // last used session number on this booth

    // Canon EDSDK exposure template, applied on connect. 'manual' (default) leaves the camera as set on its dials.
    exposurePreset?: 'manual' | 'indoor' | 'outdoor'
    exposurePresets?: Record<'indoor' | 'outdoor', ExposurePreset>

    // Flipbook package: DSLR burst → pages printed 4 per 4R sheet (DNP 2-inch cut), stacked by one horizontal cut
    flipbookEnabled?: boolean
    flipbookPrice?: number
    flipbookSheets?: number        // 4R sheets per flipbook (4 pages each, page 1 = cover)
    flipbookDurationSec?: number   // burst length

    // Abstract 2D gradient animation on the homepage (also overlays the live camera background)
    landingArt?: AmbientArtSettings
    landingArtStudio?: boolean // set once the old default aurora (blends into purple over royal) was switched off

    // Right-edge legend for the 3 physical buttons (1 top, 2 middle, 3 bottom)
    buttonRailEnabled?: boolean
    mascotAssistant?: boolean // touch booth: tappable mascot that gives page tips + idle nudges (default off)
    buttonRailPositions?: [number, number, number] // vertical centre of each button, % of screen height

    // Camera Preview Adjustments
    cameraZoom?: number // DSLR Live View zoom level (1.0 to 2.0) — preview calibration only
    digitalZoom?: number // Centre crop at the same aspect for preview, photo and live video: default view 1.6, wide view 1.0 (shared/viewZoom.ts)
    homeLiveCamEnabled?: boolean // Landing shows the framed live preview (default on)
    cameraScaleX?: number // Custom horizontal scale
    cameraScaleY?: number // Custom vertical scale
    cameraOffsetX?: number // Custom X offset in px
    cameraOffsetY?: number // Custom Y offset in px


    // Physical Button Indicator Settings (Global & Per-Page Overrides)
    skipTutorial?: boolean // Skip tutorial page and navigate directly to frames
    autoStart?: boolean // Open the app (kiosk screen) when the user logs in to Windows
    skipViewRequirement?: boolean // Skip mandatory 1-by-1 result viewing requirement on Output Page
    buttonIndicatorEnabled?: boolean
    buttonIndicatorText?: string
    buttonIndicatorX?: number // position X in % (0 - 100)
    buttonIndicatorY?: number // position Y in % (0 - 100)
    buttonIndicatorWidth?: number // width in px
    buttonIndicatorHeight?: number // height in px
    buttonIndicatorRotation?: number // angle in degrees (0 - 360)
    buttonIndicatorBgColor?: string
    buttonIndicatorTextColor?: string
    buttonIndicatorBorderColor?: string
    buttonIndicatorShape?: 'pill' | 'rectangle' | 'badge' | 'arrow-right' | 'arrow-left' | 'arrow-down' | 'arrow-up'
    buttonIndicatorPulse?: boolean
    buttonIndicatorFontSize?: number

    // Per-Page Button Indicators (independent configuration per page route)
    pageButtonIndicators?: Record<string, PageButtonIndicatorConfig>
}

export interface LUTFilter {
    id: string
    name: string
    cubePath: string
    previewPath?: string
}

// Admin Types
export interface AdminCredentials {
    password: string
}

// IPC Channel Types
export type CameraIPCChannels =
    | 'camera:list'
    | 'camera:connect'
    | 'camera:disconnect'
    | 'camera:capture'
    | 'camera:status'

export type PrinterIPCChannels =
    | 'printer:list'
    | 'printer:print'
    | 'printer:status'

export type SystemIPCChannels =
    | 'system:open-file-dialog'
    | 'system:get-temp-path'
    | 'system:save-file'
    | 'system:generate-hq-gif'

export type ImageIPCChannels =
    | 'image:composite'
    | 'image:apply-filter'
    | 'image:generate-gif'

// Supabase Types
export interface SessionLog {
    id?: string
    email: string
    photo_url: string
    created_at?: string
    metadata?: Record<string, unknown>
}

export interface ConfigRecord {
    id?: string
    key: string
    value: Record<string, unknown>
    updated_at?: string
}

// =====================
// Queue System Types
// =====================

export interface QueueTicket {
    id: string
    queue_number: number
    display_name: string
    status: 'waiting' | 'called' | 'in_session' | 'completed' | 'skipped'
    expires_at?: string
}

export interface QueueEvent {
    id: string
    name: string
    booth_name: string
}

export interface QueueStatusResponse {
    event: QueueEvent
    currentTicket: QueueTicket | null
    waitingTickets: QueueTicket[]
    totalWaiting: number
    avgDurationSec: number
}

export interface QueueWebhookPayload {
    event: 'session_started' | 'session_completed'
    event_id: string
    ticket_number: number
    session_id?: string
}

export interface QueueWebhookResponse {
    success: boolean
    ticketId?: string
    updatedStatus?: string
    nextTicketNumber?: number | null
    autoCalledNext?: boolean
}

export interface QueueSessionTokenResponse {
    success: boolean
    token: string
    qrUrl: string
    expiresAt: string
}

// API Response Types
export interface APIResponse<T> {
    success: boolean
    data?: T
    error?: string
}

declare global {
    interface Window {
        api: any
    }
}
