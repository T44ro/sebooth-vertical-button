import { useState, useRef, useCallback, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { useFrameStore, useAppConfig, useFilterStore, useSessionStore, useEventSessionStore } from '../stores'
import { GUARD_ENABLED } from '@shared/guardPins' // guarded builds: merchant keys and queue secret live in Vercel env
import { DEFAULT_VIEW_ZOOM, WIDE_VIEW_ZOOM, isWideView } from '@shared/viewZoom'
import { AppConfig, ExposurePreset, FrameConfig, PhotoSlot, PrinterDevice, ChromaKeyConfig, QRSlot } from '@shared/types'
import { CANON_AV, CANON_ISO, CANON_SHUTTER, DEFAULT_EXPOSURE_PRESETS } from '@shared/canonExposure'
import { v4 as uuidv4 } from 'uuid'
import { apiHelper, isElectron } from '../lib/apiHelper'
import { getSessionHistory, SessionHistoryItem, getSupabase } from '../lib/supabase'
import { ConfirmBackHomeModal } from '../components/ConfirmBackHomeModal'
import { ChromaKeyModal } from '../components/ChromaKeyModal/ChromaKeyModal'
import { EventSessionTab } from '../components/EventSessionTab/EventSessionTab'
import { CameraTestPanel } from '../components/CameraTestPanel/CameraTestPanel'
import styles from './AdminDashboard.module.css'
import { SeboothLogo } from '../components/brand/SeboothLogo'
import { AmbientArt, AMBIENT_PALETTES, DEFAULT_AMBIENT_ART } from '../components/brand/AmbientArt'
import { Address, Button, Choice, Group, Help, Nested, NumberRow, RangeRow, Row, SelectRow, StatusText, Table, TextRow, ToggleRow, type Status } from '../components/Settings/Settings'
import { CameraTilt, Icon, OrientationArt, RailArt } from '../components/Settings/art'
import { RailCalibrator } from '../components/RailCalibrator/RailCalibrator'

type DragMode = 'move' | 'resize-se' | 'resize-sw' | 'resize-ne' | 'resize-nw' | 'rotate' | null

type Page = 'event' | 'history' | 'queue' | 'flow' | 'frames' | 'filters' | 'payment' | 'sharing' | 'camera' | 'printer' | 'display' | 'system'

/** Every setting lives on exactly one page. Add new ones to the page that names their subject. */
const MENU: { label: string; pages: { id: Page; name: string; about: string }[] }[] = [
    {
        label: 'Event',
        pages: [
            { id: 'event', name: 'Sesi event', about: 'Paket bebas foto: mulai, tambah waktu, akhiri, dan salin laporannya.' },
            { id: 'history', name: 'Riwayat sesi', about: 'Semua sesi foto yang tercatat di cloud.' },
            { id: 'queue', name: 'Antrean pelanggan', about: 'Hubungkan booth dengan nomor antrean di website.' }
        ]
    },
    {
        label: 'Sesi foto',
        pages: [
            { id: 'flow', name: 'Alur sesi', about: 'Langkah yang dilewati pelanggan dan lama waktunya.' },
            { id: 'frames', name: 'Frame', about: 'Atur posisi foto di frame dan pilih mana yang tampil.' },
            { id: 'filters', name: 'Filter', about: 'Pilihan warna yang muncul setelah foto.' },
            { id: 'payment', name: 'Pembayaran', about: 'Harga, QRIS, dan paket flipbook.' },
            { id: 'sharing', name: 'Hasil & berbagi', about: 'Cara pelanggan mengambil file fotonya.' }
        ]
    },
    {
        label: 'Perangkat',
        pages: [
            { id: 'camera', name: 'Kamera', about: 'Sumber foto, eksposur, dan live view.' },
            { id: 'printer', name: 'Printer', about: 'Cetak otomatis, sisa kertas, dan printer bersama.' },
            { id: 'display', name: 'Tampilan', about: 'Orientasi layar, halaman awal, tombol fisik, dan maskot.' },
            { id: 'system', name: 'Sistem', about: 'Identitas booth dan cara aplikasi berjalan di PC ini.' }
        ]
    }
]

const CAMERA_PROPS = [
    { prop: 'iso', name: 'ISO' },
    { prop: 'aperture', name: 'Aperture' },
    { prop: 'shutterspeed', name: 'Shutter speed' },
    { prop: 'whitebalance', name: 'White balance' }
] as const

const CORNERS = ['nw', 'ne', 'sw', 'se'] as const

const percent = (v: number): string => `${Math.round(v * 100)}%`
const seconds = (v: number): string => (v < 60 ? `${v} dtk` : `${Math.floor(v / 60)} mnt${v % 60 ? ` ${v % 60} dtk` : ''}`)

const overlaySrc = (p: string): string => (p.startsWith('http') || p.startsWith('data:') ? p : `file:///${p.replace(/\\/g, '/')}`)

type Box = Pick<PhotoSlot, 'x' | 'y' | 'width' | 'height'>

const slotBox = (box: Box, frame: FrameConfig): React.CSSProperties => ({
    left: `${(box.x / frame.canvasWidth) * 100}%`,
    top: `${(box.y / frame.canvasHeight) * 100}%`,
    width: `${(box.width / frame.canvasWidth) * 100}%`,
    height: `${(box.height / frame.canvasHeight) * 100}%`
})

/** Position and size boxes shared by photo and QR slots. `min` is used when a size box is emptied. */
function BoxFields({ box, min, onChange }: { box: Box; min: [number, number]; onChange: (patch: Partial<Box>) => void }): JSX.Element {
    const fields = [['x', 'Kiri', 0], ['y', 'Atas', 0], ['width', 'Lebar', min[0]], ['height', 'Tinggi', min[1]]] as const
    return (
        <div className={styles.fieldGrid}>
            {fields.map(([key, label, empty]) => (
                <label key={key} className={styles.field}>
                    {label}
                    <input type="number" value={Math.round(box[key])} onChange={(e) => onChange({ [key]: parseInt(e.target.value) || empty })} />
                </label>
            ))}
        </div>
    )
}

function AdminDashboard(): JSX.Element {
    const navigate = useNavigate()
    const { frames, addFrame, updateFrame, deleteFrame, addSlot, updateSlot, deleteSlot, addQRSlot, updateQRSlot, deleteQRSlot, setActiveFrame, undo, redo } = useFrameStore()
    const { config, updateConfig } = useAppConfig()
    const { filters, addFilter, removeFilter } = useFilterStore()
    const { endSession } = useSessionStore()
    const { activeEvent } = useEventSessionStore()

    const [page, setPage] = useState<Page>('frames')
    const [cloudQueue, setCloudQueue] = useState<any[]>([])
    const [isLoadingQueue, setIsLoadingQueue] = useState(false)
    const [eventsList, setEventsList] = useState<{ id: string; name: string; booth_name: string }[]>([])
    const [isLoadingEvents, setIsLoadingEvents] = useState(false)
    const [printQueue, setPrintQueue] = useState<any[]>([])
    const [printHistory, setPrintHistory] = useState<any[]>([])
    const [isLoadingPrintData, setIsLoadingPrintData] = useState(false)
    const [selectedFrameId, setSelectedFrameId] = useState<string | null>(frames[0]?.id || null)
    const [frameExportError, setFrameExportError] = useState('')
    const [draggedSlotId, setDraggedSlotId] = useState<string | null>(null)
    const [dragMode, setDragMode] = useState<DragMode>(null)
    const [dragStart, setDragStart] = useState({ x: 0, y: 0, slotX: 0, slotY: 0, slotW: 0, slotH: 0 })
    const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null)
    const [canvasZoom, setCanvasZoom] = useState(1)
    const [historyData, setHistoryData] = useState<SessionHistoryItem[]>([])
    const [historyTotal, setHistoryTotal] = useState(0)
    const [historyPage, setHistoryPage] = useState(0)
    const [isLoadingHistory, setIsLoadingHistory] = useState(false)
    const [localIp, setLocalIp] = useState<string>('0.0.0.0')
    const [lanKey, setLanKey] = useState<string>('')
    const [availablePrinters, setAvailablePrinters] = useState<PrinterDevice[]>([])
    const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([])
    const [isLoadingDevices, setIsLoadingDevices] = useState(false)
    const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false)
    const [isChromaModalOpen, setIsChromaModalOpen] = useState(false)

    // Camera Control State (for digiCamControl HTTP mode)
    const [cameraConnected, setCameraConnected] = useState(false)
    const [cameraConnecting, setCameraConnecting] = useState(false)
    const [liveViewUrl, setLiveViewUrl] = useState<string | null>(null)
    const [liveViewActive, setLiveViewActive] = useState(false)
    const [liveViewKey, setLiveViewKey] = useState(0)
    const [cameraProps, setCameraProps] = useState<Partial<Record<(typeof CAMERA_PROPS)[number]['prop'], { current: string; available: string[] }>>>({})
    const [cameraSettingsLoading, setCameraSettingsLoading] = useState(false)
    const [cameraStatus, setCameraStatus] = useState<Status | null>(null)
    const [exposureStatus, setExposureStatus] = useState<Status | null>(null)
    const [printServerStatus, setPrintServerStatus] = useState<Status | null>(null)
    const [bgError, setBgError] = useState('')

    const applyExposure = async (preset: ExposurePreset): Promise<void> => {
        setExposureStatus({ tone: 'busy', text: 'Memasang ke kamera...' })
        const iso = await window.api.camera.setProperty('iso', preset.iso)
        const shutter = await window.api.camera.setProperty('shutterspeed', preset.shutter)
        const av = preset.aperture ? await window.api.camera.setProperty('aperture', preset.aperture) : { data: true }
        setExposureStatus(iso.data && shutter.data && av.data
            ? { tone: 'ok', text: `Terpasang: ISO ${preset.iso}, ${preset.shutter}${preset.aperture ? `, f/${preset.aperture}` : ''}` }
            : { tone: 'error', text: 'Gagal memasang. Pastikan kamera menyala, terhubung, dial di mode M, dan lensa mendukung aperture itu.' })
    }
    const liveViewTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
    useEffect(() => () => { if (liveViewTimerRef.current) clearInterval(liveViewTimerRef.current) }, [])

    const selectCameraMode = async (mode: AppConfig['cameraMode']): Promise<void> => {
        updateConfig({ cameraMode: mode })
        setCameraConnected(false)
        setCameraStatus(null)
        if (!isElectron) return
        if (mode === 'mock') await window.api.camera.useMock()
        else if (mode === 'ptp') await window.api.camera.useDirectPtp()
        else if (mode === 'edsdk') await window.api.camera.useCanonEdsdk()
        else await window.api.camera.useReal()
    }

    const loadCameraProps = async (): Promise<void> => {
        setCameraSettingsLoading(true)
        try {
            const results = await Promise.all(CAMERA_PROPS.map(({ prop }) => window.api.camera.getAvailableValues(prop)))
            results.forEach((r, i) => {
                if (r.success && r.data) setCameraProps(prev => ({ ...prev, [CAMERA_PROPS[i].prop]: r.data }))
            })
        } catch (e) {
            console.error('Failed to load camera settings:', e)
        }
        setCameraSettingsLoading(false)
    }

    const startAdminLiveView = async (): Promise<void> => {
        try {
            await window.api.camera.startLiveView()
            const urlResult = await window.api.camera.getLiveViewUrl()
            if (urlResult.success && urlResult.data) {
                setLiveViewUrl(urlResult.data)
                setLiveViewActive(true)
                if (liveViewTimerRef.current) clearInterval(liveViewTimerRef.current)
                liveViewTimerRef.current = setInterval(() => setLiveViewKey(k => k + 1), 200)
            }
        } catch (e) {
            console.error('Failed to start live view:', e)
        }
    }

    const stopAdminLiveView = async (): Promise<void> => {
        if (liveViewTimerRef.current) { clearInterval(liveViewTimerRef.current); liveViewTimerRef.current = null }
        await window.api.camera.stopLiveView()
        setLiveViewActive(false)
        setLiveViewUrl(null)
    }

    const connectCamera = async (): Promise<void> => {
        const digiCam = config.cameraMode === 'ptp'
        setCameraConnecting(true)
        setCameraStatus(null)
        try {
            const result = await window.api.camera.connect(digiCam ? 'digicam_http_0' : 'canon_edsdk_0')
            if (result.success) {
                setCameraConnected(true)
                if (digiCam) {
                    await loadCameraProps()
                    await startAdminLiveView()
                }
            } else {
                setCameraStatus({ tone: 'error', text: `Gagal menyambungkan: ${result.error || 'kamera tidak menjawab'}` })
            }
        } catch (e: any) {
            setCameraStatus({ tone: 'error', text: `Gagal menyambungkan: ${e.message}` })
        }
        setCameraConnecting(false)
    }

    const testCapture = async (): Promise<void> => {
        setCameraStatus({ tone: 'busy', text: 'Menjepret...' })
        try {
            const result = await window.api.camera.capture('admin_test')
            // The CLI mode only triggers the shutter and reports no file
            const ok = result.success && (config.cameraMode === 'dslr' || result.data?.success)
            setCameraStatus(ok
                ? { tone: 'ok', text: result.data?.imagePath ? `Berhasil. Foto tersimpan di ${result.data.imagePath}` : 'Berhasil, shutter terpicu.' }
                : { tone: 'error', text: `Gagal: ${result.data?.error || result.error || 'kamera tidak menjawab'}` })
        } catch (e: any) {
            setCameraStatus({ tone: 'error', text: `Gagal: ${e.message}` })
        }
    }

    const testPrintServer = async (): Promise<void> => {
        setPrintServerStatus({ tone: 'busy', text: 'Mencoba...' })
        try {
            const result = await window.api.printer.checkPrintServer(config.printServerUrl)
            setPrintServerStatus(result.success && result.data?.online
                ? { tone: 'ok', text: `Tersambung ke ${result.data.deviceName}. Printer ${result.data.printerName}, ${result.data.queueLength} cetakan di antrean.` }
                : { tone: 'error', text: `Tidak tersambung: ${result.data?.error || result.error || 'alamat tidak menjawab'}` })
        } catch (e: any) {
            setPrintServerStatus({ tone: 'error', text: `Tidak tersambung: ${e.message}` })
        }
    }

    const canvasRef = useRef<HTMLDivElement>(null)
    const indicatorCanvasRef = useRef<HTMLDivElement>(null)

    // Button Indicator Editor State & Guidelines
    const [showGridLines, setShowGridLines] = useState(true)
    const [showCenterLines, setShowCenterLines] = useState(true)
    const [showMarginGuides, setShowMarginGuides] = useState(true)
    const [enableMagneticSnap, setEnableMagneticSnap] = useState(true)
    const [indicatorDragMode, setIndicatorDragMode] = useState<DragMode>(null)
    const [indicatorDragStart, setIndicatorDragStart] = useState({
        mouseX: 0,
        mouseY: 0,
        posX: 80,
        posY: 50,
        width: 260,
        height: 70,
        rotation: 0
    })

    // Fetch handlers
    const fetchIp = async () => {
        // Remote admin (a phone browser on :5050) has no window.api: skip instead of throwing
        if (!isElectron) return
        const result = await (window as any).api.system.getLocalIp()
        if (result.success && result.data) setLocalIp(result.data)
        const key = await (window as any).api.system.getLanKey?.()
        if (key?.success) setLanKey(key.data)
    }

    const fetchCloudQueue = async () => {
        setIsLoadingQueue(true)
        try {
            const q = await apiHelper.getQueue()
            setCloudQueue(q || [])
        } catch(e) {}
        setIsLoadingQueue(false)
    }

    const [printerPaper, setPrinterPaper] = useState<{ remaining: number; status: number; at: number } | null>(null)
    const fetchPrintData = async () => {
        setIsLoadingPrintData(true)
        try {
            const q = await apiHelper.getPrintQueue()
            const h = await apiHelper.getPrintHistory()
            setPrintQueue(q || [])
            setPrintHistory(h || [])
            const paper = await window.api?.printer?.getPaper?.()
            setPrinterPaper(paper?.data ?? null)
        } catch(e) {}
        setIsLoadingPrintData(false)
    }

    // Load initial data on mount
    useEffect(() => {
        fetchIp()
    }, [])

    // Upload queue and print jobs refresh while their page is open
    useEffect(() => {
        const refresh = page === 'sharing' ? fetchCloudQueue : page === 'printer' ? fetchPrintData : null
        if (!refresh) return
        refresh()
        const intervalId = setInterval(refresh, 5000)
        return () => clearInterval(intervalId)
    }, [page])

    // Fetch queue events from Supabase for the event picker
    useEffect(() => {
        if (page === 'queue') {
            const fetchEvents = async () => {
                setIsLoadingEvents(true)
                try {
                    const supabaseClient = getSupabase()
                    const { data, error } = await supabaseClient
                        .from('queue_events')
                        .select('id, name, booth_name')
                        .order('created_at', { ascending: false })
                    if (!error && data) {
                        setEventsList(data)
                    }
                } catch (e) {
                    console.error('Failed to fetch events from Supabase:', e)
                } finally {
                    setIsLoadingEvents(false)
                }
            }
            fetchEvents()
        }
    }, [page])

    // Fetch available printers
    useEffect(() => {
        const fetchPrinters = async () => {
            if (!isElectron) return
            const result = await window.api.printer.list()
            if (result.success && result.data) {
                setAvailablePrinters(result.data)
            }
        }
        fetchPrinters()
    }, [])

    // Video devices (webcams/capture cards)
    const fetchVideoDevices = useCallback(async () => {
        setIsLoadingDevices(true)
        try {
            // Request permissions first to get proper device labels
            let stream: MediaStream | null = null
            try {
                stream = await navigator.mediaDevices.getUserMedia({ video: true })
            } catch (e) {
                console.warn('Initial getUserMedia failed, device labels might be generic:', e)
            }
            const devices = await navigator.mediaDevices.enumerateDevices()
            setVideoDevices(devices.filter(device => device.kind === 'videoinput'))
            stream?.getTracks().forEach(track => track.stop())
        } catch (err) {
            console.error('Error fetching video devices:', err)
            setVideoDevices([])
        } finally {
            setIsLoadingDevices(false)
        }
    }, [])

    useEffect(() => {
        // navigator.mediaDevices is missing on a phone browser (plain http)
        if (page !== 'camera' || !navigator.mediaDevices) return
        fetchVideoDevices()
        navigator.mediaDevices.addEventListener('devicechange', fetchVideoDevices)
        return () => navigator.mediaDevices.removeEventListener('devicechange', fetchVideoDevices)
    }, [page, fetchVideoDevices])

    const selectedFrame = frames.find(f => f.id === selectedFrameId)

    const getQRSlots = useCallback((frame: any): any[] => {
        if (!frame) return []
        if (frame.qrSlots && frame.qrSlots.length > 0) {
            return frame.qrSlots
        }
        if (frame.qrSlot && frame.qrSlot.enabled) {
            return [{
                id: 'legacy-qr',
                x: frame.qrSlot.x,
                y: frame.qrSlot.y,
                width: frame.qrSlot.width,
                height: frame.qrSlot.height,
                enabled: true
            }]
        }
        return []
    }, [])

    // Handle mouse move on canvas for dragging and resizing
    const handleCanvasMouseMove = useCallback((e: React.MouseEvent) => {
        if (!draggedSlotId || !selectedFrame || !canvasRef.current || !dragMode) return

        const rect = canvasRef.current.getBoundingClientRect()
        const scaleX = selectedFrame.canvasWidth / rect.width
        const scaleY = selectedFrame.canvasHeight / rect.height

        const deltaX = (e.clientX - dragStart.x) * scaleX
        const deltaY = (e.clientY - dragStart.y) * scaleY

        const activeQrSlots = getQRSlots(selectedFrame)
        const qrSlot = activeQrSlots.find(s => s.id === draggedSlotId)

        if (qrSlot) {
            const updateQRSlotData = (updates: any) => {
                if (qrSlot.id === 'legacy-qr') {
                    updateFrame(selectedFrame.id, {
                        qrSlot: {
                            ...selectedFrame.qrSlot!,
                            ...updates
                        }
                    })
                } else {
                    updateQRSlot(selectedFrame.id, qrSlot.id, updates)
                }
            }

            if (dragMode === 'move') {
                updateQRSlotData({
                    x: Math.max(0, Math.min(dragStart.slotX + deltaX, selectedFrame.canvasWidth - 50)),
                    y: Math.max(0, Math.min(dragStart.slotY + deltaY, selectedFrame.canvasHeight - 50))
                })
            } else if (dragMode === 'resize-se') {
                updateQRSlotData({
                    width: Math.max(50, dragStart.slotW + deltaX),
                    height: Math.max(50, dragStart.slotH + deltaY)
                })
            } else if (dragMode === 'resize-sw') {
                const newWidth = Math.max(50, dragStart.slotW - deltaX)
                updateQRSlotData({
                    x: dragStart.slotX + dragStart.slotW - newWidth,
                    width: newWidth,
                    height: Math.max(50, dragStart.slotH + deltaY)
                })
            } else if (dragMode === 'resize-ne') {
                const newHeight = Math.max(50, dragStart.slotH - deltaY)
                updateQRSlotData({
                    y: dragStart.slotY + dragStart.slotH - newHeight,
                    width: Math.max(50, dragStart.slotW + deltaX),
                    height: newHeight
                })
            } else if (dragMode === 'resize-nw') {
                const newWidth = Math.max(50, dragStart.slotW - deltaX)
                const newHeight = Math.max(50, dragStart.slotH - deltaY)
                updateQRSlotData({
                    x: dragStart.slotX + dragStart.slotW - newWidth,
                    y: dragStart.slotY + dragStart.slotH - newHeight,
                    width: newWidth,
                    height: newHeight
                })
            }
            return
        }

        if (dragMode === 'move') {
            updateSlot(selectedFrame.id, draggedSlotId, {
                x: Math.max(0, Math.min(dragStart.slotX + deltaX, selectedFrame.canvasWidth - 50)),
                y: Math.max(0, Math.min(dragStart.slotY + deltaY, selectedFrame.canvasHeight - 50))
            })
        } else if (dragMode === 'resize-se') {
            updateSlot(selectedFrame.id, draggedSlotId, {
                width: Math.max(100, dragStart.slotW + deltaX),
                height: Math.max(75, dragStart.slotH + deltaY)
            })
        } else if (dragMode === 'resize-sw') {
            const newWidth = Math.max(100, dragStart.slotW - deltaX)
            updateSlot(selectedFrame.id, draggedSlotId, {
                x: dragStart.slotX + dragStart.slotW - newWidth,
                width: newWidth,
                height: Math.max(75, dragStart.slotH + deltaY)
            })
        } else if (dragMode === 'resize-ne') {
            const newHeight = Math.max(75, dragStart.slotH - deltaY)
            updateSlot(selectedFrame.id, draggedSlotId, {
                y: dragStart.slotY + dragStart.slotH - newHeight,
                width: Math.max(100, dragStart.slotW + deltaX),
                height: newHeight
            })
        } else if (dragMode === 'resize-nw') {
            const newWidth = Math.max(100, dragStart.slotW - deltaX)
            const newHeight = Math.max(75, dragStart.slotH - deltaY)
            updateSlot(selectedFrame.id, draggedSlotId, {
                x: dragStart.slotX + dragStart.slotW - newWidth,
                y: dragStart.slotY + dragStart.slotH - newHeight,
                width: newWidth,
                height: newHeight
            })
        } else if (dragMode === 'rotate') {
            // Calculate rotation based on angle from slot center to mouse
            const slot = selectedFrame.slots.find(s => s.id === draggedSlotId)
            if (slot) {
                const slotCenterX = (slot.x + slot.width / 2) / selectedFrame.canvasWidth * rect.width
                const slotCenterY = (slot.y + slot.height / 2) / selectedFrame.canvasHeight * rect.height
                const mouseX = e.clientX - rect.left
                const mouseY = e.clientY - rect.top
                const angle = Math.atan2(mouseY - slotCenterY, mouseX - slotCenterX) * (180 / Math.PI) + 90
                updateSlot(selectedFrame.id, draggedSlotId, {
                    rotation: Math.round(angle)
                })
            }
        }
    }, [draggedSlotId, selectedFrame, dragMode, dragStart, updateSlot, updateFrame])

    // Handle canvas wheel for zoom
    useEffect(() => {
        const handleWheel = (e: WheelEvent) => {
            if (e.ctrlKey && canvasRef.current?.contains(e.target as Node)) {
                e.preventDefault()
                const delta = e.deltaY > 0 ? -0.1 : 0.1
                setCanvasZoom(prev => Math.max(0.25, Math.min(2, prev + delta)))
            }
        }
        window.addEventListener('wheel', handleWheel, { passive: false })
        return () => window.removeEventListener('wheel', handleWheel)
    }, [])

    // Handle keyboard shortcuts for undo/redo
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.ctrlKey && e.key === 'z' && !e.shiftKey) {
                e.preventDefault()
                undo()
            } else if (e.ctrlKey && e.shiftKey && e.key === 'Z') {
                e.preventDefault()
                redo()
            }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [undo, redo])

    // Load session history while its page is open
    useEffect(() => {
        if (page === 'history') {
            loadHistory()
        }
    }, [page, historyPage])


    // Same portal page the customer's QR opens
    const galleryUrl = (sessionId: string): string | undefined => {
        const portal = config.cloudPortalUrl?.trim().replace(/\/$/, '')
        return portal ? `${/^https?:/i.test(portal) ? '' : 'https://'}${portal}/access/${sessionId}` : undefined
    }

    const loadHistory = async () => {
        setIsLoadingHistory(true)
        const result = await getSessionHistory({ limit: 20, offset: historyPage * 20 })
        if ('data' in result) {
            setHistoryData(result.data)
            setHistoryTotal(result.total)
        }
        setIsLoadingHistory(false)
    }

    const exportToCSV = async () => {
        // Fetch ALL records for export
        const allResult = await getSessionHistory({ limit: 10000, offset: 0 })
        if (!('data' in allResult) || allResult.data.length === 0) return

        const headers = ['No', 'Session ID', 'Event', 'Diklaim', 'Galeri', 'Tanggal', 'Jam']
        const rows = allResult.data.map((item, index) => {
            const d = new Date(item.created_at)
            return [
                index + 1,
                item.id,
                item.event_name || '-',
                item.is_claimed ? 'Ya' : 'Belum',
                galleryUrl(item.id) || '-',
                d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
                d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
            ]
        })

        const csvContent = [headers, ...rows]
            .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
            .join('\n')

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `session_history_${new Date().toISOString().slice(0, 10)}.csv`
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        URL.revokeObjectURL(url)
    }

    // Helper to get display number for a slot
    // Non-duplicate slots are numbered sequentially (1, 2, 3...)
    // Duplicate slots show the same number as their source slot
    const getSlotDisplayNumber = useCallback((slot: PhotoSlot, _slotIndex: number): string => {
        if (!selectedFrame) return '?'

        // Find all non-duplicate slots
        const nonDuplicateSlots = selectedFrame.slots.filter(s => !s.duplicateOfSlotId)

        if (slot.duplicateOfSlotId) {
            // This is a duplicate - find and return the source slot's sequential number
            const sourceSlot = selectedFrame.slots.find(s => s.id === slot.duplicateOfSlotId)
            if (sourceSlot) {
                const sourceSequentialIndex = nonDuplicateSlots.findIndex(s => s.id === sourceSlot.id)
                return `${sourceSequentialIndex + 1}`
            }
            return '?'
        } else {
            // This is a non-duplicate - find its position among non-duplicates
            const sequentialIndex = nonDuplicateSlots.findIndex(s => s.id === slot.id)
            return `${sequentialIndex + 1}`
        }
    }, [selectedFrame])

    // Zoom controls
    const handleZoomIn = () => setCanvasZoom(prev => Math.min(2, prev + 0.25))
    const handleZoomOut = () => setCanvasZoom(prev => Math.max(0.25, prev - 0.25))
    const handleZoomReset = () => setCanvasZoom(1)

    // Handle mouse up - stop dragging/resizing
    const handleCanvasMouseUp = useCallback(() => {
        setDraggedSlotId(null)
        setDragMode(null)
    }, [])

    // Handle rotation mouse down
    const handleRotateMouseDown = useCallback((slotId: string, e: React.MouseEvent) => {
        e.stopPropagation()
        const slot = selectedFrame?.slots.find(s => s.id === slotId)
        if (!slot) return

        setDragStart({ x: e.clientX, y: e.clientY, slotX: slot.x, slotY: slot.y, slotW: slot.width, slotH: slot.height })
        setDraggedSlotId(slotId)
        setDragMode('rotate')
        setSelectedSlotId(slotId)
    }, [selectedFrame])

    // Handle slot mouse down - start moving
    const handleSlotMouseDown = useCallback((slotId: string, e: React.MouseEvent) => {
        e.stopPropagation()
        const slot = selectedFrame?.slots.find(s => s.id === slotId)
        if (!slot) return

        setDragStart({ x: e.clientX, y: e.clientY, slotX: slot.x, slotY: slot.y, slotW: slot.width, slotH: slot.height })
        setDraggedSlotId(slotId)
        setDragMode('move')
        setSelectedSlotId(slotId)
    }, [selectedFrame])

    // Handle resize handle mouse down
    const handleResizeMouseDown = useCallback((slotId: string, corner: 'se' | 'sw' | 'ne' | 'nw', e: React.MouseEvent) => {
        e.stopPropagation()
        const slot = selectedFrame?.slots.find(s => s.id === slotId)
        if (!slot) return

        setDragStart({ x: e.clientX, y: e.clientY, slotX: slot.x, slotY: slot.y, slotW: slot.width, slotH: slot.height })
        setDraggedSlotId(slotId)
        setDragMode(`resize-${corner}`)
        setSelectedSlotId(slotId)
    }, [selectedFrame])

    // Handle QR slot mouse down - start moving
    const handleQRSlotMouseDown = useCallback((slotId: string, e: React.MouseEvent) => {
        e.stopPropagation()
        const qr = getQRSlots(selectedFrame).find(s => s.id === slotId)
        if (!qr) return

        setDragStart({ x: e.clientX, y: e.clientY, slotX: qr.x, slotY: qr.y, slotW: qr.width, slotH: qr.height })
        setDraggedSlotId(slotId)
        setDragMode('move')
        setSelectedSlotId(slotId)
    }, [selectedFrame, getQRSlots])

    // Handle QR resize handle mouse down
    const handleQRResizeMouseDown = useCallback((slotId: string, corner: 'se' | 'sw' | 'ne' | 'nw', e: React.MouseEvent) => {
        e.stopPropagation()
        const qr = getQRSlots(selectedFrame).find(s => s.id === slotId)
        if (!qr) return

        setDragStart({ x: e.clientX, y: e.clientY, slotX: qr.x, slotY: qr.y, slotW: qr.width, slotH: qr.height })
        setDraggedSlotId(slotId)
        setDragMode(`resize-${corner}`)
        setSelectedSlotId(slotId)
    }, [selectedFrame, getQRSlots])

    // Button Indicator Drag/Resize/Rotate Start
    const handleIndicatorMouseDown = useCallback((mode: DragMode, e: React.MouseEvent) => {
        e.stopPropagation()
        e.preventDefault()
        setIndicatorDragStart({
            mouseX: e.clientX,
            mouseY: e.clientY,
            posX: config.buttonIndicatorX ?? 80,
            posY: config.buttonIndicatorY ?? 50,
            width: config.buttonIndicatorWidth ?? 260,
            height: config.buttonIndicatorHeight ?? 70,
            rotation: config.buttonIndicatorRotation ?? 0
        })
        setIndicatorDragMode(mode)
    }, [config.buttonIndicatorX, config.buttonIndicatorY, config.buttonIndicatorWidth, config.buttonIndicatorHeight, config.buttonIndicatorRotation])

    // Global mouse move listener for indicator editor
    useEffect(() => {
        if (!indicatorDragMode || !indicatorCanvasRef.current) return

        const handleMouseMove = (e: MouseEvent) => {
            const rect = indicatorCanvasRef.current?.getBoundingClientRect()
            if (!rect) return

            const deltaMouseX = e.clientX - indicatorDragStart.mouseX
            const deltaMouseY = e.clientY - indicatorDragStart.mouseY

            if (indicatorDragMode === 'move') {
                const deltaPercentX = (deltaMouseX / rect.width) * 100
                const deltaPercentY = (deltaMouseY / rect.height) * 100

                let newX = Math.min(Math.max(indicatorDragStart.posX + deltaPercentX, 5), 95)
                let newY = Math.min(Math.max(indicatorDragStart.posY + deltaPercentY, 5), 95)

                if (enableMagneticSnap) {
                    if (Math.abs(newX - 50) < 3) newX = 50
                    if (Math.abs(newY - 50) < 3) newY = 50

                    const snappedX10 = Math.round(newX / 10) * 10
                    if (Math.abs(newX - snappedX10) < 1.5) newX = snappedX10

                    const snappedY10 = Math.round(newY / 10) * 10
                    if (Math.abs(newY - snappedY10) < 1.5) newY = snappedY10
                }

                updateConfig({
                    buttonIndicatorX: Math.round(newX * 10) / 10,
                    buttonIndicatorY: Math.round(newY * 10) / 10
                })
            } else if (indicatorDragMode.startsWith('resize')) {
                const isSE = indicatorDragMode === 'resize-se'
                const isSW = indicatorDragMode === 'resize-sw'
                const isNE = indicatorDragMode === 'resize-ne'
                const isNW = indicatorDragMode === 'resize-nw'

                let newW = indicatorDragStart.width
                let newH = indicatorDragStart.height

                if (isSE || isNE) newW += deltaMouseX * 1.5
                if (isSW || isNW) newW -= deltaMouseX * 1.5

                if (isSE || isSW) newH += deltaMouseY * 1.5
                if (isNE || isNW) newH -= deltaMouseY * 1.5

                newW = Math.max(120, Math.min(500, Math.round(newW)))
                newH = Math.max(40, Math.min(300, Math.round(newH)))

                updateConfig({
                    buttonIndicatorWidth: newW,
                    buttonIndicatorHeight: newH
                })
            } else if (indicatorDragMode === 'rotate') {
                const centerX = rect.left + (rect.width * (indicatorDragStart.posX / 100))
                const centerY = rect.top + (rect.height * (indicatorDragStart.posY / 100))

                const radians = Math.atan2(e.clientY - centerY, e.clientX - centerX)
                let degrees = Math.round(radians * (180 / Math.PI))
                if (degrees < 0) degrees += 360

                if (enableMagneticSnap) {
                    const snapAngles = [0, 45, 90, 135, 180, 225, 270, 315, 360]
                    for (const snapAngle of snapAngles) {
                        if (Math.abs(degrees - snapAngle) < 4) {
                            degrees = snapAngle % 360
                            break
                        }
                    }
                }

                updateConfig({ buttonIndicatorRotation: degrees })
            }
        }

        const handleMouseUp = () => {
            setIndicatorDragMode(null)
        }

        window.addEventListener('mousemove', handleMouseMove)
        window.addEventListener('mouseup', handleMouseUp)
        return () => {
            window.removeEventListener('mousemove', handleMouseMove)
            window.removeEventListener('mouseup', handleMouseUp)
        }
    }, [indicatorDragMode, indicatorDragStart, enableMagneticSnap, updateConfig])

    // Handle frame upload
    const handleFrameUpload = async (): Promise<void> => {
        const result = await window.api.system.openFileDialog({
            title: 'Pilih gambar frame',
            filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }]
        })

        if (result.success && result.data && result.data.length > 0) {
            const filePath = result.data[0]
            const frameId = addFrame({
                name: `Frame ${frames.length + 1}`,
                overlayPath: filePath,
                slots: [],
                canvasWidth: 1200,
                canvasHeight: 1800
            })
            setSelectedFrameId(frameId)
        }
    }

    // Frame -> one .sebooth-frame.json (config + overlay image) to upload on the website and install on a booth from there
    const exportFrameBundle = async (frame: FrameConfig): Promise<void> => {
        const toDataUrl = async (p: string): Promise<string> => {
            const url = p.startsWith('http') || p.startsWith('data:') ? p : `file:///${p.replace(/\\/g, '/')}`
            const blob = await (await fetch(url)).blob()
            return await new Promise((resolve, reject) => {
                const r = new FileReader()
                r.onload = () => resolve(String(r.result))
                r.onerror = () => reject(r.error)
                r.readAsDataURL(blob)
            })
        }
        setFrameExportError('')
        try {
            const { id: _id, overlayPath, originalOverlayPath, ...rest } = frame
            const bundle = {
                kind: 'sebooth-frame',
                v: 1,
                frame: rest,
                overlay: await toDataUrl(overlayPath),
                ...(originalOverlayPath ? { original: await toDataUrl(originalOverlayPath) } : {})
            }
            const a = document.createElement('a')
            a.href = URL.createObjectURL(new Blob([JSON.stringify(bundle)], { type: 'application/json' }))
            a.download = `${frame.name.replace(/[^\w -]+/g, '').trim() || 'frame'}.sebooth-frame.json`
            a.click()
            setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
        } catch (e) {
            console.error('[Admin] Frame export failed:', e)
            setFrameExportError('Gagal export: gambar frame tidak terbaca.')
        }
    }

    // Handle filter upload
    const handleFilterUpload = async (): Promise<void> => {
        const result = await window.api.system.openFileDialog({
            title: 'Pilih file filter',
            filters: [{ name: 'CUBE Files', extensions: ['cube', 'CUBE'] }]
        })

        if (result.success && result.data && result.data.length > 0) {
            addFilter({
                name: `Filter ${filters.length + 1}`,
                cubePath: result.data[0]
            })
        }
    }

    // Handle custom background upload
    const handleBgUpload = async (mode: 'landscape' | 'portrait'): Promise<void> => {
        if (!isElectron) return
        setBgError('')

        const result = await (window as any).api.system.openFileDialog({
            title: `Pilih latar ${mode}`,
            filters: [{ name: 'Images & Videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm', 'mov'] }]
        })

        if (result.success && result.data && result.data.length > 0) {
            const sourcePath = result.data[0]
            const extension = sourcePath.split('.').pop()?.toLowerCase() || ''
            const isVideo = ['mp4', 'webm', 'mov'].includes(extension)
            const type: 'image' | 'video' = isVideo ? 'video' : 'image'

            try {
                const userDataPathRes = await (window as any).api.system.getUserDataPath()
                if (userDataPathRes.success && userDataPathRes.data) {
                    const destFolder = `${userDataPathRes.data}/backgrounds`
                    const fileName = `custom_bg_${mode}_${Date.now()}.${extension}`
                    const destPath = `${destFolder}/${fileName}`
                    
                    const copyRes = await (window as any).api.system.copyFile(sourcePath, destPath)
                    if (copyRes.success) {
                        if (mode === 'landscape') {
                            updateConfig({
                                customBgLandscape: destPath,
                                customBgLandscapeType: type
                            })
                        } else {
                            updateConfig({
                                customBgPortrait: destPath,
                                customBgPortraitType: type
                            })
                        }
                    } else {
                        console.error('Failed to copy custom background:', copyRes.error)
                        setBgError(`File latar gagal disalin: ${copyRes.error}`)
                    }
                }
            } catch (e) {
                console.error('Error during custom background upload:', e)
                // Fallback: use sourcePath directly if file copy fails
                if (mode === 'landscape') {
                    updateConfig({
                        customBgLandscape: sourcePath,
                        customBgLandscapeType: type
                    })
                } else {
                    updateConfig({
                        customBgPortrait: sourcePath,
                        customBgPortraitType: type
                    })
                }
            }
        }
    }

    // Handle custom background clear
    const handleBgClear = (mode: 'landscape' | 'portrait'): void => {
        if (mode === 'landscape') {
            updateConfig({
                customBgLandscape: '',
                customBgLandscapeType: undefined
            })
        } else {
            updateConfig({
                customBgPortrait: '',
                customBgPortraitType: undefined
            })
        }
    }

    // Add new slot
    const handleAddSlot = (): void => {
        if (selectedFrame) {
            addSlot(selectedFrame.id, {
                x: 50 + (selectedFrame.slots.length * 30),
                y: 50 + (selectedFrame.slots.length * 30),
                width: 350,
                height: 250
            })
        }
    }

    // Duplicate a slot: same size/rotation, nudged so it doesn't sit exactly on top.
    // samePhoto links it to the source shot (duplicateOfSlotId), otherwise it takes its own photo.
    const handleDuplicateSlot = (slotId: string, samePhoto: boolean): void => {
        if (!selectedFrame) return
        const src = selectedFrame.slots.find(s => s.id === slotId)
        if (!src) return
        const newId = addSlot(selectedFrame.id, {
            x: src.x + 30,
            y: src.y + 30,
            width: src.width,
            height: src.height,
            rotation: src.rotation,
            duplicateOfSlotId: samePhoto ? (src.duplicateOfSlotId || src.id) : undefined
        })
        setSelectedSlotId(newId)
    }

    // Delete selected slot
    const handleDeleteSelectedSlot = (): void => {
        if (selectedFrame && selectedSlotId) {
            deleteSlot(selectedFrame.id, selectedSlotId)
            setSelectedSlotId(null)
        }
    }

    const patchQRSlot = (slotId: string, patch: Partial<QRSlot>): void => {
        if (!selectedFrame) return
        if (slotId === 'legacy-qr') updateFrame(selectedFrame.id, { qrSlot: { ...selectedFrame.qrSlot!, ...patch } })
        else updateQRSlot(selectedFrame.id, slotId, patch)
    }

    const handleDeleteFrame = (): void => {
        if (!selectedFrame || !window.confirm(`Hapus frame "${selectedFrame.name}"?`)) return
        // A deleted frame left in this list would count as "chosen" and hide every other frame from customers
        if (config.activeFrameIds.includes(selectedFrame.id)) {
            updateConfig({ activeFrameIds: config.activeFrameIds.filter(id => id !== selectedFrame.id) })
        }
        setSelectedFrameId(frames.find(f => f.id !== selectedFrame.id)?.id ?? null)
        deleteFrame(selectedFrame.id)
    }

    // Clear all slots
    const handleClearAllSlots = (): void => {
        if (selectedFrame && window.confirm('Hapus semua slot foto di frame ini?')) {
            selectedFrame.slots.forEach(slot => {
                deleteSlot(selectedFrame.id, slot.id)
            })
            setSelectedSlotId(null)
        }
    }

    // Handle Chroma Key apply (updates transparent overlay, preserves original image, optionally updates detected slots)
    const handleApplyChromaKey = async (params: {
        newOverlayPath: string
        originalOverlayPath: string
        chromaKeyConfig: ChromaKeyConfig
        detectedSlots?: PhotoSlot[]
    }): Promise<void> => {
        if (!selectedFrame) return
        const updates: Partial<FrameConfig> = {
            overlayPath: params.newOverlayPath,
            originalOverlayPath: params.originalOverlayPath,
            chromaKey: params.chromaKeyConfig
        }
        if (params.detectedSlots && params.detectedSlots.length > 0) {
            updates.slots = params.detectedSlots
        }
        updateFrame(selectedFrame.id, updates)
    }

    // Handle Chroma Key revert to original untouched frame image
    const handleRevertChromaKey = async (): Promise<void> => {
        if (!selectedFrame || !selectedFrame.originalOverlayPath) return
        updateFrame(selectedFrame.id, {
            overlayPath: selectedFrame.originalOverlayPath,
            chromaKey: undefined
        })
    }

    // Toggle frame as active (allows multiple active frames)
    const handleSetActive = (): void => {
        if (selectedFrame) {
            const isActive = config.activeFrameIds.includes(selectedFrame.id)
            if (isActive) {
                // Remove from active frames
                updateConfig({
                    activeFrameIds: config.activeFrameIds.filter(id => id !== selectedFrame.id)
                })
            } else {
                // Add to active frames
                updateConfig({
                    activeFrameIds: [...config.activeFrameIds, selectedFrame.id]
                })
            }
            setActiveFrame(selectedFrame.id)
        }
    }

    const pageInfo = MENU.flatMap(g => g.pages).find(p => p.id === page)!
    const shownFrames = config.activeFrameIds.length > 0 ? frames.filter(f => config.activeFrameIds.includes(f.id)) : frames
    const boothCode = config.boothCode || 'B1'
    const deviceName = config.deviceName || 'Booth A'
    const lanAddress = `http://${localIp || '?.?.?.?'}:5050`
    const art = { ...DEFAULT_AMBIENT_ART, ...config.landingArt }
    const setArt = (patch: Partial<typeof art>) => updateConfig({ landingArt: { ...art, ...patch } })
    const railPositions = config.buttonRailPositions || [22, 50, 78]
    const [railCalibrating, setRailCalibrating] = useState(false)
    const printMode = config.printServerEnabled ? 'server' : config.printClientEnabled ? 'client' : 'local'
    const exposure = config.exposurePreset === 'indoor' || config.exposurePreset === 'outdoor' ? config.exposurePreset : 'manual'

    return (
        <motion.div
            className={styles.container}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
        >
            <nav className={styles.menu} aria-label="Menu pengaturan">
                <button type="button" className={styles.back} onClick={() => setIsConfirmModalOpen(true)}>
                    <Icon name="back" />
                    Halaman awal
                </button>
                <div className={styles.brand}>
                    <SeboothLogo variant="mini" className={styles.brandMark} label="Sebooth" />
                    <div>
                        <strong>Admin Sebooth</strong>
                        <span>{deviceName}, kode {boothCode}</span>
                    </div>
                </div>

                <div className={styles.menuList}>
                    {MENU.map(group => (
                        <div key={group.label} role="group" aria-label={group.label}>
                            <p>{group.label}</p>
                            {group.pages.map(p => (
                                <button
                                    key={p.id}
                                    type="button"
                                    className={styles.menuItem}
                                    aria-current={p.id === page ? 'page' : undefined}
                                    onClick={() => setPage(p.id)}
                                >
                                    <Icon name={p.id} />
                                    {p.name}
                                    {p.id === 'event' && activeEvent && <span className={styles.running}>berjalan</span>}
                                </button>
                            ))}
                        </div>
                    ))}
                </div>

                {/* Phone: the menu folds into the platform's own picker */}
                <select className={styles.menuSelect} aria-label="Pindah halaman" value={page} onChange={(e) => setPage(e.target.value as Page)}>
                    {MENU.map(group => (
                        <optgroup key={group.label} label={group.label}>
                            {group.pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </optgroup>
                    ))}
                </select>
            </nav>

            <main className={styles.pane} key={page}>
                <header className={styles.paneHead}>
                    <div>
                        <h1>{pageInfo.name}</h1>
                        <p>{pageInfo.about}</p>
                    </div>
                    {page !== 'event' && page !== 'history' && <span className={styles.saved}>Tersimpan otomatis</span>}
                </header>

                {page === 'event' && <div className={styles.page}><EventSessionTab /></div>}

                {page === 'history' && (
                    <div className={styles.page}>
                        <Group
                            title={`${historyTotal} sesi`}
                            action={
                                <div className={styles.actions}>
                                    <Button onClick={loadHistory} disabled={isLoadingHistory}>Muat ulang</Button>
                                    <Button onClick={exportToCSV} disabled={isLoadingHistory || historyTotal === 0}>Ekspor CSV</Button>
                                </div>
                            }
                        >
                            <Table
                                head={['Tanggal', 'Jam', 'Event', 'Foto diambil', 'Galeri']}
                                empty={isLoadingHistory ? 'Memuat riwayat...' : 'Belum ada sesi. Sesi muncul di sini setelah pelanggan selesai foto.'}
                                rows={historyData.map(item => {
                                    const at = new Date(item.created_at)
                                    return {
                                        key: item.id,
                                        cells: [
                                            at.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
                                            at.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
                                            item.event_name || '-',
                                            item.is_claimed ? 'Sudah' : 'Belum',
                                            galleryUrl(item.id) ? <a href={galleryUrl(item.id)} target="_blank" rel="noopener noreferrer">Buka</a> : '-'
                                        ]
                                    }
                                })}
                            />
                            {historyTotal > 20 && (
                                <div className={styles.pagination}>
                                    <Button onClick={() => setHistoryPage(p => Math.max(0, p - 1))} disabled={historyPage === 0}>Sebelumnya</Button>
                                    <span>Halaman {historyPage + 1} dari {Math.ceil(historyTotal / 20)}</span>
                                    <Button onClick={() => setHistoryPage(p => p + 1)} disabled={(historyPage + 1) * 20 >= historyTotal}>Berikutnya</Button>
                                </div>
                            )}
                        </Group>
                    </div>
                )}

                {page === 'queue' && (
                    <div className={styles.page}>
                        <Group title="Antrean dari website">
                            <ToggleRow
                                title="Mode antrean"
                                note="Halaman awal menampilkan nomor antrean yang dipanggil dari website."
                                checked={config.queueEnabled || false}
                                onChange={(on) => updateConfig({ queueEnabled: on })}
                            />
                            {(isLoadingEvents || eventsList.length > 0) && (
                                <SelectRow
                                    title="Event"
                                    value={eventsList.some(e => e.id === config.queueEventId) ? config.queueEventId : ''}
                                    placeholder={isLoadingEvents ? 'Memuat daftar event...' : 'Pilih event'}
                                    options={eventsList.map(e => ({ value: e.id, label: `${e.name} (${e.booth_name})` }))}
                                    onChange={(id) => updateConfig({ queueEventId: id })}
                                />
                            )}
                            <TextRow
                                title="ID event"
                                note="Terisi sendiri kalau event dipilih dari daftar."
                                value={config.queueEventId || ''}
                                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                                onChange={(v) => updateConfig({ queueEventId: v })}
                            />
                            <TextRow
                                title="Alamat website"
                                value={config.queueApiUrl || 'https://www.sebooth.in'}
                                placeholder="https://www.sebooth.in"
                                onChange={(v) => updateConfig({ queueApiUrl: v })}
                            />
                            {!GUARD_ENABLED && (
                                <TextRow
                                    title="Kunci webhook"
                                    note="Harus sama dengan QUEUE_WEBHOOK_SECRET di website."
                                    secret
                                    value={config.queueWebhookSecret || ''}
                                    onChange={(v) => updateConfig({ queueWebhookSecret: v })}
                                />
                            )}
                            <Help title="Cara kerjanya">
                                <ol>
                                    <li>Nyalakan mode antrean dan pilih event dari website.</li>
                                    <li>Halaman awal booth berubah jadi layar antrean.</li>
                                    <li>Saat tiket dipanggil, layar menampilkan nomornya.</li>
                                    <li>Petugas menekan "Mulai Sesi", lalu sesi foto berjalan.</li>
                                    <li>Setelah sesi selesai, antrean di website lanjut sendiri.</li>
                                </ol>
                            </Help>
                        </Group>
                    </div>
                )}

                {page === 'flow' && (
                    <div className={styles.page}>
                        <Group title="Event ramai">
                            <ToggleRow
                                title="Mode konser"
                                note="Petugas memilih frame, pelanggan foto dan ulang foto dalam satu jatah waktu, lalu cetak. Halaman pembayaran, filter, dan berbagi dilewati."
                                checked={config.concertMode || false}
                                onChange={(on) => updateConfig({ concertMode: on })}
                            />
                            {config.concertMode && (
                                <Nested>
                                    <NumberRow title="Jatah waktu foto dan ulang foto" unit="detik" min={60} max={900} value={config.concertSessionSeconds ?? 240} onChange={(v) => updateConfig({ concertSessionSeconds: v })} />
                                    <NumberRow title="Strip per sesi" note="Kelipatan 2, karena satu lembar dipotong jadi dua strip." unit="strip" min={2} step={2} value={config.concertPrintQuantity ?? 2} onChange={(v) => updateConfig({ concertPrintQuantity: v })} />
                                    <NumberRow title="Nomor sesi terakhir" note={`Label loket berikutnya: ${boothCode}-${String((config.concertCounter || 0) + 1).padStart(3, '0')}. Kode booth diatur di Sistem.`} min={0} value={config.concertCounter ?? 0} onChange={(v) => updateConfig({ concertCounter: v })} />
                                </Nested>
                            )}
                            {config.concertMode && (!config.cloudPortalUrl || config.sharingMode !== 'cloud') && (
                                <StatusText tone="warn">QR di strip belum bisa dibuka dari luar venue. Di Hasil & berbagi, pilih "Lewat internet" dan isi alamat portal.</StatusText>
                            )}
                            {config.concertMode && !config.printClientEnabled && (
                                <StatusText tone="warn">Booth konser sebaiknya mengirim cetakan ke printer loket. Atur di Printer, pilih "Kirim ke booth lain".</StatusText>
                            )}
                        </Group>

                        <Group title="Sebelum dan saat foto">
                            <ToggleRow
                                title="Lewati tutorial"
                                note="Setelah pelanggan menekan mulai, sesi langsung ke pilihan frame."
                                checked={config.skipTutorial || false}
                                onChange={(on) => updateConfig({ skipTutorial: on })}
                            />
                            <ToggleRow
                                title="Hitung mundur"
                                note="Kalau mati, foto langsung diambil begitu tombol ditekan."
                                checked={config.timerEnabled}
                                onChange={(on) => updateConfig({ timerEnabled: on })}
                            />
                            <RangeRow title="Lama hitung mundur" disabled={!config.timerEnabled} min={3} max={10} value={config.countdownDuration} format={seconds} onChange={(v) => updateConfig({ countdownDuration: v })} />
                            <RangeRow title="Foto ditampilkan setelah jepret" min={1} max={5} value={config.previewDuration} format={seconds} onChange={(v) => updateConfig({ previewDuration: v })} />
                            <SelectRow
                                title="Kapan bisa ulang foto"
                                note="Mode konser selalu di akhir."
                                value={config.retakeMode || 'end'}
                                options={[{ value: 'end', label: 'Di akhir (halaman cek foto)' }, { value: 'afterShot', label: 'Tepat setelah tiap foto' }]}
                                onChange={(v) => updateConfig({ retakeMode: v as 'end' | 'afterShot' })}
                            />
                            <ToggleRow
                                title="Mirror otomatis"
                                note="Foto langsung tampil dan tercetak seperti selfie. Pelanggan tetap bisa mematikannya saat mengecek foto."
                                checked={config.mirrorOutput || false}
                                onChange={(on) => updateConfig({ mirrorOutput: on })}
                            />
                        </Group>

                        <Group title="Batas waktu per halaman">
                            <ToggleRow
                                title="Pakai batas waktu"
                                note="Sisa waktunya tampil di bagian atas halaman."
                                checked={config.sessionTimerEnabled}
                                onChange={(on) => updateConfig({ sessionTimerEnabled: on })}
                            />
                            <RangeRow title="Pilih frame" disabled={!config.sessionTimerEnabled} min={30} max={180} step={15} value={config.frameSelectionTimeout} format={seconds} onChange={(v) => updateConfig({ frameSelectionTimeout: v })} />
                            <RangeRow title="Pembayaran" note={config.paymentEnabled ? undefined : 'Pembayaran sedang mati.'} disabled={!config.paymentEnabled} min={60} max={600} step={30} value={config.paymentTimeout} format={seconds} onChange={(v) => updateConfig({ paymentTimeout: v })} />
                            <RangeRow title="Foto" disabled={!config.sessionTimerEnabled} min={60} max={300} step={30} value={config.captureTimeout} format={seconds} onChange={(v) => updateConfig({ captureTimeout: v })} />
                            <RangeRow title="Filter dan hasil" disabled={!config.sessionTimerEnabled} min={30} max={180} step={15} value={config.postProcessingTimeout} format={seconds} onChange={(v) => updateConfig({ postProcessingTimeout: v })} />
                        </Group>
                    </div>
                )}

                {page === 'filters' && (
                    <div className={styles.page}>
                        <Group title={`${filters.length} filter`} action={<Button kind="main" onClick={handleFilterUpload} disabled={!isElectron}>Tambah file .cube</Button>}>
                            {filters.map(filter => (
                                <Row key={filter.id} title={filter.name} note={filter.cubePath?.split(/[\\/]/).pop()}>
                                    <Button kind="danger" onClick={() => removeFilter(filter.id)}>Hapus</Button>
                                </Row>
                            ))}
                            {filters.length === 0 && <Row title="Belum ada filter" note="Tambahkan file LUT .cube, nanti muncul sebagai pilihan warna setelah foto." />}
                        </Group>
                    </div>
                )}

                {page === 'payment' && (
                    <div className={styles.page}>
                        <Group title="QRIS">
                            <ToggleRow
                                title="Minta pembayaran sebelum foto"
                                note="Kalau mati, sesi foto gratis."
                                checked={config.paymentEnabled}
                                onChange={(on) => updateConfig({ paymentEnabled: on })}
                            />
                            <NumberRow title="Harga satu sesi" note="Termasuk satu cetakan 4R." unit="Rp" disabled={!config.paymentEnabled} min={0} step={1000} value={config.sessionPrice} onChange={(v) => updateConfig({ sessionPrice: v })} />
                            <NumberRow title="Harga cetak tambahan" note="Per 2 strip tambahan." unit="Rp" disabled={!config.paymentEnabled} min={0} step={1000} value={config.additionalPrintPrice} onChange={(v) => updateConfig({ additionalPrintPrice: v })} />
                            <Row title="Penyedia" note={GUARD_ENABLED ? 'Kuncinya diatur di server (Vercel).' : undefined} disabled={!config.paymentEnabled}>
                                <Choice
                                    label="Penyedia pembayaran"
                                    look="bar"
                                    disabled={!config.paymentEnabled}
                                    value={config.paymentGateway || 'midtrans'}
                                    options={[{ value: 'midtrans', label: 'Midtrans' }, { value: 'doku', label: 'DOKU' }]}
                                    onChange={(v) => updateConfig({ paymentGateway: v })}
                                />
                            </Row>
                            {!GUARD_ENABLED && (
                                <Nested>
                                    {config.paymentGateway === 'doku' ? (
                                        <>
                                            <TextRow title="Client ID" disabled={!config.paymentEnabled} value={config.dokuClientId} placeholder="MCH-xxx atau GPP-xxx" onChange={(v) => updateConfig({ dokuClientId: v })} />
                                            <TextRow title="Secret key" secret disabled={!config.paymentEnabled} value={config.dokuSecretKey} placeholder="SK-xxx" onChange={(v) => updateConfig({ dokuSecretKey: v })} />
                                            <ToggleRow title="Mode sandbox" note="Pembayaran percobaan, uang tidak benar-benar terpotong." disabled={!config.paymentEnabled} checked={config.dokuSandbox} onChange={(on) => updateConfig({ dokuSandbox: on })} />
                                        </>
                                    ) : (
                                        <>
                                            <TextRow title="Client key" disabled={!config.paymentEnabled} value={config.midtransClientKey} placeholder="SB-Mid-client-xxx" onChange={(v) => updateConfig({ midtransClientKey: v })} />
                                            <TextRow title="Server key" secret disabled={!config.paymentEnabled} value={config.midtransServerKey} placeholder="SB-Mid-server-xxx" onChange={(v) => updateConfig({ midtransServerKey: v })} />
                                        </>
                                    )}
                                </Nested>
                            )}
                        </Group>

                        <Group title="Flipbook">
                            <ToggleRow
                                title="Tawarkan paket flipbook"
                                note="DSLR mengambil foto beruntun, lalu dicetak jadi buku kecil."
                                checked={config.flipbookEnabled || false}
                                onChange={(on) => updateConfig({ flipbookEnabled: on })}
                            />
                            {config.flipbookEnabled && (
                                <Nested>
                                    <NumberRow title="Harga paket" unit="Rp" min={0} step={1000} value={config.flipbookPrice ?? 50000} onChange={(v) => updateConfig({ flipbookPrice: v })} />
                                    <RangeRow title="Lembar 4R" note={`Jadi ${(config.flipbookSheets ?? 6) * 4} halaman.`} min={1} max={15} value={config.flipbookSheets ?? 6} format={(v) => `${v} lembar`} onChange={(v) => updateConfig({ flipbookSheets: v })} />
                                    <RangeRow title="Lama foto beruntun" min={2} max={15} value={config.flipbookDurationSec ?? 4} format={seconds} onChange={(v) => updateConfig({ flipbookDurationSec: v })} />
                                </Nested>
                            )}
                            <Help title="Cara merakit flipbook">
                                <p>Satu lembar 4R berisi 4 halaman, dan halaman pertama jadi sampul. Potong tumpukannya sekali di tengah, lalu taruh bagian bawah di belakang.</p>
                            </Help>
                        </Group>
                    </div>
                )}

                {page === 'sharing' && (
                    <div className={styles.page}>
                        <Group title="Cara pelanggan mengambil foto">
                            <Choice
                                label="Cara pelanggan mengambil foto"
                                value={config.sharingMode || 'cloud'}
                                options={[
                                    { value: 'cloud', label: 'Lewat internet', note: 'QR membuka galeri di website. HP pelanggan harus punya internet.' },
                                    { value: 'local', label: 'Lewat WiFi booth', note: 'HP pelanggan tersambung ke hotspot PC ini dan mengunduh langsung, tanpa internet.' }
                                ]}
                                onChange={(v) => updateConfig({ sharingMode: v })}
                            />
                            {config.sharingMode === 'local' ? (
                                <>
                                    <TextRow title="Nama WiFi hotspot" value={config.wifiSsid || ''} placeholder="Sebooth_WiFi" onChange={(v) => updateConfig({ wifiSsid: v })} />
                                    <TextRow title="Password WiFi" note="Dipakai di QR supaya HP langsung tersambung." value={config.wifiPassword || ''} onChange={(v) => updateConfig({ wifiPassword: v })} />
                                </>
                            ) : (
                                <TextRow title="Alamat portal" note="Website yang dibuka dari QR." value={config.cloudPortalUrl || ''} placeholder="https://www.sebooth.in" onChange={(v) => updateConfig({ cloudPortalUrl: v })} />
                            )}
                        </Group>

                        <Group
                            title="Antrean upload"
                            note="File yang menunggu dikirim ke cloud."
                            action={<Button onClick={fetchCloudQueue} disabled={isLoadingQueue}>Muat ulang</Button>}
                        >
                            <Table
                                head={['Jenis', 'Tujuan', 'Percobaan']}
                                empty={isElectron ? 'Tidak ada yang menunggu. Semua foto dan video sudah terkirim.' : 'Antrean upload hanya bisa dilihat di PC booth.'}
                                rows={cloudQueue.map(item => ({
                                    key: item.id,
                                    cells: [
                                        item.mimeType?.includes('video') ? 'Video' : item.mimeType?.includes('image/gif') ? 'GIF' : 'Foto',
                                        item.destinationPath || '-',
                                        `${item.retryCount || 0} kali`
                                    ]
                                }))}
                            />
                        </Group>
                    </div>
                )}

                {page === 'camera' && (
                    <div className={styles.page}>
                        <Group title="Kamera yang dipakai">
                            <Choice
                                label="Kamera yang dipakai"
                                value={config.cameraMode || 'mock'}
                                options={[
                                    { value: 'edsdk', label: 'Canon langsung lewat USB', note: 'Paling cepat, disarankan untuk Canon EOS. Memakai Canon EDSDK.' },
                                    { value: 'ptp', label: 'DSLR lewat digiCamControl', note: 'ISO, aperture, shutter, dan live view diatur dari sini. Aplikasi digiCamControl harus terbuka.' },
                                    { value: 'dslr', label: 'DSLR lewat dslr-remote', note: 'Cara lama. Live view butuh Canon EOS Webcam Utility.' },
                                    { value: 'mock', label: 'Webcam', note: 'Foto diambil dari gambar webcam atau capture card.' }
                                ]}
                                onChange={selectCameraMode}
                            />
                        </Group>

                        {(config.cameraMode === 'edsdk' || config.cameraMode === 'ptp' || config.cameraMode === 'dslr') && (
                            <Group title="Koneksi dan eksposur">
                                <Row
                                    title={cameraConnected ? 'Kamera tersambung' : 'Coba kamera'}
                                    note={config.cameraMode === 'dslr' ? 'Memicu shutter sekali lewat dslr-remote.' : 'Sambungkan, lalu jepret di Tes kamera di bawah untuk melihat hasilnya.'}
                                >
                                    {config.cameraMode !== 'dslr' && (
                                        <Button onClick={connectCamera} disabled={cameraConnecting}>{cameraConnecting ? 'Menyambungkan...' : cameraConnected ? 'Sambungkan ulang' : 'Sambungkan'}</Button>
                                    )}
                                    {config.cameraMode === 'dslr' && <Button onClick={testCapture}>Tes jepret</Button>}
                                </Row>
                                {cameraStatus && <StatusText tone={cameraStatus.tone}>{cameraStatus.text}</StatusText>}

                                {config.cameraMode === 'edsdk' && (
                                    <>
                                        <ToggleRow
                                            title="Atur kamera dari aplikasi"
                                            note={exposure !== 'manual'
                                                ? 'ISO, shutter, dan aperture dipasang setiap kamera tersambung, dan grain foto dikurangi di ISO 800 ke atas. Dial kamera harus di mode M.'
                                                : 'Mati: semua setelan ikut dari kamera, foto tidak diolah untuk grain.'}
                                            checked={exposure !== 'manual'}
                                            onChange={(on) => {
                                                if (!on) {
                                                    updateConfig({ exposurePreset: 'manual' })
                                                    setExposureStatus({ tone: 'ok', text: 'Mengikuti pengaturan di kamera.' })
                                                } else {
                                                    updateConfig({ exposurePreset: 'indoor' })
                                                    applyExposure(config.exposurePresets?.indoor ?? DEFAULT_EXPOSURE_PRESETS.indoor)
                                                }
                                            }}
                                        />
                                        {exposure !== 'manual' && (() => {
                                            const presets = config.exposurePresets ?? DEFAULT_EXPOSURE_PRESETS
                                            const current = presets[exposure] ?? DEFAULT_EXPOSURE_PRESETS[exposure]
                                            const change = (next: ExposurePreset) => {
                                                updateConfig({ exposurePresets: { ...DEFAULT_EXPOSURE_PRESETS, ...presets, [exposure]: next } })
                                                applyExposure(next)
                                            }
                                            const same = (values: string[]) => values.map(v => ({ value: v, label: v }))
                                            return (
                                                <Nested>
                                                    <Row title="Template">
                                                        <Choice
                                                            label="Template eksposur"
                                                            look="bar"
                                                            value={exposure}
                                                            options={[{ value: 'indoor', label: 'Indoor' }, { value: 'outdoor', label: 'Outdoor' }]}
                                                            onChange={(name) => {
                                                                updateConfig({ exposurePreset: name })
                                                                applyExposure(config.exposurePresets?.[name] ?? DEFAULT_EXPOSURE_PRESETS[name])
                                                            }}
                                                        />
                                                    </Row>
                                                    <SelectRow
                                                        title="ISO"
                                                        note={Number(current.iso) >= 800 ? 'Pengurang grain aktif. Grain paling hilang kalau ISO diturunkan: buka aperture atau tambah lampu.' : undefined}
                                                        value={current.iso}
                                                        options={same(Object.keys(CANON_ISO))}
                                                        onChange={(iso) => change({ ...current, iso })}
                                                    />
                                                    <SelectRow title="Shutter speed" value={current.shutter} options={same(Object.keys(CANON_SHUTTER))} onChange={(shutter) => change({ ...current, shutter })} />
                                                    <SelectRow
                                                        title="Aperture"
                                                        note="Angka f lebih kecil = lebih terang, ISO bisa diturunkan."
                                                        value={current.aperture ?? ''}
                                                        options={[{ value: '', label: 'Dari kamera' }, ...Object.keys(CANON_AV).map(v => ({ value: v, label: `f/${v}` }))]}
                                                        onChange={(aperture) => change({ ...current, aperture })}
                                                    />
                                                </Nested>
                                            )
                                        })()}
                                        {exposureStatus && <StatusText tone={exposureStatus.tone}>{exposureStatus.text}</StatusText>}
                                        <Help title="Kamera Canon tidak tersambung?">
                                            <ul>
                                                <li>Pastikan kamera di mode PTP, bukan MTP atau Auto.</li>
                                                <li>Tutup aplikasi kamera lain: EOS Utility, dslrBooth, digiCamControl.</li>
                                                <li>Cabut kabel USB, lalu pasang lagi.</li>
                                                <li>Yang didukung: Canon 1300D, 60D, 70D, 80D, 5D, 6D, dan seri R.</li>
                                            </ul>
                                        </Help>
                                    </>
                                )}

                                {config.cameraMode === 'ptp' && cameraConnected && (
                                    <>
                                        <Nested>
                                            {CAMERA_PROPS.map(({ prop, name }) => {
                                                const p = cameraProps[prop]
                                                return (
                                                    <SelectRow
                                                        key={prop}
                                                        title={name}
                                                        disabled={cameraSettingsLoading}
                                                        value={p?.current || ''}
                                                        options={(p?.available.length ? p.available : [p?.current || '']).map(v => ({ value: v, label: v || 'Memuat...' }))}
                                                        onChange={async (v) => {
                                                            setCameraProps(prev => ({ ...prev, [prop]: { available: prev[prop]?.available ?? [], current: v } }))
                                                            await window.api.camera.setProperty(prop, v)
                                                        }}
                                                    />
                                                )
                                            })}
                                        </Nested>
                                        <Row title="Live view kamera" note="Gambar langsung dari sensor, untuk mengecek fokus dan cahaya.">
                                            <Button onClick={loadCameraProps} disabled={cameraSettingsLoading}>Baca ulang setelan</Button>
                                            <Button onClick={liveViewActive ? stopAdminLiveView : startAdminLiveView}>{liveViewActive ? 'Matikan live view' : 'Nyalakan live view'}</Button>
                                        </Row>
                                        {liveViewActive && liveViewUrl && (
                                            <img
                                                key={liveViewKey}
                                                src={`${liveViewUrl}?t=${liveViewKey}`}
                                                alt="Live view kamera"
                                                className={styles.liveView}
                                                onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                                                onLoad={(e) => { e.currentTarget.style.visibility = 'visible' }}
                                            />
                                        )}
                                    </>
                                )}
                                {config.cameraMode === 'ptp' && !cameraConnected && (
                                    <Help title="Persiapan digiCamControl (sekali saja)">
                                        <ol>
                                            <li>Sambungkan kamera lewat USB.</li>
                                            <li>Buka CameraControl.exe dan pastikan kameranya muncul.</li>
                                            <li>Di Settings, Webserver, centang "Use web server".</li>
                                            <li>Tutup lalu buka lagi CameraControl.exe.</li>
                                            <li>Tekan Sambungkan di atas.</li>
                                        </ol>
                                    </Help>
                                )}
                            </Group>
                        )}

                        <Group title="Live view di layar booth">
                            <SelectRow
                                title="Sumber gambar"
                                note="Capture card atau webcam yang tampil di layar."
                                value={config.selectedCameraId || ''}
                                placeholder={isLoadingDevices ? 'Memuat daftar kamera...' : videoDevices.length > 0 ? 'Pilih kamera' : 'Tidak ada kamera ditemukan'}
                                options={videoDevices.map((d, i) => ({ value: d.deviceId, label: d.label || `Kamera ${i + 1}` }))}
                                onChange={(id) => updateConfig({ selectedCameraId: id })}
                                action={<Button onClick={fetchVideoDevices} disabled={isLoadingDevices}>Muat ulang</Button>}
                            />
                            <Row title="Posisi kamera" note="Samakan dengan cara kamera dipasang di booth, supaya live view dan foto tegak." stacked>
                                <Choice
                                    label="Posisi kamera"
                                    look="cards"
                                    value={config.cameraRotation || 0}
                                    options={([[0, 'Normal'], [90, 'Miring 90° ke kanan'], [270, 'Miring 90° ke kiri'], [180, 'Terbalik']] as const).map(([deg, label]) => ({ value: deg, label, art: <CameraTilt deg={deg} /> }))}
                                    onChange={(deg) => updateConfig({ cameraRotation: deg })}
                                />
                            </Row>
                            <RangeRow
                                title="Perbesar live view"
                                note="Membuang pinggiran hitam dari capture card. Hanya tampilan layar, hasil foto tidak berubah."
                                min={1}
                                max={2}
                                step={0.01}
                                value={config.cameraZoom || 1}
                                format={percent}
                                onChange={(v) => updateConfig({ cameraZoom: v })}
                                action={<Button onClick={() => updateConfig({ cameraZoom: 1 })} disabled={(config.cameraZoom || 1) === 1}>Reset</Button>}
                            />
                            <Row title="Lebar gambar" note="Berlaku untuk live view, foto, dan live photo. Pelanggan bisa menggantinya di halaman awal dan saat foto.">
                                <Choice
                                    label="Lebar gambar"
                                    look="bar"
                                    value={isWideView(config.digitalZoom) ? 'wide' : 'default'}
                                    options={[{ value: 'default', label: `Default (${percent(DEFAULT_VIEW_ZOOM)})` }, { value: 'wide', label: `Wide (${percent(WIDE_VIEW_ZOOM)})` }]}
                                    onChange={(v) => updateConfig({ digitalZoom: v === 'wide' ? WIDE_VIEW_ZOOM : DEFAULT_VIEW_ZOOM })}
                                />
                            </Row>
                        </Group>

                        {config.cameraMode !== 'dslr' && (
                            <Group title="Tes kamera" note="Cek live view dan hasil jepretan tanpa mulai sesi. Hasil tes ditampilkan seperti di strip.">
                                <CameraTestPanel />
                            </Group>
                        )}
                    </div>
                )}

                {page === 'printer' && (
                    <div className={styles.page}>
                        <Group title="Cetak">
                            <ToggleRow
                                title="Cetak otomatis"
                                note="Strip langsung dicetak setelah sesi selesai diproses."
                                checked={config.printerEnabled}
                                onChange={(on) => updateConfig({ printerEnabled: on })}
                            />
                            <SelectRow
                                title="Printer"
                                note={availablePrinters.length === 0 ? 'Tidak ada printer terdeteksi di PC ini.' : undefined}
                                disabled={!config.printerEnabled || availablePrinters.length === 0}
                                value={config.printerName || ''}
                                placeholder="Pilih printer"
                                options={availablePrinters.map(p => ({ value: p.name, label: p.isDefault ? `${p.name} (default)` : p.name }))}
                                onChange={(name) => updateConfig({ printerName: name })}
                            />
                            <Row
                                title="Sisa kertas DNP"
                                note={printerPaper
                                    ? `Setara ±${printerPaper.remaining * 2} strip 2 inci. Dibaca dari printer pukul ${new Date(printerPaper.at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}.`
                                    : 'Tidak terbaca. Printer DNP belum tercolok atau menyala, atau printernya bukan DNP.'}
                            >
                                {printerPaper && (
                                    <>
                                        {printerPaper.remaining < 50 && <StatusText tone="error">Segera ganti roll</StatusText>}
                                        <strong className={styles.paper}>{printerPaper.remaining} lembar</strong>
                                    </>
                                )}
                            </Row>
                        </Group>

                        <Group title="Printer bersama" note="Beberapa booth bisa memakai satu printer lewat WiFi atau LAN yang sama.">
                            <Choice
                                label="Printer bersama"
                                value={printMode}
                                options={[
                                    { value: 'local', label: 'Cetak sendiri', note: 'Booth ini mencetak ke printer yang tercolok di PC ini.' },
                                    { value: 'server', label: 'Terima dari booth lain', note: 'Printernya tercolok di PC ini, booth lain mengirim cetakan ke sini.' },
                                    { value: 'client', label: 'Kirim ke booth lain', note: 'Booth ini mengirim cetakan ke PC yang punya printer.' }
                                ]}
                                onChange={(m) => updateConfig({ printServerEnabled: m === 'server', printClientEnabled: m === 'client' })}
                            />
                            {printMode === 'server' && (
                                <>
                                    <Row title="Alamat printer ini" note="Isi alamat ini di booth yang mengirim cetakan."><Address>{lanAddress}</Address></Row>
                                    <Row title="Layar loket di HP staf" note="Link ini berisi kunci akses booth, jangan disebar."><Address>{`${lanAddress}/?k=${lanKey}#/loket`}</Address></Row>
                                </>
                            )}
                            {printMode === 'client' && (
                                <>
                                    <TextRow
                                        title="Alamat PC yang punya printer"
                                        value={config.printServerUrl || ''}
                                        placeholder="http://192.168.1.100:5050"
                                        onChange={(v) => updateConfig({ printServerUrl: v })}
                                        action={<Button onClick={testPrintServer}>Tes koneksi</Button>}
                                    />
                                    {printServerStatus && <StatusText tone={printServerStatus.tone}>{printServerStatus.text}</StatusText>}
                                </>
                            )}
                        </Group>

                        <Group
                            title="Antrean cetak"
                            action={
                                <div className={styles.actions}>
                                    <Button onClick={() => navigate('/loket')}>Buka layar loket</Button>
                                    <Button onClick={fetchPrintData} disabled={isLoadingPrintData}>Muat ulang</Button>
                                </div>
                            }
                        >
                            <Table
                                head={['Nomor', 'Booth', 'Status', 'Jumlah']}
                                empty="Tidak ada yang sedang dicetak."
                                rows={printQueue.map(job => ({
                                    key: job.id,
                                    cells: [job.id, job.sourceDevice || deviceName, job.status === 'PRINTING' ? 'Sedang dicetak' : 'Menunggu', `${job.copies} lembar`]
                                }))}
                            />
                        </Group>

                        <Group title="Riwayat cetak">
                            <Table
                                head={['Waktu', 'Booth', 'Status', 'Jumlah']}
                                empty="Belum ada cetakan."
                                rows={printHistory.slice(0, 50).map(job => ({
                                    key: job.id,
                                    cells: [
                                        new Date(job.createdAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }),
                                        job.sourceDevice || deviceName,
                                        job.status === 'COMPLETED' ? 'Selesai' : <StatusText tone="error">Gagal</StatusText>,
                                        `${job.copies} lembar`
                                    ]
                                }))}
                            />
                        </Group>
                    </div>
                )}

                {page === 'display' && (
                    <div className={styles.page}>
                        <Group title="Layar booth">
                            <Choice
                                label="Layar booth"
                                look="cards"
                                value={config.appOrientation || 'landscape'}
                                options={[
                                    { value: 'portrait', label: 'Portrait, tombol fisik', note: 'Layar tegak dengan tombol 1, 2, 3 di sisi kanan.', art: <OrientationArt mode="portrait" /> },
                                    { value: 'landscape', label: 'Landscape, layar sentuh', note: 'Layar melebar, pelanggan mengetuk layar.', art: <OrientationArt mode="landscape" /> }
                                ]}
                                onChange={(v) => updateConfig({ appOrientation: v })}
                            />
                        </Group>

                        <Group title="Halaman awal">
                            <ToggleRow
                                title="Live kamera"
                                note="Pelanggan melihat dirinya di halaman awal. Latar di bawah ini dipakai kalau live kamera mati."
                                checked={config.homeLiveCamEnabled !== false}
                                onChange={(on) => updateConfig({ homeLiveCamEnabled: on })}
                            />
                            {([['landscape', config.customBgLandscape], ['portrait', config.customBgPortrait]] as const).map(([mode, path]) => (
                                <Row key={mode} title={`Latar ${mode}`} note={path ? path.split(/[\\/]/).pop() : 'Bawaan Sebooth. Bisa diganti gambar atau video.'}>
                                    <Button onClick={() => handleBgUpload(mode)} disabled={!isElectron}>Pilih file</Button>
                                    {path && <Button kind="danger" onClick={() => handleBgClear(mode)}>Hapus</Button>}
                                </Row>
                            ))}
                            {bgError && <StatusText tone="error">{bgError}</StatusText>}
                            <ToggleRow
                                title="Animasi latar"
                                note="Bentuk abstrak yang bergerak pelan di belakang logo."
                                checked={art.enabled}
                                onChange={(on) => setArt({ enabled: on })}
                            />
                            {art.enabled && (
                                <div className={styles.artEditor}>
                                    <div className={styles.artPreview} style={{ aspectRatio: config.appOrientation === 'portrait' ? '9 / 16' : '16 / 9' }}>
                                        <AmbientArt settings={art} />
                                    </div>
                                    <Nested>
                                        <Row title="Bentuk">
                                            <Choice
                                                label="Bentuk animasi"
                                                look="bar"
                                                value={art.style}
                                                options={[{ value: 'aurora', label: 'Aurora' }, { value: 'shapes', label: 'Geometri' }, { value: 'waves', label: 'Gelombang' }]}
                                                onChange={(style) => setArt({ style })}
                                            />
                                        </Row>
                                        <Row title="Warna">
                                            <select
                                                className={styles.palette}
                                                aria-label="Paket warna"
                                                value={AMBIENT_PALETTES.find(p => p.colors.join() === art.colors.join())?.name ?? ''}
                                                onChange={(e) => {
                                                    const next = AMBIENT_PALETTES.find(p => p.name === e.target.value)
                                                    if (next) setArt({ colors: next.colors })
                                                }}
                                            >
                                                <option value="" disabled>Warna sendiri</option>
                                                {AMBIENT_PALETTES.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
                                            </select>
                                            {art.colors.map((c, i) => (
                                                <input
                                                    key={i}
                                                    type="color"
                                                    className={styles.swatch}
                                                    aria-label={`Warna ${i + 1}`}
                                                    value={c}
                                                    onChange={(e) => {
                                                        const next = [...art.colors] as [string, string, string]
                                                        next[i] = e.target.value
                                                        setArt({ colors: next })
                                                    }}
                                                />
                                            ))}
                                        </Row>
                                        <RangeRow title="Kecepatan" min={0.25} max={2} step={0.05} value={art.speed} format={(v) => `${v.toFixed(2)}x`} onChange={(speed) => setArt({ speed })} />
                                        <RangeRow title="Kepekatan" min={0.1} max={1} step={0.05} value={art.opacity} format={percent} onChange={(opacity) => setArt({ opacity })} />
                                        <RangeRow title="Kepekatan di atas latar sendiri" min={0} max={1} step={0.05} value={art.liveOpacity} format={percent} onChange={(liveOpacity) => setArt({ liveOpacity })} />
                                    </Nested>
                                </div>
                            )}
                        </Group>

                        <Group title="Tombol fisik" note="Hanya dipakai di booth portrait.">
                            <ToggleRow
                                title="Panduan tombol di tepi layar"
                                note="Menunjukkan fungsi tombol 1, 2, 3 di setiap halaman. Tombol 3 selalu berarti lanjut."
                                checked={config.buttonRailEnabled !== false}
                                onChange={(on) => updateConfig({ buttonRailEnabled: on })}
                            />
                            {config.buttonRailEnabled !== false && isElectron && (
                                <Row title="Sejajarkan di layar booth" note="Tekan tombol asli, lalu geser angkanya sampai lurus. Lakukan sekali setiap booth dipasang.">
                                    <Button onClick={() => setRailCalibrating(true)}>Sejajarkan</Button>
                                </Row>
                            )}
                            {railCalibrating && (
                                <RailCalibrator
                                    positions={railPositions}
                                    onChange={(next) => updateConfig({ buttonRailPositions: next })}
                                    onClose={() => setRailCalibrating(false)}
                                />
                            )}
                            {config.buttonRailEnabled !== false && (
                                <div className={styles.artEditor}>
                                    <div className={styles.railPreview}><RailArt positions={railPositions} /></div>
                                    <Nested>
                                        {[0, 1, 2].map((i) => (
                                            <RangeRow
                                                key={i}
                                                title={`Posisi tombol ${i + 1}`}
                                                note={i === 0 ? 'Geser sampai sejajar dengan tombol asli di samping layar.' : undefined}
                                                min={5}
                                                max={95}
                                                value={railPositions[i]}
                                                format={(v) => `${v}%`}
                                                onChange={(v) => {
                                                    const next = [...railPositions] as [number, number, number]
                                                    next[i] = v
                                                    updateConfig({ buttonRailPositions: next })
                                                }}
                                            />
                                        ))}
                                    </Nested>
                                </div>
                            )}
                        </Group>

                        <Group title="Maskot" note="Hanya dipakai di layar sentuh.">
                            <ToggleRow
                                title="Maskot asisten"
                                note="Bisa diketuk untuk tips, dan menyapa kalau pelanggan diam sekitar 10 detik. Kalau mati, maskot hanya hiasan."
                                checked={!!config.mascotAssistant}
                                onChange={(on) => updateConfig({ mascotAssistant: on })}
                            />
                        </Group>
                    </div>
                )}

                {page === 'system' && (
                    <div className={styles.page}>
                        <Group title="Identitas booth">
                            <TextRow title="Nama booth" note="Muncul di antrean cetak dan layar loket." value={config.deviceName ?? 'Booth A'} placeholder="Booth A" onChange={(v) => updateConfig({ deviceName: v })} />
                            <TextRow title="Kode booth" note={`Awalan nomor loket di mode konser, misalnya ${boothCode}-024.`} maxLength={4} value={config.boothCode ?? 'B1'} placeholder="B1" onChange={(v) => updateConfig({ boothCode: v.toUpperCase() })} />
                        </Group>
                        <Group title="PC booth">
                            <ToggleRow
                                title="Buka otomatis saat PC menyala"
                                note="Sebooth terbuka sendiri setelah Windows login. Hanya berlaku di aplikasi yang sudah di-install."
                                checked={config.autoStart || false}
                                onChange={(on) => updateConfig({ autoStart: on })}
                            />
                            {isElectron && (
                                <Row title="Pantau dari HP" note="Lihat sesi dan cetak ulang dari HP di WiFi yang sama. Link ini berisi kunci akses booth, jangan disebar.">
                                    <Address>{`${lanAddress}/monitor?k=${lanKey}`}</Address>
                                </Row>
                            )}
                        </Group>
                    </div>
                )}

                {page === 'frames' && (
                    <div className={styles.frames}>
                        <aside className={styles.frameList}>
                            <div className={styles.panelHead}>
                                <h2>{frames.length} frame</h2>
                                <Button kind="main" onClick={handleFrameUpload} disabled={!isElectron}>Tambah</Button>
                            </div>
                            <div className={styles.frameItems}>
                                {frames.map(frame => {
                                    // Same numbering as the customer FrameSelection carousel
                                    const number = shownFrames.indexOf(frame) + 1
                                    return (
                                        <button
                                            key={frame.id}
                                            type="button"
                                            className={styles.frameItem}
                                            aria-current={frame.id === selectedFrameId || undefined}
                                            data-hidden={number === 0 || undefined}
                                            onClick={() => setSelectedFrameId(frame.id)}
                                        >
                                            <span className={styles.thumb}><img src={overlaySrc(frame.overlayPath)} alt="" /></span>
                                            <span className={styles.frameInfo}>
                                                <strong>{frame.name}</strong>
                                                <span>{number > 0 ? `Nomor ${number}` : 'Disembunyikan'}, {frame.slots.length} slot</span>
                                            </span>
                                        </button>
                                    )
                                })}
                                {frames.length === 0 && <p className={styles.hint}>Belum ada frame. Tambahkan gambar PNG yang area fotonya transparan.</p>}
                            </div>
                        </aside>

                        <div className={styles.canvasEditor}>
                            {selectedFrame ? (
                                <>
                                    <div className={styles.canvasWrapper}>
                                        <div
                                            ref={canvasRef}
                                            className={styles.canvas}
                                            style={{
                                                aspectRatio: `${selectedFrame.canvasWidth} / ${selectedFrame.canvasHeight}`,
                                                cursor: draggedSlotId ? 'grabbing' : 'default',
                                                '--ratio': selectedFrame.canvasWidth / selectedFrame.canvasHeight,
                                                '--zoom': canvasZoom
                                            } as React.CSSProperties}
                                            onMouseMove={handleCanvasMouseMove}
                                            onMouseUp={handleCanvasMouseUp}
                                            onMouseLeave={handleCanvasMouseUp}
                                        >
                                            <img src={overlaySrc(selectedFrame.overlayPath)} alt="" className={styles.frameOverlay} />

                                            {selectedFrame.slots.map((slot, index) => (
                                                <div
                                                    key={slot.id}
                                                    className={`${styles.slot} ${draggedSlotId === slot.id ? styles.dragging : ''} ${selectedSlotId === slot.id ? styles.selected : ''}`}
                                                    style={{
                                                        ...slotBox(slot, selectedFrame),
                                                        transform: `rotate(${slot.rotation}deg)`,
                                                        cursor: dragMode === 'move' && draggedSlotId === slot.id ? 'grabbing' : 'grab'
                                                    }}
                                                    onMouseDown={(e) => handleSlotMouseDown(slot.id, e)}
                                                >
                                                    <span className={styles.slotNumber}>{getSlotDisplayNumber(slot, index)}</span>
                                                    <div className={styles.rotateHandle} onMouseDown={(e) => handleRotateMouseDown(slot.id, e)} title="Tarik untuk memutar" />
                                                    {CORNERS.map(corner => (
                                                        <div key={corner} className={`${styles.resizeHandle} ${styles[corner]}`} onMouseDown={(e) => handleResizeMouseDown(slot.id, corner, e)} />
                                                    ))}
                                                </div>
                                            ))}

                                            {getQRSlots(selectedFrame).filter(slot => slot.enabled).map((slot, index) => (
                                                <div
                                                    key={slot.id}
                                                    className={`${styles.slot} ${styles.qrSlot} ${draggedSlotId === slot.id ? styles.dragging : ''} ${selectedSlotId === slot.id ? styles.selected : ''}`}
                                                    style={{
                                                        ...slotBox(slot, selectedFrame),
                                                        cursor: dragMode === 'move' && draggedSlotId === slot.id ? 'grabbing' : 'grab'
                                                    }}
                                                    onMouseDown={(e) => handleQRSlotMouseDown(slot.id, e)}
                                                >
                                                    <span className={styles.slotNumber}>QR {index + 1}</span>
                                                    {CORNERS.map(corner => (
                                                        <div key={corner} className={`${styles.resizeHandle} ${styles[corner]}`} onMouseDown={(e) => handleQRResizeMouseDown(slot.id, corner, e)} />
                                                    ))}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                    <div className={styles.zoom}>
                                        <Button onClick={handleZoomOut} aria-label="Perkecil">−</Button>
                                        <span>{percent(canvasZoom)}</span>
                                        <Button onClick={handleZoomIn} aria-label="Perbesar">+</Button>
                                        <Button onClick={handleZoomReset} disabled={canvasZoom === 1}>Pas layar</Button>
                                    </div>
                                </>
                            ) : (
                                <p className={styles.hint}>Pilih frame di daftar, atau tambahkan yang baru.</p>
                            )}
                        </div>

                        {selectedFrame && (
                            <aside className={styles.slotPanel}>
                                <section>
                                    <label className={styles.field}>
                                        Nama
                                        <input value={selectedFrame.name} onChange={(e) => updateFrame(selectedFrame.id, { name: e.target.value })} />
                                    </label>
                                    <div className={styles.fieldGrid}>
                                        <label className={styles.field}>
                                            Lebar kanvas
                                            <input type="number" value={selectedFrame.canvasWidth} onChange={(e) => updateFrame(selectedFrame.id, { canvasWidth: parseInt(e.target.value) })} />
                                        </label>
                                        <label className={styles.field}>
                                            Tinggi kanvas
                                            <input type="number" value={selectedFrame.canvasHeight} onChange={(e) => updateFrame(selectedFrame.id, { canvasHeight: parseInt(e.target.value) })} />
                                        </label>
                                    </div>
                                    <ToggleRow
                                        title="Tampil ke pelanggan"
                                        note={config.activeFrameIds.length === 0 ? 'Belum ada frame yang dipilih, jadi semuanya tampil.' : undefined}
                                        checked={config.activeFrameIds.includes(selectedFrame.id)}
                                        onChange={handleSetActive}
                                    />
                                </section>

                                <section>
                                    <div className={styles.panelHead}>
                                        <h2>Slot foto</h2>
                                        <Button onClick={handleAddSlot}>Tambah</Button>
                                    </div>
                                    {selectedFrame.slots.map((slot, index) => (
                                        <div key={slot.id} className={styles.slotItem} data-open={selectedSlotId === slot.id || undefined}>
                                            <button type="button" aria-expanded={selectedSlotId === slot.id} onClick={() => setSelectedSlotId(selectedSlotId === slot.id ? null : slot.id)}>
                                                <span>Foto {getSlotDisplayNumber(slot, index)}{slot.duplicateOfSlotId ? ' (sama)' : ''}</span>
                                                <span>{Math.round(slot.width)} × {Math.round(slot.height)}</span>
                                            </button>
                                            {selectedSlotId === slot.id && (
                                                <div className={styles.slotDetails}>
                                                    <BoxFields box={slot} min={[100, 75]} onChange={(patch) => updateSlot(selectedFrame.id, slot.id, patch)} />
                                                    <div className={styles.fieldGrid}>
                                                        <label className={styles.field}>
                                                            Putar (derajat)
                                                            <input type="number" value={Math.round(slot.rotation)} onChange={(e) => updateSlot(selectedFrame.id, slot.id, { rotation: parseInt(e.target.value) || 0 })} />
                                                        </label>
                                                        <label className={styles.field}>
                                                            Isi foto
                                                            <select value={slot.duplicateOfSlotId || ''} onChange={(e) => updateSlot(selectedFrame.id, slot.id, { duplicateOfSlotId: e.target.value || undefined })}>
                                                                <option value="">Foto baru</option>
                                                                {selectedFrame.slots.filter(s => s.id !== slot.id && !s.duplicateOfSlotId).map(s => (
                                                                    <option key={s.id} value={s.id}>Sama dengan foto {getSlotDisplayNumber(s, 0)}</option>
                                                                ))}
                                                            </select>
                                                        </label>
                                                    </div>
                                                    <Button onClick={() => handleDuplicateSlot(slot.id, true)}>Duplikat, foto yang sama</Button>
                                                    <Button onClick={() => handleDuplicateSlot(slot.id, false)}>Duplikat, foto baru</Button>
                                                    <Button kind="danger" onClick={() => { deleteSlot(selectedFrame.id, slot.id); setSelectedSlotId(null) }}>Hapus slot</Button>
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                    {selectedFrame.slots.length === 0
                                        ? <p className={styles.hint}>Belum ada slot. Tambahkan satu per foto, atau pakai deteksi otomatis di chroma key.</p>
                                        : <Button kind="danger" onClick={handleClearAllSlots}>Hapus semua slot</Button>}
                                </section>

                                <section>
                                    <div className={styles.panelHead}>
                                        <h2>Slot QR</h2>
                                        <Button onClick={() => addQRSlot(selectedFrame.id)}>Tambah</Button>
                                    </div>
                                    {getQRSlots(selectedFrame).map((slot, index) => (
                                        <div key={slot.id} className={styles.slotItem} data-open={selectedSlotId === slot.id || undefined}>
                                            <button type="button" aria-expanded={selectedSlotId === slot.id} onClick={() => setSelectedSlotId(selectedSlotId === slot.id ? null : slot.id)}>
                                                <span>QR {index + 1}</span>
                                                <span>{Math.round(slot.width)} × {Math.round(slot.height)}</span>
                                            </button>
                                            {selectedSlotId === slot.id && (
                                                <div className={styles.slotDetails}>
                                                    <BoxFields box={slot} min={[50, 50]} onChange={(patch) => patchQRSlot(slot.id, patch)} />
                                                    <Button
                                                        kind="danger"
                                                        onClick={() => {
                                                            // The old single-QR format has no row to delete: switching it off removes it
                                                            if (slot.id === 'legacy-qr') patchQRSlot(slot.id, { enabled: false })
                                                            else deleteQRSlot(selectedFrame.id, slot.id)
                                                            setSelectedSlotId(null)
                                                        }}
                                                    >
                                                        Hapus slot QR
                                                    </Button>
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </section>

                                <section>
                                    <div className={styles.panelHead}>
                                        <h2>Chroma key</h2>
                                        <Button onClick={() => setIsChromaModalOpen(true)}>{selectedFrame.chromaKey?.enabled ? 'Ubah' : 'Atur'}</Button>
                                    </div>
                                    <p className={styles.hint}>
                                        {selectedFrame.chromaKey?.enabled
                                            ? <>Warna <span className={styles.keyColor} style={{ background: selectedFrame.chromaKey.color }} /> {selectedFrame.chromaKey.color} dibuat transparan, toleransi {selectedFrame.chromaKey.tolerance}%.</>
                                            : 'Buat area foto yang masih berwarna (misalnya hijau) jadi transparan.'}
                                    </p>
                                </section>

                                <section>
                                    <Button onClick={() => exportFrameBundle(selectedFrame)}>Ekspor untuk website</Button>
                                    <p className={styles.hint}>Satu file untuk di-upload di sebooth.in, lalu dipasang ke booth lain dari sana.</p>
                                    {frameExportError && <StatusText tone="error">{frameExportError}</StatusText>}
                                    <Button kind="danger" onClick={handleDeleteFrame}>Hapus frame</Button>
                                </section>
                            </aside>
                        )}
                    </div>
                )}
            </main>

            <ConfirmBackHomeModal
                isOpen={isConfirmModalOpen}
                onClose={() => setIsConfirmModalOpen(false)}
                onConfirm={() => {
                    endSession()
                    navigate('/')
                }}
            />

            {isChromaModalOpen && selectedFrame && (
                <ChromaKeyModal
                    isOpen={isChromaModalOpen}
                    frame={selectedFrame}
                    onClose={() => setIsChromaModalOpen(false)}
                    onApply={handleApplyChromaKey}
                    onRevertToOriginal={handleRevertChromaKey}
                />
            )}
        </motion.div>
    )
}

export default AdminDashboard
