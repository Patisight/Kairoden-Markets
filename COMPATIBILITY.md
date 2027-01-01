# Compatibility Matrix / 版本兼容矩阵

**简体中文** | **English**

| Kairoden Markets | Node.js | Electron | OS Tested | Data Schema / Brain Root | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `v0.1.0-beta.1` | `22+` | `42.x` | Windows x64 / Ubuntu CI (macOS arm64 packaging configured) | `kairoden-markets.db` · Root `v6` | Initial open-source Early Access |

## Interface & Upgrade Contract / 接口与更新契约
- **Data Root Precedence**: `KAIRODEN_MARKETS_HOME` → `data-location.json` pointer → OS standard user directory (`%APPDATA%\KairodenMarkets`, `~/Library/Application Support/KairodenMarkets`, `~/.local/share/kairoden-markets`).
- **Update Channels**: `stable` strictly ignores prerelease tags (`-alpha`, `-beta`, `-preview`, `-rc`); `beta` includes prereleases.
- **Brain Archive Format**: Exports and imports `kairoden-markets-brain-package` (`.zip` or AES-256-GCM encrypted `.km-brain.enc`, header `KDMKT-BRAIN-ENC-1`).
- **Model Protocol**: OpenAI-compatible Chat Completions gateways only (MITNC-1.0).
