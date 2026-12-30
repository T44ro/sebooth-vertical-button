// electron-builder afterPack: flip Electron fuses so a shipped Sebooth.exe cannot be turned into a
// plain Node runtime or debugger (ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect) and only loads app.asar.
// EnableEmbeddedAsarIntegrityValidation stays off: on Windows it needs the integrity hash that only
// newer electron-builder versions embed; turning it on without one risks an app that will not start.
const fs = require('fs')
const path = require('path')
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses')

// Installers get copied and the update feed is public, so no build may carry the .env passwords or a Google
// Cloud key, even if one is left in resources/. Booths reach payment, uploads and email through the server.
function dropSecrets(context) {
    for (const f of ['.env', 'resources/gcs-key.json']) fs.rmSync(path.join(context.packager.getResourcesDir(context.appOutDir), f), { force: true })
    console.log('[afterPack] .env and gcs-key.json left out')
}

exports.default = async function afterPack(context) {
    dropSecrets(context)
    const platform = context.electronPlatformName
    const name = context.packager.appInfo.productFilename
    const exe = platform === 'darwin'
        ? path.join(context.appOutDir, `${name}.app`)
        : path.join(context.appOutDir, platform === 'win32' ? `${name}.exe` : name)

    await flipFuses(exe, {
        version: FuseVersion.V1,
        resetAdHocDarwinSignature: platform === 'darwin',
        [FuseV1Options.RunAsNode]: false,
        [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
        [FuseV1Options.EnableNodeCliInspectArguments]: false,
        [FuseV1Options.OnlyLoadAppFromAsar]: true,
        [FuseV1Options.EnableCookieEncryption]: true
    })
    console.log(`[afterPack] Electron fuses flipped on ${path.basename(exe)}`)
}
