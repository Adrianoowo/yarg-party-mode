# YARG Party Mode

Mobile-friendly party mode server, live setlist & song adder, **BepInEx bridge plugin** (`YargRoomBridge`), optional **Google Colab AI chart worker**, and a guided first-run browser **`/setup` wizard** for **YARG**.

- **Unofficial community project** — not affiliated with YARC or YARG.
- **No game binaries bundled** — setup clones your existing YARC Launcher install (keeping it untouched) or fetches official releases straight from GitHub.
- **Public CI builds + SHA-256 + VirusTotal** — see [SECURITY.md](SECURITY.md) for verification details.

---

## Quick Start (Windows)

1. Download the latest release zip from **GitHub Releases** (includes readable Node.js source + CI-built `YargRoomBridge.dll`).
2. Install **Node.js 22.5+** if you don't have it yet:
   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```
3. Double-click **`start-party-mode.bat`**.
4. On first run, your browser opens **`http://127.0.0.1:3847/setup`**, which walks you through 4 steps:
   - **Step 1 — YARG & Bridge Plugin:** Clone an auto-detected YARC Launcher install (recommended), download official YARG `v0.16.0.1`, or patch an existing folder. Automatically backs up saves and installs SHA-256-verified BepInEx + `YargRoomBridge.dll`.
   - **Step 2 — Song Folders:** Pick your main `CHARTS_DIR` and optional read-only extra folders for duplicate checks.
   - **Step 3 — Phone Access:** Zero-config Cloudflare Quick Tunnel, custom Named Tunnel, or LAN/Wi-Fi only.
   - **Step 4 — Optional Extras:** Discord OAuth / webhooks / remote host IDs + copyable Google Colab AI worker credentials.
5. Open **`/display`** on a TV/projector so guests can scan the QR code and add songs live!

---

## Features
- **Live Setlist & Playlists:** Browse/search/filter YARG's live library by instrument, genre, decade, difficulty, length, or source; add, reorder, highlight, or start songs straight from phones.
- **Chorus Encore & RhythmVerse Search:** Checks local charts for duplicates, downloads & extracts into `<CHARTS_DIR>\Downloaded\`, and auto-rescans YARG when in the Menu.
- **Party Accounts & Leaderboards:** Scores, FCs, #1 snipes, head-to-head match cards, and preferences (including YARG v0.16 6-Fret, Party Vocals, 6-Lane Keys, and Pro Keys Chord Names) follow players directly inside the native YARG v0.16 Overshell and Devices menu.
- **Host Controls & In-Game Overlays:** Single-host menu lock (with guitar/drum hijack combos), permanent configurable QR overlay, and compact gameplay confirmation toasts.
- **Demo Mode:** After 5 minutes of inactivity, smoothly fades to black and plays random songs with bots on all active instruments (any button press or mouse movement wakes back to the Main Menu). Also launchable manually from the Main Menu (**Demo**, replacing **Credits**), where only the Host Back button or Esc exits. Skips results screens to loop continuously.
- **Discord Integration & RPC Fix:** Optional OAuth login, webhook #1 snipe alerts & event recaps, remote `/host` whitelist, and fixed Rich Presence album art lookup inside YARG.
- **Optional Google Colab AI Chart Worker:** Upload `colab/yarg_room_worker.ipynb` to Colab (T4 GPU), run Step 1 and Step 5 with your `server_url` and `worker_token` from `/host` or `/setup`. Each song runs in an isolated subprocess so RAM/VRAM never leak.

---

## Repository Layout
```text
├── src/                # Node.js HTTP/SSE server, setup provisioner, tunnel, DB, sources
├── public/             # Guest UI (/), Projector QR (/display), Host Admin (/host), Setup Wizard (/setup)
├── plugin/             # C# BepInEx plugin source (YargRoomBridge) + portable .csproj
├── colab/              # Google Colab AI worker notebook (yarg_room_worker.ipynb)
├── scripts/            # CLI installer, safety scanner, syntax checker, release packager
├── docs/               # Static GitHub Pages landing site
├── test/               # Automated Node test suite
└── .github/workflows/  # CI, Release + VirusTotal + Attestations, GitHub Pages
```

---

## CLI & Development Commands
```sh
npm start              # Start server (opens /setup on fresh install)
npm run setup          # CLI helper for detecting/installing YARG Party Mode
npm test               # Run unit & HTTP/security integration tests
npm run check:safety   # Scan for forbidden files, hardcoded user paths, or secrets
npm run check:syntax   # Run node --check across JS/MJS files
npm run package:release -- --version v2.0.0
```

To build `YargRoomBridge.dll` locally, install **.NET 8 SDK**, copy `plugin/Directory.Build.user.props.example` to `plugin/Directory.Build.user.props` (gitignored), set `<YargDir>`, and run `plugin\build.bat`.

---

## Publishing to GitHub
After creating an empty public GitHub repo, run:
```powershell
.\scripts\publish-to-github.ps1 -RepoUrl "https://github.com/<you>/<repo>.git" -Tag v2.0.0
```
Then in GitHub repo settings:
- **Pages → Source:** `GitHub Actions`
- **Secrets (optional):** `VIRUSTOTAL_API_KEY` for automatic release uploads & detection tables in release notes.

---

## License
[MIT](LICENSE) — see [SECURITY.md](SECURITY.md) for verification and [AGENTS.md](AGENTS.md) for the dual-track `main` / `personal` workflow.
