import { MiniCam } from '../CaptureArt/CaptureArt'

/** Small drawings that show what an Admin choice means, in the kiosk's sticker style (flat fills, ink outline). */

const INK = '#00113a'
const SUN = '#ffc928'
const ORANGE = '#fe6b00'
const DEEP = '#1636a3'
const WHITE = '#ffffff'

/** The Sebooth logo's two eyes, as what is on the booth screen. */
function Eyes({ x, y, r }: { x: number; y: number; r: number }): JSX.Element {
    return (
        <g>
            {[x - r * 1.08, x + r * 1.08].map((cx) => (
                <g key={cx}>
                    <circle cx={cx} cy={y} r={r} fill={ORANGE} />
                    <circle cx={cx + r * 0.22} cy={y + r * 0.1} r={r * 0.5} fill={DEEP} />
                </g>
            ))}
        </g>
    )
}

export function OrientationArt({ mode }: { mode: 'portrait' | 'landscape' }): JSX.Element {
    return mode === 'portrait' ? (
        <svg viewBox="0 0 200 120" aria-hidden="true">
            <path d="M74 112h44v8H74z" fill={INK} />
            <rect x="62" y="5" width="86" height="108" rx="10" fill={WHITE} stroke={INK} strokeWidth="5" />
            <rect x="72" y="15" width="50" height="88" rx="4" fill={DEEP} stroke={INK} strokeWidth="4" />
            <Eyes x={97} y={52} r={10} />
            <path d="M84 78h26" stroke={WHITE} strokeWidth="5" strokeLinecap="round" />
            <circle cx="135" cy="32" r="6.5" fill={SUN} stroke={INK} strokeWidth="4" />
            <circle cx="135" cy="59" r="6.5" fill={SUN} stroke={INK} strokeWidth="4" />
            <circle cx="135" cy="86" r="6.5" fill={ORANGE} stroke={INK} strokeWidth="4" />
        </svg>
    ) : (
        <svg viewBox="0 0 200 120" aria-hidden="true">
            <path d="M84 92h32v22H84z" fill={INK} />
            <rect x="22" y="8" width="156" height="88" rx="10" fill={WHITE} stroke={INK} strokeWidth="5" />
            <rect x="32" y="18" width="136" height="68" rx="4" fill={DEEP} stroke={INK} strokeWidth="4" />
            <Eyes x={76} y={52} r={13} />
            <circle cx="132" cy="50" r="15" fill="none" stroke={SUN} strokeWidth="5" />
            <g transform="rotate(-24 134 52)">
                <rect x="123" y="46" width="24" height="78" rx="12" fill="#ffd2a8" stroke={INK} strokeWidth="5" />
                <path d="M130 53h10v9h-10z" fill={WHITE} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
            </g>
        </svg>
    )
}

/** The mascot camera, turned the way the real one is mounted. */
export function CameraTilt({ deg }: { deg: number }): JSX.Element {
    return <span style={{ width: 96, display: 'block', transform: `rotate(${deg}deg)` }}><MiniCam /></span>
}

/** Portrait screen with the button rail where the sliders put it. */
export function RailArt({ positions }: { positions: number[] }): JSX.Element {
    return (
        <svg viewBox="0 0 130 220" aria-hidden="true">
            <rect x="4" y="4" width="122" height="212" rx="10" fill={DEEP} stroke={INK} strokeWidth="5" />
            <Eyes x={52} y={84} r={15} />
            <path d="M30 124h44" stroke={WHITE} strokeWidth="7" strokeLinecap="round" />
            <path d="M97 6v208" stroke={INK} strokeWidth="4" />
            {positions.map((p, i) => (
                <g key={i} transform={`translate(111 ${10 + p * 2})`}>
                    <circle r="10" fill={i === 2 ? ORANGE : SUN} stroke={INK} strokeWidth="3.5" />
                    <text y="4.5" textAnchor="middle" fontSize="13" fontWeight="800" fill={INK}>{i + 1}</text>
                </g>
            ))}
        </svg>
    )
}

const ICONS = {
    event: 'M4 6h16v14H4zM4 10.5h16M8 3.5V7M16 3.5V7',
    history: 'M4.5 12a7.5 7.5 0 1 0 2.4-5.5L4.5 8.6M4.5 4.5v4.1h4.1M12 8v4.4l3 1.8',
    queue: 'M3.5 7h17v3.2a1.9 1.9 0 0 0 0 3.6V17h-17v-3.2a1.9 1.9 0 0 0 0-3.6zM14.5 7v2M14.5 11v2M14.5 15v2',
    flow: 'M12 20.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM12 9v4l2.6 1.6M9.8 2.8h4.4M12 2.8v2.7',
    frames: 'M7 3h10v18H7zM9.5 5.5h5v3.4h-5zM9.5 11h5v3.4h-5zM9.5 17.8h5',
    filters: 'M12 3.5s6 6.2 6 10.7a6 6 0 0 1-12 0C6 9.7 12 3.5 12 3.5zM12 17.4a3.2 3.2 0 0 0 3.2-3.2',
    payment: 'M3 6h18v12.5H3zM3 10h18M6.5 14.8h4.5',
    sharing: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM20 14v2.5M14 20h2.5M19.8 19.8h.2',
    camera: 'M3.5 8h4l1.7-3h5.6l1.7 3h4v11.5h-17zM12 17a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2z',
    printer: 'M7 9V3.5h10V9M7 17.5H3.5V9h17v8.5H17M7 14h10v6.5H7z',
    display: 'M3 4.5h18V16H3zM8.5 20h7M12 16v4M16.5 4.5V16',
    system: 'M4 7h9M17.5 7H20M4 17h2.5M11 17h9M15.3 9.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6zM8.8 19.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6z',
    back: 'M14.5 5.5 8 12l6.5 6.5'
}

export type IconName = keyof typeof ICONS

export function Icon({ name }: { name: IconName }): JSX.Element {
    return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={ICONS[name]} />
        </svg>
    )
}
