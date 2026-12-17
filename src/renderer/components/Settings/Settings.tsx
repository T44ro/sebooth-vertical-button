import { useId, useState, type ReactNode } from 'react'
import styles from './Settings.module.css'

/** Building blocks of the Admin pages: groups of rows, the name on the left and its control on the right. */

interface RowText {
    title: string
    note?: ReactNode
    disabled?: boolean
}

function Text({ title, note }: RowText): JSX.Element {
    return (
        <span className={styles.text}>
            <span className={styles.title}>{title}</span>
            {note && <span className={styles.note}>{note}</span>}
        </span>
    )
}

export function Group({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }): JSX.Element {
    return (
        <section className={styles.group}>
            <header className={styles.groupHead}>
                <div>
                    <h2>{title}</h2>
                    {note && <p>{note}</p>}
                </div>
                {action}
            </header>
            {children}
        </section>
    )
}

/** Rows that only matter because of the row above them. */
export function Nested({ children }: { children: ReactNode }): JSX.Element {
    return <div className={styles.nested}>{children}</div>
}

/** Free-form row. `stacked` puts a wide control under the text instead of beside it. */
export function Row({ title, note, disabled, stacked, children }: RowText & { stacked?: boolean; children?: ReactNode }): JSX.Element {
    return (
        <div className={`${styles.row} ${stacked ? styles.stacked : ''}`} data-disabled={disabled || undefined}>
            <Text title={title} note={note} />
            {children && <div className={styles.control}>{children}</div>}
        </div>
    )
}

export function ToggleRow({ title, note, disabled, checked, onChange }: RowText & { checked: boolean; onChange: (on: boolean) => void }): JSX.Element {
    return (
        <label className={styles.row} data-disabled={disabled || undefined}>
            <Text title={title} note={note} />
            <span className={styles.control}>
                <span className={styles.state} aria-hidden="true">{checked ? 'Nyala' : 'Mati'}</span>
                <input type="checkbox" role="switch" className={styles.switch} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
            </span>
        </label>
    )
}

export function RangeRow({ title, note, disabled, value, min, max, step = 1, format, onChange, action }: RowText & {
    value: number
    min: number
    max: number
    step?: number
    format: (v: number) => string
    onChange: (v: number) => void
    action?: ReactNode
}): JSX.Element {
    const id = useId()
    return (
        <div className={styles.row} data-disabled={disabled || undefined}>
            <label htmlFor={id} className={styles.textLabel}><Text title={title} note={note} /></label>
            <span className={styles.control}>
                <output className={styles.value} htmlFor={id}>{format(value)}</output>
                <input id={id} type="range" className={styles.range} min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
                {action}
            </span>
        </div>
    )
}

/** Saves on blur or Enter, so a half-typed number is never clamped or stored. Rupiah shows and accepts "25.000". */
export function NumberRow({ title, note, disabled, value, min, max = Infinity, step = 1, unit, onChange }: RowText & {
    value: number
    min: number
    max?: number
    step?: number
    unit?: string
    onChange: (v: number) => void
}): JSX.Element {
    const [draft, setDraft] = useState<string | null>(null)
    const rupiah = unit === 'Rp'
    const commit = (): void => {
        const typed = (rupiah ? draft?.replace(/\D/g, '') : draft)?.trim()
        if (typed && Number.isFinite(Number(typed))) onChange(Math.min(max, Math.max(min, Math.round(Number(typed)))))
        setDraft(null)
    }
    return (
        <label className={styles.row} data-disabled={disabled || undefined}>
            <Text title={title} note={note} />
            <span className={styles.control}>
                {rupiah && <span className={styles.unit}>Rp</span>}
                <input
                    type={rupiah ? 'text' : 'number'}
                    inputMode="numeric"
                    className={styles.number}
                    min={min}
                    max={Number.isFinite(max) ? max : undefined}
                    step={step}
                    value={draft ?? (rupiah ? value.toLocaleString('id-ID') : value)}
                    disabled={disabled}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={commit}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                />
                {unit && !rupiah && <span className={styles.unit}>{unit}</span>}
            </span>
        </label>
    )
}

export function TextRow({ title, note, disabled, value, onChange, placeholder, secret, maxLength, action }: RowText & {
    value: string
    onChange: (v: string) => void
    placeholder?: string
    secret?: boolean
    maxLength?: number
    action?: ReactNode
}): JSX.Element {
    const id = useId()
    return (
        <div className={styles.row} data-disabled={disabled || undefined}>
            <label htmlFor={id} className={styles.textLabel}><Text title={title} note={note} /></label>
            <span className={styles.control}>
                <input
                    id={id}
                    type={secret ? 'password' : 'text'}
                    className={maxLength ? styles.number : styles.input}
                    value={value}
                    placeholder={placeholder}
                    maxLength={maxLength}
                    disabled={disabled}
                    spellCheck={false}
                    onChange={(e) => onChange(e.target.value)}
                />
                {action}
            </span>
        </div>
    )
}

export function SelectRow({ title, note, disabled, value, options, placeholder, onChange, action }: RowText & {
    value: string
    options: { value: string; label: string }[]
    placeholder?: string
    onChange: (v: string) => void
    action?: ReactNode
}): JSX.Element {
    const id = useId()
    return (
        <div className={styles.row} data-disabled={disabled || undefined}>
            <label htmlFor={id} className={styles.textLabel}><Text title={title} note={note} /></label>
            <span className={styles.control}>
                <select id={id} className={styles.input} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
                    {placeholder && <option value="">{placeholder}</option>}
                    {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                {action}
            </span>
        </div>
    )
}

/** One choice out of a few: a list with explanations, cards with a drawing, or a short segmented bar. */
export function Choice<T extends string | number>({ label, look = 'list', value, options, onChange, disabled }: {
    label: string
    look?: 'list' | 'cards' | 'bar'
    value: T
    options: { value: T; label: string; note?: ReactNode; art?: ReactNode }[]
    onChange: (v: T) => void
    disabled?: boolean
}): JSX.Element {
    const name = useId()
    return (
        <div role="radiogroup" aria-label={label} className={styles[look]} data-disabled={disabled || undefined}>
            {options.map((o) => (
                <label key={o.value} className={styles.option}>
                    <input type="radio" name={name} checked={value === o.value} disabled={disabled} onChange={() => onChange(o.value)} />
                    {o.art && <span className={styles.art}>{o.art}</span>}
                    <span className={styles.text}>
                        <span className={styles.title}>{o.label}</span>
                        {o.note && <span className={styles.note}>{o.note}</span>}
                    </span>
                </label>
            ))}
        </div>
    )
}

export interface Status {
    tone: 'ok' | 'error' | 'busy' | 'warn'
    text: string
}

export function StatusText({ tone, children }: { tone: Status['tone']; children: ReactNode }): JSX.Element {
    return <p role="status" className={styles.status} data-tone={tone}>{children}</p>
}

/** Address or link to type on another device: one click selects all of it. */
export function Address({ children }: { children: string }): JSX.Element {
    return <code className={styles.address}>{children}</code>
}

/** Instructions that are only needed once. */
export function Help({ title, children }: { title: string; children: ReactNode }): JSX.Element {
    return (
        <details className={styles.help}>
            <summary>{title}</summary>
            {children}
        </details>
    )
}

export function Button({ kind = 'plain', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'plain' | 'main' | 'danger' }): JSX.Element {
    return <button type="button" {...props} className={`${styles.button} ${kind !== 'plain' ? styles[kind] : ''}`} />
}

export function Table({ head, rows, empty }: { head: string[]; rows: { key: string; cells: ReactNode[] }[]; empty: string }): JSX.Element {
    return (
        <div className={styles.tableWrap}>
            {rows.length === 0 ? <p className={styles.empty}>{empty}</p> : (
                <table className={styles.table}>
                    <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
                    <tbody>
                        {rows.map((r) => <tr key={r.key}>{r.cells.map((c, i) => <td key={head[i]}>{c}</td>)}</tr>)}
                    </tbody>
                </table>
            )}
        </div>
    )
}
