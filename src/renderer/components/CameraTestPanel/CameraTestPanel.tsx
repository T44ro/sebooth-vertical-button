import { useEffect, useRef, useState } from 'react'
import { useAppConfig } from '../../stores'
import { Button, Choice, Row, StatusText, type Status } from '../Settings/Settings'

type Shot = { processed: string | null; original: string; ms: number }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Admin → Camera: live preview from the capture card (or webcam / camera EVF) and a test shot shown
 * as it will look on the strip, so the camera can be checked without starting a session.
 * Live view is left running on stop, like CaptureSession: dropping the camera mirror turns the HDMI feed to noise.
 */
export function CameraTestPanel(): JSX.Element {
    const { config } = useAppConfig()
    const videoRef = useRef<HTMLVideoElement>(null)
    const streamRef = useRef<MediaStream | null>(null)
    const evfTimer = useRef<ReturnType<typeof setInterval> | null>(null)
    const runRef = useRef(0)
    const [previewOn, setPreviewOn] = useState(false)
    const [evfUrl, setEvfUrl] = useState<string | null>(null)
    const [evfKey, setEvfKey] = useState(0)
    const [aspect, setAspect] = useState(16 / 9)
    const [status, setStatus] = useState<Status | null>(null)
    const [busy, setBusy] = useState(false)
    const [shot, setShot] = useState<Shot | null>(null)
    const [showOriginal, setShowOriginal] = useState(false)
    const [shotSize, setShotSize] = useState('')

    const isDslr = config.cameraMode === 'edsdk' || config.cameraMode === 'ptp'
    const rotation = config.cameraRotation || 0
    const sideways = rotation === 90 || rotation === 270

    const stopPreview = () => {
        runRef.current++
        streamRef.current?.getTracks().forEach(t => t.stop())
        streamRef.current = null
        if (videoRef.current) videoRef.current.srcObject = null
        if (evfTimer.current) clearInterval(evfTimer.current)
        evfTimer.current = null
        setEvfUrl(null)
        setPreviewOn(false)
        setStatus(null)
    }

    // Device changed or panel closed → release the capture card.
    useEffect(() => stopPreview, [config.selectedCameraId, config.cameraMode])

    const startPreview = async () => {
        stopPreview()
        const run = runRef.current
        setPreviewOn(true)
        setStatus({ tone: 'busy', text: 'Menyalakan preview...' })
        try {
            if (isDslr) {
                const lv = await window.api.camera.isLiveViewActive().catch(() => null)
                if (!lv?.data) {
                    const started = await window.api.camera.startLiveView()
                    if (!started?.success || !started.data) throw new Error('Live view kamera tidak menyala. Pastikan kamera menyala dan tersambung.')
                    if (config.selectedCameraId) await sleep(2000) // HDMI signal settles after live view starts
                }
            }
            if (run !== runRef.current) return

            if (isDslr && !config.selectedCameraId) {
                const url = await window.api.camera.getLiveViewUrl()
                if (!url.success || !url.data) throw new Error('Live view kamera tidak tersedia.')
                setEvfUrl(url.data)
                evfTimer.current = setInterval(() => setEvfKey(k => k + 1), 150)
                setStatus({ tone: 'ok', text: 'Live view dari kamera (USB). Pilih capture card di Sumber gambar untuk preview HDMI.' })
                return
            }

            const video: MediaTrackConstraints = config.selectedCameraId
                ? { deviceId: { exact: config.selectedCameraId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
                : { width: { ideal: 1920 }, height: { ideal: 1080 } }
            const stream = await Promise.race([
                navigator.mediaDevices.getUserMedia({ video }),
                sleep(10000).then(() => { throw new Error('Capture card tidak mengirim gambar (timeout). Cek kamera menyala dan kabel HDMI.') })
            ])
            if (run !== runRef.current) { stream.getTracks().forEach(t => t.stop()); return }
            streamRef.current = stream
            if (videoRef.current) videoRef.current.srcObject = stream
            const s = stream.getVideoTracks()[0]?.getSettings()
            setStatus({ tone: 'ok', text: `Preview: ${stream.getVideoTracks()[0]?.label || 'kamera'}${s?.width ? ` (${s.width}×${s.height})` : ''}` })
        } catch (e) {
            if (run !== runRef.current) return
            const err = e as Error
            stopPreview()
            setStatus({ tone: 'error', text: err.name === 'OverconstrainedError' || err.name === 'NotFoundError'
                ? 'Capture card tidak ditemukan. Cek kabel USB-nya, lalu pilih ulang di Sumber gambar.'
                : err.name === 'NotReadableError'
                    ? 'Capture card sedang dipakai aplikasi lain.'
                    : err.message || 'Preview gagal.' })
        }
    }

    /** Webcam (mock) mode has no shutter: the kiosk takes the frame from the video, so do the same. */
    const grabVideoFrame = (): string | null => {
        const v = videoRef.current
        if (!v || !v.videoWidth) return null
        const c = document.createElement('canvas')
        c.width = v.videoWidth
        c.height = v.videoHeight
        c.getContext('2d')?.drawImage(v, 0, 0)
        return c.toDataURL('image/jpeg', 0.95)
    }

    const testCapture = async () => {
        setBusy(true)
        setStatus({ tone: 'busy', text: 'Menjepret...' })
        const t0 = performance.now()
        try {
            let original: string
            let src: string
            if (config.cameraMode === 'mock') {
                const frame = grabVideoFrame()
                if (!frame) throw new Error('Nyalakan preview dulu untuk tes webcam.')
                original = src = frame
            } else {
                const res = await window.api.camera.capture('admin_test')
                const path = res.data?.imagePath
                if (!res.success || !res.data?.success || !path) throw new Error(res.data?.error || res.error || 'Capture gagal')
                const b64 = await window.api.system.readFileAsBase64(path)
                if (!b64.success || !b64.data) throw new Error('Foto tersimpan tapi tidak bisa dibaca.')
                original = `data:image/jpeg;base64,${b64.data}`
                src = path
            }
            const ms = Math.round(performance.now() - t0)
            // Same prep as a strip slot (resize, grain reduction, sharpen); slot-ish size keeps it quick.
            const prepared = await window.api.image?.prepareSlot?.({ src, width: 1800, height: 1800 }).catch(() => null)
            setShot({ original, processed: prepared?.success && prepared.data ? prepared.data : null, ms })
            setShotSize('')
            const probe = new Image()
            probe.onload = () => setShotSize(`${probe.naturalWidth}×${probe.naturalHeight}`)
            probe.src = original
            setShowOriginal(false)
            setStatus(null)
        } catch (e) {
            setStatus({ tone: 'error', text: `Gagal: ${(e as Error).message}` })
        }
        setBusy(false)
    }

    const box: React.CSSProperties = {
        position: 'relative', background: '#000', borderRadius: '6px', overflow: 'hidden', containerType: 'size'
    }
    // Same orientation as the kiosk: rotated by the camera tilt, mirrored.
    const mediaStyle: React.CSSProperties = sideways
        ? { position: 'absolute', top: '50%', left: '50%', width: '100cqh', height: '100cqw', objectFit: 'contain', transform: `translate(-50%, -50%) rotate(${rotation}deg) scaleX(-1)` }
        : { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', transform: `rotate(${rotation}deg) scaleX(-1)` }
    const shownAspect = sideways ? 1 / aspect : aspect
    const shownShot = shot && (showOriginal || !shot.processed ? shot.original : shot.processed)

    return (
        <>
            <Row title={previewOn ? 'Preview menyala' : 'Preview mati'} note="Live view dan foto tampil tegak dan di-mirror seperti di layar booth.">
                <Button onClick={previewOn ? stopPreview : startPreview}>{previewOn ? 'Matikan preview' : 'Nyalakan preview'}</Button>
                <Button kind="main" onClick={testCapture} disabled={busy}>{busy ? 'Menjepret...' : 'Tes jepret'}</Button>
            </Row>
            {status && <StatusText tone={status.tone}>{status.text}</StatusText>}
            <div style={{ display: 'grid', gridTemplateColumns: shot ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 560px)', gap: '12px', alignItems: 'start', marginTop: '12px' }}>
                <figure style={{ margin: 0 }}>
                    <div style={{ ...box, aspectRatio: String(shownAspect), width: `min(100%, calc(60vh * ${shownAspect}))` }}>
                        <video
                            ref={videoRef}
                            autoPlay
                            muted
                            playsInline
                            onLoadedMetadata={(e) => {
                                const v = e.currentTarget
                                if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight)
                            }}
                            style={{ ...mediaStyle, display: evfUrl ? 'none' : 'block' }}
                        />
                        {evfUrl && <img src={`${evfUrl}?t=${evfKey}`} alt="" style={mediaStyle} />}
                    </div>
                    <figcaption style={{ marginTop: '6px', fontSize: '13px', color: 'var(--color-text-secondary)' }}>Live view</figcaption>
                </figure>
                {shot && (
                    <figure style={{ margin: 0 }}>
                        <img
                            src={shownShot || ''}
                            alt="Hasil tes jepret"
                            style={{ display: 'block', maxWidth: '100%', maxHeight: '60vh', borderRadius: '6px', background: '#000' }}
                        />
                        <figcaption style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginTop: '6px', fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                            <span>Hasil tes · {(shot.ms / 1000).toFixed(1)} dtk{shotSize && ` · ${shotSize}`}</span>
                            {shot.processed && (
                                <Choice
                                    label="Tampilan hasil tes"
                                    look="bar"
                                    value={showOriginal ? 'original' : 'strip'}
                                    options={[{ value: 'strip', label: 'Seperti di strip' }, { value: 'original', label: 'Asli' }]}
                                    onChange={(v) => setShowOriginal(v === 'original')}
                                />
                            )}
                        </figcaption>
                    </figure>
                )}
            </div>
        </>
    )
}
