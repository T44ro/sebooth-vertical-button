# Audit UI/UX kiosk Sebooth (November 2026)

Tujuan: kiosk terasa mewah dan custom, bukan template atau "AI slop".
Cakupan: `src/renderer` (halaman kiosk + komponen bersama). Admin Dashboard hanya dicatat, bukan prioritas.
Metode: checklist `unslop` (signs.md), scanner `tells` genjutsu (`design-audit/scripts/audit.py --group tells`, 71 file), pengukuran warna `design-dna` (`measure-colors.mjs`) dari screenshot Landing portrait 1080x1920, dan hitung pola di CSS/TSX. DNA lengkap: [dna/current.json](dna/current.json).
Batas: di luar Electron halaman selain Landing kosong (tidak ada config/frame/kamera), jadi Tutorial, Payment, Capture, Review, Sharing dinilai dari kode, bukan dari layar.

## Inti masalah

Arah desain sekarang (agents.md) adalah **poster royal blue + stiker kartun 2D** (outline ink tebal, bayangan keras, Bayon kapital, maskot). Arah itu konsisten, tapi karakternya "ceria/playful", bukan "mewah". Selama arah itu dipertahankan, perbaikan apa pun hanya merapikan, tidak membuat kesan mewah. Jadi keputusan pertama adalah arah, baru detail.

## Temuan (urut dampak)

| # | Temuan | Bukti | Kenapa terasa murah/slop |
|---|---|---|---|
| 1 | Latar Landing: blob oranye radial blur di atas biru | `AmbientArt`, screenshot Landing | Pola paling khas slop (radial wash). Biru jenuh + oranye jenuh = kontras "promo", bukan premium |
| 2 | Kapital penuh di mana-mana (Bayon) | judul tiap halaman: "SIAP BERPOSE?", "PILIH FRAME KAMU", "BELUM PILIH FRAME" | Semua teriak dengan volume sama; tidak ada hierarki. Mewah = sedikit kata besar, sisanya tenang |
| 3 | ~~Eyebrow "PHOTOBOOTH" renggang di atas logo~~ | `SeboothLogo.tsx` `PHOTOBOOTH_LABEL` | Dibatalkan: label ini bagian dari logo, dan logo dikunci pemilik. Tetap |
| 4 | Font weight 800/900: 104 tempat | terbanyak `QueueDisplay` 12, `PaymentGateway` 11, `CaptureSession` 10, `PhotoReviewPage` 9 | Hierarki lewat ketebalan, bukan ukuran. Bikin padat dan berat |
| 5 | Warna hardcode: 489 hex + 282 rgba, token tidak dipakai | semua `.module.css` | Penyebab tiap halaman beda sedikit tint-nya. Tidak mungkin ganti arah tanpa ini dirapikan |
| 6 | Ukuran font px literal: 265 | `QueueDisplay` 31, `PickupCounter` 28, `PaymentGateway` 25, `Landing` 23 | Tidak ada skala tipe. Ukuran "asal pas" per halaman |
| 7 | Tanda seru di copy | "Cekrek!", "Taraa, hasilnya!", "Pilih frame favoritmu!", "Siap? Senyum!", "Pembayaran Berhasil!" | Nada MC acara anak. Mewah = tenang dan yakin |
| 8 | Animasi loop terus: 39 `infinite` | `CaptureArt` 11, `Tutorial` 3, `QueueDisplay` 3, `PaymentGateway` 2 | Gerak tanpa alasan = ramai. Mewah = diam, gerak hanya saat ada aksi |
| 9 | `transition: all`: 49 | `AdminDashboard` 13, `ChromaKeyModal` 8, `PhotoReviewPage` 5, `CaptureSession` 4 | Animasi properti tak sengaja, terasa "goyang" |
| 10 | Bayangan berwarna (`--clay-shadow-*` biru/oranye/hijau): 12 + `--sticker-shadow` keras: 36 | `global.css` token clay | Dua sistem bayangan (clay lembut + stiker keras) hidup bersamaan |
| 11 | Rail tombol: navy pekat + garis oranye + badge oranye | `ButtonRail` | Elemen paling sering terlihat, paling "UI generik". Kandidat tempat signature detail |
| 12 | Kapital renggang di label kecil | `QueueDisplay` 4, `ReviewSession` 2, `EventSessionTab` 2, dll (14) | Sign slop klasik |
| 13 | Gradient permukaan | `ChromaKeyModal` 7, `EventSessionTab` 5, `GalleryPage` 3 | Lebih banyak di admin; kiosk relatif bersih |
| 14 | Empty state teriak | "BELUM ADA FRAME" + tombol pil oranye | Status kosong pun pakai volume judul maksimal |

### Tambahan dari scanner dan pengukuran

| # | Temuan | Bukti | Dampak |
|---|---|---|---|
| 15 | Blob aurora menghasilkan **ungu** | warna terukur Landing: `#6c4e84` 11,6% layar, `#4951ae` 21,9%, `#a45a4e` (cokelat keruh) 4% | Aturan brand "tanpa ungu" dilanggar oleh campuran oranye di atas biru. Hanya 4% layar yang benar-benar oranye brand |
| 16 | Teks terlalu kecil untuk kiosk | `Landing.module.css`: 10px, 11px, 14px, 15px, 16px di layar 1080×1920 | Tidak terbaca dari 1 sampai 2 meter; terasa seperti UI web yang ditempel |
| 17 | Glass/blur di 10 tempat | `backdrop-filter` di ConfirmBackHome, PrintQuantity, QRCode, Email, ChromaKey, PhotoReview (3), Tutorial (2) | Tell glassmorphism; juga berat untuk GPU PC booth |
| 18 | Loop abadi: 34 | 11 di `CaptureArt` (bob, glance, spin, wiggle, flip, film roll, print-out, LED, flash pop), sisanya spinner/status | Mana yang status nyata (spinner, REC) harus dipisah dari hiasan |
| 19 | Gerak tanpa sistem | 25 durasi berbeda, 12 easing berbeda, `linear` x47, beberapa kurva overshoot | Sistem yang dirancang punya 3 sampai 5 durasi dan 1 sampai 2 easing |
| 20 | Warna tanpa sistem | 218 nilai warna berbeda | Konfirmasi temuan #5 |
| 21 | Radius tanpa sistem | 31 radius berbeda; pill (`--radius-full`) 51 kali | Semua jadi pil, tidak ada skala |
| 22 | Versi palsu di layar | `Landing.tsx:628` dan `QueueDisplay.tsx:598` menampilkan `v1.0.0` | Tell "status rilis karangan"; tidak cocok dengan versi app sebenarnya |
| 23 | Em dash di teks | `PickupCounter.tsx:341`, `:469` (+3 di Admin) | Tell kecil tulisan AI |
| 24 | Blob di banner admin | `EventSessionTab.module.css:35` radial blob | Admin, prioritas rendah |

Scanner juga memeriksa 10 tell lain dan **tidak menemukan** apa-apa: teks gradient, tiga kartu sama, label tahap bernomor, kata pengisi, nama placeholder, dan lainnya.

Yang sudah bagus dan dipertahankan: logo `SeboothLogo` (custom, punya karakter), font dibundel lokal, aturan "satu objek utama per layar", maskot kamera bermata (aset brand nyata), tidak ada emoji/ungu di kiosk.

## Usulan arah (pilih satu sebelum edit)

> Diperbarui 22 Nov 2026: pemilik mengunci warna biru + oranye, logo, dan urutan sesi. Palet arang-krem di bawah diganti navy + royal + oranye. Versi terkini ada di [DESIGN.md](DESIGN.md).

**A. "Studio malam" (paling mewah)**
- Produk: booth foto yang mencetak kenangan dalam hitungan menit di acara.
- Karakter: hangat, tenang, berkelas.
- Dunia: studio foto profesional, kertas foto, lampu studio, tinta cetak.
- Momen: hasil foto/strip itu sendiri sebagai objek fisik (kertas, bayangan lembut) di Output/Sharing; angka countdown besar di Capture.
- Signature: bingkai "tepi kertas foto" (border putih tipis + bayangan halus) pada setiap pratinjau foto.
- Implikasi: latar ink/navy gelap netral, aksen satu (oranye brand dipakai hemat, untuk tombol 3 saja), Bayon hanya untuk 1 kata/angka besar per layar, teks lain Hanken 400/500 sentence case, maskot dikecilkan jadi aksen, animasi loop dibuang.

**B. "Poster dipoles" (paling aman)**
- Tetap biru royal + stiker, tapi: buang blob radial, satu sistem bayangan, skala tipe & warna dari token, copy tanpa tanda seru, loop dikurangi.
- Hasil: lebih rapi dan konsisten, tapi tetap playful, bukan mewah.

Catatan: A mengubah aturan desain di `agents.md` (bagian "Desain kiosk") dan menyentuh semua halaman di dua mode (portrait + landscape). Dikerjakan bertahap: token dulu (`global.css`), lalu Landing, lalu per halaman alur.

## Urutan kerja yang disarankan (apa pun arahnya)

1. Token: palet netral + 1 aksen, skala tipe, satu sistem bayangan, 1 easing di `styles/global.css`.
2. Ganti hex/px literal di halaman ke token (mekanis, per halaman).
3. Landing (layar pertama yang dilihat semua orang).
4. Copy pass: buang tanda seru, sentence case di luar judul utama.
5. Motion pass: hapus `infinite` tanpa fungsi, ganti `transition: all`.
6. Per halaman alur: Frame → Capture → Review → Output → Sharing → Printing.
