# githubupps — AI-Powered GitHub Uploader & Management Workspace

Pengembangan resmi dari **GitHub Uploader (`githubupps`)** yang mempertahankan seluruh fitur existing (Unggah file/folder/ZIP, Penjelajah repository, Manajemen Repositori, Pengaturan PAT, Grafik Riwayat Unggahan, PWA, Tema Terang/Gelap) sekaligus menambahkan **AI Agent Workspace** berbasis **Google Antigravity CLI (`agy`)** melalui **Local Runtime** tanpa database eksternal dan tanpa Gemini API Key tambahan.

## Arsitektur Local-First & Kompatibilitas Vercel

```text
Vercel Frontend (Next.js App Router — UI, IndexedDB, Static Assets)
       │
       ├── Existing Features ──────────────────────────► GitHub REST API (langsung dari browser)
       │
       └── AI Agent Workspace (Loopback 127.0.0.1:3030)
                  │
                  ▼
           Local Agent Runtime (Node.js — local-runtime/server.ts)
                  ├── Antigravity CLI Bridge (`agy acp` — Official JSON-RPC 2.0 stdio)
                  ├── Local MCP Server (`local-runtime/mcp-github-server.ts`)
                  ├── Modular GitHub Tool Executor (10 kategori + PAT Scope Audit)
                  ├── Destructive Action Confirmation Gate
                  └── Local File System & Project Analyzer (terisolasi dalam workspace)
                  │
                  ▼
           GitHub REST API v3
```

## Menjalankan Local Runtime

1. Pasang dependencies:
   ```bash
   npm install
   ```
2. Jalankan frontend (atau buka deployment Vercel):
   ```bash
   npm run dev
   ```
3. Jalankan Local Runtime di perangkat lokal Anda:
   ```bash
   npm run runtime
   ```
4. Salin **Pairing Token** yang ditampilkan pada terminal lokal lalu tempelkan pada tab **Pengaturan → AI Agent & Antigravity**.

## Autentikasi Antigravity CLI (`agy`)

Integrasi menggunakan protokol resmi **Agent Client Protocol (`agy acp`)** melalui JSON-RPC 2.0 `stdin`/`stdout` — tanpa scraping terminal dan tanpa menyentuh/mengekstrak token internal keyring pengguna.

- **macOS / Linux:** `curl -fsSL https://antigravity.google/cli/install.sh | bash`
- **Windows (PowerShell):** `irm https://antigravity.google/cli/install.ps1 | iex`
- **Windows (CMD):** `curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd`

> **Catatan Kejujuran Integrasi:** Status `Antigravity Connected` hanya aktif apabila binary `agy` benar-benar terpasang pada perangkat lokal dan `agy acp` berhasil memverifikasi sesi login akun Google resmi Anda.

## Jaminan Keamanan

- **Loopback Only:** Local Runtime hanya mengikat `127.0.0.1:3030` (bukan `0.0.0.0`), dilengkapi validasi `Host` (proteksi DNS rebinding), strict CORS allowlist, dan Pairing Token (`crypto.timingSafeEqual`).
- **Isolasi GitHub PAT:** Classic PAT disimpan lokal di browser (IndexedDB) dan hanya diteruskan ke memori Local Runtime saat dipasangkan. Token tidak pernah dikirim ke Vercel, tidak dikirim ke model AI, tidak masuk chat history, dan disensor otomatis dari log.
- **Konfirmasi Eksplisit Aksi Destruktif:** `delete_repository`, `delete_branch`, `delete_file`, `delete_release`, `delete_tag`, `remove_collaborator`, `merge_pull_request`, `update_repository_settings`, dan `archive_repository` selalu tertahan di server Local Runtime hingga pengguna menekan **Konfirmasi & Jalankan**.
- **Tanpa Database Eksternal:** Seluruh riwayat chat dan preferensi disimpan lokal via IndexedDB (`idb-keyval`) dan `localStorage`.
