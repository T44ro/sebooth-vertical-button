import { useState, useEffect, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import styles from './SessionTimer.module.css'

interface SessionTimerProps {
    duration: number // seconds
    onTimeout: () => void
    enabled: boolean
    label?: string
    // Capture page: big chip centred on the stage so guests notice it
    prominent?: boolean
    warningLabel?: string
}

const WARN_AT_SECONDS = 30

export function SessionTimer({ duration, onTimeout, enabled, label = 'Session', prominent = false, warningLabel = 'Waktu hampir habis' }: SessionTimerProps): JSX.Element | null {
    const [timeLeft, setTimeLeft] = useState(duration)
    const [isWarning, setIsWarning] = useState(false)
    const onTimeoutRef = useRef(onTimeout)
    const leftRef = useRef(duration)

    // Update ref when onTimeout changes
    useEffect(() => {
        onTimeoutRef.current = onTimeout
    }, [onTimeout])

    // Reset timer when duration changes
    useEffect(() => {
        leftRef.current = duration
        setTimeLeft(duration)
    }, [duration])

    // Countdown logic
    useEffect(() => {
        if (!enabled) return

        const interval = setInterval(() => {
            // onTimeout stays out of the state updater: React may run an updater twice
            leftRef.current = Math.max(0, leftRef.current - 1)
            setTimeLeft(leftRef.current)
            if (leftRef.current === 0) {
                clearInterval(interval)
                onTimeoutRef.current()
            }
        }, 1000)

        return () => clearInterval(interval)
    }, [enabled])

    // Last 30 s, every page: big orange chip that says so in words; it pulses in the last 10 s
    useEffect(() => {
        setIsWarning(timeLeft <= WARN_AT_SECONDS && timeLeft > 0)
    }, [timeLeft])
    const isUrgent = timeLeft <= 10 && timeLeft > 0

    // Format time as MM:SS
    const formatTime = (seconds: number): string => {
        const mins = Math.floor(seconds / 60)
        const secs = seconds % 60
        return `${mins}:${secs.toString().padStart(2, '0')}`
    }

    if (!enabled) return null

    return (
        <AnimatePresence>
            <motion.div
                className={`${styles.timerOverlay} ${prominent ? styles.prominent : ''} ${isWarning ? styles.warning : ''} ${isUrgent ? styles.urgent : ''}`}
                role="timer"
                aria-label={`${label} ${formatTime(timeLeft)}`}
                initial={{ opacity: 0, y: -50 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -50 }}
            >
                <span className={styles.timerLabel}>{isWarning ? warningLabel : label}</span>
                <span className={styles.timerValue}>{formatTime(timeLeft)}</span>
            </motion.div>
        </AnimatePresence>
    )
}
