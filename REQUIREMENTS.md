# Kueri: Requirements

Database management tool desktop untuk pemakaian pribadi, dengan UI dan alur kerja yang mengacu ke DataGrip.

## Tujuan

- Menggantikan DataGrip dan DBeaver untuk kebutuhan sehari-hari tanpa biaya lisensi.
- Belajar cara kerja database tool: system catalog, session, transaksi, cancel query, dan autocomplete.

## Scope

**Database:** PostgreSQL dan MySQL.

**Di luar scope:** user management, backup/restore, database lain, kolaborasi, dan plugin.

## Acuan UI

```
┌──────────────────────────────────────────────────────┐
│ toolbar: koneksi · schema · Tx: Auto/Manual · Run    │
├──────────────┬───────────────────────────────────────┤
│ Database     │ console.sql │ users │ orders          │
│ Explorer     │ SELECT * FROM users                   │
│  ▾ local-pg  │ WHERE ...                             │
│   ▾ public   ├───────────────────────────────────────┤
│    ▸ users   │ Services: Output │ Result 1 │ Result 2│
│    ▸ orders  │ grid + filter WHERE / ORDER BY        │
├──────────────┴───────────────────────────────────────┤
│ status: koneksi · durasi query · jumlah baris        │
└──────────────────────────────────────────────────────┘
```

Prinsip:

- **Keyboard-first:** aksi utama bisa dilakukan tanpa mouse.
- **Padat:** font kecil, baris rapat, panel bisa di-resize dan disembunyikan.
- **Edit ditampung dulu:** perubahan data ditandai di grid, lalu di-submit sekaligus dengan preview SQL.

## v0.1: Bisa query (PostgreSQL)

### Koneksi
- [x] Tambah, edit, dan hapus koneksi
- [x] Test connection
- [x] Dukungan SSL
- [x] Label warna per koneksi
- [x] Password disimpan di Keychain

### Database Explorer
- [x] Tree schema → tabel/view → kolom, key, index
- [x] Isi node di-load saat node dibuka
- [x] Refresh

### SQL console
- [x] Multi-tab
- [x] Syntax highlight
- [x] `Cmd+Enter` menjalankan statement di posisi kursor
- [x] Isi tab tersimpan otomatis

### Eksekusi query
- [x] Satu session per console
- [x] Cancel query
- [x] Tampilkan durasi dan jumlah baris
- [x] Tampilkan pesan dan posisi error

### Result grid
- [x] Scroll virtual
- [x] Default maksimal 500 baris, dengan penanda jika hasil terpotong
- [x] `NULL` dibedakan dari string kosong
- [x] Copy sel dan baris

### Layout
- [x] Panel bisa di-resize dan disembunyikan
- [x] Dark theme ala DataGrip

**Selesai jika:** bisa connect ke PostgreSQL, melihat daftar tabel, menulis query, dan melihat hasilnya di grid.

## v0.2: Bisa menggantikan DBeaver

### MySQL
- [x] Semua fitur v0.1 jalan di MySQL
- [x] Komponen UI tidak punya logika khusus MySQL. Perbedaannya terkumpul di `src/lib/engines.ts` dan pemecah statement di `src/lib/sql.ts`

### Data editor
- [x] Filter `WHERE` dan `ORDER BY` di atas grid, urutan juga bisa lewat judul kolom
- [x] Pagination, 100 baris per halaman
- [x] Edit, tambah, dan hapus baris, dengan undo
- [x] Preview SQL sebelum submit
- [x] Submit dalam satu transaksi
- [x] Tabel tanpa primary key, view, dan koneksi read-only tidak bisa diedit

### Transaksi
- [x] Mode Auto/Manual, diingat per console
- [x] Tombol commit dan rollback
- [x] Peringatan saat menutup tab atau app yang transaksinya belum di-commit

### Mode aman
- [x] Koneksi read-only di level session (selesai di v0.1)
- [x] Konfirmasi untuk `UPDATE`/`DELETE` tanpa `WHERE`

### Produktivitas
- [x] Autocomplete tabel, kolom, alias, CTE, dan keyword
- [x] Riwayat query dengan pencarian, dari satu koneksi atau semuanya
- [x] Export CSV, JSON, dan SQL

**Selesai jika:** pekerjaan harian di PostgreSQL dan MySQL bisa dilakukan tanpa membuka DBeaver.

## v0.3: Nyaman seperti DataGrip

- [x] SSH tunnel, login dengan private key, SSH agent, atau password
- [x] Search everywhere (`Shift` dua kali): tabel, kolom, tab, dan aksi
- [x] Navigasi foreign key dari baris ke data terkait, dua arah (`Cmd+B` atau `Cmd`+klik)
- [x] Lihat DDL tabel dan view
- [x] Visualisasi `EXPLAIN` (`Cmd+E`), dengan pilihan menjalankan query untuk mengukur waktunya
- [x] Import CSV ke tabel, dengan pasangan kolom yang bisa diatur
- [x] ERD per schema, dengan tata letak otomatis

## v0.4: Beberapa database di satu koneksi
- [x] Lihat semua database di server yang boleh dibuka user koneksi itu
- [x] Centang database yang ingin ditampilkan di explorer, dan pilihannya diingat
- [x] Console, data tabel, DDL, diagram, autocomplete, dan pencarian memakai database yang dipilih
- [x] Di MySQL, database sama dengan schema, jadi yang dicentang adalah schema-nya

## Requirement teknis

- **Performa:** UI tetap responsif saat query berjalan. Hasil dikirim bertahap lewat Tauri Channel.
- **Presisi:** `bigint`, `numeric`, dan `timestamp` dikirim ke UI sebagai string.
- **Keamanan:** password tidak pernah masuk log, file config, atau dikirim balik ke UI.
- **Arsitektur:** UI hanya mengenal satu interface driver. Perbedaan PostgreSQL dan MySQL ditangani di driver masing-masing.
- **Kode Rust:** sederhana dan mudah diikuti, dengan penjelasan di bagian yang penting.

## Stack

| Kebutuhan | Pilihan |
|---|---|
| Framework desktop | Tauri 2 |
| UI | React + TypeScript |
| SQL editor | CodeMirror 6 |
| Result grid | Komponen sendiri, `src/components/ResultGrid.tsx` |
| Panel dan tab | Komponen sendiri. dockview dipertimbangkan lagi kalau butuh split atau drag antar panel |
| Ikon | Phosphor |
| Driver PostgreSQL | `tokio-postgres`, TLS lewat `native-tls` |
| Driver MySQL | `mysql_async`, TLS lewat `native-tls` |
| Penyimpanan lokal | SQLite (`rusqlite`) |
| Keychain | `keyring` |
| SSH tunnel | `russh` |

## Keputusan desain

- **Satu session untuk tiap database di PostgreSQL**, karena koneksi PostgreSQL tidak bisa berpindah database. Tab dan node explorer mencatat koneksi dan nama database-nya. Nama kosong berarti database bawaan, supaya ikut berubah kalau koneksinya diedit.
- **Tauri, bukan Electron:** app lebih kecil dan ringan. Konsekuensinya, backend ditulis di Rust.
- **Hasil query lewat text protocol:** nilai datang sebagai teks, jadi tidak perlu decode tiap tipe data. Metadata kolom dipakai untuk format tampilan dan menentukan apakah hasil bisa diedit.
- **SSH tunnel lewat port di 127.0.0.1:** sama seperti `ssh -L`, karena driver MySQL hanya bisa tersambung ke alamat TCP. Tiap session punya tunnel sendiri, jadi menyambung ulang otomatis membuat tunnel baru.
- **Server SSH harus dipercaya dulu:** sidik jarinya disetujui pengguna, lalu dicatat di `known_hosts` milik Kueri. `~/.ssh/known_hosts` hanya dibaca. Kunci yang berubah selalu ditolak dan tidak bisa disetujui dari app.
- **PostgreSQL dulu, lalu MySQL:** MySQL menjadi ujian apakah interface driver sudah benar.
- **Result grid ditulis sendiri:** Glide Data Grid versi stabil belum mendukung React 19, dan grid baca dengan tinggi baris tetap cukup sederhana.
- **Hasil yang dipotong:** server hanya disuruh berhenti kalau statement-nya pasti membaca saja dan tidak sedang di dalam transaksi. Selain itu, statement dibiarkan selesai supaya `INSERT ... RETURNING` tidak ikut batal.
- **Mode Manual membuka transaksi saat statement pertama dijalankan**, termasuk `SELECT`. Kalau statement pertama itu gagal, transaksinya langsung ditutup lagi.
- **Hasil besar di dalam transaksi PostgreSQL dibaca lewat cursor**, karena menghentikan query di tengah jalan akan menggagalkan seluruh transaksi. MySQL tidak punya masalah ini.
- **Satu statement gagal** membuat transaksi PostgreSQL hanya bisa di-rollback, sedangkan di MySQL transaksinya tetap bisa dilanjutkan. UI menampilkan apa adanya.
- **DDL di MySQL tidak bisa di-rollback** dan ikut meng-commit perubahan sebelumnya. Kueri memberi tahu setelah statement-nya jalan.
- **SQL dari data editor dibuat di satu tempat**, yaitu `src/lib/table.ts`. Yang tampil di preview adalah teks yang sama persis dengan yang dijalankan.
- **`UPDATE` dan `DELETE` dari data editor harus mengenai tepat satu baris.** Kalau tidak, misalnya karena barisnya sudah dihapus orang lain, seluruh submit dibatalkan.
- **Perubahan dari orang lain di sel yang sama akan tertimpa**, karena baris dicari lewat primary key saja, tanpa membandingkan isi lamanya.
- **Jumlah total baris dihitung hanya kalau diminta**, karena `count(*)` bisa lama di tabel besar.
- **Tab data tabel tidak disimpan**, jadi tidak terbuka lagi setelah app ditutup.
- **Autocomplete membaca query dengan parser kecil sendiri**, yaitu `src/lib/completion.ts`. Bawaan CodeMirror tidak mengenali isi CTE dan subquery.
- **Struktur tabel untuk autocomplete disimpan di memori** dan dibaca ulang setelah `CREATE`, `ALTER`, `DROP`, atau `COMMIT` dari Kueri. Perubahan dari luar baru terlihat setelah schema dimuat ulang.
- **DDL PostgreSQL disusun sendiri dari system catalog**, karena server-nya tidak punya `SHOW CREATE TABLE`. Tesnya menjalankan ulang DDL itu dan membandingkan hasilnya. Yang tidak ikut: hak akses, row level security, storage parameter, dan opsi sequence.
- **Pencarian membaca tabel dari koneksi yang sedang dipakai saja**, supaya tidak membuka koneksi ke server lain tanpa diminta.
- **Mengukur rencana hanya untuk query yang membaca data**, karena `EXPLAIN ANALYZE` benar-benar menjalankan query-nya. Backend yang menolaknya, bukan hanya UI.
- **Rencana MySQL dibaca dari `FORMAT=TREE`**, yang butuh MySQL 8.0.16 ke atas. Porsi tiap langkah dihitung Kueri dari selisih dengan langkah di bawahnya.
- **Import CSV masuk semua atau tidak sama sekali**: seluruh file dalam satu transaksi, 100 baris per `INSERT`. File dibaca bertahap supaya file besar tidak memenuhi memori.
- **Sel kosong tanpa kutip bisa dijadikan `NULL`, sedangkan `""` selalu teks kosong.** Aturannya sama dengan export, jadi hasil export bisa di-import lagi tanpa berubah.
- **Data editor dan import di MySQL selalu memakai mode strict**, supaya nilai yang tidak muat ditolak dan tidak dipotong diam-diam.
- **Tata letak ERD dihitung sendiri** (`src/lib/erd.ts`): tabel yang ditunjuk di kiri, yang menunjuk di kanan. Posisinya tidak bisa digeser dan tidak disimpan.
- **Riwayat mencatat query dari console saja**, termasuk yang gagal dan dibatalkan. Query yang sama cukup muncul sekali, dan tiap koneksi menyimpan 2.000 query terakhir.
- **Query yang sepertinya berisi password tidak masuk riwayat**, misalnya `CREATE USER ... PASSWORD`. Begitu juga query yang lebih panjang dari 100.000 karakter.
- **Posisi error di MySQL ditebak dari pesannya**, karena server tidak mengirim posisi. Kalau ada lebih dari satu kemungkinan, tidak ada yang ditandai.
- **`CALL` di MySQL** bisa menghasilkan beberapa hasil, dan yang ditampilkan hanya yang pertama.
- **Mode read-only ditegakkan server** lewat `default_transaction_read_only` di PostgreSQL dan `SET SESSION TRANSACTION READ ONLY` di MySQL. Ini pagar untuk salah ketik, karena masih bisa dimatikan dengan `SET`. Untuk production, tetap pakai user database yang memang read-only.
