# Kueri

Database management tool untuk PostgreSQL, dengan alur kerja ala DataGrip. Dibuat dengan Tauri 2, Rust, dan React.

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
| `Cmd+C` di grid | Salin sel atau baris terpilih |
| `Esc` lalu `Tab` | Keluar dari editor lewat keyboard |

## Struktur

```
src-tauri/src/
  commands.rs      fungsi yang dipanggil UI
  db/mod.rs        Session, satu pintu untuk semua database
  db/postgres.rs   koneksi, struktur tabel, eksekusi, dan cancel
  db/sql.rs        mengenali jenis statement
  store.rs         koneksi dan console di SQLite
  secrets.rs       password di Keychain
src/
  store.ts         state aplikasi
  actions.ts       semua aksi yang mengubah state
  lib/             panggilan ke backend, pemecah statement, format
  components/      tampilan
```

Alur satu query: `SqlEditor` → `runStatement` di `actions.ts` → `run_query` di `commands.rs` → `PostgresSession::run`. Baris hasilnya dikirim balik bertahap lewat Channel.

## Tes

```sh
pnpm test && pnpm typecheck
cd src-tauri && cargo test
```

Tes yang butuh PostgreSQL dan Keychain dilewati secara default. Untuk menjalankan semuanya:

```sh
KUERI_TEST_PORT=5432 KUERI_TEST_USER=postgres KUERI_TEST_PASSWORD=... cargo test -- --include-ignored
```

Variabel lain: `KUERI_TEST_HOST`, `KUERI_TEST_DB`, dan `KUERI_TEST_CA` (file sertifikat, untuk tes SSL). Pakai database lokal: tesnya membuat lalu menghapus schema `kueri_tes_struktur`.
