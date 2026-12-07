import { app } from 'electron'
import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { GUARD_ENABLED } from '@shared/guardPins'

// Tiny shared flag read by the IPC gate and the LAN server. Kept free of heavy imports because
// gate.ts loads it before any IPC handler is registered.
// Fails closed: with the guard enabled, everything is locked until the guard has read its state.
let locked = GUARD_ENABLED

export const isGuardLocked = (): boolean => locked
export const setGuardLocked = (value: boolean): void => { locked = value }

// Completed sessions today, for the owner's live status and daily history (counted from system:finalize-session calls).
// Saved to userData so a restart mid-day does not reset the count (the server keeps the day's highest value).
let sessionDay = ''
let sessionCount = 0
const counterFile = (): string => join(app.getPath('userData'), 'sessions-today.json')
const loaded = readFile(counterFile(), 'utf8')
    .then((raw) => { const v = JSON.parse(raw); if (typeof v.day === 'string' && Number.isSafeInteger(v.count)) { sessionDay = v.day; sessionCount = v.count } })
    .catch(() => {})

/** Local calendar day, e.g. '2026-12-07' (the booth's own date, used as the history key). */
export const localDay = (): string => new Date().toLocaleDateString('en-CA')

export function noteIpc(channel: string): void {
    if (channel !== 'system:finalize-session') return
    loaded.then(() => {
        const today = localDay()
        if (today !== sessionDay) { sessionDay = today; sessionCount = 0 }
        sessionCount++
        writeFile(counterFile(), JSON.stringify({ day: sessionDay, count: sessionCount })).catch(() => {})
    })
}
export const sessionsToday = (): number => (sessionDay === localDay() ? sessionCount : 0)
