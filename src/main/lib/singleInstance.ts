import { app, BrowserWindow } from 'electron'

// Auto-start plus a staff double click must not run two kiosks: the second one fights for the camera and
// port 5050, and marks the first one's running print job as failed. Exits before any service is loaded.
// Dev is left out: electron-vite starts the new process while the old one may still hold the lock.
if (app.isPackaged) {
    if (!app.requestSingleInstanceLock()) process.exit(0)
    app.on('second-instance', () => {
        const win = BrowserWindow.getAllWindows()[0]
        if (!win) return
        if (win.isMinimized()) win.restore()
        win.focus()
    })
}
