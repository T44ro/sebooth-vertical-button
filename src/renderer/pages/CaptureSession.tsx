import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { useFrameStore, useSessionStore, useAppConfig, useCameraStore } from '../stores'
import { SessionTimer } from '../components/SessionTimer'
import { useButtonHints, useRailStatus, useInputMode, pressKey } from '../components/ButtonRail/ButtonRail'
import { isWideView, toggleViewZoom } from '@shared/viewZoom'
import { ConfirmBackHomeModal } from '../components/ConfirmBackHomeModal'
import { CountdownBurst, SnapBurst } from '../components/CaptureArt/CaptureArt'
import styles from './CaptureSession.module.css'
import { useEmitOnChange, emitMascot } from '../lib/mascotEvents'

// shotReview: retake mode 'afterShot' — the shot stays up until the customer retakes (tap / 2) or moves on (3)
type CaptureState = 'idle' | 'countdown' | 'capturing' | 'preview' | 'shotReview' | 'reviewPopup'

// Audio Context for beeps
const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)()
const playBeep = (freq = 800, duration = 150, vol = 0.5) => {
    try {
        if (audioCtx.state === 'suspended') audioCtx.resume()
        const oscillator = audioCtx.createOscillator()
        const gainNode = audioCtx.createGain()
        
        oscillator.type = 'sine'
        oscillator.frequency.setValueAtTime(freq, audioCtx.currentTime)
        
        gainNode.gain.setValueAtTime(vol, audioCtx.currentTime)
        gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + duration / 1000)
        
        oscillator.connect(gainNode)
        gainNode.connect(audioCtx.destination)
        
        oscillator.start()
        oscillator.stop(audioCtx.currentTime + duration / 1000)
    } catch (e) {
        console.warn('Audio play failed:', e)
    }
}

function CaptureSession(): JSX.Element {
    const navigate = useNavigate()
    const { frames, activeFrame } = useFrameStore()
    const { config, updateConfig } = useAppConfig()
    const { photos, addPhoto, startSession, currentSession, endSession, deadline, setDeadline } = useSessionStore()
    const isConcert = !!config.concertMode
    const retakeAfterShot = config.retakeMode === 'afterShot' && !isConcert
    const [concertTimeUp, setConcertTimeUp] = useState(false)
    const { isConnected } = useCameraStore()

    const [captureState, setCaptureState] = useState<CaptureState>('idle')
    const [countdown, setCountdown] = useState(config.countdownDuration)
    const [currentSlotIndex, setCurrentSlotIndex] = useState(0)
    const [lastCapturedImage, setLastCapturedImage] = useState<string | null>(null)
    // CSS that makes the shot right after the shutter look exactly like the live view (set per shot)
    const [previewTransform, setPreviewTransform] = useState('scaleX(-1)')
    const [isLoadingCamera, setIsLoadingCamera] = useState(true)
    const [initTry, setInitTry] = useState(1) // shown on the loading overlay while init retries
    const [initRun, setInitRun] = useState(0) // bump to re-run the unified camera init ("Coba lagi")
    const [burstSaving, setBurstSaving] = useState(false) // flipbook: shutter released, downloading frames
    const [cameraError, setCameraError] = useState<string | null>(null)
    // Bumped when the preview track dies (capture card re-enumerates after the DSLR shutter / HDMI drop)
    const [streamLost, setStreamLost] = useState(0)
    const [reviewPhotoIndex, setReviewPhotoIndex] = useState(0)
    const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false)
    const [isAdjustPanelOpen, setIsAdjustPanelOpen] = useState(false)

    const videoRef = useRef<HTMLVideoElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const triggerCaptureRef = useRef<(slotIndex: number) => void>(() => {})
    const cameraReadyRef = useRef(false)
    const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null)
    const streamRef = useRef<MediaStream | null>(null)
    const viewfinderRef = useRef<HTMLDivElement>(null)

    // digiCamControl Live View refs
    const [digicamLiveViewUrl, setDigicamLiveViewUrl] = useState<string | null>(null)
    const [digicamLiveViewKey, setDigicamLiveViewKey] = useState(0)
    const digicamLiveViewTimer = useRef<ReturnType<typeof setInterval> | null>(null)

    // Live Photo video recording refs
    const mediaRecorderRef = useRef<MediaRecorder | null>(null)
    const videoChunksRef = useRef<Blob[]>([])
    const recordingStartTimeRef = useRef<number>(0)

    // Get active frame from store or first available
    const currentFrame = activeFrame || frames[0]

    // Get only non-duplicate slots (these are the ones user needs to capture)
    const captureSlots = useMemo(() => {
        return currentFrame?.slots.filter(s => !s.duplicateOfSlotId) || []
    }, [currentFrame?.slots])

    // Derive aspect ratio from first capturable slot
    const slotAspectRatio = captureSlots[0]
        ? `${captureSlots[0].width} / ${captureSlots[0].height}`
        : '4 / 3'

    const slotAspectNumeric = captureSlots[0]
        ? captureSlots[0].width / captureSlots[0].height
        : 4 / 3

    const [safeArea, setSafeArea] = useState({ left: 0, top: 0, width: 0, height: 0 })
    const [viewfinderSize, setViewfinderSize] = useState({ width: 0, height: 0 })
    // Native camera frame aspect (w/h); the viewfinder box uses it so the feed is shown uncropped
    const [videoAspect, setVideoAspect] = useState<number | null>(null)
    // Camera is recording the live photo movie: its HDMI picture switches to the movie framing until the shutter
    const [hdmiRecording, setHdmiRecording] = useState(false)

    const updateSafeArea = () => {
        const vf = viewfinderRef.current
        if (!vf) return
        const W = vf.clientWidth
        const H = vf.clientHeight
        setViewfinderSize({ width: W, height: H })

        const ratio = slotAspectNumeric || (4 / 3)

        let safeW = W
        let safeH = Math.round(W / ratio)

        if (safeH > H) {
            safeH = H
            safeW = Math.round(H * ratio)
        }

        const left = Math.max(0, Math.round((W - safeW) / 2))
        const top = Math.max(0, Math.round((H - safeH) / 2))

        setSafeArea({ left, top, width: safeW, height: safeH })
    }

    useEffect(() => {
        updateSafeArea()
        // The viewfinder resizes when the camera aspect becomes known, not only on window resize
        const vf = viewfinderRef.current
        const ro = vf ? new ResizeObserver(() => updateSafeArea()) : null
        if (vf && ro) ro.observe(vf)
        window.addEventListener('resize', updateSafeArea)
        return () => {
            ro?.disconnect()
            window.removeEventListener('resize', updateSafeArea)
        }
    }, [slotAspectNumeric, captureSlots])

    // Start session on mount
    useEffect(() => {
        if (!currentSession && currentFrame) {
            // No payment page to choose a package on: with Flipbook on, every session is a flipbook
            startSession(currentFrame.id, isConcert ? config.concertPrintQuantity || 2 : undefined, !!config.flipbookEnabled && !config.paymentEnabled && !isConcert)
        }
    }, [currentSession, currentFrame, startSession])

    // Concert mode: the capture+retake budget starts the first time this page opens and survives retakes
    useEffect(() => {
        if (isConcert && currentSession && !deadline) {
            setDeadline(Date.now() + (config.concertSessionSeconds || 240) * 1000)
        }
    }, [isConcert, currentSession, deadline, setDeadline])

    const concertSecondsLeft = useMemo(() => {
        if (!deadline) return config.concertSessionSeconds || 240
        return Math.max(1, Math.ceil((deadline - Date.now()) / 1000))
    }, [deadline])

    // Initialize webcam. Returns the error message (null on success); `quiet` leaves the
    // loading/error overlay to the caller so a retry loop doesn't flash the error between tries.
    const initWebcam = useCallback(async (quiet = false): Promise<string | null> => {
        if (!quiet) {
            setIsLoadingCamera(true)
            setCameraError(null)
        }

        // Stop any existing stream tracks first to release browser resource locks
        if (streamRef.current) {
            console.log('[CaptureSession] Stopping existing stream before re-initializing webcam...')
            try {
                streamRef.current.getTracks().forEach(track => track.stop())
            } catch (e) {
                console.warn('[CaptureSession] Failed to stop old stream tracks:', e)
            }
            streamRef.current = null
        }

        try {
            // Check if mediaDevices is available
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                throw new Error('Camera API not supported in this browser')
            }

            let videoInputs: MediaDeviceInfo[] = []
            // Log all available video devices for debugging device ID changes
            try {
                const devices = await navigator.mediaDevices.enumerateDevices()
                videoInputs = devices.filter(d => d.kind === 'videoinput')
                console.log('[CaptureSession] Available video devices:')
                videoInputs.forEach((d, idx) => {
                    console.log(`  [Device ${idx}] Label: "${d.label}", ID: "${d.deviceId}"`)
                })
                console.log(`[CaptureSession] Configured selectedCameraId: "${config.selectedCameraId}"`)
            } catch (e) {
                console.warn('[CaptureSession] Failed to enumerate devices in initWebcam:', e)
            }

            let resolvedCameraId = config.selectedCameraId

            // Fallback matching if the configured ID is not connected/available
            if (config.selectedCameraId) {
                const idExists = videoInputs.some(d => d.deviceId === config.selectedCameraId)
                if (!idExists) {
                    console.warn(`[CaptureSession] Configured capture card ID (${config.selectedCameraId}) not found. Searching by label...`)
                    const match = videoInputs.find(d => {
                        const label = d.label.toLowerCase()
                        return label.includes('usb video') || label.includes('capture') || label.includes('hdmi') || label.includes('cam link')
                    })
                    if (match) {
                        console.log(`[CaptureSession] Automatically matched capture card by label: "${match.label}" -> ID: "${match.deviceId}"`)
                        resolvedCameraId = match.deviceId
                    }
                }
            }

            let videoConstraints: MediaTrackConstraints = {}

            if (resolvedCameraId) {
                videoConstraints.deviceId = { exact: resolvedCameraId }
                // Use ideal values only without strict mins to prevent OverconstrainedError on capture cards
                videoConstraints.width = { ideal: 1920 }
                videoConstraints.height = { ideal: 1080 }
            } else {
                videoConstraints.width = { ideal: 1920, min: 640 }
                videoConstraints.height = { ideal: 1080, min: 480 }
                videoConstraints.facingMode = 'user'
            }

            // Some capture cards never resolve getUserMedia when there is no HDMI signal.
            // Time out instead of leaving "Menyiapkan kamera" up forever; release a late stream.
            const openStream = (video: MediaTrackConstraints) => new Promise<MediaStream>((resolve, reject) => {
                let timedOut = false
                const timer = setTimeout(() => {
                    timedOut = true
                    reject(new Error('Kamera tidak mengirim gambar (timeout). Cek kamera menyala & kabel HDMI/USB.'))
                }, 10000)
                navigator.mediaDevices.getUserMedia({ video }).then(s => {
                    if (timedOut) { s.getTracks().forEach(t => t.stop()); return }
                    clearTimeout(timer)
                    resolve(s)
                }, e => {
                    if (timedOut) return
                    clearTimeout(timer)
                    reject(e)
                })
            })

            let stream: MediaStream
            try {
                stream = await openStream(videoConstraints)
            } catch (innerError: any) {
                const isDslrCaptureCard = config.cameraMode === 'edsdk' || config.cameraMode === 'ptp'
                if (!isDslrCaptureCard && resolvedCameraId && (innerError.name === 'OverconstrainedError' || innerError.name === 'NotFoundError' || innerError.name === 'DevicesNotFoundError')) {
                    console.warn(`[CaptureSession] Resolved webcam ID (${resolvedCameraId}) not available/overconstrained. Error: ${innerError.name}. Falling back to default webcam...`)
                    videoConstraints = {
                        width: { ideal: 1920, min: 640 },
                        height: { ideal: 1080, min: 480 },
                        facingMode: 'user'
                    }
                    stream = await openStream(videoConstraints)
                } else {
                    throw innerError
                }
            }

            streamRef.current = stream
            stream.getVideoTracks().forEach(track => {
                track.onended = () => {
                    if (streamRef.current !== stream) return
                    console.warn('[CaptureSession] Preview track ended (device dropped). Will re-init when idle.')
                    streamRef.current = null
                    setStreamLost(n => n + 1)
                }
            })
            if (videoRef.current) {
                videoRef.current.srcObject = stream
            }
            if (!quiet) setIsLoadingCamera(false)
            return null
        } catch (error) {
            console.error('Failed to access webcam:', error)
            const err = error as Error
            let message = 'Failed to access camera'

            if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
                message = 'Camera permission denied. Please allow camera access.'
            } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
                message = 'No camera found on this device.'
            } else if (err.name === 'OverconstrainedError') {
                message = 'Capture card tidak ditemukan. Cek kabel USB capture card, atau pilih ulang di Admin.'
            } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
                message = 'Camera is being used by another application.'
            } else if (err.message) {
                message = err.message
            }

            if (!quiet) {
                setCameraError(message)
                setIsLoadingCamera(false)
            }
            return message
        }
    }, [config.selectedCameraId, config.cameraMode])

    // A capture card can hand over a stream that never carries a frame (HDMI not up yet): wait for real frames
    const waitForFrames = (timeoutMs: number) => new Promise<boolean>(resolve => {
        const video = videoRef.current as (HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }) | null
        if (!video?.requestVideoFrameCallback) return resolve(true)
        let seen = 0
        const timer = setTimeout(() => resolve(false), timeoutMs)
        const onFrame = () => {
            if (++seen >= 3) { clearTimeout(timer); resolve(true) }
            else video.requestVideoFrameCallback!(onFrame)
        }
        video.requestVideoFrameCallback(onFrame)
    })

    const stopPreviewStream = () => {
        streamRef.current?.getTracks().forEach(t => t.stop())
        streamRef.current = null
        if (videoRef.current) videoRef.current.srcObject = null
    }

    // (Webcam/capture card is opened by the unified init effect below. A second mount-time
    // initWebcam() used to race it: the later call stopped the live stream a few seconds in,
    // which showed "Initializing camera" mid-countdown and killed the live photo recording.)

    // Re-initialize webcam after it was stopped for DSLR capture
    useEffect(() => {
        // Do not initialize webcam if we are using native DSLR mode (edsdk/ptp) without a capture card
        const isNativeDslr = (config.cameraMode === 'ptp' || config.cameraMode === 'edsdk') && !config.selectedCameraId;
        if (isNativeDslr) {
            return;
        }

        if (captureState === 'idle') {
            // Only re-init if stream was previously stopped (null) and we're not already loading.
            // Not after a failed init: that looped initWebcam forever without live view ("Coba lagi" re-runs init).
            if (!streamRef.current && !isLoadingCamera && !cameraError) {
                console.log('[CaptureSession] Re-initializing webcam after capture (state:', captureState, ')')
                initWebcam()
            }
        } else if ((captureState === 'capturing' || captureState === 'preview' || captureState === 'shotReview' || captureState === 'reviewPopup') && config.cameraMode !== 'mock' && !config.selectedCameraId) {
            if (streamRef.current) {
                console.log('[CaptureSession] Stopping webcam stream to release DSLR PTP lock (state:', captureState, ')')
                streamRef.current.getTracks().forEach(track => track.stop())
                streamRef.current = null
                if (videoRef.current) {
                    videoRef.current.srcObject = null
                }
            }
        }
    }, [captureState, config.cameraMode, config.selectedCameraId, initWebcam, isLoadingCamera, streamLost, cameraError])

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop())
            }
            if (countdownRef.current) {
                clearInterval(countdownRef.current)
            }
            // Stop digiCamControl live view timer
            if (digicamLiveViewTimer.current) {
                clearInterval(digicamLiveViewTimer.current)
            }
            // Stop the camera live view to release mirror/resources
            // BUT: Keep live view active when navigating to /photo-review (retake page) or staying on /capture
            // to avoid the expensive re-initialization + HDMI wait when the user retakes a photo.
            if (config.cameraMode === 'edsdk' || config.cameraMode === 'ptp') {
                const path = window.location.pathname;
                const hash = window.location.hash;
                const isStillOnCapture = path === '/capture' || hash.startsWith('#/capture');
                const isOnPhotoReview = path === '/photo-review' || hash.startsWith('#/photo-review');
                if (!isStillOnCapture && !isOnPhotoReview) {
                    console.log('[CaptureSession] Navigating away from capture flow. Stopping DSLR live view...');
                    window.api.camera.stopLiveView().catch(() => {})
                } else {
                    console.log('[CaptureSession] Staying in capture flow (capture/photo-review). Keeping DSLR live view active.');
                }
            }
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [config.cameraMode])

    // Unified camera and live preview stream initialization sequence
    useEffect(() => {
        let active = true;

        const initializeCamera = async () => {
            setIsLoadingCamera(true);
            setCameraError(null);
            setInitTry(1);

            const isDslr = config.cameraMode === 'edsdk' || config.cameraMode === 'ptp';
            const hasCaptureCard = !!config.selectedCameraId;
            const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

            try {
                // Steps 1+2 retried as a unit: live view or the HDMI link randomly fails to come up, and a
                // stream opened without signal never shows a frame (loading ends on a frozen/black preview).
                if (hasCaptureCard || !isDslr) {
                    let lastError = '';
                    for (let attempt = 1; attempt <= 3; attempt++) {
                        if (!active) return;
                        setInitTry(attempt);
                        if (attempt > 1) {
                            stopPreviewStream();
                            await sleep(1000);
                        }

                        // Step 1: Start DSLR Live View first to establish HDMI signal before opening capture card stream.
                        // On retake live view is usually still active (not stopped on /photo-review) → skip re-init + HDMI wait.
                        let liveViewAlreadyActive = false;
                        if (isDslr && attempt === 1) {
                            try {
                                const lvStatus = await window.api.camera.isLiveViewActive();
                                liveViewAlreadyActive = !!(lvStatus.success && lvStatus.data);
                            } catch {
                                // Older builds without the IPC: fall through to normal init
                            }
                            if (liveViewAlreadyActive) console.log('[CaptureSession] Unified Init: DSLR Live View already active — skipping re-init (retake fast path)');
                        }
                        if (isDslr && !liveViewAlreadyActive) {
                            console.log(`[CaptureSession] Unified Init (try ${attempt}): Starting DSLR Live View...`);
                            const lv = await window.api.camera.startLiveView();
                            if (!lv?.success || !lv.data) {
                                lastError = 'Live view kamera Canon tidak menyala. Pastikan kamera menyala dan tidak sleep.';
                                console.warn('[CaptureSession] Unified Init: live view failed', lv?.error);
                                continue;
                            }
                            // Delay to let the HDMI transmitter/capture card hardware stabilize the video signal
                            console.log('[CaptureSession] Unified Init: Waiting for HDMI signal stability (2000ms)...');
                            await sleep(2000);
                        }
                        if (!active) return;

                        // Step 2: Initialize Web Video Stream (Capture Card or Webcam)
                        console.log('[CaptureSession] Unified Init: Initializing webcam/capture card stream...');
                        const err = await initWebcam(true);
                        if (!active) return;
                        if (err) { lastError = err; continue; }
                        if (await waitForFrames(6000)) { lastError = ''; break; }
                        lastError = 'Capture card tidak menerima gambar dari kamera. Cek kabel HDMI dan kamera.';
                        console.warn(`[CaptureSession] Unified Init (try ${attempt}): stream opened but no frames`);
                    }
                    if (!active) return;
                    if (lastError) {
                        stopPreviewStream();
                        throw new Error(lastError);
                    }
                } else if (isDslr && !hasCaptureCard) {
                    console.log('[CaptureSession] Unified Init: Starting DSLR Live View...');
                    await window.api.camera.startLiveView();
                    // DSLR mode without capture card: start USB image polling
                    console.log('[CaptureSession] Unified Init: Starting USB live view polling...');
                    const urlResult = await window.api.camera.getLiveViewUrl();
                    if (urlResult.success && urlResult.data) {
                        setDigicamLiveViewUrl(urlResult.data);
                        // Poll for new frames
                        if (digicamLiveViewTimer.current) clearInterval(digicamLiveViewTimer.current);
                        digicamLiveViewTimer.current = setInterval(() => {
                            setDigicamLiveViewKey(k => k + 1);
                        }, 150);
                    }
                }
            } catch (error: any) {
                console.error('[CaptureSession] Unified Init Error:', error);
                setCameraError(error.message || 'Gagal memuat preview kamera');
            } finally {
                if (active) {
                    setIsLoadingCamera(false);
                }
            }
        };

        initializeCamera();

        return () => {
            active = false;
            if (digicamLiveViewTimer.current) {
                clearInterval(digicamLiveViewTimer.current);
                digicamLiveViewTimer.current = null;
            }
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [config.cameraMode, config.selectedCameraId, initWebcam, initRun])

    // Find next empty slot (skips duplicate slots)
    const getNextEmptySlot = useCallback(() => {
        if (!currentFrame) return null
        for (let i = 0; i < currentFrame.slots.length; i++) {
            const slot = currentFrame.slots[i]
            // Skip slots that are duplicates (they use another slot's photo)
            if (slot.duplicateOfSlotId) continue
            if (!photos.some(p => p.slotId === slot.id)) {
                return { slot, index: i }
            }
        }
        return null
    }, [currentFrame, photos])

    // Capture photo from video element - returns data URL
    const captureFromWebcam = useCallback((): string | null => {
        if (!videoRef.current || !canvasRef.current) return null

        const video = videoRef.current
        const canvas = canvasRef.current

        if (!video.videoWidth || !video.videoHeight) {
            console.warn('Webcam not ready for capture yet')
            return null
        }

        const rotation = config.cameraRotation || 0

        // If camera is rotated 90° or 270°, swap canvas width and height for portrait aspect
        if (rotation === 90 || rotation === 270) {
            canvas.width = video.videoHeight
            canvas.height = video.videoWidth
        } else {
            canvas.width = video.videoWidth
            canvas.height = video.videoHeight
        }

        const ctx = canvas.getContext('2d')
        if (!ctx) return null

        ctx.save()
        if (rotation === 90) {
            ctx.translate(canvas.width / 2, canvas.height / 2)
            ctx.rotate((90 * Math.PI) / 180)
            ctx.scale(-1, 1)
            ctx.drawImage(video, -video.videoWidth / 2, -video.videoHeight / 2, video.videoWidth, video.videoHeight)
        } else if (rotation === 270) {
            ctx.translate(canvas.width / 2, canvas.height / 2)
            ctx.rotate((270 * Math.PI) / 180)
            ctx.scale(-1, 1)
            ctx.drawImage(video, -video.videoWidth / 2, -video.videoHeight / 2, video.videoWidth, video.videoHeight)
        } else if (rotation === 180) {
            ctx.translate(canvas.width / 2, canvas.height / 2)
            ctx.rotate((180 * Math.PI) / 180)
            ctx.scale(-1, 1)
            ctx.drawImage(video, -video.videoWidth / 2, -video.videoHeight / 2, video.videoWidth, video.videoHeight)
        } else {
            // Standard 0deg mirror mode
            ctx.translate(canvas.width, 0)
            ctx.scale(-1, 1)
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        }
        ctx.restore()

        // Return as data URL
        return canvas.toDataURL('image/jpeg', 0.92)
    }, [config.cameraRotation])

    // Handle countdown or immediate capture
    const startCountdown = useCallback((slotIndex: number) => {
        setCurrentSlotIndex(slotIndex)

        // If timer is disabled, capture immediately
        if (!config.timerEnabled) {
            triggerCapture(slotIndex)
            return
        }

        setCaptureState('countdown')
        setCountdown(config.countdownDuration)

        // Start video recording for Live Photo
        const isEdsdkMode = config.cameraMode === 'edsdk';
        const hasCaptureCard = !!config.selectedCameraId;
        const slot = currentFrame.slots[slotIndex];

        // EDSDK: the camera records the clip itself (movie to SD, clean video). If it can't,
        // a capture card falls back to MediaRecorder on the HDMI stream.
        // Other modes: MediaRecorder on the webcam stream.
        const startMediaRecorder = () => {
            if (!streamRef.current || mediaRecorderRef.current) return
            try {
                const recordSource = isEdsdkMode && hasCaptureCard ? 'EDSDK+CaptureCard' : 'Webcam';
                console.log(`[CaptureSession] Starting MediaRecorder Live Photo (source: ${recordSource})...`);

                // Find supported mimeType for this browser
                const mimeTypes = [
                    'video/webm;codecs=vp9',
                    'video/webm;codecs=vp8',
                    'video/webm',
                    'video/mp4'
                ]
                let selectedMimeType = ''
                for (const type of mimeTypes) {
                    if (MediaRecorder.isTypeSupported(type)) {
                        selectedMimeType = type
                        break
                    }
                }

                const options: MediaRecorderOptions = {}
                if (selectedMimeType) {
                    options.mimeType = selectedMimeType
                }

                const mediaRecorder = new MediaRecorder(streamRef.current, options)
                videoChunksRef.current = []
                recordingStartTimeRef.current = Date.now()

                mediaRecorder.ondataavailable = (event) => {
                    if (event.data.size > 0) {
                        videoChunksRef.current.push(event.data)
                        // Keep only last 6 seconds of chunks (5s + buffer)
                        const maxChunks = 12 // 500ms intervals * 12 = 6 seconds
                        if (videoChunksRef.current.length > maxChunks) {
                            videoChunksRef.current = videoChunksRef.current.slice(-maxChunks)
                        }
                    }
                }

                mediaRecorder.start(500) // Collect data every 500ms
                mediaRecorderRef.current = mediaRecorder
            } catch (err) {
                console.error('Failed to start MediaRecorder:', err)
            }
        }

        if (useSessionStore.getState().currentSession?.flipbook) {
            // Flipbook burst has no live photo; recording would also fight the burst for the camera
        } else if (isEdsdkMode) {
            console.log('[CaptureSession] Starting camera Live Photo recording...');
            window.api.camera.startRecordingLivePhoto(slot.id)
                .then((res: any) => {
                    if (res?.success && res.data) setHdmiRecording(true)
                    else if (hasCaptureCard) startMediaRecorder()
                })
                .catch((err: any) => {
                    console.error('[CaptureSession] Failed to start camera Live Photo recording:', err);
                    if (hasCaptureCard) startMediaRecorder()
                });
        } else {
            startMediaRecorder()
        }

        // Initial beep
        playBeep(800, 150)

        // Beeps and shutter stay out of the setCountdown updater: React may run an updater twice (two shutters)
        let left = config.countdownDuration
        countdownRef.current = (window.setInterval as any)(() => {
            left -= 1
            setCountdown(left)
            if (left <= 0) {
                if (countdownRef.current) {
                    clearInterval(countdownRef.current)
                }
                // Capture beep (higher pitch, longer duration)
                playBeep(1200, 300)
                triggerCaptureRef.current(slotIndex)
                return
            }
            // Standard countdown beep
            playBeep(800, 150)
        }, 1000)
    }, [config.countdownDuration, config.timerEnabled])

    // Trigger capture - uses webcam directly
    const triggerCapture = (slotIndex: number): void => {
        if (!currentFrame) return

        setCaptureState('capturing')
        const slot = currentFrame.slots[slotIndex]

        if (useSessionStore.getState().currentSession?.flipbook) {
            const burstMs = (config.flipbookDurationSec ?? 4) * 1000
            setBurstSaving(false)
            // Shutter opens ~0.3 s after the call (live view suspend); after the hold only the download is left
            setTimeout(() => setBurstSaving(true), burstMs + 300)
            window.api.camera.burst(burstMs)
                .then((res: { success: boolean; data?: string[]; error?: string }) => {
                    if (!res.success || !res.data?.length) {
                        setCameraError(`Burst flipbook gagal: ${res.error || 'tidak ada foto'}. Pastikan kamera Canon dalam mode continuous.`)
                        setCaptureState('idle')
                        return
                    }
                    navigate('/flipbook', { state: { frames: res.data } })
                })
            return
        }

        // Helper to complete capture after optional video save
        const completeCapture = (videoUrl?: string) => {
            // Small delay for flash effect
            setTimeout(async () => {
                let dataUrl: string | null = null;

                console.log('[CaptureSession] Capture flow started. Config:', {
                    cameraMode: config.cameraMode,
                    selectedCameraId: config.selectedCameraId,
                    slotId: slot?.id
                });

                // Attempt native DSLR capture first (skip for webcam/mock mode)
                try {
                    if (config.cameraMode !== 'mock') {
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        const windowApi = (window as any).api;
                        console.log('[CaptureSession] Checking API availability:', {
                            hasWindowApi: !!windowApi,
                            hasCamera: !!windowApi?.camera,
                            hasCapture: !!windowApi?.camera?.capture
                        });
                        
                        if (windowApi && windowApi.camera && windowApi.camera.capture) {
                            // Synchronously stop the webcam stream to release PTP lock on DSLR USB.
                            // Do not stop the selected capture-card preview device, since it should remain active.
                            if (!config.selectedCameraId && streamRef.current) {
                                console.log('[CaptureSession] Stopping webcam stream tracks to release PTP USB lock');
                                streamRef.current.getTracks().forEach(track => track.stop());
                                streamRef.current = null;
                                if (videoRef.current) {
                                    videoRef.current.srcObject = null;
                                }
                            }
                            
                            // Always disable LiveView fallback for DSLR to avoid preview screenshots
                            const captureOptions = { allowLiveViewFallback: false };
                            console.log('[CaptureSession] Invoking camera.capture with options:', captureOptions);
                            
                            const captureStartTime = performance.now()
                            const captureRes = await windowApi.camera.capture(slot?.id, captureOptions);
                            const elapsedMs = (performance.now() - captureStartTime).toFixed(0)
                            
                            console.log(`[CaptureSession] ✅ Capture response received after ${elapsedMs}ms:`, {
                                success: captureRes.success,
                                hasData: !!captureRes.data,
                                imagePath: captureRes.data?.imagePath,
                                resultTimestamp: captureRes.data?.timestamp,
                                error: captureRes.error
                            });
                            
                            if (captureRes.success && captureRes.data && captureRes.data.imagePath) {
                                // Convert to base64 data URL by reading the file via IPC
                                // This avoids CORS/sandbox issues with file:// URLs in Electron
                                try {
                                    console.log('[CaptureSession] Reading captured image to base64:', captureRes.data.imagePath);
                                    const base64Res = await windowApi.system.readFileAsBase64(captureRes.data.imagePath);
                                    if (base64Res.success && base64Res.data) {
                                        // Convert base64 to data URL with proper MIME type
                                        dataUrl = `data:image/jpeg;base64,${base64Res.data}`;
                                        console.log('[CaptureSession] ✅ Successfully loaded DSLR photo as base64');
                                    } else {
                                        console.warn('[CaptureSession] Failed to read file as base64:', base64Res.error);
                                    }
                                } catch (e) {
                                    console.warn('[CaptureSession] Error reading file as base64:', e);
                                }
                            } else {
                                console.warn('[CaptureSession] Capture not successful or missing data. Attempting fallback to webcam.');
                            }
                        } else {
                            console.warn('[CaptureSession] API not available. Falling back to webcam.');
                        }
                    } else {
                        console.log('[CaptureSession] Camera mode is mock, skipping DSLR capture');
                    }
                } catch (e) {
                    console.error('[CaptureSession] ❌ Native camera capture threw exception (possible timeout/hang):', e);
                }

                let fromWebcam = false
                if (!dataUrl) {
                    if (config.cameraMode === 'mock') {
                        console.log('[CaptureSession] Camera mode is mock, capturing from webcam...');
                        dataUrl = captureFromWebcam();
                        fromWebcam = !!dataUrl
                    }
                }

                if (!dataUrl) {
                    if (config.cameraMode === 'mock') {
                        console.error('[CaptureSession] Mock camera/webcam capture failed.');
                        setCameraError('Gagal mengambil foto dari kamera web/mock. Pastikan webcam terhubung dan aktif.');
                    } else {
                        console.error('[CaptureSession] DSLR Capture failed and fallback is disabled.');
                        setCameraError('Gagal mengambil foto dari DSLR Canon. Pastikan kamera menyala, terhubung, dan tidak dalam mode sleep.');
                    }
                    setCaptureState('idle');
                    return;
                }

                if (dataUrl) {
                    // The shot shown after the shutter must look exactly like the live view: same turn, same mirror.
                    const shot = dataUrl
                    const rotation = config.cameraRotation || 0
                    // Camera file: the browser already turned it upright from EXIF; the live view is mirrored
                    let transform = 'scaleX(-1)'
                    if (fromWebcam) {
                        transform = 'none' // the canvas already drew it turned + mirrored like the live view
                    } else if (rotation === 90 || rotation === 270) {
                        const rawSideways = await new Promise<boolean>((resolve) => {
                            const im = new Image()
                            im.onload = () => resolve(im.naturalWidth > im.naturalHeight)
                            im.onerror = () => resolve(false)
                            im.src = shot
                        })
                        // No EXIF orientation in the file: still the sideways sensor frame, so use the live view's own CSS
                        if (rawSideways) transform = `rotate(${rotation}deg) scaleX(-1)`
                    }
                    setPreviewTransform(transform)
                    setLastCapturedImage(dataUrl)

                    // Save photo to session store with video for Live Photo
                    if (slot) {
                        addPhoto(slot.id, dataUrl, videoUrl)
                    }

                    // Retake right after the shot: keep it on screen until the customer decides
                    if (config.retakeMode === 'afterShot' && !config.concertMode) {
                        setCaptureState('shotReview')
                        return
                    }

                    // Show preview
                    setCaptureState('preview')

                    setTimeout(() => {
                        setCaptureState('idle')

                        // Auto-advance to next slot
                        const next = getNextEmptySlot()
                        if (next) {
                            setCurrentSlotIndex(next.index)
                        }
                    }, config.previewDuration * 1000)
                } else {
                    console.error('Failed to capture from webcam')
                    setCaptureState('idle')
                }
            }, 100)
        }

        // Stop video recording and get video data URL
        const isEdsdkStop = config.cameraMode === 'edsdk';
        const hasCaptureCardStop = !!config.selectedCameraId;

        // EDSDK: stop the camera recording (unless it fell back to MediaRecorder). The returned clip
        // path is downloaded by main right after this shot, long before the session is saved.
        if (isEdsdkStop && !mediaRecorderRef.current) {
            console.log('[CaptureSession] Stopping camera Live Photo recording...');
            window.api.camera.stopRecordingLivePhoto(slot.id)
                .then((res: any) => {
                    if (res.success && res.data) {
                        const videoUrl = `file:///${res.data.replace(/\\/g, '/')}`;
                        console.log('[CaptureSession] USB Live Photo recorded:', videoUrl);
                        completeCapture(videoUrl);
                    } else {
                        console.warn('[CaptureSession] USB Live Photo recording failed or returned empty');
                        completeCapture();
                    }
                })
                .catch((err: any) => {
                    console.error('[CaptureSession] Error compiling USB Live Photo:', err);
                    completeCapture();
                });
        } else if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            // Capture card (EDSDK+HDMI) or webcam: stop MediaRecorder
            const recorder = mediaRecorderRef.current
            const recordSource = isEdsdkStop && hasCaptureCardStop ? 'EDSDK+CaptureCard' : 'Webcam';
            console.log(`[CaptureSession] Stopping MediaRecorder Live Photo (source: ${recordSource})...`);

            // Set up onstop to create blob after all data is collected
            recorder.onstop = async () => {
                if (videoChunksRef.current.length > 0) {
                    const mimeType = recorder.mimeType.split(';')[0] || 'video/webm'
                    const ext = mimeType === 'video/mp4' ? 'mp4' : 'webm'
                    const videoBlob = new Blob(videoChunksRef.current, { type: mimeType })

                    try {
                        // Convert blob to base64 data URL so we can save it to temp disk
                        const reader = new FileReader();
                        reader.readAsDataURL(videoBlob);
                        reader.onloadend = async () => {
                            const base64data = reader.result as string;
                            // eslint-disable-next-line @typescript-eslint/no-explicit-any
                            const windowApi = (window as any).api;
                            const tempPathRes = await windowApi.system.saveDataUrl(base64data, `temp_video_${Date.now()}.${ext}`);

                            if (tempPathRes.success && tempPathRes.data) {
                                completeCapture(`file:///${tempPathRes.data.replace(/\\/g, '/')}`);
                            } else {
                                console.error('Failed to save temp video:', tempPathRes.error);
                                // Fallback to blob if temp save fails (though backend can't read it later)
                                completeCapture(URL.createObjectURL(videoBlob));
                            }
                        }
                    } catch (e) {
                        console.error('Error saving video blob:', e);
                        completeCapture(URL.createObjectURL(videoBlob));
                    }
                } else {
                    completeCapture()
                }
                videoChunksRef.current = []
            }

            recorder.stop()
            mediaRecorderRef.current = null
        } else {
            completeCapture()
        }
    }
    triggerCaptureRef.current = triggerCapture

    // A shot needs a live preview stream (the live photo is recorded from it), except native DSLR without capture card
    const needsPreviewStream = !((config.cameraMode === 'edsdk' || config.cameraMode === 'ptp') && !config.selectedCameraId)
    const cameraReady = !isLoadingCamera && !cameraError && (!needsPreviewStream || !!streamRef.current)
    // The keydown effect keeps an old handleReady closure, so read readiness through a ref
    cameraReadyRef.current = cameraReady
    const cameraErrorRef = useRef<string | null>(null)
    cameraErrorRef.current = cameraError

    // Handle ready button
    const handleReady = (): void => {
        if (!cameraReadyRef.current) {
            // Button 3 on the error overlay = "Coba lagi"
            if (cameraErrorRef.current) setInitRun(n => n + 1)
            else console.warn('[CaptureSession] Ignoring shutter press: camera preview not ready yet')
            return
        }
        const next = getNextEmptySlot()
        if (next) {
            startCountdown(next.index)
        } else if (currentFrame && currentFrame.slots.length > 0) {
            // Retake first slot if all filled
            startCountdown(0)
        }
    }

    // Retake mode 'afterShot': 3 = next pose (or on to review after the last one)
    const autoShootRef = useRef<number | null>(null)
    const continueAfterShot = (): void => {
        setCaptureState('idle')
        const next = getNextEmptySlot()
        if (next) setCurrentSlotIndex(next.index)
    }
    // Tap / 2 = retake this pose: drop the shot and count down again for the same slot as soon as the
    // preview stream is back (webcam modes reopen it in 'idle'; the countdown needs it for the live photo)
    const retakeShot = (): void => {
        const slot = currentFrame?.slots[currentSlotIndex]
        if (!slot) return
        useSessionStore.getState().removePhoto(slot.id)
        autoShootRef.current = currentSlotIndex
        setCaptureState('idle')
    }
    const continueAfterShotRef = useRef(continueAfterShot)
    continueAfterShotRef.current = continueAfterShot
    const retakeShotRef = useRef(retakeShot)
    retakeShotRef.current = retakeShot
    useEffect(() => {
        if (captureState !== 'idle' || !cameraReady || autoShootRef.current === null) return
        const idx = autoShootRef.current
        autoShootRef.current = null
        startCountdown(idx)
    }, [captureState, cameraReady, startCountdown])

    // Check if all non-duplicate slots are filled
    // No frame (or a frame without slots): [].every() is true, which used to bounce to /photo-review and back forever
    const noFrame = captureSlots.length === 0
    const allSlotsFilled = !noFrame && captureSlots.every(slot =>
        photos.some(p => p.slotId === slot.id)
    )

    // Auto-navigate to dedicated Review Your Photos page when all slots are filled
    useEffect(() => {
        if (allSlotsFilled && captureState === 'idle') {
            navigate('/photo-review')
        }
    }, [allSlotsFilled, captureState, navigate])

    // Concert mode: time is up → finish the shot in progress, then go straight to finalize
    useEffect(() => {
        if (concertTimeUp && captureState === 'idle') {
            navigate('/finalize')
        }
    }, [concertTimeUp, captureState, navigate])

    // Default view (160%) <-> wide view (100%) while idle: button 2, touch gets a pill in the top bar (same config as Landing)
    const wideView = isWideView(config.digitalZoom)
    const toggleView = () => updateConfig({ digitalZoom: toggleViewZoom(config.digitalZoom) })

    // The camera stops recording before the shutter: drop the movie-framing fix once the countdown is over
    useEffect(() => {
        if (captureState !== 'countdown') setHdmiRecording(false)
    }, [captureState])

    // Keyboard navigation
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
            if (noFrame) {
                if (e.key === '3') {
                    e.preventDefault()
                    navigate('/frames')
                }
                return
            }

            if (captureState === 'idle') {
                // While the cancel dialog is open it handles 1 / 3 itself (capture phase)
                if (e.key === '1') {
                    e.preventDefault()
                    setIsConfirmModalOpen(true)
                } else if (e.key === '2') {
                    e.preventDefault()
                    toggleView()
                } else if (e.key === '3') {
                    e.preventDefault()
                    handleReady()
                }
            } else if (captureState === 'shotReview') {
                if (e.key === '2') {
                    e.preventDefault()
                    retakeShotRef.current()
                } else if (e.key === '3') {
                    e.preventDefault()
                    continueAfterShotRef.current()
                }
            } else if (captureState === 'reviewPopup') {
                const filledSlots = captureSlots.filter(slot =>
                    photos.some(p => p.slotId === slot.id)
                )

                if (e.key === '1') {
                    e.preventDefault()
                    handleRetakeFromPopup()
                } else if (e.key === '2') {
                    e.preventDefault()
                    handleContinueToReview()
                } else if (e.key === '3') {
                    e.preventDefault()
                    if (filledSlots.length > 0) {
                        setReviewPhotoIndex(prev => (prev < filledSlots.length - 1 ? prev + 1 : 0))
                    }
                }
            }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [captureState, photos, captureSlots, reviewPhotoIndex, wideView, noFrame, navigate])


    // Navigate to processing
    const handleDone = (): void => {
        navigate('/review')
    }

    // Handle retake from review popup
    const handleRetakeFromPopup = () => {
        const filledSlots = captureSlots.filter(slot =>
            photos.some(p => p.slotId === slot.id)
        )
        const currentSlot = filledSlots[reviewPhotoIndex]
        if (currentSlot) {
            const sourceSlotId = currentSlot.duplicateOfSlotId || currentSlot.id
            // Remove the photo
            const { removePhoto } = useSessionStore.getState()
            removePhoto(sourceSlotId)
            // Go back to capture mode
            setCaptureState('idle')
            // Find the slot index to retake
            const slotIndex = captureSlots.findIndex(slot => slot.id === currentSlot.id)
            if (slotIndex !== -1) {
                setCurrentSlotIndex(slotIndex)
            }
        }
    }

    // Handle continue to review
    const handleContinueToReview = () => {
        navigate('/review')
    }

    // Navigate to next photo in review popup
    const handleNextPhoto = () => {
        const filledSlots = captureSlots.filter(slot =>
            photos.some(p => p.slotId === slot.id)
        )
        if (reviewPhotoIndex < filledSlots.length - 1) {
            setReviewPhotoIndex(reviewPhotoIndex + 1)
        }
    }

    // Navigate to previous photo in review popup
    const handlePrevPhoto = () => {
        if (reviewPhotoIndex > 0) {
            setReviewPhotoIndex(reviewPhotoIndex - 1)
        }
    }

    // Custom camera preview adjustments
    // cameraZoom calibrates the preview to the photo; digitalZoom is the centre crop also applied to photo + clip
    const zoomVal = (config.cameraZoom || 1.0) * (config.digitalZoom || 1.0);
    const offsetX = config.cameraOffsetX || 0;
    const offsetY = config.cameraOffsetY || 0;
    const scaleYVal = config.cameraScaleY !== undefined ? config.cameraScaleY : 1.0;
    
    // For capture card video (with default 0.75 squeeze correction if not overridden)
    const scaleXCardVal = config.cameraScaleX !== undefined ? config.cameraScaleX : (config.selectedCameraId ? 0.75 : 1.0);
    // For standard webcam/image preview (default 1.0)
    const scaleXStandardVal = config.cameraScaleX !== undefined ? config.cameraScaleX : 1.0;

    // Movie mode (live photo recording) sends the sensor full-width in 16:9, still mode pillarboxes the 3:2 picture in the
    // same HDMI frame, so during the countdown the preview would jump ~1.19x. Show the movie frame 'contain' at the still
    // scale instead: k = still picture's share of the frame width; the white flash covers the switch back at the shutter.
    const recordingFix = (() => {
        if (!hdmiRecording || !videoAspect) return 1
        const k = 1.5 / videoAspect
        if (k >= 1) return 1
        const sideways = config.cameraRotation === 90 || config.cameraRotation === 270
        const ew = sideways ? viewfinderSize.height : viewfinderSize.width
        const eh = sideways ? viewfinderSize.width : viewfinderSize.height
        if (!ew || !eh) return 1
        const a = ew / eh
        return k * (a > videoAspect ? a / videoAspect : videoAspect / a) // still 'cover' scale relative to 'contain'
    })()
    const cardZoom = zoomVal * recordingFix
    const captureCardTransform = `translate(${offsetX}px, ${offsetY}px) scaleX(${-1 * scaleXCardVal * cardZoom}) scaleY(${scaleYVal * cardZoom})`;
    const standardTransform = `translate(${offsetX}px, ${offsetY}px) scaleX(${-1 * scaleXStandardVal * zoomVal}) scaleY(${scaleYVal * zoomVal})`;

    // While the shot is up for review it is still that photo's number
    const shotNumber = Math.min(photos.length + (captureState === 'shotReview' ? 0 : 1), captureSlots.length)
    const touch = useInputMode() === 'touch'
    useEmitOnChange(captureState, () => {
        if (captureState === 'countdown') emitMascot('countdown')
        else if (captureState === 'preview' || captureState === 'shotReview') emitMascot('shot')
    })
    useButtonHints(noFrame ? { 3: { label: 'Pilih frame', primary: true, onScreen: true } }
        : captureState === 'shotReview' ? {
            // Touch: tapping the picture is the retake, the sticker is the continue
            2: { label: 'Foto ulang', onScreen: true },
            3: { label: allSlotsFilled ? 'Lanjut' : 'Pose berikutnya', primary: true, onScreen: true }
        }
        : captureState !== 'idle' ? {}
        : {
            1: { label: 'Batalkan sesi', onScreen: true },
            2: { label: wideView ? 'Default view' : 'Wide view', onScreen: true },
            ...(cameraReady ? { 3: { label: allSlotsFilled ? 'Ulangi foto' : 'Ambil foto', primary: true, onScreen: true } }
                : cameraError ? { 3: { label: 'Coba lagi', primary: true, onScreen: true } } : {})
        })
    useRailStatus(`Foto ${shotNumber}/${captureSlots.length}`)
    // Touch booth: a tap anywhere outside the controls takes the photo, through the same path as button 3
    const tapToShoot = touch && captureState === 'idle' && cameraReady && !isConfirmModalOpen && !isAdjustPanelOpen
    // Retake mode 'afterShot': tapping the shot again retakes it (same path as button 2)
    const tapToRetake = touch && captureState === 'shotReview' && !isConfirmModalOpen

    // Early return only after every hook above (rules of hooks)
    if (!currentFrame || noFrame) {
        return (
            <div className={styles.container}>
                <div className={styles.noFrame}>
                    <h2 className="kiosk-title">Belum pilih frame</h2>
                    <p>Pilih frame dulu sebelum mulai foto.</p>
                    <button onClick={() => navigate('/frames')}>Pilih frame</button>
                </div>
            </div>
        )
    }

    return (
        <motion.div
            className={styles.container}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={tapToShoot || tapToRetake ? (e) => {
                if (!(e.target as Element).closest('button, a, input, select, textarea, label')) pressKey(tapToShoot ? 3 : 2)
            } : undefined}
        >
            {/* Hidden canvas for webcam capture */}
            <canvas ref={canvasRef} style={{ display: 'none' }} />

            {/* Session Timer Overlay */}
            {isConcert ? (
                <SessionTimer
                    duration={concertSecondsLeft}
                    onTimeout={() => setConcertTimeUp(true)}
                    enabled={!!deadline}
                    label="Sisa waktu"
                    prominent
                />
            ) : (
                <SessionTimer
                    duration={config.captureTimeout}
                    onTimeout={() => navigate('/review')}
                    enabled={config.sessionTimerEnabled}
                    label="Sisa waktu"
                    prominent
                />
            )}

            {/* Top bar, one role per place: guest buttons left, the big timer centred (SessionTimer prominent),
                progress + the operator's live-view gear right. Cancelling the session is physical button 1. */}
            <div className={styles.operatorBar}>
                {/* Touch booth has no rail: cancel and the view toggle live up here */}
                {touch && captureState === 'idle' && (
                    <button type="button" className={styles.operatorBtn} onClick={() => setIsConfirmModalOpen(true)}>
                        Batal
                    </button>
                )}
                {touch && captureState === 'idle' && (
                    <button type="button" className={`${styles.operatorBtn} ${styles.viewToggle}`} onClick={toggleView}>
                        {wideView ? 'Wide view' : 'Default view'}
                    </button>
                )}
            </div>
            <div className={styles.statusBar}>
                {touch && (
                    <span className={`${styles.operatorBtn} ${styles.progressChip}`}>Foto {shotNumber}/{captureSlots.length}</span>
                )}
                {/* Operator only: live view calibration, kept small so guests don't read it as theirs */}
                <button
                    type="button"
                    onClick={() => setIsAdjustPanelOpen(!isAdjustPanelOpen)}
                    title={isAdjustPanelOpen ? 'Tutup atur live view' : 'Atur live view'}
                    aria-label={isAdjustPanelOpen ? 'Tutup atur live view' : 'Atur live view'}
                    aria-pressed={isAdjustPanelOpen}
                    className={`${styles.gearBtn} ${isAdjustPanelOpen ? styles.gearOpen : ''}`}
                >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="3" />
                        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
                    </svg>
                </button>
            </div>

            {/* Main Capture Area */}
            <div className={styles.captureArea}>
                {/* Live Viewfinder — fills whatever height is left under the top bar */}
                <div className={styles.viewfinderSlot}>
                <div
                    className={styles.viewfinder}
                    style={(() => {
                        // Box = the camera's own aspect (after rotation), as large as fits, pinned to the
                        // top of the slot. The dark safe-area bars inside it mark the photo guide.
                        const r = config.cameraRotation || 0
                        const a = videoAspect ? (r === 90 || r === 270 ? 1 / videoAspect : videoAspect) : (slotAspectNumeric || 4 / 3)
                        return {
                            aspectRatio: a,
                            width: `min(100cqw, ${a * 100}cqh)`,
                            height: 'auto'
                        }
                    })()}
                    ref={viewfinderRef}
                >
                    {/* Camera Feed — Webcam, digiCamControl/Canon EDSDK Live View, with rotation support */}
                    {(() => {
                        const rotation = config.cameraRotation || 0
                        const isRotated90or270 = rotation === 90 || rotation === 270

                        // Build video style based on rotation + zoom/scale/offset
                        const getVideoStyle = (baseTransform: string, fit: 'cover' | 'contain' = 'cover'): React.CSSProperties => {
                            if (isRotated90or270) {
                                return {
                                    position: 'absolute',
                                    top: '50%',
                                    left: '50%',
                                    width: viewfinderSize.height ? `${viewfinderSize.height}px` : '100vh',
                                    height: viewfinderSize.width ? `${viewfinderSize.width}px` : '100vw',
                                    transform: `translate(-50%, -50%) rotate(${rotation}deg) ${baseTransform}`,
                                    objectFit: fit
                                }
                            }
                            if (rotation === 180) {
                                return {
                                    transform: `rotate(180deg) ${baseTransform}`,
                                    objectFit: fit
                                }
                            }
                            return {
                                transform: baseTransform,
                                objectFit: fit
                            }
                        }

                        if (config.selectedCameraId) {
                            return (
                                <video
                                    ref={videoRef}
                                    autoPlay
                                    playsInline
                                    muted
                                    className={styles.video}
                                    style={getVideoStyle(captureCardTransform, recordingFix !== 1 ? 'contain' : 'cover')}
                                    onLoadedMetadata={(e) => {
                                        const v = e.currentTarget
                                        if (v.videoWidth && v.videoHeight) setVideoAspect(v.videoWidth / v.videoHeight)
                                    }}
                                />
                            )
                        }

                        if ((config.cameraMode === 'ptp' || config.cameraMode === 'edsdk') && digicamLiveViewUrl) {
                            return (
                                <img
                                    key={digicamLiveViewKey}
                                    src={`${digicamLiveViewUrl}?t=${digicamLiveViewKey}`}
                                    alt="Live View"
                                    className={styles.video}
                                    style={getVideoStyle(standardTransform)}
                                    onError={(e) => {
                                        (e.target as HTMLImageElement).style.opacity = '0.3'
                                    }}
                                    onLoad={(e) => {
                                        const im = e.target as HTMLImageElement
                                        im.style.opacity = '1'
                                        if (im.naturalWidth && im.naturalHeight) setVideoAspect(im.naturalWidth / im.naturalHeight)
                                    }}
                                />
                            )
                        }

                        return (
                            <video
                                ref={videoRef}
                                autoPlay
                                playsInline
                                muted
                                className={styles.video}
                                style={getVideoStyle(standardTransform)}
                                onLoadedMetadata={(e) => {
                                    const v = e.currentTarget
                                    if (v.videoWidth && v.videoHeight) setVideoAspect(v.videoWidth / v.videoHeight)
                                }}
                            />
                        )
                    })()}

                    {/* Black Bars Overlay for Photo Slot Framing */}
                    {safeArea.width > 0 && (
                        <div className={styles.safeAreaOverlay}>
                            {safeArea.left > 0 && (
                                <>
                                    <div
                                        className={styles.leftBar}
                                        style={{ left: 0, width: `${safeArea.left}px`, top: 0, height: '100%' }}
                                    />
                                    <div
                                        className={styles.rightBar}
                                        style={{ left: `${safeArea.left + safeArea.width}px`, width: `${safeArea.left}px`, top: 0, height: '100%' }}
                                    />
                                </>
                            )}
                            {safeArea.top > 0 && (
                                <>
                                    <div
                                        className={styles.topBar}
                                        style={{ top: 0, height: `${safeArea.top}px`, left: 0, width: '100%' }}
                                    />
                                    <div
                                        className={styles.bottomBar}
                                        style={{ top: `${safeArea.top + safeArea.height}px`, height: `${safeArea.top}px`, left: 0, width: '100%' }}
                                    />
                                </>
                            )}
                        </div>
                    )}

                    {/* Loading Overlay */}
                    {isLoadingCamera && (
                        <div className={styles.loadingOverlay}>
                            <div className={styles.spinner}></div>
                            <p>Menyiapkan kamera...{initTry > 1 && ` (percobaan ${initTry})`}</p>
                        </div>
                    )}

                    {/* Camera Error Overlay */}
                    {cameraError && (
                        <div className={styles.errorOverlay}>
                            <h3>Kamera bermasalah</h3>
                            <p>{cameraError}</p>
                            <button
                                onClick={() => setInitRun(n => n + 1)}
                                className={styles.retryButton}
                            >
                                Coba lagi
                            </button>
                        </div>
                    )}

                    {/* Countdown Overlay */}
                    <AnimatePresence>
                        {captureState === 'countdown' && (
                            <motion.div
                                className={styles.countdownOverlay}
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                            >
                                <CountdownBurst key={countdown} value={countdown} />
                                <span className={styles.slotIndicator}>
                                    Foto {captureSlots.findIndex(s => s.id === currentFrame.slots[currentSlotIndex]?.id) + 1} dari {captureSlots.length}
                                </span>
                            </motion.div>
                        )}
                    </AnimatePresence>

                    {/* Capturing Flash */}
                    <AnimatePresence>
                        {captureState === 'capturing' && currentSession?.flipbook && (
                            <motion.div
                                className={styles.burstBanner}
                                initial={{ opacity: 0, y: 20 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0 }}
                            >
                                <span className="kiosk-title">{burstSaving ? 'Menyimpan foto' : 'Terus bergerak'}</span>
                            </motion.div>
                        )}
                        {captureState === 'capturing' && !currentSession?.flipbook && (
                            <motion.div
                                className={styles.flashOverlay}
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.1 }}
                            >
                                <SnapBurst />
                            </motion.div>
                        )}
                    </AnimatePresence>

                    {/* Preview */}
                    <AnimatePresence>
                        {(captureState === 'preview' || captureState === 'shotReview') && lastCapturedImage && (
                            <motion.div
                                className={styles.previewOverlay}
                                initial={{ opacity: 0, scale: 0.9 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0 }}
                            >
                                <img
                                    src={lastCapturedImage}
                                    alt="Captured"
                                    className={styles.previewImage}
                                    // Identical to the live view (see previewTransform); a turned image swaps its size limits
                                    style={{
                                        transform: previewTransform,
                                        ...(previewTransform.startsWith('rotate') && viewfinderSize.width
                                            ? { maxWidth: viewfinderSize.height * 0.98, maxHeight: viewfinderSize.width * 0.98 }
                                            : {})
                                    }}
                                />
                                <div className={`${styles.previewBadge} ${captureState === 'shotReview' ? styles.previewBadgeTop : ''}`}>
                                    Foto {captureSlots.findIndex(s => s.id === currentFrame.slots[currentSlotIndex]?.id) + 1}
                                    {captureState === 'shotReview' && touch ? ' · ketuk foto untuk ulangi' : ' tersimpan'}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                    {/* Retake mode 'afterShot': continue sticker over the shot (button 3 / tap) */}
                    {captureState === 'shotReview' && (
                        <div className={`${styles.readyButtonContainer} ${styles.shotReviewBar}`}>
                            <button className={styles.readyButton} onClick={() => pressKey(3)}>
                                {touch ? (
                                    <span>{allSlotsFilled ? 'Lanjut' : 'Lanjut ke pose berikutnya'}</span>
                                ) : (
                                    <>
                                        <span>Tekan</span>
                                        <span className={styles.readyKey}>3</span>
                                        <span>{allSlotsFilled ? 'untuk lanjut' : 'untuk pose berikutnya'}</span>
                                    </>
                                )}
                            </button>
                        </div>
                    )}
                    {/* Ready Button — sticker overlaid on the bottom of the preview */}
                    {captureState === 'idle' && cameraReady && (
                        <div className={styles.readyButtonContainer}>
                            <button className={styles.readyButton} onClick={handleReady}>
                                {touch ? (
                                    <span>{allSlotsFilled ? 'Ketuk untuk ulangi foto' : 'Ketuk untuk ambil foto'}</span>
                                ) : (
                                    <>
                                        <span>Tekan</span>
                                        <span className={styles.readyKey}>3</span>
                                        <span>{allSlotsFilled ? 'untuk ulangi foto' : 'untuk ambil foto'}</span>
                                    </>
                                )}
                            </button>
                        </div>
                    )}
                </div>
                </div>
            </div>

            {/* Review Popup */}
            <AnimatePresence>
                {captureState === 'reviewPopup' && (
                    <motion.div
                        className={styles.reviewPopupOverlay}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                    >
                        <motion.div
                            className={styles.reviewPopup}
                            initial={{ scale: 0.8, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.8, opacity: 0 }}
                        >
                            <div className={styles.reviewPopupHeader}>
                                <h3>Review Your Photos</h3>
                                <p className={styles.swipeHint}>Swipe or use buttons to navigate</p>
                            </div>

                            <div className={styles.reviewPopupPhoto}>
                                {(() => {
                                    const filledSlots = captureSlots.filter(slot =>
                                        photos.some(p => p.slotId === slot.id)
                                    )
                                    const currentSlot = filledSlots[reviewPhotoIndex]
                                    const photo = currentSlot ? photos.find(p => p.slotId === (currentSlot.duplicateOfSlotId || currentSlot.id)) : null

                                    return photo ? (
                                        <div className={styles.photoWrapper}>
                                            <motion.div
                                                className={styles.photoContainer}
                                                drag="x"
                                                dragConstraints={{ left: 0, right: 0 }}
                                                dragElastic={0.2}
                                                onDragEnd={(event, info) => {
                                                    const threshold = 100;
                                                    if (info.offset.x > threshold) {
                                                        handlePrevPhoto();
                                                    } else if (info.offset.x < -threshold) {
                                                        handleNextPhoto();
                                                    }
                                                }}
                                                initial={{ opacity: 0, scale: 0.8 }}
                                                animate={{ opacity: 1, scale: 1 }}
                                                exit={{ opacity: 0, scale: 0.8 }}
                                                transition={{ duration: 0.3 }}
                                            >
                                                <img src={photo.imagePath} alt={`Photo ${reviewPhotoIndex + 1}`} />
                                            </motion.div>
                                            
                                            {/* Navigation buttons below the image */}
                                            <div className={styles.navigationButtons}>
                                                <button 
                                                    className={styles.navBtn} 
                                                    onClick={handlePrevPhoto}
                                                    disabled={reviewPhotoIndex === 0}
                                                >
                                                    ‹
                                                </button>
                                                <span className={styles.photoCounter}>
                                                    {(() => {
                                                        const filledSlots = captureSlots.filter(slot =>
                                                            photos.some(p => p.slotId === slot.id)
                                                        )
                                                        return `${reviewPhotoIndex + 1}/${filledSlots.length}`
                                                    })()}
                                                </span>
                                                <button 
                                                    className={styles.navBtn} 
                                                    onClick={handleNextPhoto}
                                                    disabled={(() => {
                                                        const filledSlots = captureSlots.filter(slot =>
                                                            photos.some(p => p.slotId === slot.id)
                                                        )
                                                        return reviewPhotoIndex >= filledSlots.length - 1
                                                    })()}
                                                >
                                                    ›
                                                </button>
                                            </div>
                                        </div>
                                    ) : null
                                })()}
                            </div>

                            <div className={styles.reviewPopupControls}>
                                <button
                                    className={styles.retakeBtn}
                                    onClick={handleRetakeFromPopup}
                                >
                                    Ulangi foto ini
                                </button>
                                <button
                                    className={styles.continueBtn}
                                    onClick={handleContinueToReview}
                                >
                                    Lanjut
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            <ConfirmBackHomeModal
                isOpen={isConfirmModalOpen}
                onClose={() => setIsConfirmModalOpen(false)}
                onConfirm={() => {
                    endSession()
                    navigate('/')
                }}
            />

            {/* Live View Adjustment Panel */}
            <AnimatePresence>
                {isAdjustPanelOpen && (
                    <motion.div
                        initial={{ opacity: 0, x: 300 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 300 }}
                        transition={{ type: 'spring', damping: 25, stiffness: 200 }}
                        style={{
                            position: 'fixed',
                            top: 'calc(var(--top-chip-top) + 80px + 12px)', // under the prominent timer row
                            right: 'calc(var(--rail-w) + 20px)',
                            width: '320px',
                            backgroundColor: 'rgba(26, 26, 46, 0.95)',
                            backdropFilter: 'blur(10px)',
                            border: '2px solid var(--clay-yellow)',
                            borderRadius: '16px',
                            padding: '20px',
                            zIndex: 99,
                            color: '#FFFFFF',
                            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.5)'
                        }}
                    >
                        <h3 style={{ margin: '0 0 15px 0', borderBottom: '1px solid rgba(255,255,255,0.2)', paddingBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            Pengaturan Live View
                        </h3>

                        {/* Zoom Slider */}
                        <div style={{ marginBottom: '15px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                                <label>Zoom (Uniform)</label>
                                <span>{Math.round((config.cameraZoom || 1.0) * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                min="1.0"
                                max="3.0"
                                step="0.05"
                                value={config.cameraZoom || 1.0}
                                onChange={(e) => updateConfig({ cameraZoom: parseFloat(e.target.value) })}
                                style={{ width: '100%', cursor: 'pointer' }}
                            />
                        </div>

                        {/* Scale X Slider */}
                        <div style={{ marginBottom: '15px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                                <label>↔️ Lebar Video (Scale X)</label>
                                <span>{Math.round((config.cameraScaleX !== undefined ? config.cameraScaleX : (config.selectedCameraId ? 0.75 : 1.0)) * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                min="0.5"
                                max="2.0"
                                step="0.01"
                                value={config.cameraScaleX !== undefined ? config.cameraScaleX : (config.selectedCameraId ? 0.75 : 1.0)}
                                onChange={(e) => updateConfig({ cameraScaleX: parseFloat(e.target.value) })}
                                style={{ width: '100%', cursor: 'pointer' }}
                            />
                        </div>

                        {/* Scale Y Slider */}
                        <div style={{ marginBottom: '15px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                                <label>↕️ Tinggi Video (Scale Y)</label>
                                <span>{Math.round((config.cameraScaleY !== undefined ? config.cameraScaleY : 1.0) * 100)}%</span>
                            </div>
                            <input
                                type="range"
                                min="0.5"
                                max="2.0"
                                step="0.01"
                                value={config.cameraScaleY !== undefined ? config.cameraScaleY : 1.0}
                                onChange={(e) => updateConfig({ cameraScaleY: parseFloat(e.target.value) })}
                                style={{ width: '100%', cursor: 'pointer' }}
                            />
                        </div>

                        {/* Offset X Slider */}
                        <div style={{ marginBottom: '15px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                                <label>⬅️Geser Horizontal (X)</label>
                                <span>{config.cameraOffsetX || 0}px</span>
                            </div>
                            <input
                                type="range"
                                min="-400"
                                max="400"
                                step="1"
                                value={config.cameraOffsetX || 0}
                                onChange={(e) => updateConfig({ cameraOffsetX: parseInt(e.target.value) })}
                                style={{ width: '100%', cursor: 'pointer' }}
                            />
                        </div>

                        {/* Offset Y Slider */}
                        <div style={{ marginBottom: '20px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                                <label>⬆️⬇️ Geser Vertikal (Y)</label>
                                <span>{config.cameraOffsetY || 0}px</span>
                            </div>
                            <input
                                type="range"
                                min="-400"
                                max="400"
                                step="1"
                                value={config.cameraOffsetY || 0}
                                onChange={(e) => updateConfig({ cameraOffsetY: parseInt(e.target.value) })}
                                style={{ width: '100%', cursor: 'pointer' }}
                            />
                        </div>

                        {/* Action Buttons */}
                        <div style={{ display: 'flex', gap: '10px' }}>
                            <button
                                onClick={() => updateConfig({
                                    cameraZoom: 1.0,
                                    cameraScaleX: config.selectedCameraId ? 0.75 : 1.0,
                                    cameraScaleY: 1.0,
                                    cameraOffsetX: 0,
                                    cameraOffsetY: 0
                                })}
                                style={{
                                    flex: 1,
                                    padding: '8px 12px',
                                    borderRadius: '8px',
                                    border: '1px solid rgba(255,255,255,0.2)',
                                    background: 'transparent',
                                    color: '#FFF',
                                    cursor: 'pointer',
                                    fontWeight: 'bold',
                                    fontSize: '12px'
                                }}
                            >
                                Reset
                            </button>
                            <button
                                onClick={() => setIsAdjustPanelOpen(false)}
                                style={{
                                    flex: 1,
                                    padding: '8px 12px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    background: 'var(--clay-yellow)',
                                    color: '#1A1A2E',
                                    cursor: 'pointer',
                                    fontWeight: 'bold',
                                    fontSize: '12px'
                                }}
                            >
                                Selesai
                            </button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.div>
    )
}

export default CaptureSession
