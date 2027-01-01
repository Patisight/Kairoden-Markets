# Kairoden Markets · Local-First Autonomous AI Investment Workbench

[简体中文](README.md) | **English**

**Version**: `v0.1.0-beta.1` (Early Access) · **License**: [MITNC-1.0](LICENSE) · **Family**: Patisight (泊见科技) Kairoden AI Suite (sister project: [Kairoden Lab](https://github.com/Patisight/Kairoden-Lab))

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
4. **Zero-Server Channel-Safe Remote Updater**:
   - Supports isolated **Stable** and **Beta** release channels with immutable update plans bound to `repo`, `channel`, `targetTag`, and `targetCommit`.
   - Blocks prereleases on `stable` and falls back to `git ls-remote --tags` if the GitHub REST API is rate-limited.
5. **Clean Open-Source Baseline**:
   - Zero personal databases, Brain zips, or hardcoded machine paths in the repository or Git history. All tests run against synthetic temp fixtures.

---

## Quick Start

### Prerequisites
- Node.js `22+` and npm
- Any OpenAI-compatible LLM API key (or local Ollama / vLLM server)

### Run from Source

```bash
git clone https://github.com/Patisight/Kairoden-Markets.git
cd Kairoden-Markets
npm install

# Launch native desktop app (Windows: double-click start.bat, macOS/Linux: ./start.sh)
# Automatically ensures Electron runtime, aligns SQLite ABI, builds if needed, and opens the window
./start.sh   # Windows: start.bat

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
