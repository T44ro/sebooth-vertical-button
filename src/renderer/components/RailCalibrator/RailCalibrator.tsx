import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from './RailCalibrator.module.css'

type Positions = [number, number, number]

/**
 * Full-screen helper to line the rail's 1/2/3 markers up with the real buttons on the bezel.
 * Markers are drawn at the size and height the kiosk uses. Pressing a physical button selects its
 * marker (so it also shows which button is wired as which number); drag it or use the arrow keys.
 */
export function RailCalibrator({ positions, onChange, onClose }: {
    positions: Positions
    onChange: (next: Positions) => void
    onClose: () => void
}): JSX.Element {
    const [draft, setDraft] = useState<Positions>(positions)
    const [active, setActive] = useState(0)
    const dragging = useRef<number | null>(null)
    const draftRef = useRef(draft)
    draftRef.current = draft

    const move = (i: number, percent: number): void => {
        const next = [...draftRef.current] as Positions
        next[i] = Math.min(95, Math.max(5, Math.round(percent * 2) / 2))
        draftRef.current = next
        setDraft(next)
    }

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === '1' || e.key === '2' || e.key === '3') setActive(Number(e.key) - 1)
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                move(active, draftRef.current[active] + (e.key === 'ArrowUp' ? -0.5 : 0.5))
                onChange(draftRef.current)
            } else if (e.key === 'Escape') onClose()
            else return
            e.preventDefault()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [active, onChange, onClose])

    // Portal: inside the admin panel a fixed element would be sized to the panel, not to the screen
    return createPortal(
        <div
            className={styles.overlay}
            role="dialog"
            aria-label="Sejajarkan tombol"
            onPointerMove={(e) => {
                if (dragging.current !== null) move(dragging.current, (e.clientY / window.innerHeight) * 100)
            }}
            onPointerUp={() => {
                if (dragging.current === null) return
                dragging.current = null
                onChange(draftRef.current)
            }}
        >
            <div className={styles.guide}>
                <h2>Sejajarkan tombol</h2>
                <p>Tekan tombol asli di samping layar. Angkanya menyala di sini.</p>
                <p>Geser angka itu sampai panahnya tepat menunjuk tombol yang kamu tekan.</p>
                <button type="button" onClick={onClose}>Selesai</button>
            </div>
            <div className={styles.rail}>
                {draft.map((p, i) => (
                    <div
                        key={i}
                        className={`${styles.marker} ${i === active ? styles.active : ''}`}
                        style={{ top: `${p}%` }}
                        onPointerDown={(e) => {
                            dragging.current = i
                            setActive(i)
                            e.preventDefault()
                        }}
                    >
                        {i + 1}
                    </div>
                ))}
            </div>
        </div>,
        document.body
    )
}
