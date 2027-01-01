# Changelog

[简体中文](CHANGELOG.md) | **English**

Structured version and issue records are tracked in [ISSUES_AND_VERSIONS.json](ISSUES_AND_VERSIONS.json).

## [v0.1.0-beta.1] - 2027-01-01 (Initial Early Access Release)

### Added & Refactored
- **Kairoden Markets Rebrand & Clean History**: Unified branding (including newly generated PNG/ICO/ICNS icons and end-to-end naming) under the Patisight / Kairoden AI suite with a fresh, scrubbed Git history containing zero personal data or snapshots.
- **Strict Software vs. User Data Separation (`KAIRODEN_MARKETS_HOME`)**: Implemented `env → data-location.json pointer → OS-standard user dir` resolution using `kairoden-markets.db`, giving every user a clean isolated environment.
- **Zero-Server Channel-Safe Remote Updater**: Added `src/server/updater.ts`, `scripts/updater.mjs`, `update.bat` / `update.sh`, and in-app About panel controls supporting Stable/Beta channel isolation, plan verification, and `git ls-remote --tags` fallback.
- **License & Provider Hygiene (`MITNC-1.0`)**: Adopted `MIT + NO CLAUDE License (MITNC-1.0)` and standardized on universal OpenAI-compatible gateways (OpenCode Go, OpenAI, DeepSeek, Ollama, vLLM, etc.).
- **Synthetic Test Fixtures & CI Hygiene Gate**: Replaced all personal seed dependencies and stock references in tests with synthetic temp-directory fixtures, added `scripts/hygiene-check.mjs`, and configured cross-platform GitHub Actions CI/Release workflows.
- **Clean Blank Brain Template**: Rewrote `resources/brain_template/` as a generic blank template and recomputed `root-manifest.json` SHA-256 hashes.
