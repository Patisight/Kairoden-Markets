# Kairoden Markets v0.1.0 (Stable Release)

[简体中文](RELEASE_NOTES.md) | **English**

> **First Stable Release**: Builds on `v0.1.0-beta.3` with **OS-synced login auto-launch & silent tray boot**, **desktop black-screen root-cause fixes & fast incremental boot**, **wide deep-report reader with TOC navigation**, and **full weekly/monthly/quarterly/annual summary scheduling with strict deliverable quality gates**.

## Release Assets
- **`Kairoden-Markets-Setup-0.1.0.exe`** — Official Windows x64 installer (unsigned; verify via `SHA256SUMS.txt` if SmartScreen prompts).
- **`kairoden-markets-v0.1.0.zip`** — Clean source archive for Web mode or source desktop runs.
- **`SHA256SUMS.txt`** — SHA-256 checksums for the installer and source archive.

## What's Changed Since `v0.1.0-beta.3`
- **OS-Synced Auto-Launch & Silent Tray Boot (`KM-19`)**:
  - Registers `process.execPath` with `--autostart` on Windows, removes stale arg-less entries, and self-repairs the registration on launch;
  - Skips splash and main window popup when launched via `--autostart` / `--hidden` or *Start minimized to tray*, running quietly in the system tray;
  - Adds live OS registration status badges (`Registered` / `Not registered` / `Needs sync` / `Skipped in dev` / `Desktop only`), real sync error toasts, and immediate `boot-prefs.json` updates in Settings.
- **Full Periodic Summary Engine & Deliverable Quality Gate (`KM-18`)**:
  - Added `src/server/journalPolicy.ts` covering **annual / quarterly / monthly / weekly** scheduling and catch-up (`annual > quarterly > monthly > weekly`);
  - Injects a deterministic SQLite & K-line fact pack (returns, cash, drawdown, trades, prediction resolution, reflection backlog, missing/duplicate diary dates, and dual benchmark reconciliation) before summary generation;
  - Replaces inflated `quality_score` scoring with strict path, length, 7-pillar, quantitative grounding, and no-duplicate-H2 verification (rejects and retries weak outputs);
  - Canonicalizes `journal/` paths in `memory_write` / `memory_append` and adds `upsert_diary_section` for in-place H2 updates;
  - Fixes `/api/diary/tree` hiding weekly/monthly/annual entries, surfaces `journal/retrospectives/`, and adds period kind filters plus a missing-period audit banner in DiaryView.
- **Desktop Black-Screen Fix & Fast Incremental Boot (`KM-16`)**:
  - Added an instant branded splash window, inline `index.html` preboot splash, and rotating `%APPDATA%\KairodenMarkets\logs\desktop.log`;
  - Added automatic retries and fallback error UI for `did-fail-load`, load watchdog timeouts, `render-process-gone`, and `NetworkService` crashes, plus automatic software-rendering fallback after GPU crashes;
  - Added `BrainService.reindexIncremental()` to skip unchanged Markdown files on startup.
- **Wide Deep-Report Reader & Table of Contents (`KM-17`)**:
  - Added `ReportToc.vue` (`h1–h3` scroll-spy & jump), widened `ResearchView.vue` responsive reading layout (docked rail / collapsible inline TOC), and widened `DeepReportModal.vue`.

## Upgrade Notes
- App binaries and personal data (`%APPDATA%\KairodenMarkets\`) remain strictly isolated; upgrading from `v0.1.0-beta.x` preserves all existing databases, Brain notes, and local keys.
- In-app update checks on the **Stable** channel will pick up `v0.1.0`.
