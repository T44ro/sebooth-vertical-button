import React, { useState, useEffect, useRef, useCallback } from 'react'
import { FrameConfig, PhotoSlot, ChromaKeyConfig } from '@shared/types'
import {
    hexToRgb,
    rgbToHex,
    applyChromaKeyToImageData,
    detectPhotoSlotsFromImageData
} from '../../lib/chromaKey'
import { apiHelper } from '../../lib/apiHelper'
import { Button, Choice, Group, RangeRow, StatusText, ToggleRow } from '../Settings/Settings'
import styles from './ChromaKeyModal.module.css'

interface ChromaKeyModalProps {
    isOpen: boolean
    frame: FrameConfig
    onClose: () => void
    onApply: (params: {
        newOverlayPath: string
        originalOverlayPath: string
        chromaKeyConfig: ChromaKeyConfig
        detectedSlots?: PhotoSlot[]
    }) => Promise<void>
    onRevertToOriginal?: () => Promise<void>
}

const PRESET_COLORS = [
    { label: 'Hijau', color: '#00FF00' },
    { label: 'Magenta', color: '#FF00FF' },
    { label: 'Biru', color: '#0000FF' },
    { label: 'Putih', color: '#FFFFFF' },
    { label: 'Hitam', color: '#000000' }
]

export const ChromaKeyModal: React.FC<ChromaKeyModalProps> = ({
    isOpen,
    frame,
    onClose,
    onApply,
    onRevertToOriginal
}) => {
    // Determine the source image path (use original unkeyed image if available)
    const sourceImagePath = frame.originalOverlayPath || frame.overlayPath

    const [keyColor, setKeyColor] = useState<string>(frame.chromaKey?.color || '#00FF00')
    const [tolerance, setTolerance] = useState<number>(frame.chromaKey?.tolerance ?? 35)
    const [smoothness, setSmoothness] = useState<number>(frame.chromaKey?.smoothness ?? 10)
    const [invert, setInvert] = useState<boolean>(false)

    const [isEyedropperActive, setIsEyedropperActive] = useState<boolean>(false)
    const [showSamplePhotos, setShowSamplePhotos] = useState<boolean>(true)
    const [showSlotOutlines, setShowSlotOutlines] = useState<boolean>(true)
    const [replaceSlots, setReplaceSlots] = useState<boolean>(frame.slots.length === 0)

    const [detectedSlots, setDetectedSlots] = useState<PhotoSlot[]>([])
    const [hoveredColor, setHoveredColor] = useState<string | null>(null)
    const [mousePos, setMousePos] = useState<{ x: number; y: number } | null>(null)
    const [isProcessing, setIsProcessing] = useState<boolean>(false)
    const [isSaving, setIsSaving] = useState<boolean>(false)
    const [zoom, setZoom] = useState<number>(1)
    const [error, setError] = useState('')

    // Canvas references
    const previewCanvasRef = useRef<HTMLCanvasElement | null>(null)
    const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null)
    const originalImageRef = useRef<HTMLImageElement | null>(null)
    const originalImageDataRef = useRef<ImageData | null>(null)
    const animFrameRef = useRef<number | null>(null)

    // Format safe image source URL
    const getSafeSrc = (filePath: string): string => {
        if (!filePath) return ''
        if (filePath.startsWith('data:') || filePath.startsWith('http://') || filePath.startsWith('https://')) {
            return filePath
        }
        const normalized = filePath.replace(/\\/g, '/')
        return normalized.startsWith('file:///') ? normalized : `file:///${normalized.replace(/^file:\/\//, '')}`
    }

    // Load original image once
    useEffect(() => {
        if (!isOpen || !sourceImagePath) return

        const img = new Image()
        img.crossOrigin = 'anonymous'
        img.onload = () => {
            originalImageRef.current = img

            // Create offscreen canvas with original image natural dimensions
            const offscreen = document.createElement('canvas')
            offscreen.width = img.naturalWidth || frame.canvasWidth || 1200
            offscreen.height = img.naturalHeight || frame.canvasHeight || 1800
            const ctx = offscreen.getContext('2d', { willReadFrequently: true })

            if (ctx) {
                ctx.drawImage(img, 0, 0, offscreen.width, offscreen.height)
                originalImageDataRef.current = ctx.getImageData(0, 0, offscreen.width, offscreen.height)
                offscreenCanvasRef.current = offscreen
                processChromaKey()
            }
        }
        img.onerror = (e) => {
            console.error('Failed to load frame image for chroma key:', e)
        }
        img.src = getSafeSrc(sourceImagePath)

        return () => {
            originalImageRef.current = null
            originalImageDataRef.current = null
            offscreenCanvasRef.current = null
            if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
        }
    }, [isOpen, sourceImagePath])

    // Core chroma key processing & render
    const processChromaKey = useCallback(() => {
        const offscreen = offscreenCanvasRef.current
        const origImageData = originalImageDataRef.current
        const previewCanvas = previewCanvasRef.current

        if (!offscreen || !origImageData || !previewCanvas) return

        setIsProcessing(true)

        if (animFrameRef.current) {
            cancelAnimationFrame(animFrameRef.current)
        }

        animFrameRef.current = requestAnimationFrame(() => {
            try {
                const offCtx = offscreen.getContext('2d')
                if (!offCtx) return

                // Create a clone of the original ImageData
                const keyedImageData = new ImageData(
                    new Uint8ClampedArray(origImageData.data),
                    origImageData.width,
                    origImageData.height
                )

                // Apply chroma key algorithm
                applyChromaKeyToImageData(origImageData, keyedImageData, {
                    keyColor,
                    tolerance,
                    smoothness,
                    invert
                })

                // Put back to offscreen canvas
                offCtx.putImageData(keyedImageData, 0, 0)

                // Auto-detect slots from the transparent regions
                const foundSlots = detectPhotoSlotsFromImageData(
                    keyedImageData,
                    frame.canvasWidth,
                    frame.canvasHeight
                )
                setDetectedSlots(foundSlots)

                // Render onto the visible preview canvas
                renderPreviewCanvas(offscreen, foundSlots)
            } finally {
                setIsProcessing(false)
            }
        })
    }, [keyColor, tolerance, smoothness, invert, frame.canvasWidth, frame.canvasHeight, showSamplePhotos, showSlotOutlines])

    // Trigger processChromaKey when parameters change
    useEffect(() => {
        if (originalImageDataRef.current) {
            processChromaKey()
        }
    }, [processChromaKey])

    // Render onto preview canvas
    const renderPreviewCanvas = (offscreen: HTMLCanvasElement, currentDetectedSlots: PhotoSlot[]) => {
        const canvas = previewCanvasRef.current
        if (!canvas) return
        const ctx = canvas.getContext('2d')
        if (!ctx) return

        // Set preview canvas dimensions matching the frame
        canvas.width = offscreen.width
        canvas.height = offscreen.height

        // Clear canvas
        ctx.clearRect(0, 0, canvas.width, canvas.height)

        // Slots to show
        const activeSlots = currentDetectedSlots.length > 0 ? currentDetectedSlots : frame.slots

        // 1. Draw Sample Photos underneath the transparent holes if toggled
        if (showSamplePhotos && activeSlots.length > 0) {
            // White backdrop behind photos
            ctx.fillStyle = '#FFFFFF'
            ctx.fillRect(0, 0, canvas.width, canvas.height)

            // Scale factor if canvas dimensions differ from offscreen
            const scaleX = offscreen.width / frame.canvasWidth
            const scaleY = offscreen.height / frame.canvasHeight

            const sampleGradients = [
                ['#3a7bd5', '#3a6073'],
                ['#ff512f', '#dd2476'],
                ['#11998e', '#38ef7d'],
                ['#834d9b', '#d04b71'],
                ['#f857a6', '#ff5858'],
                ['#4facfe', '#00f2fe']
            ]

            activeSlots.forEach((slot, idx) => {
                const sx = slot.x * scaleX
                const sy = slot.y * scaleY
                const sw = slot.width * scaleX
                const sh = slot.height * scaleY

                ctx.save()
                ctx.translate(sx + sw / 2, sy + sh / 2)
                ctx.rotate((slot.rotation * Math.PI) / 180)

                // Fill with stylish photo gradient
                const gradColors = sampleGradients[idx % sampleGradients.length]
                const grad = ctx.createLinearGradient(-sw / 2, -sh / 2, sw / 2, sh / 2)
                grad.addColorStop(0, gradColors[0])
                grad.addColorStop(1, gradColors[1])
                ctx.fillStyle = grad
                ctx.fillRect(-sw / 2, -sh / 2, sw, sh)

                // Decorative camera / person silhouette icon in slot
                ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
                ctx.font = `bold ${Math.max(18, Math.round(sw * 0.08))}px sans-serif`
                ctx.textAlign = 'center'
                ctx.textBaseline = 'middle'
                ctx.fillText(`Foto ${idx + 1}`, 0, -sh * 0.05)

                ctx.font = `${Math.max(12, Math.round(sw * 0.045))}px sans-serif`
                ctx.fillStyle = 'rgba(255, 255, 255, 0.75)'
                ctx.fillText(`${Math.round(slot.width)} × ${Math.round(slot.height)}`, 0, sh * 0.1)

                ctx.restore()
            })
        }

        // 2. Draw the Chroma-Keyed Frame Overlay on top
        ctx.drawImage(offscreen, 0, 0)

        // 3. Draw Slot Outlines & Numbers on top if enabled
        if (showSlotOutlines && activeSlots.length > 0) {
            const scaleX = offscreen.width / frame.canvasWidth
            const scaleY = offscreen.height / frame.canvasHeight

            activeSlots.forEach((slot, idx) => {
                const sx = slot.x * scaleX
                const sy = slot.y * scaleY
                const sw = slot.width * scaleX
                const sh = slot.height * scaleY

                ctx.save()
                ctx.translate(sx + sw / 2, sy + sh / 2)
                ctx.rotate((slot.rotation * Math.PI) / 180)

                // Dashed border
                ctx.strokeStyle = '#fe6b00'
                ctx.lineWidth = 3
                ctx.setLineDash([8, 6])
                ctx.strokeRect(-sw / 2, -sh / 2, sw, sh)

                // Badge top-left
                const badgeW = 60
                const badgeH = 24
                ctx.fillStyle = '#fe6b00'
                ctx.fillRect(-sw / 2, -sh / 2, badgeW, badgeH)

                ctx.fillStyle = '#FFFFFF'
                ctx.font = 'bold 12px sans-serif'
                ctx.textAlign = 'center'
                ctx.textBaseline = 'middle'
                ctx.fillText(`Slot ${idx + 1}`, -sw / 2 + badgeW / 2, -sh / 2 + badgeH / 2)

                ctx.restore()
            })
        }
    }

    // Handle mouse move on canvas (for eyedropper magnifier)
    const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!isEyedropperActive || !previewCanvasRef.current || !originalImageDataRef.current) return

        const canvas = previewCanvasRef.current
        const rect = canvas.getBoundingClientRect()
        const clientX = e.clientX - rect.left
        const clientY = e.clientY - rect.top

        // Scale coordinates to natural image resolution
        const scaleX = canvas.width / rect.width
        const scaleY = canvas.height / rect.height
        const imgX = Math.floor(clientX * scaleX)
        const imgY = Math.floor(clientY * scaleY)

        const origData = originalImageDataRef.current
        if (imgX >= 0 && imgX < origData.width && imgY >= 0 && imgY < origData.height) {
            const idx = (imgY * origData.width + imgX) * 4
            const r = origData.data[idx]
            const g = origData.data[idx + 1]
            const b = origData.data[idx + 2]
            const hex = rgbToHex(r, g, b)
            setHoveredColor(hex)
            setMousePos({ x: e.clientX, y: e.clientY })
        }
    }

    // Handle canvas click (eyedropper pick)
    const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!isEyedropperActive || !previewCanvasRef.current || !originalImageDataRef.current) return

        const canvas = previewCanvasRef.current
        const rect = canvas.getBoundingClientRect()
        const clientX = e.clientX - rect.left
        const clientY = e.clientY - rect.top

        const scaleX = canvas.width / rect.width
        const scaleY = canvas.height / rect.height
        const imgX = Math.floor(clientX * scaleX)
        const imgY = Math.floor(clientY * scaleY)

        const origData = originalImageDataRef.current
        if (imgX >= 0 && imgX < origData.width && imgY >= 0 && imgY < origData.height) {
            const idx = (imgY * origData.width + imgX) * 4
            const r = origData.data[idx]
            const g = origData.data[idx + 1]
            const b = origData.data[idx + 2]
            const selectedHex = rgbToHex(r, g, b)

            setKeyColor(selectedHex)
            setIsEyedropperActive(false)
            setHoveredColor(null)
            setMousePos(null)
        }
    }

    // Apply & Save
    const handleSave = async () => {
        if (!offscreenCanvasRef.current) return

        setIsSaving(true)
        setError('')
        try {
            // Render clean chroma-keyed PNG without sample photos or outline overlays
            const offscreen = offscreenCanvasRef.current
            const pngDataUrl = offscreen.toDataURL('image/png')
            const filename = `frame_${frame.id}_keyed_${Date.now()}.png`

            // Save via apiHelper (handles both Electron IPC and Remote HTTP)
            const savedPath = await apiHelper.saveFrameOverlay(pngDataUrl, filename)
            if (!savedPath) {
                setError('Gambar frame gagal disimpan. Coba lagi.')
                return
            }

            const originalPath = frame.originalOverlayPath || frame.overlayPath

            const chromaKeyConfig: ChromaKeyConfig = {
                enabled: true,
                color: keyColor,
                tolerance,
                smoothness,
                originalOverlayPath: originalPath,
                detectedSlotsCount: detectedSlots.length
            }

            await onApply({
                newOverlayPath: savedPath,
                originalOverlayPath: originalPath,
                chromaKeyConfig,
                detectedSlots: replaceSlots && detectedSlots.length > 0 ? detectedSlots : undefined
            })

            onClose()
        } catch (err: any) {
            console.error('Error saving chroma key frame:', err)
            setError(`Gagal menyimpan: ${err.message || 'tidak ada keterangan'}`)
        } finally {
            setIsSaving(false)
        }
    }

    // Revert to original
    const handleRevert = async () => {
        if (window.confirm('Kembalikan frame ke gambar asli sebelum chroma key?')) {
            if (onRevertToOriginal) {
                await onRevertToOriginal()
                onClose()
            }
        }
    }

    if (!isOpen) return null

    return (
        <div className={styles.overlay} onClick={onClose}>
            <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="chroma-title" onClick={(e) => e.stopPropagation()}>
                <header className={styles.head}>
                    <h2 id="chroma-title">Chroma key {frame.name}</h2>
                    <p>Satu warna di frame dibuat transparan, supaya foto pelanggan terlihat di belakangnya.</p>
                </header>

                <div className={styles.preview}>
                    <div className={styles.canvasWrap}>
                        <canvas
                            ref={previewCanvasRef}
                            className={styles.canvas}
                            style={{
                                '--ratio': frame.canvasWidth / frame.canvasHeight,
                                '--zoom': zoom,
                                cursor: isEyedropperActive ? 'crosshair' : undefined
                            } as React.CSSProperties}
                            onMouseMove={handleCanvasMouseMove}
                            onClick={handleCanvasClick}
                            onMouseLeave={() => { setHoveredColor(null); setMousePos(null) }}
                        />
                    </div>
                    <div className={styles.zoom}>
                        <Button onClick={() => setZoom(prev => Math.max(0.5, prev - 0.25))} aria-label="Perkecil">−</Button>
                        <span>{Math.round(zoom * 100)}%</span>
                        <Button onClick={() => setZoom(prev => Math.min(2.5, prev + 0.25))} aria-label="Perbesar">+</Button>
                        <Button onClick={() => setZoom(1)} disabled={zoom === 1}>Pas layar</Button>
                    </div>
                </div>

                <aside className={styles.side}>
                    <Group title="Warna yang dibuat transparan">
                        <Choice
                            label="Warna yang dibuat transparan"
                            look="bar"
                            value={keyColor.toUpperCase()}
                            options={PRESET_COLORS.map(p => ({ value: p.color, label: p.label }))}
                            onChange={setKeyColor}
                        />
                        <div className={styles.picker}>
                            <input type="color" aria-label="Warna lain" value={/^#[0-9a-f]{6}$/i.test(keyColor) ? keyColor : '#000000'} onChange={(e) => setKeyColor(e.target.value.toUpperCase())} />
                            <input aria-label="Kode warna" value={keyColor} onChange={(e) => setKeyColor(e.target.value.toUpperCase())} placeholder="#00FF00" />
                            <Button onClick={() => setIsEyedropperActive(!isEyedropperActive)} aria-pressed={isEyedropperActive}>
                                {isEyedropperActive ? 'Klik warnanya' : 'Pipet'}
                            </Button>
                        </div>
                    </Group>

                    <Group title="Ketelitian">
                        <RangeRow title="Toleransi" note="Naikkan kalau warnanya masih tersisa di area foto." min={1} max={100} value={tolerance} format={(v) => `${v}%`} onChange={setTolerance} />
                        <RangeRow title="Kehalusan tepi" note="Menghilangkan tepi kasar di sekitar area foto." min={0} max={50} value={smoothness} format={(v) => `${v}%`} onChange={setSmoothness} />
                        <ToggleRow title="Balik pilihan" note="Semua warna lain yang dibuat transparan." checked={invert} onChange={setInvert} />
                    </Group>

                    <Group title="Slot foto" note={detectedSlots.length > 0 ? `${detectedSlots.length} area foto ditemukan otomatis.` : 'Belum ada area foto yang ditemukan.'}>
                        <ToggleRow
                            title="Pakai area itu sebagai slot"
                            note="Mengganti semua slot foto di frame ini."
                            disabled={detectedSlots.length === 0}
                            checked={replaceSlots}
                            onChange={setReplaceSlots}
                        />
                        <ToggleRow title="Tampilkan garis slot" checked={showSlotOutlines} onChange={setShowSlotOutlines} />
                        <ToggleRow title="Tampilkan foto contoh" checked={showSamplePhotos} onChange={setShowSamplePhotos} />
                    </Group>
                </aside>

                <footer className={styles.foot}>
                    {frame.chromaKey?.enabled && frame.originalOverlayPath && <Button kind="danger" onClick={handleRevert}>Kembalikan gambar asli</Button>}
                    {error && <StatusText tone="error">{error}</StatusText>}
                    <span />
                    <Button onClick={onClose} disabled={isSaving}>Batal</Button>
                    <Button kind="main" onClick={handleSave} disabled={isSaving || isProcessing}>{isSaving ? 'Menyimpan...' : 'Simpan frame'}</Button>
                </footer>
            </div>

            {isEyedropperActive && hoveredColor && mousePos && (
                <div className={styles.loupe} style={{ left: mousePos.x, top: mousePos.y }}>
                    <span style={{ background: hoveredColor }} />
                    {hoveredColor}
                </div>
            )}
        </div>
    )
}
