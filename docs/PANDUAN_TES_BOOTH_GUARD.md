# Panduan tes Booth Guard di laptop kedua

Kode: `origin/main` (Electron 45). Detail teknis: `docs/agent/BOOTH_GUARD.md`.

**Penting:** saat ini semua kunci di `src/shared/guardPins.ts` kosong, jadi Booth Guard MATI. Pull saja tidak cukup; selesaikan bagian A dulu.

## A. Sekali saja, di laptop utama (owner)

1. SQL Supabase sudah terpasang (Desember 2026).
2. Kunci server, recovery, dan secret antrean sudah dibuat di folder `Documents/Sebooth-Kunci-RAHASIA` laptop utama. Salin `BOOTH_SIGNING_KEY` ke Vercel; `RECOVERY_PUBLIC_KEY` ke env `BOOTH_RECOVERY_PUBKEYS`; `QUEUE_WEBHOOK_SECRET` ke Vercel dan ke Admin booth tanpa guard. Kalau Vercel sudah punya `BOOTH_SIGNING_KEY`, ganti dengan yang ini.
3. Pindahkan `recovery.pem` ke USB, hapus dari laptop.
4. Env Vercel lain: `SUPABASE_SERVICE_ROLE_KEY`, `GCS_SERVICE_ACCOUNT_JSON` (base64). Untuk tes bayar: `DOKU_CLIENT_ID`, `DOKU_SECRET_KEY`, `DOKU_SANDBOX=true`. Deploy ulang, pastikan route `/api/booth/*` ikut ter-deploy.
5. Di HP owner buka `https://www.sebooth.in/admin`, tab Booth Guard, "Daftarkan passkey device ini", salin JSON-nya. Daftarkan juga laptop sebagai cadangan.
6. Branch `test/booth-guard-pins` sudah berisi `SERVER_PUBLIC_KEY` dan `RECOVERY_PUBLIC_KEYS`. Tambahkan JSON passkey ke `OWNER_KEYS` di `src/shared/guardPins.ts` (kunci publik, boleh di-commit). Jangan commit file .pem, .env, atau BOOTH_SIGNING_KEY.
7. Commit dan push di branch itu saja. Jangan ke main: semua booth yang memakai build berpin terkunci sampai di-approve.

## B. Laptop kedua

Butuh Node 22.12 atau lebih baru, Git, dan internet.

1. Tutup Sebooth. Backup folder `%APPDATA%\sebooth` (PowerShell):
   ```powershell
   Copy-Item "$env:APPDATA\sebooth" "$env:USERPROFILE\Desktop\sebooth-backup" -Recurse
   ```
   Profil dimigrasi ke Electron 45; kembali ke versi lama bisa menghilangkan daftar frame.
2. Cek dulu ada perubahan lokal atau tidak, dan simpan (commit) kalau ada:
   ```bash
   git status
   ```
3. Ambil kode (nama remote `origin` harus `T44ro/sebooth-vertical-button`; cek dengan `git remote -v`):
   ```bash
   git fetch origin
   ```
   ```bash
   git switch test/booth-guard-pins
   ```
4. Pasang paket:
   ```bash
   npm ci
   ```
5. `.env` dan `google-key.json` tidak perlu disalin untuk tes guard: saat guard aktif, upload lewat server. Kalau perlu, salin lewat USB, jangan lewat git.
6. Jalankan:
   ```bash
   npm run dev
   ```
   **Jangan menyalin folder `%APPDATA%\sebooth\guard` dari laptop utama** kecuali untuk tes clone (C8).

## C. Skenario tes

| # | Lakukan | Harus terjadi |
|---|---|---|
| 1 | Jalankan app pertama kali | LockScreen, status `pending` di dashboard dan kode device cocok |
| 2 | Saat terkunci, tekan 1/2/3 dan buka `http://localhost:5050` | Tidak bisa mulai sesi; server menjawab 503 |
| 3 | Approve dari HP dengan passkey | Terbuka tanpa restart (maks ±30 dtk) |
| 4 | Lock dari HP, lalu Unlock | Terkunci, lalu terbuka |
| 5 | Lock, tutup app, buka lagi (juga tanpa internet) | Tetap terkunci |
| 6 | Cabut internet saat aktif, lakukan satu sesi | Tetap bisa (masa tenggang 3 hari) |
| 7 | Mundurkan jam PC 2 jam, buka app, lalu kembalikan jam | `stale`; pulih setelah heartbeat sukses |
| 8 | Clone: salin folder `guard` ke PC lain | PC lain muncul sebagai `pending` baru, tidak ikut terbuka |
| 9 | Tutup app, edit file state di folder `guard` (bukan `identity.json`) | Terkunci (`tamper`); buka lagi dengan Unlock |
| 10 | Set PIN admin dari dashboard; coba PIN salah 5 kali | Jeda 5 menit, lalu PIN benar bisa masuk |
| 11 | Satu sesi penuh sampai QR | Foto muncul di portal (upload bertanda tangan) |
| 12 | Revoke, lalu approve lagi | `pending` baru, terbuka setelah approve |
| 13 | Unlock dengan recovery key (lihat dokumen teknis) | Terbuka tanpa passkey |

Lakukan 1-6 dulu. Skenario 7, 8, 9, 12 sengaja memicu kunci: siapkan HP owner dan jangan lakukan di booth yang sedang dipakai event.

**Update jarak jauh belum bisa dites**: hanya jalan di app ter-install, dan butuh `RELEASE_PUBLIC_KEY` (`node scripts/publish-release.mjs keygen <file-di-USB>`), `version` baru, dan rilis di bucket.

## D. Sekalian cek hardware

- Admin > Printers: pilih antrean yang online (laptop lain bisa bernama `DS-RX1` atau `DS-RX1 (Copy 1)`).
- Satu sesi dengan Canon + capture card, cetak dari halaman Sharing, cek potongan 2 inci.
- Tombol fisik 1/2/3 (portrait).

## E. Kalau bermasalah

- Tidak ada LockScreen: pin masih kosong, atau branch salah.
- Macet `pending` dan tidak muncul di dashboard: cek internet, deploy website, dan env Vercel.
- "Electron uninstall": jalankan `npx install-electron` lalu ulangi.
- Port 5050 bentrok: ada Sebooth lain yang masih terbuka.
- Kembali ke awal: tutup app, `git switch main`, kembalikan folder backup.
