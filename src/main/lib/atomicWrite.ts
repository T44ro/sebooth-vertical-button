import fs from 'fs'

/** Write through a temp file, so a power cut mid-write leaves the old file instead of half a JSON (= empty queue / default config). */
export function writeFileAtomic(file: string, data: string): void {
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, data, { encoding: 'utf8', flush: true })
    try {
        fs.renameSync(tmp, file)
    } catch {
        fs.writeFileSync(file, data, 'utf8') // target held open (antivirus): a plain write is better than not saving
    }
}
