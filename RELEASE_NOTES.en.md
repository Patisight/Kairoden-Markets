# Kairoden Markets v0.1.0-beta.3 (Early Access)

[简体中文](RELEASE_NOTES.md) | **English**

> **Early Access / Pre-release**: Delivers **anti-crowding UI layout polish**, **upgraded classic K emblem**, **cleanly separated built-in Chinese/English UI switching** (`泊见投研` in Chinese / `Kairoden Markets` in English), and **automated bilingual parity checks** in CI.

## Release Assets
- **`Kairoden-Markets-Setup-0.1.0-beta.3.exe`** — Official Windows x64 installer (unsigned; verify via `SHA256SUMS.txt` if SmartScreen prompts).
- **`kairoden-markets-v0.1.0-beta.3.zip`** — Clean source archive for Web mode or source desktop runs.
- **`SHA256SUMS.txt`** — SHA-256 checksums for the installer and source archive.

## What's Changed Since `v0.1.0-beta.2`
- **Separated Built-In Bilingual UI (`KM-13`)**:
  - Added dedicated `src/renderer/src/i18n/zh-CN.ts` (`泊见投研` / `泊见科技`) and `src/renderer/src/i18n/en-US.ts` (`Kairoden Markets` / `Patisight`) dictionaries with zero hardcoded mixed branding.
  - Added instant language switching on the Sign-In screen, Sidebar footer, and *Settings → Appearance & Language*, syncing Electron native menu, tray tooltip/menu, document title, and `<html lang>`.
  - Personal diaries, research reports, chat logs, and ticker names stay untouched.
- **Classic K Emblem & Anti-Crowding Layout (`KM-14`)**:
  - Upgraded `KairodenLogo.vue` to match the solid obsidian-and-gold K + trendline emblem from `build/icon.png` with an icon-first visual hierarchy.
  - Fixed sidebar brand text wrapping/clipping (`--sidebar-w: 218px`, `--topbar-h: 48px`, matching Windows `titleBarOverlay.height`, single-line brand display).
  - Decluttered the topbar and Cockpit header with responsive breakpoints so pills never collide with Windows window controls at `1180px`–`1440px`.
  - Added a slow-boot hint (after 4s) and Electron `show` fallback timer (4.5s) with `#0c0f14` background so initial Brain indexing never looks like a frozen black screen.
- **Separated Bilingual Root Docs & Parity Gate (`KM-15`)**:
  - Split `COMPATIBILITY.md` / `COMPATIBILITY.en.md` and `RELEASE_NOTES.md` / `RELEASE_NOTES.en.md` cleanly.
  - Enforced root bilingual Markdown pairing and `i18n` key parity in `scripts/hygiene-check.mjs` and automated tests.
