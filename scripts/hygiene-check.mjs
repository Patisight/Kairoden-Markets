#!/usr/bin/env node
/**
 * Repository hygiene & privacy scanner (runs locally and in CI).
 * Fails with exit code 1 if any forbidden data file, secret, personal identifier,
 * or legacy brand string is tracked in Git.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const FORBIDDEN_PATH_RE = [
  /\.db(-wal|-shm)?$/i,
  /\.enc$/i,
  /secret\.key$/i,
  /session-token\.json$/i,
  /data-location\.json$/i,
  /^resources\/seed\//i,
  /^\.local-data\//i,
  /\.zip$/i,
  /\.exe$/i,
  /\.dmg$/i,
  /\.tsbuildinfo$/i,
  /(^|\/)\.env($|\.(?!example$))/i,
  /^测试反馈报告\//,
  /MIGRATION_2026-/i
]

const TEXT_EXT_RE = /\.(ts|tsx|js|mjs|cjs|vue|json|yml|yaml|md|html|css|sh|bat|ps1|txt)$/i
const SKIP_CONTENT_FILES = new Set(['package-lock.json', 'LICENSE', 'scripts/hygiene-check.mjs'])
const FORBIDDEN_CONTENT = [
  { label: 'Windows personal username path', re: /C:\\Users\\16438/i },
  { label: 'Personal handle/email', re: /\bJayden\b|1643816608@qq\.com/i },
  { label: 'Live OpenAI-style secret key', re: /\bsk-[A-Za-z0-9_-]{24,}\b/ },
  { label: 'Legacy brand name (ZH)', re: /星海|星脑|星辰大海/ },
  { label: 'Legacy brand name (EN)', re: /StarMind|starmind|STMIND|STAR_MIND|star-agent|legacy_qt/ },
  { label: 'Built-in excluded API endpoint/header', re: /api\.anthropic\.com|anthropic-version|streamAnthropic/i },
  { label: 'Personal stock/history leakage', re: /瑞芯微|中航光电|抚顺特钢|华泰证券|韦尔股份|双环传动|钢研高纳|法拉电子|天齐锂业|20万本金|user_id=2|account_id=1|科研大脑/ }
]

const trackedRaw = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
const tracked = trackedRaw.split('\0').filter(Boolean)

const errors = []
for (const rel of tracked) {
  for (const re of FORBIDDEN_PATH_RE) {
    if (re.test(rel)) errors.push(`FORBIDDEN PATH: ${rel} (matched ${re})`)
  }
  if (!TEXT_EXT_RE.test(rel) || SKIP_CONTENT_FILES.has(rel)) continue
  const full = path.join(ROOT, rel)
  if (!fs.existsSync(full)) continue
  const text = fs.readFileSync(full, 'utf8')
  for (const rule of FORBIDDEN_CONTENT) {
    if (rule.re.test(text)) errors.push(`FORBIDDEN CONTENT [${rule.label}]: ${rel}`)
  }
}

// Bilingual parity check for root Markdown docs (keep ZH and EN separated & paired)
const rootDocs = tracked.filter((rel) => /^[^/]+\.md$/i.test(rel) && !/\.en\.md$/i.test(rel))
for (const doc of rootDocs) {
  const enDoc = doc.replace(/\.md$/i, '.en.md')
  if (!tracked.includes(enDoc)) {
    errors.push(`MISSING BILINGUAL DOC: ${doc} requires ${enDoc}`)
  }
}

// i18n dictionary key parity check (zh-CN.ts vs en-US.ts)
const zhPath = path.join(ROOT, 'src/renderer/src/i18n/zh-CN.ts')
const enPath = path.join(ROOT, 'src/renderer/src/i18n/en-US.ts')
if (fs.existsSync(zhPath) && fs.existsSync(enPath)) {
  const extractKeys = (src) => new Set([...src.matchAll(/^\s*'([^']+)'\s*:/gm)].map((m) => m[1]))
  const zhKeys = extractKeys(fs.readFileSync(zhPath, 'utf8'))
  const enKeys = extractKeys(fs.readFileSync(enPath, 'utf8'))
  for (const k of zhKeys) {
    if (!enKeys.has(k)) errors.push(`MISSING EN I18N KEY: ${k}`)
  }
  for (const k of enKeys) {
    if (!zhKeys.has(k)) errors.push(`MISSING ZH I18N KEY: ${k}`)
  }
}

if (errors.length) {
  console.error('Hygiene check FAILED:')
  for (const e of errors) console.error('  -', e)
  process.exit(1)
}
console.log(`Hygiene OK: ${tracked.length} tracked files checked, 0 violations.`)
