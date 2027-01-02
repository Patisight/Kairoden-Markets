# Compatibility Matrix

[简体中文](COMPATIBILITY.md) | **English**

| Runtime Mode | Platform | Distribution & Install | Update Mechanism | Support Status |
| :--- | :--- | :--- | :--- | :--- |
| **Windows Desktop App** | Windows 10/11 x64 | Download `Kairoden-Markets-Setup-*.exe` from GitHub Releases | In-app *About → Check for Updates → Download & Install* (SHA-256 verified silent upgrade) | **Primary Official** |
| **Pure Web Mode** | Windows / macOS / Linux | Clone repo and run `start-web.bat` / `./start-web.sh` / `npm run web` | `update.bat` / `./update.sh` (channel-safe tag checkout + auto rebuild) | **Official (No Electron)** |
| **Source Desktop Mode** | Windows / macOS / Linux | Clone repo and run `start.bat` / `./start.sh` | `update.bat` / `./update.sh` (channel-safe tag checkout + auto rebuild) | Developer / Advanced |
| **macOS Installer (`.dmg`)** | macOS | Not published yet | — | Unsupported (use Web mode) |

## Version History

| Version | Node.js | Electron | Database / Brain Root | Status |
| :--- | :--- | :--- | :--- | :--- |
| `v0.1.0` | `22+` | `42.11.x` | `kairoden-markets.db` · Root `v6` | **Current Stable**: Auto-launch optimization, black-screen fix & fast boot, wide reader TOC, full summary engine & quality gate |
| `v0.1.0-beta.3` | `22+` | `42.11.x` | `kairoden-markets.db` · Root `v6` | Superseded by `v0.1.0` |
| `v0.1.0-beta.2` | `22+` | `42.11.x` | `kairoden-markets.db` · Root `v6` | Superseded by `v0.1.0-beta.3` |
| `v0.1.0-beta.1` | `22+` | `42.11.x` | `kairoden-markets.db` · Root `v6` | Superseded by `v0.1.0-beta.2` |

## Interface & Upgrade Contract
- **Data Root Precedence**: `KAIRODEN_MARKETS_HOME` → `data-location.json` pointer → OS standard user directory (`%APPDATA%\KairodenMarkets`, `~/Library/Application Support/KairodenMarkets`, `~/.local/share/kairoden-markets`).
- **Update Channels**: `stable` strictly ignores prerelease tags (`-alpha`, `-beta`, `-preview`, `-rc`); `beta` includes prereleases.
- **Brain Archive Format**: Exports and imports `kairoden-markets-brain-package` (`.zip` or AES-256-GCM encrypted `.km-brain.enc`, header `KDMKT-BRAIN-ENC-1`).
- **Model Protocol**: OpenAI-compatible Chat Completions gateways only (MITNC-1.0).
