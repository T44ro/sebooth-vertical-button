import { useState, useEffect, useCallback, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import styles from './SessionTimer.module.css'

interface SessionTimerProps {
    duration: number // seconds
    onTimeout: () => void
    enabled: boolean
    label?: string
    // Capture page: big chip centred on the stage that turns orange in the last minute, so guests notice it
    prominent?: boolean
}

export function SessionTimer({ duration, onTimeout, enabled, label = 'Session', prominent = false }: SessionTimerProps): JSX.Element | null {
    const [timeLeft, setTimeLeft] = useState(duration)
    const [isWarning, setIsWarning] = useState(false)
    const onTimeoutRef = useRef(onTimeout)

    // Update ref when onTimeout changes
    useEffect(() => {
        onTimeoutRef.current = onTimeout
    }, [onTimeout])

    // Reset timer when duration changes
    useEffect(() => {
        setTimeLeft(duration)
    }, [duration])

    // Countdown logic
    useEffect(() => {
        if (!enabled) return

        const interval = setInterval(() => {
            setTimeLeft(prev => {
                if (prev <= 1) {
                    clearInterval(interval)
                    onTimeoutRef.current()
                    return 0
                }
                return prev - 1
            })
        }, 1000)

        return () => clearInterval(interval)
    }, [enabled])

    // Warning (orange) in the last 10 s, or the last minute when prominent; it pulses in the last 10 s
    const warnAt = prominent ? 60 : 10
    useEffect(() => {
        setIsWarning(timeLeft <= warnAt && timeLeft > 0)
    }, [timeLeft, warnAt])
    const isUrgent = timeLeft <= 10 && timeLeft > 0

    // Reset timer function (can be called from parent via ref if needed)
    const resetTimer = useCallback(() => {
        setTimeLeft(duration)
    }, [duration])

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
                <span className={styles.timerLabel}>{label}</span>
                <span className={styles.timerValue}>{formatTime(timeLeft)}</span>
            </motion.div>
        </AnimatePresence>
    )
}
