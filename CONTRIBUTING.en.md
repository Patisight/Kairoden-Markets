# Contributing Guide

[简体中文](CONTRIBUTING.md) | **English**

Contributions to **Kairoden Markets** are welcome!

## Design Principles

1. **Zero Personal Data or Secrets**: Always run `npm run hygiene` before committing. Never commit `*.db*`, `*.enc`, `*.zip`, `secret.key`, `resources/seed/`, QA reports, or hardcoded machine paths.
2. **Software vs. Data Separation**: Store all runtime state under `ctx.paths.dataRoot` (controlled by `KAIRODEN_MARKETS_HOME`), never inside the Git repository.
3. **Incremental Schema Compatibility**: Evolve SQLite schemas idempotently (`CREATE TABLE IF NOT EXISTS` / `addColumnIfMissing`) in `src/server/db.ts` without breaking existing user ledgers.
4. **Paper-Trading Safety Boundary**: Real accounts remain strictly read-only records; automated trading is limited to simulated accounts.

## Versioning

Follow SemVer with prerelease tags (`-alpha.N`, `-beta.N`, `-rc.N`) kept in sync across `package.json`, `ISSUES_AND_VERSIONS.json`, `CHANGELOG.md`, and `CHANGELOG.en.md`.

## Local Checks

```bash
npm run hygiene
npm run typecheck
npm test
npm run build
```

## License

All contributions are licensed under **MIT + NO CLAUDE License (MITNC-1.0)** (`LicenseRef-MITNC-1.0`). Please keep bilingual docs in sync when updating user-facing behavior.
