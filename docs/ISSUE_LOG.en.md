# Kairoden Markets · Issue & Version Log

[简体中文](ISSUE_LOG.md) | **English**

> Structured version and issue statistics live in [ISSUES_AND_VERSIONS.json](../ISSUES_AND_VERSIONS.json). Release notes live in [RELEASE_NOTES.en.md](../RELEASE_NOTES.en.md).

| ID | Version | Severity | Topic | Status / Notes |
|---|---|---|---|---|
| KM-01 | `v0.1.0-beta.1` | High | Clean open-source repo & scrubbed history | **Resolved**: Created standalone `Kairoden-Markets` repo with zero personal DBs, archives, or test reports |
| KM-02 | `v0.1.0-beta.1` | High | Templates, docs, icons & tests sanitized | **Resolved**: Generated brand icons (PNG/ICO/ICNS), blank Brain template, and synthetic temp-dir fixtures |
| KM-03 | `v0.1.0-beta.1` | High | Software vs. personal data separation | **Resolved**: Implemented `KAIRODEN_MARKETS_HOME` → `data-location.json` pointer → OS standard user dir using `kairoden-markets.db` |
| KM-04 | `v0.1.0-beta.1` | High | MITNC-1.0 licensing & protocol compliance | **Resolved**: Adopted `MITNC-1.0` and standardized on OpenAI-compatible gateways |
| KM-05 | `v0.1.0-beta.1` | Medium | Zero-server channel-safe remote updates | **Resolved**: Added `src/server/updater.ts`, `scripts/updater.mjs`, and About panel controls (Stable / Beta) |
| KM-06 | `v0.1.0-beta.1` | Medium | CI gates & bilingual root docs | **Resolved**: Added bilingual README/CHANGELOG/CONTRIBUTING, hygiene scanner, and GitHub Actions |
| KM-07 | `v0.1.0-beta.1` | High | End-to-end brand unification | **Resolved**: Removed legacy names, env vars, headers, and test references across repo |
| KM-08 | `v0.1.0-beta.2` | Critical | Unanchored `.gitignore` hid 6 Brain Vue components | **Resolved**: Anchored root-only ignores (`/brain/`, etc.) and committed all 6 components |
| KM-09 | `v0.1.0-beta.2` | High | Missing Electron runtime on fresh clones | **Resolved**: Added `scripts/ensure-electron.mjs` with `npmmirror` fallback; `start.bat`/`.sh` launch native desktop |
| KM-10 | `v0.1.0-beta.2` | High | `better-sqlite3` prebuild download resets | **Resolved**: Added retries and `npmmirror` fallback to `scripts/sqlite-abi.mjs` |
| KM-11 | `v0.1.0-beta.2` | High | Automated Windows Release & in-app upgrade | **Resolved**: Tag CI publishes `.exe` + `SHA256SUMS.txt`; desktop About view downloads, verifies SHA-256, and upgrades silently |
| KM-12 | `v0.1.0-beta.2` | Medium | Pure Web mode & auto-rebuild on update | **Resolved**: Added `npm run web`, `start-web.bat`/`.sh`, and `update.bat`/`.sh` rebuild step |
| KM-13 | `v0.1.0-beta.3` | High | Separated zh-CN / en-US UI & brand switcher | **Resolved**: Added `src/renderer/src/i18n/zh-CN.ts` (`泊见投研`) and `en-US.ts` (`Kairoden Markets`), synced with Electron menu & tray |
| KM-14 | `v0.1.0-beta.3` | High | Sidebar clipping, topbar crowding & K emblem | **Resolved**: Upgraded `KairodenLogo.vue`, widened sidebar (`218px`) and topbar (`48px`), added responsive breakpoints & slow-boot hint |
| KM-15 | `v0.1.0-beta.3` | Medium | Bilingual doc separation & parity gate | **Resolved**: Split `COMPATIBILITY.md`/`.en.md` and `RELEASE_NOTES.md`/`.en.md`, added `ISSUE_LOG.en.md`, enforced parity in `hygiene-check` & tests |
| KM-16 | `v0.1.0` | High | Desktop cold-boot dark screen, unrecovered crashes & slow full index | **Resolved**: Added instant splash window, inline preboot splash, `desktop.log`, retry/error UI for `did-fail-load`/`NetworkService`/renderer crashes, GPU auto-fallback, and `BrainService.reindexIncremental()` |
| KM-17 | `v0.1.0` | Medium | Narrow deep-report reader & missing inline TOC | **Resolved**: Added `ReportToc.vue`, widened `ResearchView.vue` and `DeepReportModal.vue` responsive layouts with docked/collapsible TOC |
| KM-18 | `v0.1.0` | High | Missed summaries, hidden entries, messy paths & inflated quality scores | **Resolved**: Added `journalPolicy.ts`, annual/quarterly scheduling, deterministic fact packs, strict 7-pillar quality audits, real `quality_score`, path canonicalization, `upsert_diary_section`, `/api/diary/tree` fix & coverage banner |
| KM-19 | `v0.1.0` | High | Auto-launch lacked verification, `--autostart` silent boot & self-repair | **Resolved**: Explicitly binds `process.execPath` + `--autostart` on Windows, cleans stale arg-less entries, self-repairs on launch, adds `getAutoLaunchStatus` / `setStartMinimized` & live Settings status badges |
| KM-20 | Planned | Low | Deep sub-view English copy, code signing & macOS `.dmg` | **Backlog**: Unsigned installer for now; macOS users can run Web mode |
