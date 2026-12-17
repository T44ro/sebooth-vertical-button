import { animate, useMotionValue, type MotionValue, type PanInfo } from 'framer-motion'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { emitMascot } from './mascotEvents'

export interface SwipeProps {
    style: { x: MotionValue<number>; touchAction: 'pan-y' }
    onPanStart: () => void
    onPan: (e: PointerEvent, info: PanInfo) => void
    onPanEnd: (e: PointerEvent, info: PanInfo) => void
}

// framer-motion cancels a tap only for `drag`, not `pan`: a swipe that ends over the card it started on still
// fires that card's onTap (the swipe picked a frame). Cards wrap onTap in swipeTap() so that tap is dropped.
let panning = false
export const swipeTap = (fn: () => void) => (): void => {
    if (!panning) fn()
}

/**
 * Horizontal swipe for a carousel (touch booth). Spread the result on a motion element that wraps the
 * track: it follows the finger, and on release either fires onPrev/onNext (far or fast enough) or not,
 * then springs back to 0 while the cards spring to their new slots, so the move reads as one glide.
 * Returns {} when disabled, so portrait/button mode keeps its plain track.
 */
export function useSwipe(onPrev: () => void, onNext: () => void, enabled: boolean, threshold = 70): SwipeProps | Record<string, never> {
    const x = useMotionValue(0)
    // A page left mid-swipe must not swallow the next page's taps
    useEffect(() => () => { panning = false }, [])
    if (!enabled) return {}
    return {
        style: { x, touchAction: 'pan-y' },
        onPanStart: () => { panning = true },
        // Damped follow: the track lags the finger a little, which feels like dragging a real strip
        onPan: (_e, info) => x.set(info.offset.x * 0.6),
        onPanEnd: (_e, info) => {
            const goNext = info.offset.x < -threshold || info.velocity.x < -500
            const goPrev = info.offset.x > threshold || info.velocity.x > 500
            if (goNext) {
                onNext()
                emitMascot('swipe', { dir: 'next' })
            } else if (goPrev) {
                onPrev()
                emitMascot('swipe', { dir: 'prev' })
            }
            animate(x, 0, { type: 'spring', stiffness: 260, damping: 30 })
            // The card's onTap runs in the same frame batch as this; release after it
            setTimeout(() => { panning = false }, 0)
        }
    }
}

/**
 * Phone-gallery swipe for a strip of evenly spaced cards (touch booth): the strip follows the finger 1:1,
 * rubber-bands past the first/last card, and on release a fling carries it over as many cards as its
 * momentum projects, then one spring (seeded with the release velocity) settles it on a card.
 * On release the parent's index moves by k cards while x jumps by k*spacing in the same commit, so the
 * picture does not move; cards must place their x instantly for that render (`gliding()` is true).
 */
export function useMomentumSwipe(opts: {
    enabled: boolean
    index: number
    count: number
    spacing: number
    onSettle: (index: number) => void
}): { swipe: SwipeProps | Record<string, never>; gliding: () => boolean } {
    const { enabled, index, count, spacing, onSettle } = opts
    const x = useMotionValue(0)
    const startX = useRef(0)
    // One gesture = one start/end even if framer runs two pan sessions for it (seen in dev StrictMode)
    const active = useRef(false)
    const pending = useRef<{ shift: number; velocity: number } | null>(null)
    useEffect(() => () => { panning = false }, [])

    // Same commit as the new index: compensate, then glide to the card
    useLayoutEffect(() => {
        const p = pending.current
        if (!p) return
        pending.current = null
        x.set(x.get() + p.shift)
        animate(x, 0, { type: 'spring', stiffness: 170, damping: 26, velocity: p.velocity, restDelta: 0.5 })
    }, [index, x])

    const gliding = (): boolean => pending.current !== null
    if (!enabled) return { swipe: {}, gliding }

    const maxX = index * spacing // dragging right shows earlier cards
    const minX = -(count - 1 - index) * spacing
    const band = (v: number): number => v > maxX ? maxX + (v - maxX) * 0.3 : v < minX ? minX + (v - minX) * 0.3 : v

    return {
        gliding,
        swipe: {
            style: { x, touchAction: 'pan-y' },
            onPanStart: () => {
                panning = true
                if (active.current) return
                active.current = true
                x.stop() // grab a card mid-glide
                startX.current = x.get()
            },
            onPan: (_e, info) => x.set(band(startX.current + info.offset.x)),
            onPanEnd: (_e, info) => {
                if (!active.current) return
                active.current = false
                const v = info.velocity.x
                const cur = x.get()
                // Where a free-spinning strip would stop (~phone decay), in cards
                let k = Math.round(-(cur + v * 0.28) / spacing)
                if (k === 0 && Math.abs(v) > 350 && Math.abs(cur) > 8) k = v < 0 ? 1 : -1
                k = Math.max(-index, Math.min(count - 1 - index, k))
                if (k !== 0) {
                    pending.current = { shift: k * spacing, velocity: v }
                    onSettle(index + k)
                    emitMascot('swipe', { dir: k > 0 ? 'next' : 'prev' })
                } else {
                    animate(x, 0, { type: 'spring', stiffness: 260, damping: 28, velocity: v, restDelta: 0.5 })
                }
                setTimeout(() => { panning = false }, 0)
            }
        }
    }
}
