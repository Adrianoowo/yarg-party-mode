# AGENTS.md — Dual-Track Workflow & Guardrails

This repository uses a **single monorepo** to maintain both a clean public release (`main`) and the owner's hyper-specific live party setup (`personal`).

## Branch & Worktree Layout
- **`main` (Public):** Clean, config-driven, reproducible public releases. GitHub Actions builds CI, releases, VirusTotal scans, and GitHub Pages (`docs/`) from `main` and `v*` tags.
- **`personal` (Local/Private only):** Day-to-day live party configuration and experiments. **NEVER push `personal` to the public remote (`origin`).**
- **`.worktrees/public` (git worktree on `main`):** Use this folder to port features, run release checks, or tag public releases without interrupting the live server in the root workspace.

## Hard Rules (NEVER violate)
1. **Never commit or track:**
   - `.env`, `.env.local`, `.env.*.local`
   - `data/`, `bin/`, `YARG/`, `backups/`, `downloads/`, `dist/`, `.worktrees/`, `node_modules/`
   - `plugin/bin/`, `plugin/obj/`, `plugin/dist/`, `plugin/Directory.Build.user.props`
   - Personal Windows paths (`C:\Users\<name>\...`), personal email addresses, Discord IDs/webhooks, or Cloudflare tunnel tokens.
2. **Keep personal tweaks config-driven** (via `.env`, `data/runtime-config.json`, or `plugin/Directory.Build.user.props`) whenever possible so features promote cleanly from `personal` → `main`.
3. **Never push `personal` to `origin`.** Only push `main` and `v*` release tags.
4. **Always verify before pushing to `main` or tagging a release:**
   ```powershell
   npm run check:safety
   npm run check:syntax
   npm test
   ```
5. **Preserve live personal runtime files** (`.env`, `data/yarg-room.db*`, `data/runtime-config.json`, `bin/cloudflared.exe`, and any external live YARG clone folder) untouched.

## Common Agent Workflows
- **Add a personal feature/experiment:** Work on `personal` in the repo root.
- **Promote a feature to public:** Cleanly adapt or cherry-pick the commit onto `main` inside `.worktrees/public`, strip any personal assumptions behind config options, run `npm run check:safety`, `npm run check:syntax`, and `npm test`.
- **Cut a public release:** Inside `.worktrees/public` (on `main`), bump `package.json` version, update `docs/` if needed, commit, create annotated tag `vX.Y.Z`, and push ONLY `main` and `vX.Y.Z` (`git push origin main vX.Y.Z`).
- **Build the plugin locally:** Run `plugin\build.bat` (reads gitignored `plugin\Directory.Build.user.props` if present).
