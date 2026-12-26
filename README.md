# Kueri

Database management tool untuk PostgreSQL dan MySQL, dengan alur kerja ala DataGrip. Dibuat dengan Tauri 2, Rust, dan React.

- `REQUIREMENTS.md`: fitur per versi dan keputusan teknis
- `DESIGN.md`: warna, tipografi, ikon, dan aturan UI
- `design/proposal.html`: mockup interaktif

## Menjalankan

Butuh Node 24, pnpm, dan Rust.

```sh
pnpm install
pnpm tauri dev      # mode development
pnpm tauri build    # menghasilkan Kueri.app dan .dmg
```

Saat development, macOS bisa meminta izin Keychain lagi setelah kode Rust berubah, karena app hasil build-nya dianggap berbeda.

## Pintasan

| Tombol | Aksi |
|---|---|
| `Cmd+Enter` | Jalankan statement di posisi kursor |
| `Cmd+E` | Lihat rencana statement di posisi kursor |
| `Cmd+.` | Batalkan query |
| `Cmd+T` | Console baru |
| `Cmd+W` | Tutup console |
| `Ctrl+Space` atau `Option+I` | Tampilkan saran autocomplete |
| `Enter` atau `Tab` di daftar saran | Pakai saran terpilih |
| `Cmd+Y` | Riwayat query |
| `Shift` dua kali | Cari tabel, kolom, tab, atau aksi |
| `Cmd+B` atau `Cmd`+klik di data tabel | Buka data terkait lewat foreign key |
| `Cmd+C` di grid | Salin sel atau baris terpilih |
| Klik dua kali nama tabel | Buka data tabel |
| `Enter`, `F2`, atau langsung mengetik | Edit sel terpilih |
| `Shift+Enter` saat mengedit sel | Baris baru |
| `Cmd+Backspace` di data tabel | Tandai baris untuk dihapus |
| `Cmd+Enter` di data tabel | Preview SQL, lalu submit |
| `Esc` lalu `Tab` | Keluar dari editor lewat keyboard |

## Struktur

```
src-tauri/src/
  commands.rs      fungsi yang dipanggil UI
  db/mod.rs        Session, satu pintu untuk semua database
  db/postgres.rs   koneksi, struktur tabel, eksekusi, dan cancel
  db/mysql.rs      hal yang sama untuk MySQL
  db/sql.rs        mengenali jenis statement
  export.rs        menulis hasil query ke CSV, JSON, atau SQL
  store.rs         koneksi, console, dan riwayat query di SQLite
  ssh.rs           SSH tunnel dan pemeriksaan kunci server
  secrets.rs       password di Keychain
src/
  store.ts         state aplikasi
  actions.ts       aksi untuk koneksi, explorer, dan console
  tableActions.ts  aksi untuk data editor
  exportActions.ts apa yang di-export dari tab yang aktif
  lib/             panggilan ke backend, pemecah statement, format
  lib/dialects.ts  keyword SQL untuk editor
  lib/completion.ts  menentukan saran autocomplete dari posisi kursor
  catalog.ts       struktur tabel yang disimpan untuk autocomplete
  lib/table.ts     mencatat perubahan dan membuat SQL-nya
  lib/engines.ts   perbedaan antar database yang perlu diketahui UI
  lib/databases.ts database mana yang tampil di tiap koneksi
  components/      tampilan
```

Alur satu query: `SqlEditor` → `runAtCursor` lalu `runStatement` di `actions.ts` → `run_query` di `commands.rs` → `PostgresSession::run` atau `MysqlSession::run`. Baris hasilnya dikirim balik bertahap lewat Channel.

## Tes

```sh
pnpm test && pnpm typecheck
cd src-tauri && cargo test
```

Tes yang butuh server database dan Keychain dilewati secara default. Untuk menjalankan semuanya:

```sh
KUERI_TEST_USER=postgres KUERI_TEST_PASSWORD=... cargo test --test postgres -- --include-ignored
KUERI_TEST_MYSQL_USER=root KUERI_TEST_MYSQL_PASSWORD=... cargo test --test mysql -- --include-ignored
KUERI_TEST_SSH_USER=... KUERI_TEST_SSH_KEY=... cargo test --test ssh -- --include-ignored
cargo test --lib -- --include-ignored   # Keychain
```

Variabel lain untuk PostgreSQL: `KUERI_TEST_HOST`, `KUERI_TEST_PORT`, `KUERI_TEST_DB`, dan `KUERI_TEST_CA` (file sertifikat, untuk tes SSL). Untuk MySQL: `KUERI_TEST_MYSQL_HOST`, `KUERI_TEST_MYSQL_PORT`, dan `KUERI_TEST_MYSQL_CA`. Tes SSH memakai kedua database tadi lewat sshd di 127.0.0.1, dengan `KUERI_TEST_SSH_PORT` dan `KUERI_TEST_SSH_PASSPHRASE`. Private key-nya harus memakai passphrase, dan SSH agent berisi key RSA yang diterima server itu. Pakai server lokal: tesnya membuat lalu menghapus schema atau database berawalan `kueri_tes_`.
