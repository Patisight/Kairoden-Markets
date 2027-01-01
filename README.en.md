# Kairoden Markets · Local-First Autonomous AI Investment Workbench

[简体中文](README.md) | **English**

**Version**: `v0.1.0-beta.3` (Early Access) · **Chinese Name**: 泊见投研 · **License**: [MITNC-1.0](LICENSE) · **Family**: Patisight (泊见科技) Kairoden AI Suite (sister project: [Kairoden Lab](https://github.com/Patisight/Kairoden-Lab))

**Kairoden Markets** is an open-source, local-first AI investment research and simulated trading workbench. It combines a verifiable SQLite ledger, a hierarchical Markdown cognitive vault (AI Brain), autonomous scheduling, structured deep research, and anti-bloat memory governance — allowing an AI investor to operate and evolve independently over the long term.

> **Disclaimer & Trading Boundary**: For research, education, and simulated paper trading only. **Not financial advice.** Real accounts are strictly read-only records and never execute automated orders.

---

## Core Highlights

1. **Strict Software vs. Personal Data Separation**:
   - Follows the same three-tier data root resolution as [Kairoden Lab](https://github.com/Patisight/Kairoden-Lab): `KAIRODEN_MARKETS_HOME` → `data-location.json` pointer → OS-standard user directory (Windows `%APPDATA%\KairodenMarkets\`, macOS `~/Library/Application Support/KairodenMarkets/`, Linux `~/.local/share/kairoden-markets/`).
   - Reinstalling packages or updating via Git **never overwrites** your personal database, Brain vault, or local encryption key.
   - Read-only detection of legacy local vaults lets existing users link old directories explicitly without moving or deleting files.
2. **Verifiable Ledger & Living Cognitive Vault**:
   - SQLite WAL ledger computes holdings, cash, and TWR performance strictly from executed trades and quotes.
   - Hierarchical Markdown Brain (`root/` immutable rules + `theses/`, `facts/`, `insights/`, `journal/`, `knowledge/`, `world/`) with wikilink graph, full-text search, soft deletes, and encrypted archive export/import.
   - Autonomous rhythm scheduler, memory consolidation, storage maintenance, and multi-perspective research workflows.
3. **OpenAI-Compatible Model Support**:
   - Built-in presets for **OpenCode Go**, **OpenAI**, **DeepSeek**, and **Custom OpenAI-Compatible** gateways (Ollama, vLLM, self-hosted proxies).
   - API keys are encrypted locally using AES-256-GCM + `secret.key` and excluded from Brain exports.
   - In accordance with [MITNC-1.0](LICENSE), built-in Anthropic/Claude presets and adapters are excluded.
4. **Zero-Server Channel-Safe Updates & One-Click Windows Upgrade**:
   - Isolated **Stable** and **Beta** release channels with immutable plans bound to `repo`, `channel`, `targetTag`, and `targetCommit`.
   - Every `v*` tag push automatically publishes `Kairoden-Markets-Setup-<version>.exe`, clean source `.zip`, and `SHA256SUMS.txt` on GitHub Releases.
   - Windows desktop supports in-app download (via system proxy), streaming SHA-256 verification, silent `/S` upgrade, and auto-relaunch without touching personal data. Web/source modes update cleanly via `update.bat` / `./update.sh`.
5. **Clean Open-Source Baseline**:
   - Zero personal databases, Brain zips, or hardcoded machine paths in the repository or Git history. All tests run against synthetic temp fixtures.

---

## Three Ways to Run

| Mode | Platforms | How to Start | How to Update |
|---|---|---|---|
| **1. Windows Desktop Installer (Recommended)** | Windows 10/11 x64 | Download `Kairoden-Markets-Setup-*.exe` from [GitHub Releases](https://github.com/Patisight/Kairoden-Markets/releases) (unsigned; verify with `SHA256SUMS.txt`) | *About → Check Remote Update → Download & Install* |
| **2. Pure Web Mode (No Electron Download)** | Windows / macOS / Linux | Clone repo and run `start-web.bat` / `./start-web.sh` / `npm run web` (opens `http://127.0.0.1:8010`) | `update.bat` / `./update.sh` |
| **3. Source Desktop Mode** | Windows / macOS / Linux | Clone repo and run `start.bat` / `./start.sh` (auto-installs Electron runtime) | `update.bat` / `./update.sh` |

> Note: Official packaged desktop installers are currently **Windows x64 only** (macOS `.dmg` is not published yet; macOS users can run Pure Web Mode).

### Prerequisites (Modes 2 & 3)
- Node.js `22+` and npm
- Any OpenAI-compatible LLM API key (or local Ollama / vLLM server)

### Run from Source

```bash
git clone https://github.com/Patisight/Kairoden-Markets.git
cd Kairoden-Markets
npm install

# Mode 2: Pure Web Mode (no Electron download required; Win/macOS/Linux)
./start-web.sh   # Windows: start-web.bat (or npm run web)

# Mode 3: Native desktop window (ensures Electron runtime & SQLite ABI)
./start.sh       # Windows: start.bat

# Developer hot-reload mode (starts Vite dev server to feed the Electron window)
npm run dev
```

### Common Scripts

```bash
npm run hygiene       # Tracked-file privacy & secret hygiene scanner
npm run typecheck     # Vue + Node TypeScript checks
npm test              # Standalone unit & integration tests
npm run build         # Production renderer/main/preload build
npm run dist:win      # Build Windows x64 NSIS installer
npm run dist:mac      # Build macOS arm64 DMG
npm run update:check  # Check channel-isolated remote release
npm run update:apply  # Apply verified tag update (source checkout)
```

See [.env.example](.env.example) for optional overrides (`KAIRODEN_MARKETS_HOME`, `KAIRODEN_MARKETS_PORT`, `KAIRODEN_MARKETS_UPDATE_REPO`).

---

## Documentation & License

- [Changelog (English)](CHANGELOG.en.md) | [更新日志（中文）](CHANGELOG.md)
- [Contributing (English)](CONTRIBUTING.en.md) | [参与贡献（中文）](CONTRIBUTING.md)
- [Compatibility Matrix](COMPATIBILITY.md) | [Release Notes](RELEASE_NOTES.md) | [Issue & Version Registry](ISSUES_AND_VERSIONS.json)
- Licensed under [MITNC-1.0](LICENSE) (`LicenseRef-MITNC-1.0`).
