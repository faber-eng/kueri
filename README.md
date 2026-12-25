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
| `Cmd+.` | Batalkan query |
| `Cmd+T` | Console baru |
| `Cmd+W` | Tutup console |
| `Cmd+C` di grid | Salin sel atau baris terpilih |
| `Esc` lalu `Tab` | Keluar dari editor lewat keyboard |

## Struktur

```
src-tauri/src/
  commands.rs      fungsi yang dipanggil UI
  db/mod.rs        Session, satu pintu untuk semua database
  db/postgres.rs   koneksi, struktur tabel, eksekusi, dan cancel
  db/mysql.rs      hal yang sama untuk MySQL
  db/sql.rs        mengenali jenis statement
  store.rs         koneksi dan console di SQLite
  secrets.rs       password di Keychain
src/
  store.ts         state aplikasi
  actions.ts       semua aksi yang mengubah state
  lib/             panggilan ke backend, pemecah statement, format
  lib/dialects.ts  keyword SQL untuk editor
  lib/engines.ts   perbedaan antar database yang perlu diketahui UI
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
cargo test --lib -- --include-ignored   # Keychain
```

Variabel lain untuk PostgreSQL: `KUERI_TEST_HOST`, `KUERI_TEST_PORT`, `KUERI_TEST_DB`, dan `KUERI_TEST_CA` (file sertifikat, untuk tes SSL). Untuk MySQL: `KUERI_TEST_MYSQL_HOST`, `KUERI_TEST_MYSQL_PORT`, dan `KUERI_TEST_MYSQL_CA`. Pakai server lokal: tesnya membuat lalu menghapus schema atau database berawalan `kueri_tes_`.
