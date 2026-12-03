// Self-check for the session archive behind Loket "Belum dicetak": node scripts/check-session-archive.mjs
import { buildSync } from 'esbuild'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import assert from 'assert'

const bundle = join('node_modules', '.cache', 'session-archive-check.cjs')
buildSync({ entryPoints: ['src/main/services/SessionArchive.ts'], bundle: true, platform: 'node', external: ['electron'], outfile: bundle, logLevel: 'error' })
const { listLocalStrips, listBoothStrips, saveBoothStrip } = createRequire(import.meta.url)(join(process.cwd(), bundle))

const dir = mkdtempSync(join(tmpdir(), 'sebooth-archive-'))
try {
    const booths = join(dir, 'booths')
    const jpeg = Buffer.from([0xff, 0xd8, 0xff]).toString('base64')
    const taken = Date.now() - 3600000

    assert.deepStrictEqual(await listBoothStrips(booths), [], 'missing folder = empty list')
    assert.equal(await saveBoothStrip(booths, { sessionId: 'abc-1', deviceName: 'Booth A', createdAt: taken, imageData: jpeg }), true)
    const [strip] = await listBoothStrips(booths)
    assert.equal(strip.sessionId, 'abc-1')
    assert.equal(strip.sourceDevice, 'Booth A')
    assert.ok(Math.abs(strip.createdAt - taken) < 2, 'keeps the time of the session')

    for (const sessionId of ['../../evil', 'a/b', 'a\\b', '', undefined, 'x'.repeat(65)]) {
        assert.equal(await saveBoothStrip(booths, { sessionId, imageData: jpeg }), false, `must reject id ${sessionId}`)
    }
    assert.equal(await saveBoothStrip(booths, { sessionId: 'png', imageData: Buffer.from('not a jpeg').toString('base64') }), false)
    assert.equal(await saveBoothStrip(booths, { sessionId: 'abc-2', deviceName: '..\\..\\evil:*?@x', imageData: jpeg }), true)
    assert.deepStrictEqual(readdirSync(dir), ['booths'], 'device name cannot leave the folder')
    assert.equal((await listBoothStrips(booths)).length, 2)

    const sessions = join(dir, 'sessions')
    for (const [folder, files] of Object.entries({
        'Session_E_abc-3': ['strip_abc-3.jpg', 'strip_abc-3_4R_1pages.pdf', 'photo_1.jpg'],
        'Session_E_abc-4': ['photo_1.jpg'],
        Other: ['strip_abc-5.jpg']
    })) {
        mkdirSync(join(sessions, folder), { recursive: true })
        for (const f of files) writeFileSync(join(sessions, folder, f), 'x')
    }
    assert.deepStrictEqual((await listLocalStrips(sessions)).map(s => s.sessionId), ['abc-3'])
    assert.deepStrictEqual(await listLocalStrips(sessions, new Set(['Session_E_abc-3'])), [])
    console.log('session archive OK')
} finally {
    rmSync(dir, { recursive: true, force: true })
}
