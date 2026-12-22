import { useState, useEffect, useRef } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { motion } from 'framer-motion'
import { useSessionStore, useAppConfig, useQueueStore, useEventSessionStore } from '../stores'
import { ConfirmBackHomeModal } from '../components/ConfirmBackHomeModal'
import styles from './PrintingPage.module.css'
import { SeboothLogo } from '../components/brand/SeboothLogo'
import { printStrip } from '../lib/printStrip'

function PrintingPage(): JSX.Element {
    const navigate = useNavigate()
    const location = useLocation()
    const { currentSession, endSession, pickupLabel } = useSessionStore()
    const { config } = useAppConfig()
    const { activeTicketNumber, reset: resetQueue } = useQueueStore()
    const { recordPrint } = useEventSessionStore()
    
    const getHomeRoute = () => (config.queueEnabled && config.queueEventId) ? '/queue' : '/'
    
    const [showPickup, setShowPickup] = useState(false)
    const [printDeferred, setPrintDeferred] = useState(false)

    const sendSessionCompletedAndGoHome = async (printed = true) => {
        // Concert mode: tell the customer where to pick up, then free the booth for the next person.
        // No pickup code when the strip never reached a print queue — the error stays up so staff can step in.
        if (config.concertMode) {
            if (printed) {
                setPrintCompleted(true)
                setShowPickup(true)
            }
            setTimeout(() => {
                endSession()
                navigate('/')
            }, printed ? 6000 : 10000)
            return
        }
        // Send session_completed webhook if in queue mode
        if (config.queueEnabled && config.queueEventId && activeTicketNumber) {
            // Not awaited: offline it retries for up to 47 s and the booth would look frozen
            ;(window as any).api.queue.sendSessionCompleted({
                event_id: config.queueEventId,
                ticket_number: activeTicketNumber,
                session_id: currentSession?.id
            }).catch((err: unknown) => console.error('[PrintingPage] session_completed webhook failed:', err))
            resetQueue()
        }
        endSession()
        navigate(getHomeRoute())
    }
    
    const [error, setError] = useState<string | null>(null)
    const [printCompleted, setPrintCompleted] = useState(false)
    const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false)
    const hasStartedPrinting = useRef(false)

    // Get print quantity from navigation state, default to 2
    const printQuantity = location.state?.printQuantity || 2
    
    console.log('[PrintingPage] Navigation state:', location.state)
    console.log('[PrintingPage] Print quantity:', printQuantity)

    useEffect(() => {
        console.log('[PrintingPage] Component mounted')
        console.log('[PrintingPage] currentSession:', currentSession)
        console.log('[PrintingPage] compositePath:', currentSession?.compositePath)
        
        if (!printCompleted && (!currentSession || !currentSession.compositePath)) {
            console.log('[PrintingPage] Missing session or composite path, navigating home')
            navigate('/')
            return
        }

        // Prevent double printing in React Strict Mode
        if (!hasStartedPrinting.current) {
            console.log('[PrintingPage] Starting print process...')
            hasStartedPrinting.current = true
            handlePrint()
        } else {
            console.log('[PrintingPage] Print already started, skipping')
        }
    }, [currentSession?.compositePath, navigate])

    const handlePrint = async () => {
        setError(null)
        const result = await printStrip(config, currentSession!, printQuantity, pickupLabel || undefined)
        if (!result.success) {
            setError(result.error || 'Gagal mencetak')
            // Wait a bit so the error can be read, then go home
            setTimeout(() => sendSessionCompletedAndGoHome(false), 5000)
            return
        }
        setPrintCompleted(true)
        recordPrint(printQuantity)
        if (result.queued) setPrintDeferred(true)
        sendSessionCompletedAndGoHome()
    }

    const handleBackHome = () => {
        setIsConfirmModalOpen(true)
    }

    const handleConfirmBackHome = () => {
        sendSessionCompletedAndGoHome(printCompleted)
    }

    return (
        <div className={styles.container}>
            <ConfirmBackHomeModal
                isOpen={isConfirmModalOpen}
                onClose={() => setIsConfirmModalOpen(false)}
                onConfirm={handleConfirmBackHome}
            />

            {error && <div className={styles.errorMessage}>{error}{config.concertMode && !printCompleted && ' Cetakan tidak terkirim, panggil petugas booth.'}</div>}

            {showPickup ? (
                <div className={styles.content}>
                    <h1 className={`kiosk-title ${styles.title}`}>Ambil fotomu<br /><em>di loket</em></h1>
                    {pickupLabel && (
                        <>
                            <p className={styles.subtitle}>Sebutkan kode ini ke petugas loket</p>
                            <div className={styles.pickupCode}>{pickupLabel}</div>
                        </>
                    )}
                    {printDeferred && (
                        <p className={styles.pickupWarning}>Printer loket sedang tidak terhubung. Cetakan dikirim otomatis begitu tersambung.</p>
                    )}
                </div>
            ) : (
                <div className={styles.content}>
                    {/* The wordmark's paper sliding out of the slot doubles as the printing animation */}
                    <SeboothLogo theme="royal" ink="#ffffff" accent="#fe6b00" className={styles.logo} />
                    <h1 className={`kiosk-title ${styles.title}`}>Sedang <em>mencetak</em></h1>
                    <p className={styles.subtitle}>Sebentar ya, strip kamu sedang dikirim ke printer.</p>
                </div>
            )}
        </div>
    )
}

export default PrintingPage
