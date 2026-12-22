import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import QRCode from 'react-qr-code'
import { useSessionStore, useAppConfig, useQueueStore, useEventSessionStore } from '../stores'
import { SessionTimer } from '../components/SessionTimer'
import styles from './SharingPage.module.css'
import { useButtonHints } from '../components/ButtonRail/ButtonRail'
import { getQRUrl } from '../lib/composite'
import { printStrip } from '../lib/printStrip'

// How long the QR stays up (again after pressing print), then the booth is free for the next guest
const QR_SECONDS = 60

function SharingPage(): JSX.Element {
    const navigate = useNavigate()
    const { currentSession, endSession } = useSessionStore()
    const { config } = useAppConfig()
    const { activeTicketNumber, reset: resetQueue } = useQueueStore()
    const { activeEvent, recordPrint } = useEventSessionStore()

    const [qrUrl, setQrUrl] = useState<string | null>(null)
    const [isGenerating, setIsGenerating] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [printState, setPrintState] = useState<'off' | 'printing' | 'sent' | 'queued' | 'failed'>('off')
    const [printError, setPrintError] = useState('')
    const printStarted = useRef(false)
    // Paid quantity; startSession defaults to 2 (one sheet)
    const [quantity, setQuantity] = useState(currentSession?.printQuantity || 2)
    // Payment on: the number is already paid for, so it prints by itself. Off: the guest picks it here, QR in view.
    const choosing = config.printerEnabled && !config.paymentEnabled && printState === 'off'

    useEffect(() => {
        if (!currentSession) {
            navigate('/')
            return
        }

        generateQR()
        // The ref: this effect runs again when the QR settings change (and twice in dev), the strip prints once
        if (config.printerEnabled && config.paymentEnabled && !printStarted.current) {
            printStarted.current = true
            handlePrint()
        }
    }, [currentSession?.id, currentSession?.cloudSessionId, config.sharingMode, config.cloudPortalUrl, navigate])

    const generateQR = async () => {
        if (!currentSession) return
        setIsGenerating(true)
        setError(null)
        try {
            const eventName = activeEvent?.eventName || config.eventName || 'Sebooth Event'
            const createdAt = currentSession.createdAt || Date.now()
            const portalUrl = await getQRUrl(config, currentSession.cloudSessionId || currentSession.id, { eventName, createdAt })
            setQrUrl(portalUrl)
            localStorage.setItem(`gallery_${currentSession.id}`, portalUrl)
        } catch (err) {
            console.error('Failed to generate QR or get URL:', err)
            setError('Gagal membuat QR Code')
        } finally {
            setIsGenerating(false)
        }
    }

    const handlePrint = async () => {
        if (!currentSession) return
        setPrintState('printing')
        const result = await printStrip(config, currentSession, quantity)
        if (!result.success) {
            setPrintError(result.error || 'Gagal mencetak')
            setPrintState('failed')
            return
        }
        recordPrint(quantity)
        setPrintState(result.queued ? 'queued' : 'sent')
    }

    // Never awaited: offline it retries for up to 47 s and the booth would look frozen
    const sendSessionCompleted = async () => {
        if (config.queueEnabled && config.queueEventId && activeTicketNumber) {
            try {
                const windowApi = (window as any).api
                await windowApi.queue.sendSessionCompleted({
                    event_id: config.queueEventId,
                    ticket_number: activeTicketNumber,
                    session_id: currentSession?.id
                })
                console.log('[SharingPage] session_completed webhook sent')
            } catch (error) {
                console.error('[SharingPage] Failed to send session_completed:', error)
            }
        }
    }

    const handleHome = () => {
        sendSessionCompleted()
        endSession()
        if (config.queueEnabled && config.queueEventId) {
            resetQueue()
            navigate('/queue')
        } else {
            navigate('/')
        }
    }

    // Once the strip is printing there is nothing to press; only a failed print offers button 3
    const failed = printState === 'failed'
    useButtonHints(choosing ? {
        1: quantity > 2 ? { label: 'Kurangi' } : null,
        2: { label: 'Tambah cetak' },
        3: { label: `Cetak ${quantity} foto`, primary: true }
    } : failed ? { 3: { label: 'Cetak lagi', primary: true } } : {})

    useEffect(() => {
        if (!failed && !choosing) return
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === '3') handlePrint()
            else if (choosing && e.key === '1') setQuantity(Math.max(2, quantity - 2))
            else if (choosing && e.key === '2') setQuantity(quantity + 2)
            else return
            e.preventDefault()
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [failed, choosing, quantity])

    const printLine = {
        off: '',
        printing: 'Fotomu sedang dicetak',
        sent: 'Cetakanmu sedang keluar dari printer',
        queued: 'Printer sedang tidak terhubung. Cetakanmu dikirim otomatis begitu tersambung.',
        failed: `${printError.replace(/\.$/, '')}. Panggil petugas booth.`
    }[printState]

    return (
        <div className={styles.container}>
            {/* Starts once the QR is up, so the guest always gets the full minute to scan it */}
            <SessionTimer
                key={printState === 'off' ? 'choose' : 'qr'}
                duration={QR_SECONDS}
                onTimeout={handleHome}
                enabled={!isGenerating}
                label="Selesai dalam"
                warningLabel={choosing ? 'Belum dicetak, waktu hampir habis' : 'Scan sekarang, QR segera hilang'}
            />
            <motion.h1 
                initial={{ y: -50, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                className={`kiosk-title ${styles.title}`}
            >
                Ambil fotomu
            </motion.h1>
            
            <motion.p 
                initial={{ y: -30, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.1 }}
                className={styles.subtitle}
            >
                Pindai QR ini pakai kamera HP untuk mengunduh foto, GIF, dan video live.
            </motion.p>

            <motion.div 
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: 0.2, type: 'spring' }}
                className={styles.qrContainer}
            >
                {isGenerating ? (
                    <div className={styles.loadingQr}>
                        <div className={styles.spinner}></div>
                        <p>Menyiapkan QR</p>
                    </div>
                ) : error ? (
                    <div className={styles.loadingQr}>
                        <p className={styles.errorText}>{error}</p>
                    </div>
                ) : qrUrl ? (
                    <>
                        <div className={styles.qrCode}>
                            <QRCode value={qrUrl} size={460} level="H" />
                        </div>
                        <p className={styles.scanText}>Arahkan kamera HP ke sini</p>
                    </>
                ) : null}
            </motion.div>

            {choosing && (
                <div className={styles.quantity} role="status">
                    <span className={`kiosk-num ${styles.quantityNum}`}>{quantity}</span>
                    <span>foto akan dicetak<br /><small>{quantity / 2} lembar, isi 2 strip per lembar</small></span>
                </div>
            )}
            {printLine && <p className={`${styles.printLine} ${failed ? styles.printFailed : ''}`} role="status">{printLine}</p>}
        </div>
    )
}

export default SharingPage
