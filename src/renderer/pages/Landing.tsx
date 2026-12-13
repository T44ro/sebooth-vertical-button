import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { useCameraStore, useFrameStore, useAppConfig } from '../stores'
import styles from './Landing.module.css'
import { startRoute } from './Tutorial'
import { SeboothLogo } from '../components/brand/SeboothLogo'
import { AmbientArt, DEFAULT_AMBIENT_ART } from '../components/brand/AmbientArt'
import { useButtonHints, useInputMode } from '../components/ButtonRail/ButtonRail'
import { useElementSize } from '../lib/useElementHeight'
import { isWideView, toggleViewZoom } from '@shared/viewZoom'
import kamera from '../assets/landing/kamera.webp'
import kameraLids from '../assets/landing/kamera-lids.webp'
import strip from '../assets/landing/strip.webp'
import stripLids from '../assets/landing/strip-lids.webp'
import film from '../assets/landing/film.webp'
import filmLids from '../assets/landing/film-lids.webp'

/** The booth's own crew, all wearing the logo's eyes. Drawn by scripts/draw-landing-art.py: three tracings side by side + closed eyelids. */
const CREW = [['film', film, filmLids], ['kamera', kamera, kameraLids], ['strip', strip, stripLids]] as const

function Crew(): JSX.Element {
    return (
        <>
            {CREW.map(([name, cels, lids]) => (
                <div key={name} className={`${styles.crew} ${styles[name]}`} aria-hidden="true">
                    <div className={styles.act}>
                        <div className={styles.cels}><img src={cels} alt="" draggable={false} /></div>
                        <img className={styles.lids} src={lids} alt="" draggable={false} />
                    </div>
                </div>
            ))}
        </>
    )
}

// Canon kEdsPropID_Aspect values: zoom in = 1.6x crop, zoom out = full frame (wide).
const ASPECT = { in: '13', out: '0' } as const
// Survives Landing remounts; the camera itself keeps the setting between sessions.
let lastZoom: 'in' | 'out' | null = null

const formatFilePath = (p?: string): string => {
    if (!p) return ''
    if (p.startsWith('http') || p.startsWith('./') || p.startsWith('data:')) return p
    const normalized = p.replace(/\\/g, '/')
    return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`
}

function Landing(): JSX.Element {
    const navigate = useNavigate()
    const { cameras, selectedCamera, setCameras, selectCamera, setConnected, isConnected } = useCameraStore()
    const { frames, setActiveFrame } = useFrameStore()
    const { config, updateConfig } = useAppConfig()

    const isPortrait = config.appOrientation === 'portrait'
    const customBg = isPortrait ? config.customBgPortrait : config.customBgLandscape
    const customBgType = isPortrait ? config.customBgPortraitType : config.customBgLandscapeType

    const [showAdminModal, setShowAdminModal] = useState(false)
    const [adminPassword, setAdminPassword] = useState('')
    const [passwordError, setPasswordError] = useState(false)
    const [isLoading, setIsLoading] = useState(false)
    const [holdProgress, setHoldProgress] = useState(0)
    const [holdTimer, setHoldTimer] = useState<any | null>(null)
    const [showCameraMenu, setShowCameraMenu] = useState(false)
    const [zoom, setZoomState] = useState(lastZoom)
    const canZoom = config.cameraMode === 'edsdk'

    const setZoom = useCallback((z: 'in' | 'out') => {
        if (!canZoom) return
        lastZoom = z
        setZoomState(z)
        window.api.camera.setProperty('aspect', ASPECT[z]).catch(() => {})
    }, [canZoom])

    // PIN is checked in main (hash set by the owner via Booth Guard, attempt-limited)
    const tryAdminPin = useCallback(async (pin: string) => {
        const res = await (window as any).api?.system?.verifyAdminPin?.(pin).catch(() => null)
        if (res?.data?.ok) {
            setShowAdminModal(false)
            setPinSequence('')
            setAdminPassword('')
            navigate('/admin')
            return
        }
        // Wrong PIN closes the modal: on a button-only booth there is no other way out of it
        setPasswordError(true)
        setTimeout(() => {
            setPasswordError(false)
            setPinSequence('')
            setShowAdminModal(false)
        }, 1000)
    }, [navigate])

    // Live Camera Background States
    const videoRef = useRef<HTMLVideoElement>(null)
    const streamRef = useRef<MediaStream | null>(null)
    // Admin default (homeLiveCamEnabled, on unless turned off); the navbar toggle overrides it until config changes
    const homeLiveCam = config.homeLiveCamEnabled !== false
    const [liveCameraEnabled, setLiveCameraEnabled] = useState(homeLiveCam)
    const showCustomBg = !liveCameraEnabled && !!customBg
    useEffect(() => { setLiveCameraEnabled(homeLiveCam) }, [homeLiveCam])
    const [isCameraLoading, setIsCameraLoading] = useState(false)
    // Live preview: camera's own aspect, fitted into the free area under the hero
    const liveAreaRef = useRef<HTMLDivElement>(null)
    const liveArea = useElementSize(liveAreaRef)
    const [camAspect, setCamAspect] = useState(16 / 9)
    const rotation = config.cameraRotation || 0
    const sideways = rotation === 90 || rotation === 270
    const aspect = sideways ? 1 / camAspect : camAspect // upright picture

    // Check if video exists (simple check via extension or just try loading)
    useEffect(() => {
        // Auto-redirect to Queue Display when Queue Mode is active
        if (config.queueEnabled && config.queueEventId) {
            navigate('/queue')
            return
        }
    }, [config.queueEnabled, config.queueEventId, navigate])

    useEffect(() => {
        const fetchCameras = async (): Promise<void> => {
            try {
                const result = await window.api.camera.list()
                if (result.success && result.data) {
                    setCameras(result.data)
                    if (result.data.length > 0 && !selectedCamera) {
                        selectCamera(result.data[0])
                    }
                }
            } catch (error) {
                console.error('Failed to fetch cameras:', error)
            }
        }
        fetchCameras()
    }, [setCameras, selectCamera, selectedCamera])

    // Initialize live camera background when enabled
    useEffect(() => {
        if (!liveCameraEnabled) {
            // Cleanup if feature is disabled
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop())
                streamRef.current = null
            }
            if (videoRef.current) {
                videoRef.current.srcObject = null
            }
            return
        }

        const initCamera = async (): Promise<void> => {
            setIsCameraLoading(true)

            try {
                if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                    throw new Error('Camera API not available. Please check browser permissions.')
                }

                console.log('[Landing] Requesting camera access...')

                const videoConstraints: MediaTrackConstraints = {
                    width: { ideal: 1920, min: 640 },
                    height: { ideal: 1080, min: 480 },
                }

                if (config.selectedCameraId) {
                    videoConstraints.deviceId = { exact: config.selectedCameraId }
                } else {
                    videoConstraints.facingMode = 'user'
                }

                let stream: MediaStream
                try {
                    stream = await navigator.mediaDevices.getUserMedia({
                        video: videoConstraints,
                        audio: false
                    })
                } catch (primaryErr) {
                    if (config.selectedCameraId) {
                        console.warn('[Landing] Failed with exact deviceId, trying fallback without deviceId:', primaryErr)
                        stream = await navigator.mediaDevices.getUserMedia({
                            video: { width: { ideal: 1920, min: 640 }, height: { ideal: 1080, min: 480 } },
                            audio: false
                        })
                    } else {
                        throw primaryErr
                    }
                }

                console.log('[Landing] Camera stream acquired:', {
                    videoTracks: stream.getVideoTracks().length,
                    audioTracks: stream.getAudioTracks().length
                })

                streamRef.current = stream

                if (videoRef.current) {
                    videoRef.current.srcObject = stream
                    console.log('[Landing] Stream assigned to video element')

                    // Force play the video
                    videoRef.current.play().catch(e => {
                        // AbortError = a newer load superseded this play() call; the video still plays
                        if ((e as DOMException)?.name !== 'AbortError') console.error('[Landing] Video play error:', e)
                    })
                }

                setIsCameraLoading(false)
            } catch (error) {
                console.error('[Landing] Camera initialization error:', error)
                const errorMsg = error instanceof Error ? error.message : String(error)
                console.error('[Landing] Error details:', errorMsg)
                setLiveCameraEnabled(false)
                setIsCameraLoading(false)
            }
        }

        initCamera()

        return () => {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop())
                streamRef.current = null
            }
        }
    }, [liveCameraEnabled, config.selectedCameraId])

    const [pinSequence, setPinSequence] = useState('')
    const key1HoldTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
    const key1PressTimeRef = useRef<number | null>(null)

    const clearKey1Timer = useCallback(() => {
        if (key1HoldTimerRef.current) {
            clearInterval(key1HoldTimerRef.current)
            key1HoldTimerRef.current = null
        }
        setHoldProgress(0)
    }, [])

    const handleCameraSelect = async (cameraId: string): Promise<void> => {
        const camera = cameras.find(c => c.id === cameraId)
        if (camera) {
            selectCamera(camera)
            const result = await window.api.camera.connect(cameraId)
            setConnected(result.success && result.data === true)
            setShowCameraMenu(false)
        }
    }

    const handleStart = useCallback(async (): Promise<void> => {
        setIsLoading(true)
        try {
            if (!isConnected && selectedCamera) {
                const result = await window.api.camera.connect(selectedCamera.id)
                setConnected(result.success && result.data === true)
            }
            if (config.activeFrameId) {
                setActiveFrame(config.activeFrameId)
            } else if (frames.length > 0) {
                setActiveFrame(frames[0].id)
            }
            navigate(startRoute(config.concertMode, config.skipTutorial))
        } catch (error) {
            console.error('Failed to start session:', error)
        } finally {
            setIsLoading(false)
        }
    }, [isConnected, selectedCamera, setConnected, config.activeFrameId, config.concertMode, config.skipTutorial, setActiveFrame, frames, navigate])

    // Default view (160%) <-> wide view (100%) from the homepage: button 2 or the navbar pill; same crop as photo + clip
    const wideView = isWideView(config.digitalZoom)
    const toggleView = useCallback(() => {
        updateConfig({ digitalZoom: toggleViewZoom(config.digitalZoom) })
    }, [config.digitalZoom, updateConfig])

    // Keydown & Keyup listener for 5-second Key 1 Hold and the sequential admin PIN (buttons 1/2/3).
    // The PIN input must not autofocus: focused, it swallows the button presses below.
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return

            // If Admin Modal is open, handle sequential PIN entry (1 -> 2 -> 3)
            if (showAdminModal) {
                if (e.key === '1' || e.key === '2' || e.key === '3') {
                    e.preventDefault()
                    const nextSeq = pinSequence + e.key
                    setPinSequence(nextSeq)
                    if (nextSeq.length >= (config.adminPinLength || 3)) tryAdminPin(nextSeq)
                }
                return
            }

            // Normal Landing Page Key Navigation
            if (e.key === '1') {
                if (e.repeat) return
                setZoom('in')
                // Touch dock sends keydown only (untrusted, no keyup) → never start the admin hold there
                if (!e.isTrusted) return
                // Start 5-second hold timer for Key 1
                key1PressTimeRef.current = Date.now()
                clearKey1Timer()
                
                key1HoldTimerRef.current = setInterval(() => {
                    if (!key1PressTimeRef.current) return
                    const elapsed = Date.now() - key1PressTimeRef.current
                    const progress = Math.min(100, (elapsed / 5000) * 100)
                    setHoldProgress(progress)

                    if (elapsed >= 5000) {
                        clearKey1Timer()
                        key1PressTimeRef.current = null
                        setShowAdminModal(true)
                        setPinSequence('')
                        setPasswordError(false)
                    }
                }, 50)

            } else if (e.key === '2') {
                e.preventDefault()
                if (e.repeat) return
                // EDSDK: Canon aspect crop (1 = in, 2 = out); other modes: digital Default/Wide view toggle
                if (canZoom) setZoom('out')
                else if (liveCameraEnabled) toggleView()
            } else if (e.key === '3') {
                e.preventDefault()
                handleStart()
            }
        }

        const handleKeyUp = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
            if (showAdminModal) return

            if (e.key === '1') {
                if (key1PressTimeRef.current) {
                    const elapsed = Date.now() - key1PressTimeRef.current
                    clearKey1Timer()
                    key1PressTimeRef.current = null

                    // Short press of 1 does nothing: only button 3 starts (1 is held 5s for admin)
                    void elapsed
                }
            }
        }

        window.addEventListener('keydown', handleKeyDown)
        window.addEventListener('keyup', handleKeyUp)
        return () => {
            window.removeEventListener('keydown', handleKeyDown)
            window.removeEventListener('keyup', handleKeyUp)
            clearKey1Timer()
        }
    }, [showAdminModal, pinSequence, handleStart, clearKey1Timer, navigate, liveCameraEnabled, toggleView, canZoom, setZoom, tryAdminPin, config.adminPinLength])

    const handleAdminSubmit = (e: React.FormEvent): void => {
        e.preventDefault()
        tryAdminPin(adminPassword || pinSequence)
    }

    const touch = useInputMode() === 'touch'
    // Touch booth with the live camera on: tapping the camera starts the session, no start button
    const tapToStart = touch && liveCameraEnabled
    useButtonHints({
        ...(canZoom ? {
            1: { label: zoom === 'in' ? 'Zoom in (aktif)' : 'Zoom in' },
            2: { label: zoom === 'out' ? 'Zoom out (aktif)' : 'Zoom out' }
        } : liveCameraEnabled ? { 2: { label: wideView ? 'Default view' : 'Wide view', onScreen: true } } : {}),
        3: { label: 'Mulai foto', primary: true, onScreen: true }
    })
    const art = { ...DEFAULT_AMBIENT_ART, ...config.landingArt }

    return (
        <motion.div
            className={`${styles.container} ${liveCameraEnabled ? styles.hasLiveCam : ''} ${aspect < 1 ? styles.tall : ''} ${tapToStart ? styles.tapToStart : ''} ${showCustomBg ? styles.hasCustomBg : ''}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
        >

            {/* ── BACKDROP: the drawn booth curtain, or the operator's own image / video ── */}
            {!showCustomBg ? <div className={styles.curtain} /> : (
                customBgType === 'video' ? (
                    <video
                        src={formatFilePath(customBg)}
                        className={styles.customBackground}
                        autoPlay
                        loop
                        muted
                        playsInline
                    />
                ) : (
                    <img
                        src={formatFilePath(customBg)}
                        alt="Custom Background"
                        className={styles.customBackground}
                    />
                )
            )}

            {/* ── ABSTRACT ANIMATION: backdrop, or a translucent overlay above camera / custom background ── */}
            <div className={styles.artLayer}>
                <AmbientArt settings={art} overCamera={showCustomBg} />
            </div>

            {/* ── TOP NAV ── */}
            <header className={styles.navbar}>
                {/* Left side: live camera on/off, view */}
                <div className={styles.navLeft}>
                    <button
                        className={`${styles.navBtn} ${styles.navIcon}`}
                        onClick={() => setLiveCameraEnabled(v => !v)}
                        aria-label={liveCameraEnabled ? 'Matikan kamera' : 'Nyalakan kamera'}
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M23 7l-7 5 7 5V7z" />
                            <rect x="1" y="5" width="15" height="14" rx="2" />
                            {!liveCameraEnabled && <path d="M1 1l22 22" />}
                        </svg>
                    </button>

                    {liveCameraEnabled && (
                        <button className={styles.navBtn} onClick={toggleView} aria-label={wideView ? 'Ganti ke default view' : 'Ganti ke wide view'}>
                            <span className={styles.zoomKey}>2</span>
                            {wideView ? 'Wide view' : 'Default view'}
                        </button>
                    )}
                </div>

                {/* Right side: camera selector + admin trigger */}
                <div className={styles.navRight}>
                    {/* Camera Picker */}
                    <div className={styles.cameraPicker}>
                        <button
                            className={styles.navBtn}
                            aria-expanded={showCameraMenu}
                            onClick={() => setShowCameraMenu(v => !v)}
                        >
                            <span className={`${styles.statusDot} ${isConnected ? styles.connected : ''}`} />
                            <span className={styles.cameraName}>{selectedCamera?.name ?? 'Pilih kamera'}</span>
                            <svg className={styles.chevron} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M5 9l7 7 7-7" />
                            </svg>
                        </button>

                        <AnimatePresence>
                            {showCameraMenu && (
                                <motion.div
                                    className={styles.cameraDropdown}
                                    initial={{ opacity: 0, y: -8, scale: 0.97 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0, y: -8, scale: 0.97 }}
                                    transition={{ duration: 0.15 }}
                                >
                                    {cameras.length === 0 && (
                                        <div className={styles.dropdownEmpty}>Kamera tidak ditemukan</div>
                                    )}
                                    {cameras.map(cam => (
                                        <button
                                            key={cam.id}
                                            className={`${styles.dropdownItem} ${selectedCamera?.id === cam.id ? styles.activeItem : ''}`}
                                            onClick={() => handleCameraSelect(cam.id)}
                                        >
                                            {cam.name}
                                        </button>
                                    ))}
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                    <button
                        className={`${styles.navBtn} ${styles.navIcon}`}
                        onClick={() => {
                            setShowAdminModal(true)
                            setPinSequence('')
                            setPasswordError(false)
                        }}
                        aria-label="Admin"
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <circle cx="12" cy="12" r="3" />
                            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
                        </svg>
                    </button>
                </div>
            </header>

            {/* ── CREW on the stage floor while there is no live picture to gather around ── */}
            {!liveCameraEnabled && !showCustomBg && <div className={styles.floor}><Crew /></div>}

            {/* ── HERO: animated wordmark + call to action ── */}
            <section className={styles.hero}>
                <SeboothLogo theme="royal" className={styles.heroLogo} />
                <h1 className={`kiosk-title ${styles.headline}`}>
                    Siap <em>berpose?</em>
                </h1>
                {tapToStart ? null : (
                <button className={styles.ctaPrimary} onClick={handleStart} disabled={isLoading}>
                    {isLoading ? (
                        <SeboothLogo variant="mini" className={styles.ctaLoader} label="Memuat" />
                    ) : (
                        <>
                            {touch ? (
                                <span>Ketuk untuk mulai</span>
                            ) : (
                                <>
                                    <span>Tekan tombol</span>
                                    <span className={styles.ctaKey}>3</span>
                                    <span>untuk mulai</span>
                                </>
                            )}
                        </>
                    )}
                </button>
                )}
            </section>

            {/* ── LIVE PREVIEW: the camera in a lamp mirror (its aspect kept), the crew leaning in at the edges ── */}
            {liveCameraEnabled && (
                <div ref={liveAreaRef} className={styles.liveArea} style={{ '--aspect': aspect } as React.CSSProperties}>
                    {(() => {
                        const fitsHeight = liveArea.width / Math.max(1, liveArea.height) > aspect
                        const cardW = fitsHeight ? liveArea.height * aspect : liveArea.width
                        const cardH = fitsHeight ? liveArea.height : liveArea.width / aspect
                        const zoom = config.digitalZoom && config.digitalZoom > 1 ? ` scale(${config.digitalZoom})` : ''
                        return (
                            <div
                                className={`${styles.booth} ${tapToStart ? styles.tapStart : ''}`}
                                style={{ width: cardW, height: cardH }}
                                onClick={tapToStart && !isLoading ? handleStart : undefined}
                            >
                                <div className={styles.liveCard}>
                                    {tapToStart && <SeboothLogo theme="royal" className={styles.tapLogo} />}
                                    {tapToStart && (isLoading
                                        ? <SeboothLogo variant="mini" className={styles.tapLoader} label="Memuat" />
                                        : <span className={styles.tapHint}>Ketuk di sini untuk mulai sesi</span>)}
                                    <video
                                        ref={videoRef}
                                        className={styles.liveVideo}
                                        autoPlay
                                        muted
                                        playsInline
                                        onLoadedMetadata={(e) => {
                                            const v = e.currentTarget
                                            if (v.videoWidth && v.videoHeight) setCamAspect(v.videoWidth / v.videoHeight)
                                        }}
                                        style={{
                                            // sideways: the raw frame is laid out unrotated (swapped size), then turned upright
                                            width: sideways ? cardH : cardW,
                                            height: sideways ? cardW : cardH,
                                            transform: `translate(-50%, -50%) rotate(${rotation}deg) scaleX(-1)${zoom}`
                                        }}
                                    />
                                </div>
                                <div className={styles.lamps} />
                                <div className={`${styles.lamps} ${styles.lampsAlt}`} />
                                <Crew />
                            </div>
                        )
                    })()}
                </div>
            )}

            {/* ── 5-Second Key 1 Hold Progress Bar ── */}
            {holdProgress > 0 && (
                <div style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    width: 'calc(100vw - var(--rail-w))',
                    height: '8px',
                    backgroundColor: 'rgba(255, 255, 255, 0.2)',
                    zIndex: 9999
                }}>
                    <div style={{
                        width: `${holdProgress}%`,
                        height: '100%',
                        backgroundColor: '#ef4444',
                        transition: 'width 0.05s linear'
                    }} />
                </div>
            )}

            {/* ── ADMIN MODAL ── */}
            <AnimatePresence>
                {showAdminModal && (
                    <motion.div
                        className={styles.modalOverlay}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setShowAdminModal(false)}
                    >
                        <motion.div
                            className={styles.modal}
                            initial={{ scale: 0.9, y: 20 }}
                            animate={{ scale: 1, y: 0 }}
                            exit={{ scale: 0.9, y: 20 }}
                            onClick={e => e.stopPropagation()}
                        >
                            <h3>Akses Admin</h3>
                            <p style={{ fontSize: '14px', color: '#64748b', marginBottom: '16px', textAlign: 'center' }}>
                                Masukkan PIN admin dengan tombol 1, 2 dan 3
                            </p>

                            {/* Sequential PIN Dots Indicator */}
                            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', marginBottom: '20px' }}>
                                {Array.from({ length: config.adminPinLength || 3 }, (_, i) => i).map((i) => (
                                    <div
                                        key={i}
                                        style={{
                                            width: '20px',
                                            height: '20px',
                                            borderRadius: '50%',
                                            border: '2px solid #3b82f6',
                                            backgroundColor: pinSequence.length > i ? '#3b82f6' : 'transparent',
                                            transition: 'all 0.2s ease'
                                        }}
                                    />
                                ))}
                            </div>

                            <form onSubmit={handleAdminSubmit}>
                                <input
                                    type="password"
                                    placeholder="Atau ketik PIN"
                                    value={adminPassword || pinSequence}
                                    onChange={e => setAdminPassword(e.target.value)}
                                    className={`${styles.passwordInput} ${passwordError ? styles.error : ''}`}
                                />
                                <div style={{ display: 'flex', gap: '10px', marginTop: '12px' }}>
                                    <button
                                        type="button"
                                        onClick={() => setShowAdminModal(false)}
                                        style={{
                                            flex: 1,
                                            padding: '10px',
                                            borderRadius: '8px',
                                            border: '1px solid #cbd5e1',
                                            background: '#f8fafc',
                                            fontWeight: 700,
                                            cursor: 'pointer'
                                        }}
                                    >
                                        Batal
                                    </button>
                                    <button type="submit" className={styles.submitButton} style={{ flex: 1 }}>Enter</button>
                                </div>
                            </form>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

        </motion.div>
    )
}

export default Landing
