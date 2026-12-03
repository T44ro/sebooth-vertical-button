# DESIGN.md: rencana redesign kiosk Sebooth (dibatalkan)

> **Status 22 Nov 2026: DIBATALKAN.** Tema "studio malam" sempat diterapkan, lalu pemilik memilih kembali ke gaya stiker kartun lama (biru royal, outline ink, bayangan keras, Bayon). Semua perubahan tema sudah dikembalikan. Yang dipertahankan hanya perbaikan audit:
> - Ungu hilang: animasi blob beranda (`landingArt`) default mati + migrasi sekali jalan di `ConfigService` (flag `landingArtStudio`) yang mematikan palet aurora default di booth lama; palet pilihan operator tidak disentuh.
> - Teks tanpa tanda seru/elipsis, string Inggris di Output/Printing diganti bahasa Indonesia, em dash dihapus.
> - Label versi palsu `v1.0.0` di Landing dan Queue dihapus.
>
> Label rail 14px sengaja tidak diperbesar: rail portrait 165px, label lebih besar memotong kata di tengah. Sisa dokumen ini disimpan sebagai arsip keputusan.

Status awal: draft. Semua tesis di bawah berstatus **UNVALIDATED**.
Dasar: [UI_AUDIT_2026-11.md](UI_AUDIT_2026-11.md), DNA sekarang [dna/current.json](dna/current.json), DNA target [dna/target-studio.json](dna/target-studio.json).
Cakupan: halaman kiosk + komponen bersama di `src/renderer`. Admin Dashboard dan web portal (`sebooth-website`) di luar cakupan.

## Wajib tetap (dikunci pemilik, 22 Nov 2026)

1. **Warna brand biru dan oranye.** Keluarga biru brand (`--brand-royal #1d43c4`, `--brand-navy #002366`, `--brand-ink #00113a`) dan oranye (`--brand-orange #ff4500`, `--brand-orange-soft #fe6b00`) tetap jadi warna utama. Tidak ada warna dasar baru (tidak ada arang, krem sebagai latar, emas).
2. **Logo Sebooth** (`SeboothLogo`, bentuk dan warnanya; sinkron dengan web portal).
3. **Urutan sesi** tidak berubah, di mode normal dan concert, portrait dan landscape: route, urutan halaman, `startRoute()`, langkah print quantity concert, `GuideTransition` `SCRIPT`, `PORTRAIT_BUSY_ROUTES`, dan handler tombol 1/2/3 tidak disentuh. Redesign hanya mengganti lapisan visual dan teks.

Mode paint: **partial**. Yang boleh berubah: peran tiap warna di dalam palet brand, tipe, bentuk, bayangan, gerak, hiasan, dan copy.

## 0. Skill yang dipakai dan untuk apa

| Skill | Dipakai untuk | Status |
|---|---|---|
| `unslop` | Checklist tanda slop, 5 baris arah (produk, karakter, dunia, momen, signature), urutan 9 pass | Audit selesai; pass dipakai di Fase 3 |
| `paint` (genjutsu) | Kerangka pipeline: brainstorm → tesis visual + interaksi → design system (MASTER) → per halaman → audit akhir | Brainstorm/gate tesis belum dijawab (bagian 1) |
| `design-audit` + `tells` (genjutsu) | Scanner otomatis tell AI + inventaris durasi/easing/warna/radius | Sudah dijalankan; diulang di akhir tiap fase |
| `design-dna` | Ekstrak DNA sekarang (warna diukur dari screenshot), DNA target, verifikasi warna hasil vs target | `current.json` + `target-studio.json` ditulis; verifikasi setelah implementasi |
| `motion-design` | Arketipe gerak Premium, tabel durasi, easing masuk/keluar, aturan 1/3, stagger | Dipakai di bagian 3 |
| `cast` (genjutsu) | Implementasi "satu gerak utama" (print reveal) dengan modul framer-motion | Fase 3 |
| `gsap-*` | Tidak dipakai | Proyek sudah pakai `framer-motion`; menambah GSAP = dependency baru tanpa kebutuhan (aturan paint: hormati library yang ada) |
| `daisyui`, `shadcn` | Tidak dipakai | Proyek pakai CSS modules, tanpa Tailwind/Radix; memakainya berarti menulis ulang semua komponen |
| `bunshin` | Tidak dipakai | Pipeline untuk website (web only), biaya 6 sampai 13 juta token; ini kiosk Electron dengan hardware |

## 1. Keputusan yang perlu dijawab (gate paint)

Dijawab satu per satu, berurutan, karena jawaban pertama mengubah pertanyaan berikutnya.

Preview tesis (Fase 0): https://claude.ai/artifact/MiHWZcC8viPVnUa1Bmu4WV (private, sekali pakai; tidak dijadikan kode).

| # | Pertanyaan | Usulan |
|---|---|---|
| D1 | Mode | **Dijawab: partial** (lihat "Wajib tetap") |
| D7 | Peran biru | **Dijawab: (a) navy jadi latar**, royal jadi cahaya + status terpilih |
| D2 | Ganti total, atau jadi tema pilihan di Admin (`kioskTheme`) | Ganti total. Dua tema = dua kali kerja tiap ubah halaman |
| D3 | Font dan gaya tulisan | **Diserahkan ke desainer (22 Nov 2026), diputuskan di bagian 3a** |
| D4 | Maskot kamera | Dikecilkan: Landing (pojok) + `GuideTransition` tetap; loop hiasan `CaptureArt` dibuang |
| D5 | Latar `AmbientArt` | Default mati; palet lama tetap bisa dipilih operator di Admin |
| D6 | Cara melihat preview di gate berikutnya: halaman render (Artifact), route preview di app, atau teks | Halaman render: warna dan gerak tidak bisa dinilai dari teks |

## 2. Tesis (UNVALIDATED, mengasumsikan D7 = a dan usulan D2 sampai D5)

**Bersihkan lahan dulu** (paint): rutinitas kategori ini adalah layar pesta warna-warni dengan maskot dan konfeti (persis yang sekarang). Kebalikan yang mudah ditebak adalah "mewah" hitam + emas + serif. Lima dunia dari mekanisme produk (memotret lalu mencetak) dan adegan pemakainya (tamu acara, antre, lampu flash):
1. Gala hotel hitam-emas (refleks)
2. Polaroid/film instan (refleks)
3. Kamar gelap: lampu merah, nampan developer, contact sheet
4. Set studio foto: latar kertas seamless, satu softbox, cetakan di tangan
5. Amplop lab foto: nomor frame, kode tepi film

`Set aside: layar pesta warna-warni; hitam-emas mewah; gala hotel; polaroid. Kept: set studio foto malam, latar kertas seamless berwarna navy brand (dengan nomor frame dari amplop lab sebagai cadangan signature).`

### Tesis visual

Kiosk menjadi set studio foto malam dalam warna brand: latar navy ink `#00113a` seperti kertas seamless, biru royal `#1d43c4` dipakai sebagai cahaya softbox statis di belakang subjek dan untuk status terpilih (bukan latar penuh), teks putih hangat `#f5f1e8`, dan oranye brand `#ff4500` yang hanya menandai aksi tombol 3, angka countdown, dan titik REC (teks di atas oranye selalu navy ink, 5,4:1); tipe berbicara lewat ukuran, bukan ketebalan (Fraunces lembut untuk judul dan angka besar, Hanken Grotesk 400/500 untuk UI; alasan di bagian 3a), sentence case, tidak ada teks di bawah 24px; ruang lapang dengan satu subjek per layar dan judul rata kiri di garis atas yang sama di setiap halaman; komponen datar dengan hairline, radius 12/20/28, tanpa bayangan kecuali di bawah cetakan foto.

`First screen:` Landing menampilkan logo Sebooth dan satu kalimat di atas latar studio dengan satu cahaya softbox statis; sudah utuh saat diam, tanpa animasi. Di portrait, logo + kalimat + aksi tombol 3 berdiri utuh di atas lipatan; di landscape, kalimat di kiri dan logo di kanan. Di layar hasil (Output/Sharing), foto pelanggan tampil sebagai lembar cetakan dengan tepi kertas, objek satu-satunya yang terang di layar.

### Tesis interaksi

Semua hal "mendarat", tidak memantul: masuk 400ms dengan `cubic-bezier(0.22, 1, 0.36, 1)` (fade + naik 12px), keluar 200ms fade dengan `cubic-bezier(0.4, 0, 1, 1)`, tekan 150ms (skala 0,98 + langkah permukaan); tanpa hover (kiosk), tanpa scroll; dilarang: loop hiasan, pegas dengan overshoot, blur latar, glow berwarna, parallax, maskot yang bergoyang terus.

`The one motion:` print reveal. Pemicu: foto selesai diproses di Output/Printing. Sebelum jalan (dan bila tidak pernah jalan) cetakan sudah ada di posisi akhirnya. Gerak: cetakan turun keluar dari garis slot di atas dan mengendap, 900ms, bayangan tiba 60ms setelah kertas. Reduced motion: fade 200ms.

`Allowed patterns:` latar navy ink (warna brand, dibaca sebagai kertas seamless studio malam); satu radial falloff statis royal → navy di belakang subjek (softbox, satu keluarga hue, tanpa animasi); tepi kertas foto di pratinjau foto; maskot kamera (aset brand) di Landing dan GuideTransition; loop hanya untuk status hidup (cincin countdown, titik REC, progres cetak, loading).

### Dial (untuk lookup design system paint)

| Dial | Nilai | Dari klausul |
|---|---|---|
| variance | 3 | "satu subjek per layar, judul rata kiri di garis yang sama" |
| motion | 3 | "semua hal mendarat, tidak memantul" |
| density | 2 | "ruang lapang" |

## 3. Sistem desain (draft, angka lengkap di `dna/target-studio.json`)

Ditulis ke `styles/global.css` (`:root`) dan `styles/brand.css`. Nama token lama dipertahankan bila bisa (nilainya diganti) supaya halaman yang sudah memakai token ikut berubah. Di gate design system, paint membuat `docs/design/MASTER.md` sebagai sumber tunggal; diff token lama → baru ditunjukkan sebelum ditulis.

- **Warna** (semua dari keluarga brand): ramp navy `#000b26` (rail) · `#00113a` (halaman, `--brand-ink`) · `#0b1c4a` (kartu) · `#14275c` (raised) · hairline teks 10% · royal `#1d43c4` untuk cahaya falloff + status terpilih · teks `#f5f1e8` / `#b9c0d4` / `#8a93ad`; aksen `#ff4500` (`#fe6b00` untuk logo). Kontras: `#f5f1e8` di `#00113a` ≈ 16:1; `#ff4500` di `#00113a` = 5,4:1; teks `#00113a` di `#ff4500` = 5,4:1; putih di `#ff4500` = 3,4:1 (dilarang untuk teks kecil). Logo memakai preset `SEBOOTH_THEMES.navy` atau `royal` yang sudah ada.
- **Tipe** (kiosk dibaca 1 sampai 2 meter; landscape ikut tinggi layar): hero 128px / `clamp(64px, 12vh, 128px)`, judul 80 / `clamp(44px, 7.5vh, 80px)`, body 32 / `clamp(20px, 3vh, 32px)`, tombol 36 / `clamp(22px, 3.4vh, 36px)`, meta 24 / `clamp(16px, 2.2vh, 24px)`, countdown 360 / `clamp(200px, 40vh, 360px)` Fraunces. Hero, judul, countdown = Fraunces; sisanya Hanken (lihat 3a).
- **Spasi**: kelipatan 8 (8, 16, 24, 32, 48, 64, 96, 128).

### 3a. Font dan tulisan (diputuskan)

**Judul, angka countdown, angka jumlah cetak: Fraunces** (variable, sumbu `opsz`, `wght`, `SOFT`, `WONK`), dipakai di `SOFT 100`, `wght 400`, `opsz` maksimum.
Alasan khusus produk ini: logo Sebooth berhuruf bulat dan ramah (kartun bermata). Serif biasa (Instrument Serif, Playfair) akan bertabrakan dengan logo itu dan jatuh ke refleks "mewah = serif editorial". Fraunces dengan sumbu `SOFT` punya ujung serif yang membulat: tetap terbaca mahal di ukuran besar, tapi bentuknya satu keluarga dengan logo. Angkanya bagus di 360px, jadi countdown ikut Fraunces (Bayon tidak dipakai lagi, sekalian hilang masalah angka 1 seperti I).

**Semua teks lain: Hanken Grotesk** 400/500 (sudah dibundel). Angka yang harus sejajar (harga, nomor antrean, kode loket) pakai Hanken `font-variant-numeric: tabular-nums`.

Aturan pakai:
- Fraunces hanya untuk judul halaman dan satu angka besar per layar. Tidak untuk tombol, label, atau teks kecil.
- Judul sentence case (`text-transform: uppercase` dihapus dari `.kiosk-title`), tanpa text-shadow, tracking `-0.02em`.
- Tanpa italic.
- Fase 1: tambah `@fontsource-variable/fraunces` (offline, dependency baru, disetujui bersama rencana ini); hapus import `@fontsource/bayon` dan Hanken 700/800/900 dari `main.tsx` setelah tidak ada yang memakai.

**Suara tulisan: host studio yang tenang.** Bahasa Indonesia santai, sapaan "kamu", kalimat pendek.
- Judul paling banyak 4 kata, berupa ajakan atau keadaan, tanpa tanda seru.
- Tombol = kata kerja + objek: "Mulai foto", "Ulangi foto", "Cetak", "Lanjut".
- Status proses tanpa "...": "Menyimpan foto", "Sedang dicetak". Gerak/progress yang menunjukkan masih berjalan.
- Error bilang apa yang terjadi + tombol yang memperbaiki: "Kamera belum tersambung. Tekan 3 untuk coba lagi."
- Tanpa em dash, tanpa emoji, angka ditulis angka ("2 strip").

| Sekarang | Jadi |
|---|---|
| Siap berpose? | Siap berpose? (tetap, tanpa kapital paksa) |
| Pilih frame kamu / Pilih frame favoritmu! | Pilih frame |
| Siapkan gaya terbaikmu! | Siapkan gayamu |
| Siap? Senyum! / Siap-siap... senyum! | Senyum |
| Cekrek! | Tahan posisi |
| Terus bergerak! | Terus bergerak |
| Taraa, hasilnya! | Ini hasilnya |
| Boleh difoto pakai HP-mu! | Boleh difoto pakai HP |
| Flipbook jadi! | Flipbook kamu siap |
| Pembayaran Berhasil! | Pembayaran diterima |
| Menyimpan foto... / Menyusun halaman... | Menyimpan foto / Menyusun halaman |
| Belum ada frame | Belum ada frame. Tambahkan di Admin. (ukuran body, bukan judul) |

Daftar lengkap string lama → baru dibuat di Fase 5 dan direview sebelum diterapkan.
- **Radius**: 12 / 20 / 28; pil hanya untuk keycap angka di rail.
- **Kedalaman**: langkah permukaan + hairline; satu bayangan `0 24px 48px rgba(0,0,0,.45)` hanya untuk cetakan foto.

### Gerak (motion-design, arketipe Premium)

| Peran | Durasi | Easing |
|---|---|---|
| Tekan tombol | 150ms | enter |
| Masuk halaman/elemen | 400ms | `cubic-bezier(0.22, 1, 0.36, 1)` |
| Keluar | 200ms | `cubic-bezier(0.4, 0, 1, 1)` |
| Modal | 400ms masuk, 200ms keluar | sama |
| Print reveal (satu-satunya) | 900ms | enter |

Koreografi: judul dulu, subjek +60ms, aksi +120ms (stagger total < 500ms). Paling banyak sepertiga elemen bergerak bersamaan. Overshoot 0%. Lapisan "ambient" dari motion-design diisi cahaya statis, bukan loop (lebih tenang, dan tidak membebani PC booth). Gerak yang tetap: GuideTransition (aksi per route), cincin countdown, REC, progres cetak.

## 4. Fase eksekusi

Setiap fase = satu commit, bisa dibatalkan sendiri. Logika halaman, handler tombol 1/2/3, dan IPC **tidak disentuh**; hanya CSS, teks, dan komponen presentasi.

| Fase | Isi | File utama | Selesai bila |
|---|---|---|---|
| 0. Gate | Jawab D1 sampai D6; preview tesis (swatch + kontras, spesimen tipe di skala asli, kurva easing + elemen yang bergerak, contoh tombol & kartu) | Artifact preview (sekali pakai) | Kedua tesis disetujui |
| 1. Fondasi | `MASTER.md`; token warna/tipe/radius/gerak; font judul (bila baru, via `@fontsource`, offline); `.kiosk`, `.kiosk-title`, `.kiosk-num`, `.sticker`, `.kiosk-art` | `styles/global.css`, `styles/brand.css`, `main.tsx`, `package.json` | Semua halaman ganti tema tanpa layout rusak, dua orientasi |
| 2. Landing + rail | Latar studio navy + falloff royal, logo utuh (label "PHOTOBOOTH" bagian dari logo, tetap), hapus `v1.0.0`, teks min 24px, maskot pojok; rail `#000b26` + hairline + keycap oranye; `DEFAULT_AMBIENT_ART.enabled = false` | `Landing.module.css`, `Landing.tsx`, `ButtonRail.module.css`, `brand/AmbientArt.tsx` | Screenshot dua orientasi disetujui; ukuran tipe dikalibrasi di layar booth |
| 3. Alur sesi | Per halaman, urutan pass unslop: spasi → warna → (ikon) → copy → tipe → layout → detail → visual → gerak. Signature tepi kertas di pratinjau foto. Print reveal (via `cast`) di Output/Printing | Capture → Output/Review → Frame → Sharing/Printing → Payment → Tutorial → Queue → Finalize/Gallery | Tiap halaman lolos checklist bagian 6 |
| 4. Modal & hiasan | Modal tanpa blur (dim solid), panel datar; `CaptureArt` loop dibuang/diputar sekali; `GuideTransition` disesuaikan easing | `ConfirmBackHomeModal`, `PrintQuantityModal`, `QRCodeModal`, `EmailModal`, `SessionTimer`, `CaptureArt`, `GuideTransition`, `LockScreen` | Modal tetap bisa dijawab tombol 1/2/3 |
| 5. Copy | Semua teks kiosk: tanpa tanda seru, sentence case, nada host studio yang tenang ("Cekrek!" → "Tahan posisi", "Taraa, hasilnya!" → "Hasil fotomu"); hapus em dash | string di `pages/*.tsx`, `components/*` | Daftar string lama → baru direview |
| 6. Audit akhir | Ulang scanner `tells` + inventaris (target: ≤5 durasi, ≤2 easing, warna hanya token); `design-dna verify.mjs` screenshot vs palet target; checklist paint (kontras dihitung, reduced-motion, exit animation, tanpa animasi properti layout) | — | Laporan "dicek di sini" vs "harus dicek di booth" |
| 7. Dokumentasi | Ganti aturan "Desain kiosk" di `agents.md`; 1 baris `docs/agent/CHANGELOG.md`; `graphify update .` | `agents.md`, `CHANGELOG.md` | Agent berikutnya tidak kembali ke gaya stiker |

`PickupCounter` (loket, dibuka operator lewat HP) ikut token, bukan prioritas.

## 5. Batasan yang wajib dijaga (dari agents.md)

- Portrait dan landscape tetap terisolasi; perubahan khusus satu mode hanya di `:global(body.app-portrait)` / `:global(body.app-landscape)`. Fase 1 sengaja mengubah dasar bersama, jadi **wajib dicek di dua mode**.
- Overlay `position: fixed` tetap `right: var(--rail-w)`.
- Tombol 3 selalu maju; label rail lewat `useButtonHints` tidak berubah.
- Tanpa `alert()`/`confirm()`, tanpa emoji, tanpa ungu.
- Latar kustom event (`hasCustomBg`) dan live camera di Landing harus tetap terbaca: scrim gelap tipis, bukan blob.
- Admin dark theme tetap di-scope ke `.container`.

## 6. Checklist per halaman

- [ ] Satu subjek terang; sisanya redup
- [ ] Warna hanya dari token; oranye hanya untuk aksi tombol 3 / countdown / REC
- [ ] Tipe dari skala; berat 400/500; sentence case; tidak ada teks di bawah 24px
- [ ] Tanpa tanda seru dan em dash
- [ ] Spasi kelipatan 8; elemen sejenis berukuran sama; judul di garis atas yang sama
- [ ] Radius dari skala (12/20/28)
- [ ] Gerak dari tabel; tanpa loop hiasan; tanpa `transition: all`; tanpa `backdrop-filter`; reduced-motion dihormati
- [ ] Portrait 1080×1920 dan landscape ±1530×893 dicek
- [ ] Tombol 1/2/3 dan sentuh masih jalan

## 7. Verifikasi

- `rtk err npm run typecheck`: tidak menambah error baru.
- Visual: browser biasa tidak cukup (halaman kosong tanpa data Electron). Jalankan `npm run dev` (Electron) dengan kamera mock + minimal satu frame contoh, screenshot tiap halaman di dua orientasi, simpan sebelum/sesudah di `docs/design/shots/`.
- `design-dna`: `node <skill>/scripts/verify.mjs <screenshot> <dna dengan palet terukur>` untuk cek drift warna.
- Hardware (kamera, printer, tombol fisik) dan performa (frame time di PC booth) tidak bisa dites di sini: uji akhir di booth nyata.

## 8. Kalau D7 = b (royal tetap latar penuh)

Latar `#1d43c4` seperti sekarang, navy untuk kartu dan rail, oranye untuk aksi. Tipe, gerak, bayangan, copy, dan pembersihan hiasan tetap seperti rencana di atas (satu sistem bayangan, teks min 24px, satu easing, blob aurora mati sehingga ungu hasil campuran hilang, `v1.0.0` dihapus, blur modal dibuang, loop hiasan dikurangi, copy tanpa tanda seru). Hasilnya rapi dan paling mirip brand sekarang, tetapi biru royal yang jenuh di seluruh layar tetap terasa poster acara, bukan mewah.

## 9. Risiko

- Config `landingArt` yang sudah tersimpan di booth tidak ikut default baru: matikan manual di Admin → Timers → Animasi Beranda, atau migrasi satu kali.
- Logo di web portal (`SeboothLoader.tsx`) harus tetap sinkron. Rencana ini tidak mengubah bentuk logo.
- Ukuran tipe belum diuji di layar booth; Fase 2 adalah titik kalibrasi.
- Event dengan tema terang (pernikahan siang, brand klien) mungkin ingin latar terang; kalau sering, itu alasan untuk D2 = tema pilihan.
