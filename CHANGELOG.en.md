# Changelog

[简体中文](CHANGELOG.md) | **English**

Structured version and issue records are tracked in [ISSUES_AND_VERSIONS.json](ISSUES_AND_VERSIONS.json), and detailed issue history is in [docs/ISSUE_LOG.en.md](docs/ISSUE_LOG.en.md).

## [v0.1.0] - 2027-01-02 (Stable Release)

### Added & Improved
- **OS-Synced Auto-Launch & Silent Tray Boot (`KM-19`)**: Upgraded Electron `getAutoLaunchStatus` / `setAutoLaunch` to register `process.execPath` with `--autostart` on Windows, clean up stale arg-less entries, self-repair registration on launch, sync `startMinimized` to `boot-prefs.json`, and show live OS registration status badges plus failure warnings in Settings.
- **Full Periodic Summary Engine & Deliverable Quality Gate (`KM-18`)**: Added `src/server/journalPolicy.ts`, extending scheduling and catch-up to `annual` and `quarterly` summaries (`annual > quarterly > monthly > weekly`), injecting deterministic SQLite/K-line fact packs with dual benchmark checks, enforcing strict 7-pillar/length/metrics/no-duplicate-H2 quality audits with real `quality_score`, canonicalizing `journal/` paths, adding `upsert_diary_section`, fixing `/api/diary/tree` period parsing (including `journal/retrospectives/`), and adding kind filters plus missing-period alerts in DiaryView.
- **Desktop Black-Screen Fix & Fast Incremental Boot (`KM-16`)**: Added an instant branded splash window (`boot-prefs.json`), inline `index.html` preboot splash, rotating `desktop.log`, retry/recovery handlers for `did-fail-load`, watchdog timeout, `render-process-gone`, `NetworkService` crashes, automatic GPU software-rendering fallback, and `BrainService.reindexIncremental()` for fast startup.
- **Wide Deep-Report Reader & Table of Contents (`KM-17`)**: Added `ReportToc.vue` (`h1–h3` scroll-spy & jump), widened `ResearchView.vue` responsive reading layout (docked rail / collapsible inline TOC), and expanded `DeepReportModal.vue`.

## [v0.1.0-beta.3] - 2027-01-01 (Early Access)

### Added & Improved
- **Built-In Separated Bilingual UI (`KM-13`)**: Added `src/renderer/src/i18n/zh-CN.ts` (`泊见投研` / `泊见科技`) and `src/renderer/src/i18n/en-US.ts` (`Kairoden Markets` / `Patisight`) with instant switching from Sign-In, Sidebar footer, and Settings — syncing Electron menus, system tray, and window titles.
- **Classic K Emblem & Anti-Crowding Layout (`KM-14`)**: Upgraded `KairodenLogo.vue` to match the solid obsidian/gold K + trendline emblem; adjusted sidebar (`218px`) and topbar (`48px`, matching `titleBarOverlay`), fixed sidebar brand clipping and topbar crowding with responsive breakpoints, and added a slow-boot hint + window-reveal fallback.
- **Bilingual Docs Separation & Parity Gate (`KM-15`)**: Split `COMPATIBILITY.md`/`.en.md` and `RELEASE_NOTES.md`/`.en.md`, and enforced root doc pairing plus `i18n` key parity in `scripts/hygiene-check.mjs` and Vitest.

## [v0.1.0-beta.2] - 2027-01-01 (Early Access)

### Added
- **In-App Windows Desktop One-Click Update**: Added Electron main IPC `updates:download-and-install` with live progress events, GitHub Releases host allowlisting, streaming SHA-256 verification against `SHA256SUMS.txt` / asset digest, silent NSIS upgrade (`/S`), and automatic relaunch while preserving user data.
- **Automated Windows Installer Releases**: Updated `.github/workflows/ci-and-release.yml` so pushing any `v*` tag builds `Kairoden-Markets-Setup-<version>.exe`, `.blockmap`, `latest.yml`, clean source archive `.zip`, and `SHA256SUMS.txt` and attaches them to the GitHub Release (macOS `.dmg` is not packaged yet).
- **Cross-Platform Pure Web Mode**: Added `--open` flag and built-UI production serving to `src/server/cli.ts`, plus `npm run web`, `start-web.bat`, and `start-web.sh` so Windows/macOS/Linux users can run Kairoden Markets without downloading Electron.
- **Automated Source/Web Update Rebuild**: `update.bat` / `update.sh` now run `npm ci` and `npm run build` automatically whenever a newer verified tag is checked out.

### Fixed
- **Anchored `.gitignore` Root Paths**: Fixed unanchored `brain/` accidentally ignoring 6 Vue components under `src/renderer/src/components/brain/`.
- **Automatic Electron Runtime Setup**: Added `scripts/ensure-electron.mjs` with `npmmirror` fallback and updated `start.bat` / `start.sh` to launch the native desktop app (`npm run start`) directly instead of `npm run dev`.
- **SQLite Prebuild Mirror Fallback**: Added retries and `npmmirror` fallback to `scripts/sqlite-abi.mjs` to avoid `ECONNRESET` on restricted networks.

## [v0.1.0-beta.1] - 2027-01-01 (Initial Early Access Release)

### Added & Refactored
- **Kairoden Markets Rebrand & Clean History**: Unified branding (including newly generated PNG/ICO/ICNS icons and end-to-end naming) under the Patisight / Kairoden AI suite with a fresh, scrubbed Git history containing zero personal data or snapshots.
- **Strict Software vs. User Data Separation (`KAIRODEN_MARKETS_HOME`)**: Implemented `env → data-location.json pointer → OS-standard user dir` resolution using `kairoden-markets.db`, giving every user a clean isolated environment.
- **Zero-Server Channel-Safe Update Detection**: Added `src/server/updater.ts`, `scripts/updater.mjs`, and in-app About panel controls supporting Stable/Beta channel isolation, plan verification, and `git ls-remote --tags` fallback.
- **License & Provider Hygiene (`MITNC-1.0`)**: Adopted `MIT + NO CLAUDE License (MITNC-1.0)` and standardized on universal OpenAI-compatible gateways (OpenCode Go, OpenAI, DeepSeek, Ollama, vLLM, etc.).
- **Synthetic Test Fixtures & CI Hygiene Gate**: Replaced all personal seed dependencies and stock references in tests with synthetic temp-directory fixtures, added `scripts/hygiene-check.mjs`, and configured cross-platform GitHub Actions verification.
- **Clean Blank Brain Template**: Rewrote `resources/brain_template/` as a generic blank template and recomputed `root-manifest.json` SHA-256 hashes.
