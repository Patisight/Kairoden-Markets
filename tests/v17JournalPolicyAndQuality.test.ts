import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../src/server/db'
import { BrainService } from '../src/server/brain'
import {
  auditSummaryArtifact,
  buildPeriodFactPack,
  canonicalizeJournalPath,
  detectDuplicateJournalHeaders,
  findMissingPeriods,
  parseJournalEntry,
  upsertDiarySection
} from '../src/server/journalPolicy'
import { RhythmService } from '../src/server/rhythm'

const tempDirs: string[] = []

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-journal-policy-'))
  tempDirs.push(dir)
  const store = openStore(path.join(dir, 'test.db'))
  const brain = new BrainService(store, {
    vaultPath: path.join(dir, 'vault'),
    backupsDir: path.join(dir, 'backups'),
    templateDir: path.join(dir, 'template')
  })
  fs.mkdirSync(path.join(dir, 'vault'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'template'), { recursive: true })
  store.db
    .prepare("INSERT INTO users (username, display_name, password_hash, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run('u1', 'Tester', 'hash', 'admin', 'active', '2026-07-01T00:00:00+08:00')
  const userId = 1
  store.db
    .prepare(
      "INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, created_at, updated_at) VALUES (?, ?, 'simulated', 200000, 113413.2, '2026-07-28T00:00:00+08:00', '2026-12-31T15:00:00+08:00')"
    )
    .run(userId, 'AI模拟账户')
  store.db
    .prepare(
      "INSERT INTO heartbeat_state (user_id, enabled, last_phase_dates, interval_min, daily_limit, max_steps) VALUES (?, 1, '{}', 30, 24, 24)"
    )
    .run(userId)
  brain.init()
  return { dir, store, brain, userId }
}

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!
    try {
      fs.rmSync(d, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

describe('journalPolicy', () => {
  it('parses daily, weekly, monthly, quarterly, annual, retrospective, and heartbeat paths accurately', () => {
    expect(parseJournalEntry('journal/diary/2026/2026-年度总结.md')).toMatchObject({
      kind: 'annual',
      year: '2026',
      periodKey: '2026',
      nonCanonical: false
    })
    expect(parseJournalEntry('journal/diary/2026/2026-Q4-季度总结.md')).toMatchObject({
      kind: 'quarterly',
      year: '2026',
      month: '12',
      quarter: 'Q4',
      periodKey: '2026-Q4',
      nonCanonical: false
    })
    expect(parseJournalEntry('journal/diary/2026/12/2026-12-月度反思.md')).toMatchObject({
      kind: 'monthly',
      year: '2026',
      month: '12',
      periodKey: '2026-12',
      nonCanonical: false
    })
    expect(parseJournalEntry('journal/diary/2026/12/2026-W52.md')).toMatchObject({
      kind: 'weekly',
      year: '2026',
      month: '12',
      periodKey: '2026-W52',
      nonCanonical: false
    })
    expect(parseJournalEntry('journal/diary/2026/2026-12-31.md')).toMatchObject({
      kind: 'daily',
      year: '2026',
      month: '12',
      periodKey: '2026-12-31',
      nonCanonical: true
    })
    expect(parseJournalEntry('journal/heartbeat/2026-12-30-pre-market.md')).toMatchObject({
      kind: 'heartbeat',
      year: '2026',
      month: '12',
      heartbeat: true,
      nonCanonical: true
    })
    expect(parseJournalEntry('journal/retrospectives/2026-12-27-2357-W52 复盘.md')).toMatchObject({
      kind: 'retrospective',
      year: '2026',
      month: '12'
    })
  })

  it('canonicalizes misplaced diary and heartbeat paths while keeping user isolation intact', () => {
    expect(canonicalizeJournalPath('journal/diary/2026/2026-12-31.md')).toMatchObject({
      path: 'journal/diary/2026/12/2026-12-31.md',
      changed: true
    })
    expect(canonicalizeJournalPath('journal/heartbeat/2026-12-30-pre-market.md')).toMatchObject({
      path: 'journal/heartbeat/2026/12/2026-12-30.md',
      changed: true
    })
    expect(canonicalizeJournalPath('journal/diary/users/2/2026/2026-12-31.md')).toMatchObject({
      path: 'journal/diary/users/2/2026/12/2026-12-31.md',
      changed: true
    })
    expect(canonicalizeJournalPath('journal/diary/2026/12/2026-12-月度反思.md')).toMatchObject({
      path: 'journal/diary/2026/12/2026-12-月度反思.md',
      changed: false
    })
    expect(canonicalizeJournalPath('journal/archive/legacy-2026-12-31.md').changed).toBe(false)
  })

  it('detects duplicate H2 prefixes and replaces sections in place via upsertDiarySection', () => {
    const dupMd = `# 2026-12-31\n\n## 一、盘前事实\nA\n\n## 二、持仓\nB\n\n## 一、收盘事实\nC\n`
    expect(detectDuplicateJournalHeaders(dupMd)).toEqual(['一、收盘事实'])

    const clean = `# 2026-12-31\n\n## 一、盘前\nold\n\n## 三、交易\nkeep\n`
    const replaced = upsertDiarySection(clean, '一、盘前', 'new content')
    expect(replaced.action).toBe('replaced')
    expect(replaced.content).toContain('new content')
    expect(replaced.content).not.toContain('old')
    expect(detectDuplicateJournalHeaders(replaced.content)).toEqual([])

    const inserted = upsertDiarySection(replaced.content, '二、收盘与持仓', 'mid section')
    expect(inserted.action).toBe('inserted')
    expect(inserted.content.indexOf('## 二、收盘与持仓')).toBeLessThan(inserted.content.indexOf('## 三、交易'))
  })

  it('enforces strict quality gate in auditSummaryArtifact', () => {
    const stub = '# 2026-12 月度反思\n\n## 一、硬事实\n本月涨了 1.7%。\n'
    const bad = auditSummaryArtifact({
      kind: 'monthly',
      content: stub,
      path: 'journal/diary/2026/2026-12-月度反思.md'
    })
    expect(bad.ok).toBe(false)
    expect(bad.score).toBeLessThan(50)
    expect(bad.missingSections.length).toBeGreaterThanOrEqual(4)
    expect(bad.issues.some((x) => x.includes('规范路径'))).toBe(true)

    const filler = '本段核对系统净值、收益率、现金占比与回撤数据，记录仓位 55.6%、收益 +1.70%、超额 +3.10pct、交易 0 笔、现金 113413 元。'.repeat(90)
    const deep = [
      '# 2026-12 月度反思',
      '## 一、硬事实与净值概览\n' + filler,
      '## 二、归因与回撤分析\n交易 0 笔，回撤 -2.89%，持仓 5 只，收益 +1.70%。',
      '## 三、基准与口径交叉校验\n系统快照基准与 sh000300 沪深300自算并列对账：-1.40% vs -3.12%，差 1.72pct。',
      '## 四、红队反方质询与辩题\n辩题1：零交易是纪律还是惰性？',
      '## 五、缺口清单与未核实项\n12/01、12/02 净值快照缺失；92 条预判未核销。',
      '## 六、2027-01 改进假设与行动路线\n假设1：核销率提升至 ≥45%。',
      '## 七、一句话\n不犯错能守本金，样本量仍需扩大。'
    ].join('\n\n')
    const good = auditSummaryArtifact({
      kind: 'monthly',
      content: deep,
      path: 'journal/diary/2026/12/2026-12-月度反思.md'
    })
    expect(good.ok).toBe(true)
    expect(good.score).toBe(100)
    expect(good.missingSections).toEqual([])
  })

  it('builds deterministic period fact packs with dual benchmark delta and missing/duplicate diary detection', () => {
    const { store, brain, userId } = makeEnv()
    try {
      store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, benchmark_close, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(1, userId, '2026-11-30', 200000, 110000, 90000, 0, 0, 0, 0, 0, 2, 4100, '2026-11-30T15:00:00+08:00')
      store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, benchmark_close, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(1, userId, '2026-12-31', 203400, 113400, 90000, 1000, 0.5, 3400, 1.7, -2.5, 2, null, '2026-12-31T15:00:00+08:00')
      store.db
        .prepare('INSERT INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('sh000300', 'day', Date.parse('2026-11-30T00:00:00+08:00'), 4100, 4120, 4090, 4100, 1, 1)
      store.db
        .prepare('INSERT INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('sh000300', 'day', Date.parse('2026-12-31T00:00:00+08:00'), 3980, 4000, 3960, 3977, 1, 1)

      brain.write('journal/diary/2026/12/2026-12-28.md', '---\ntype: diary\nupdated: 2026-12-28\n---\nA', userId, { checkDuplicate: false })
      brain.write('journal/diary/2026/2026-12-28.md', '---\ntype: diary\nupdated: 2026-12-28\n---\nB', userId, { checkDuplicate: false })

      const pack = buildPeriodFactPack(store, userId, {
        kind: 'monthly',
        periodKey: '2026-12',
        startDate: '2026-12-01',
        endDate: '2026-12-31'
      })
      expect(pack.account?.periodReturnPct).toBe(1.7)
      expect(pack.account?.nullBenchmarkSnapshotDays).toBe(1)
      expect(pack.benchmark.selfCalcReturnPct).toBe(-3)
      expect(pack.benchmark.warning).toContain('NULL')
      expect(pack.diaryCoverage.duplicateDates).toHaveLength(1)
      expect(pack.diaryCoverage.duplicateDates[0].date).toBe('2026-12-28')

      const cov = findMissingPeriods(store, userId, new Date('2027-01-01T21:00:00+08:00'))
      expect(cov.missingSummaries.some((m) => m.kind === 'annual' && m.periodKey === '2026')).toBe(true)
      expect(cov.missingSummaries.some((m) => m.kind === 'quarterly' && m.periodKey === '2026-Q4')).toBe(true)
      expect(cov.missingSummaries.some((m) => m.kind === 'monthly' && m.periodKey === '2026-12')).toBe(true)
      expect(cov.missingSummaries.some((m) => m.kind === 'monthly' && m.periodKey === '2026-11')).toBe(true)
      expect(cov.duplicateDates).toHaveLength(1)
      expect(cov.nonCanonicalCount).toBe(1)
    } finally {
      store.close()
    }
  })

  it('prioritizes annual > quarterly > monthly > weekly in RhythmService.resolveDueSummary', () => {
    const { store, brain, userId } = makeEnv()
    try {
      store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, benchmark_close, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(1, userId, '2026-12-25', 201018.2, 113413.2, 87605, 0, 0, 1018.2, 0.51, -8.79, 5, 3960, '2026-12-25T15:00:00+08:00')
      store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, benchmark_close, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(1, userId, '2026-12-31', 203894.2, 113413.2, 90481, 0, 0, 3894.2, 1.95, -8.79, 5, 3985.8, '2026-12-31T15:00:00+08:00')
      const rhythm = new RhythmService({
        store,
        brain,
        agent: {} as never,
        providers: {} as never,
        market: {} as never,
        trading: {} as never
      })
      const jan1 = new Date('2027-01-01T12:00:00+08:00')
      expect(rhythm.resolveDueSummary(userId, jan1)?.kind).toBe('annual')

      // Once annual artifact exists, quarterly Q4 comes next
      brain.write('journal/diary/2026/2026-年度总结.md', '---\ntype: annual\nupdated: 2027-01-01\n---\n# 2026 年度总结', userId, { checkDuplicate: false })
      expect(rhythm.resolveDueSummary(userId, jan1)?.kind).toBe('quarterly')

      // Once Q4 exists, monthly 2026-12 comes next
      brain.write('journal/diary/2026/2026-Q4-季度总结.md', '---\ntype: quarterly\nupdated: 2027-01-01\n---\n# 2026-Q4', userId, { checkDuplicate: false })
      expect(rhythm.resolveDueSummary(userId, jan1)?.kind).toBe('monthly')

      // Once 2026-12 exists, previous week 2026-W52 comes next
      brain.write('journal/diary/2026/12/2026-12-月度反思.md', '---\ntype: monthly\nupdated: 2027-01-01\n---\n# 2026-12', userId, { checkDuplicate: false })
      expect(rhythm.resolveDueSummary(userId, jan1)).toMatchObject({ kind: 'weekly', periodKey: '2026-W52' })
    } finally {
      store.close()
    }
  })
})
