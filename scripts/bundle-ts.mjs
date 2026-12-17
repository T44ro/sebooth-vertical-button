// Bundle one main-process TypeScript file for the self-checks (npm packages and electron stay external).
// Uses vite because it is a direct dependency: esbuild was only there through older vite and disappeared.
import { build } from 'vite'
import { createRequire } from 'module'
import { join } from 'path'

export async function loadTs(entry, name) {
    const outDir = join('node_modules', '.cache', name) // inside node_modules so `sharp` resolves
    await build({
        configFile: false,
        logLevel: 'error',
        resolve: { alias: { '@shared': join(process.cwd(), 'src', 'shared') } },
        build: { ssr: entry, outDir, emptyOutDir: true, minify: false, rollupOptions: { external: ['electron'], output: { format: 'cjs', entryFileNames: 'index.cjs' } } }
    })
    return createRequire(import.meta.url)(join(process.cwd(), outDir, 'index.cjs'))
}
