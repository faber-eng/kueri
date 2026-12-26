# Kueri: Design

Acuan visual untuk semua UI Kueri. Mockup interaktifnya ada di `design/proposal.html`.

**Dibaca sebagai:** IDE database desktop untuk satu developer yang memakainya setiap hari, dengan layout ala DataGrip. Dial: ENERGY 1, RHYTHM 1, MOTION 1, kepadatan tinggi.

## Elemen khas: warna mengikuti koneksi

Semua permukaan netral. Satu-satunya warna kuat datang dari lingkungan koneksi yang aktif, supaya selalu jelas query akan dijalankan di mana.

Warna koneksi (`--conn`) hanya dipakai di:

1. Tombol utama (Jalankan, Submit, Simpan)
2. Kursor editor
3. Garis bawah tab aktif
4. Nama lingkungan di status bar
5. Ikon koneksi di explorer dan pemilih koneksi

Nama lingkungan selalu ditulis, jadi artinya tidak bergantung pada warna saja. Jangan memakai `--conn` untuk hal lain.

## Warna

### Koneksi

| Token | Hex | Arti |
|---|---|---|
| `--lokal` | `#4DB8A8` | Bebas bereksperimen |
| `--staging` | `#E3AE4A` | Perlu perhatian |
| `--prod` | `#F07A6E` | Read-only secara default |

Teks di atas warna koneksi memakai `--editor`.

### Permukaan dan teks

| Token | Hex | Pemakaian |
|---|---|---|
| `--editor` | `#1A1D1B` | Editor, isi grid, input |
| `--panel` | `#232725` | Explorer, toolbar, dialog, header grid |
| `--raised` | `#2E3330` | Hover, menu, saran autocomplete |
| `--select` | `#343B37` | Baris atau tab terpilih |
| `--line` | `#3A413D` | Pemisah panel |
| `--grid-line` | `#2A2F2C` | Garis antar sel |
| `--ctl` | `#7B867F` | Border kontrol |
| `--teks` | `#DCE1DD` | Teks utama |
| `--redup` | `#A3ACA6` | Teks sekunder, ikon |

### Perubahan data

| Token | Hex | Tanda di nomor baris |
|---|---|---|
| `--baru` | `#24332A` | `+` |
| `--ubah` | `#24465E` | `~` |
| `--hapus` | `#3A2826` | `−`, isi baris dicoret |

`--ubah` hanya di sel yang diedit, sedangkan `--baru` dan `--hapus` di seluruh baris. Teks di baris yang berubah memakai `--teks`, termasuk `NULL`, supaya tetap terbaca di atas warnanya.

### Sintaks SQL

| Token | Hex | Pemakaian |
|---|---|---|
| `--teks`, tebal 600 | `#DCE1DD` | Keyword |
| `--string` | `#A9C48C` | String |
| `--number` | `#8FB8DC` | Angka |
| `--func` | `#C9A9D6` | Fungsi |
| `--comment`, miring | `#8E9891` | Komentar, placeholder |

Semua teks minimal memenuhi kontras WCAG AA (4,5:1) terhadap latarnya.

## Tipografi

- **IBM Plex Sans** untuk explorer, toolbar, dialog, dan pesan. 13px, tebal 400 dan 600.
- **IBM Plex Mono** untuk editor, grid, dan tipe kolom. 13px.
- Alasannya: SQL lahir di IBM pada 1974 dengan nama SEQUEL, dan angka nol serta huruf O mudah dibedakan.
- Font dibundel di aplikasi, tidak diambil dari internet.

## Ikon

Phosphor, regular, 16px. Satu arti memakai satu ikon di seluruh aplikasi. Tombol yang hanya berisi ikon wajib punya `aria-label` dan tooltip.

| Ikon | Arti | Ikon | Arti |
|---|---|---|---|
| `Database` | Koneksi | `Play` | Jalankan |
| `FolderSimple` | Schema, grup | `Stop` | Batalkan |
| `Table` | Tabel | `Check` | Commit, simpan |
| `Eye` | View | `ArrowUUpLeft` | Rollback |
| `Columns` | Kolom | `Funnel` | Filter |
| `Key` | Primary key | `PlugsConnected` | Test koneksi, SSH |
| `LinkSimple` | Foreign key, data terkait | `LockSimple` | Read-only |
| `ListNumbers` | Index | `ClockCounterClockwise` | Riwayat |
| `TerminalWindow` | Console, output | `Copy` | Salin |
| `FileSql` | DDL | `MagnifyingGlass` | Cari apa saja |
| `TreeStructure` | Rencana query | `Timer` | Ukur waktu |
| `FileCsv` | Import CSV | `FolderOpen` | Pilih file |
| `Graph` | Diagram relasi | `ArrowsIn` | Paskan ke layar |
| `Cylinder` | Database di dalam koneksi | | |

## Ukuran dan bentuk

- Baris explorer dan grid 24px, baris editor 22px.
- Tombol 26px di toolbar, 30px di dialog.
- Jarak memakai kelipatan 4px, kecuali di dalam kontrol yang padat.
- Sudut: 0 untuk panel, 4px untuk kontrol, 6px untuk dialog.
- Bayangan hanya untuk dialog dan saran autocomplete, karena keduanya melayang.
- Tidak ada animasi. Query yang berjalan menampilkan penghitung waktu.

## Perilaku

- **Fokus keyboard:** garis `--teks` 2px, sama di semua koneksi. Jangan dihapus.
- **Keyboard-first:** semua aksi utama bisa dilakukan tanpa mouse.
- **Setiap panel data punya empat kondisi:** kosong, memuat, error, dan ada isi. Kondisi kosong menyebut aksi berikutnya, dan error menyebut penyebabnya.
- **Tidak ada tombol mati.** Fitur yang belum dibuat tidak ditampilkan.
- **Angka** rata kanan, `NULL` ditulis miring dan redup supaya beda dari string kosong.

## Teks

- Bahasa Indonesia, singkat, dan langsung menyebut aksinya: "Tambah koneksi", bukan "Mulai sekarang".
- Istilah database tetap dalam bahasa Inggris: query, schema, primary key, commit.
- Tanpa em dash, emoji, dan kata promosi.

## Tema

Gelap saja di v0.1, karena mengikuti DataGrip dan dipakai lama di depan editor. Semua warna memakai token supaya tema terang bisa ditambahkan tanpa mengubah komponen.

## Ikon aplikasi

Huruf K, dengan kursor editor sebagai batangnya. Kursor dipilih karena di situlah warna koneksi paling sering terlihat, dan di ikon ini selalu `--lokal`. Kotaknya `--raised` dengan garis tepi `#5C6660`, supaya tetap terlihat di Dock yang gelap.

Sumbernya `design/icon.svg`. Setelah diubah, render jadi PNG 1024 × 1024 lalu jalankan `pnpm tauri icon <file.png>`. Hanya file yang disebut di `tauri.conf.json` dan `icon.png` yang disimpan di repo.
