# Contributing to YARG Party Mode

Thanks for helping improve YARG Party Mode!

## Prerequisites
- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` and `node --test`)
- **.NET 8 SDK** (only required if modifying `plugin/*.cs`)
- **Python 3.9+** (only required for `scripts/build_colab_notebook.py` or `scripts/extract_yarg_assets.py`)

## Local Setup
1. Install Node dependencies:
   ```sh
   npm install
   ```
2. Optional: copy `plugin/Directory.Build.user.props.example` to `plugin/Directory.Build.user.props` (gitignored) and point `<YargDir>` at your local YARG install so `plugin/build.bat` deploys straight to your test game folder.
3. Never commit `.env`, `data/`, `bin/`, `YARG/`, `backups/`, `downloads/`, `dist/`, or `plugin/Directory.Build.user.props`.

## Checks Before Opening a PR
```sh
npm run check:safety
npm run check:syntax
npm test
```
And if you touched `plugin/*.cs`:
```powershell
dotnet build plugin/YargRoomBridge.csproj -c Release
```
