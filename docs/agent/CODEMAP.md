# Codemap (roadmap codebase)

Peta navigasi singkat: baca ini dulu, lalu `graphify query/explain` untuk detail, lalu buka file. Jangan baca file besar utuh — pakai offset/grep setelah tahu lokasinya.
Ukuran (baris) dicantumkan supaya tahu file mana yang mahal dibaca. Update file ini kalau ada file/route/IPC baru.

## Alur data satu sesi
```
Renderer page ──window.api.*──> preload/index.ts ──ipcRenderer.invoke('ns:action')──> main/ipc/<ns>.ipc.ts
                                                                                   └─> main/handlers/* (kamera, printer)
                                                                                   └─> main/services/* (queue, print, upload, image)
Browser/iPad (remote admin) ──fetch──> main/server.ts (Express :5050) ── renderer/lib/apiHelper.ts memilih IPC vs fetch
```

## "Mau ubah X → buka di sini"
| Kebutuhan | File utama |
|---|---|
| Urutan/route halaman | `renderer/App.tsx` (HashRouter) |
| State global (config, frame, sesi, kamera, filter, queue) | `renderer/stores/index.ts` (640) — `useAppConfig` L163, `useFrameStore` L228, `useSessionStore` L430, `useCameraStore` L538, `useFilterStore` L561, `useQueueStore` L610 |
| Tipe `AppConfig`, `SessionData`, `CameraHandler`, DTO | `shared/types.ts` (355) |
| Default/persist config di main | `main/services/ConfigService.ts` |
| Tambah IPC baru | `main/ipc/<ns>.ipc.ts` + `preload/index.ts` (366) + tipe di `shared/types.ts` |
| Tombol fisik 1/2/3 (rail kanan + anti-bounce) | `renderer/components/ButtonRail/ButtonRail.tsx` — page memanggil `useButtonHints({1,2,3})`; `KeyGuard` membuang tekanan dobel. Handler key tetap di tiap page |
| Gambar halaman depan (kru Kamera/Strip/Film, tirai, cermin lampu) | `scripts/draw-landing-art.py` (gambar ulang semua, ±1 menit) → `renderer/assets/landing/*.webp`; pemasangan `CREW`/`Crew` + `.booth` di `Landing.tsx`, posisi dan gerak di `Landing.module.css` |
| Animasi abstrak beranda (gradasi 2D, overlay live cam) | `renderer/components/brand/AmbientArt.tsx` (canvas: aurora/shapes/waves), config `landingArt`, layer `.artLayer` di `Landing.module.css`, kartu "Animasi Beranda" di Admin tab timers |
| Brand: logo animasi, font, tema poster | `renderer/components/brand/SeboothLogo.tsx` (+ `seboothLogoParts.ts`, port dari website), `renderer/styles/brand.css` (`.kiosk-title`, `.kiosk-kicker`, `.kiosk-num`), token `--brand-*` di `global.css` |
| Kamera DSLR Canon | `main/handlers/CanonEDSDKCamera.ts` (1042) ↔ `main/lib/canon/CanonHelper.cs` (629, compile → `CanonHelper.exe`) |
| ISO/shutter/aperture Canon + template indoor/outdoor | tabel `shared/canonExposure.ts`, `CanonEDSDKCamera.setExposureProp` → helper `SET_PROP iso|tv|av`, dipasang saat connect (`applyExposurePreset`), menu Kamera di Admin (saklar "Atur kamera dari aplikasi"); nyala + ISO≥800 = pengurang grain di `ImageProcessor.prepareSlot` |
| Tes kamera tanpa sesi (preview capture card + hasil test capture) | `components/CameraTestPanel` (Admin → Kamera, grup "Live view di layar booth") |
| Kamera lain | `main/handlers/`: `DigiCamHTTPCamera`, `DigiCamControlCamera`, `WIACamera`, `WIAShutterCamera`, `GPhotoCamera`, `MockCamera`; interface `CameraHandler.ts` |
| Pilih handler kamera / capture IPC | `main/ipc/camera.ipc.ts` (279) |
| Live view + countdown + capture UI | `renderer/pages/CaptureSession.tsx` (1521 — terbesar, baca per bagian) |
| Composite strip (canvas), frame GIF, payload simpan | `renderer/lib/composite.ts` (`buildComposite`, `buildGifFrames`, `buildSaveParams`, `getQRUrl`) — dipakai OutputPage & FinalizePage |
| Simpan lokal + GIF + live MP4 + antre upload (background) | `main/ipc/system.ipc.ts` (`system:finalize-session` → `generateHqGif` → `saveSessionLocally` → `enqueueSessionUpload`) |
| Filter/LUT | `main/ipc/image.ipc.ts` (`apply-filter`), `renderer/pages/ReviewSession.tsx` |
| Print lokal / antrean / riwayat | `main/services/PrintQueueService.ts`, `main/handlers/PrinterHandler.ts`, `main/ipc/printer.ipc.ts` |
| Shared printer multi-booth | `main/services/RemotePrintService.ts` (client, `sendOrQueue` → `userData/pending_prints/`, resend tiap 10s di `printer.ipc.ts`), `server.ts` `POST /api/remote-print` (dedupe per sessionId, file di `userData/print_jobs/`) |
| Arsip strip semua booth (Loket "Belum dicetak") | `main/services/SessionArchive.ts`, kirim: `RemotePrintService.syncSessions`, terima/daftar/cetak: `server.ts` (`/api/remote-print/missing`, `/api/remote-print/session`, `/api/print/sessions`) |
| Pembayaran QRIS (DOKU/Midtrans) | `main/ipc/payment.ipc.ts`, `renderer/pages/PaymentGateway.tsx` |
| Antrean website sebooth.in | `main/services/QueueService.ts`, `main/ipc/queue.ipc.ts`, `renderer/pages/QueueDisplay.tsx` |
| Upload cloud (GCS + baris Supabase) + retry offline | `main/ipc/cloud.ipc.ts` (`drainQueue`, `enqueueSessionUpload`), `main/services/UploadQueue.ts` (`userData/upload_queue.json`) |
| Concert mode (alur cepat konser) | config `concertMode`… di `shared/types.ts`; deadline di `useSessionStore`; `CaptureSession` → `PhotoReviewPage` → `FinalizePage` → `PrintingPage` (layar kode loket) |
| Email hasil | `main/ipc/email.ipc.ts`, `renderer/components/EmailModal/` |
| Bersih-bersih temp | `main/services/Janitor.ts` |
| Path userData/temp/resources | `main/lib/paths.ts`, env: `main/lib/env.ts` |
| Global crash guard, bootstrap | `main/index.ts` |
| Booth Guard (approval, lockdown, remote command, clone detection) | `main/guard/` (`client.ts` state machine, `protocol.ts`, `identity.ts`, `gate.ts`), pin `shared/guardPins.ts`, `renderer/components/LockScreen/`; panduan `docs/agent/BOOTH_GUARD.md` |
| Kunci LAN :5050, PIN admin | `main/lib/lanKey.ts`, `main/lib/adminPin.ts` |
| Batas path IPC file | `main/lib/safePath.ts` (dipakai system/image/printer/cloud ipc) |
| Fuses / bytecode build | `scripts/afterPack.cjs`, `electron.vite.config.ts` |
| Update jarak jauh (rilis GCS) | `main/guard/updater.ts`, `scripts/publish-release.mjs`, `build.publish` di `package.json` |
| Admin Dashboard | `renderer/pages/AdminDashboard.tsx` (2052 — **jangan baca utuh**; daftar menu di `MENU`, baris setelan dari `components/Settings`) |
| Portrait / tema | `.module.css` tiap page (`:global(body.app-portrait)`), `renderer/styles/global.css`; lebar stage = `100vw - var(--rail-w)` |

## Halaman (`renderer/pages/`, route → file)
| Route | File | Isi |
|---|---|---|
| `/` | `Landing.tsx` (660) | attract loop, custom bg, live cam bg |
| `/queue` | `QueueDisplay.tsx` (557) | IDLE/CALLED, QR link sesi |
| `/payment` | `PaymentGateway.tsx` (488) | order summary, cetak tambahan, QRIS |
| `/frames` | `FrameSelection.tsx` (260) | carousel frame |
| `/capture` | `CaptureSession.tsx` (1521) | live view, countdown, capture, live photo |
| `/photo-review` | `PhotoReviewPage.tsx` (267) | pratinjau strip + mirror + retake (konser → `/finalize`) |
| `/finalize` | `FinalizePage.tsx` | konser: preview strip, key 2 mirror, key 3/auto 15s cetak |
| `/flipbook` | `FlipbookPage.tsx` | paket flipbook: frame burst dari router state → `image:flipbook-sheets` (`services/FlipbookSheets.ts`) → preview animasi → cetak semua lembar berurutan (`printer:print`), auto 20s |
| `/loket` | `PickupCounter.tsx` | dashboard loket (juga dari HP: `http://<ip>:5050/#/loket`): cari kode, filter status/booth, tandai diambil, cetak ulang (satu/semua gagal), status booth via heartbeat. Selalu lewat HTTP `/api/print/*` di `server.ts` |
| `/review` | `ReviewSession.tsx` (340) | carousel filter, mirror |
| `/output` | `OutputPage.tsx` (890) | carousel strip/GIF/live photo, generate output |
| `/sharing` | `SharingPage.tsx` | QR 60 dtk + cetak di halaman yang sama (`lib/printStrip.ts`): pembayaran nyala = cetak otomatis, mati = pilih jumlah lewat 1/2/3 |
| `/printing` | `PrintingPage.tsx` | hanya concert (dari `/finalize`): kirim ke print queue, layar kode loket |
| `/gallery` | `GalleryPage.tsx` (304) | galeri lokal |
| `/admin` | `AdminDashboard.tsx` (2052) | menu samping: event, history, queue / flow, frames, filters, payment, sharing / camera, printer, display, system |

Komponen: `ConfirmBackHomeModal`, `EmailModal`, `QRCodeModal`, `SessionTimer`, `RailCalibrator` (Admin → Tampilan: sejajarkan angka rail dengan tombol asli).

## IPC (`ns:action`)
- **camera**: connect disconnect list status capture burst start-/stop-liveview get-liveview-url get-/set-property get-available-values start-/stop-recording-live-photo use-canon-edsdk use-direct-ptp use-mock use-real
- **system**: finalize-session save-session-locally generate-hq-gif read-file-base64 save-data-url copy-file find-session-strip rename-session-folder open-file-dialog get-temp-path get-user-data-path get-local-ip
- **image**: composite apply-filter generate-gif flipbook-sheets resize metadata prepare-slot (foto slot siap cetak, dipakai `composite.ts`)
- **printer**: list default print print-with-options remote-print check-print-server get-queue get-history
- **queue**: start-/stop-polling get-status generate-token send-session-started send-session-completed skip-ticket
- **payment**: doku-create-session doku-check-status midtrans-charge midtrans-status (via `/api/booth/payment` saat Booth Guard aktif) · **cloud**: upload-file get-queue · **email**: send is-configured · **config**: get update · **window**: toggle-fullscreen toggle-kiosk · **guard**: get-state (+ event `guard:state`) · **system**: get-lan-key verify-admin-pin

## Express (`main/server.ts`, :5050)
`GET /api/config` `POST /api/config` · `GET /api/sessions` · `GET /api/camera/liveview` · `GET /api/print/queue` `GET /api/print/history` `POST /api/print/jobs/:id/extra` (cetak tambahan dari Loket) · `POST /api/print/:sessionId` · `POST /api/remote-print` `GET /api/remote-print/status` · `GET /gallery/:sessionId` · `GET /monitor`

## Hub (paling banyak koneksi — ubah dengan hati-hati)
`useAppConfig`, `useSessionStore`, `useFrameStore`, `CanonEDSDKCamera`, `CameraHandler`/`CameraDevice`/`CaptureResult` (shared/types), `ConfirmBackHomeModal`, `App()`.

## Abaikan saat eksplorasi
`out/`, `node_modules/`, `sebooth-gallery/`, `graphify-out/`, `src/renderer/assets/` (binary), `src/main/lib/canon/*.dll|*.exe`, script `test-*.js`/`*-patch.js`/`fix.js` di root (eksperimen lama).
