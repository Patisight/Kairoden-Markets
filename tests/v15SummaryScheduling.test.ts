import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrainService } from '../src/server/brain'
import { Store } from '../src/server/db'
import { HeartbeatService } from '../src/server/heartbeat'
import { isoWeekOf, previousIsoWeekOf, previousMonthOf, RhythmService } from '../src/server/rhythm'
import type { AgentService } from '../src/server/agent'
import type { MarketService } from '../src/server/market'
import type { ProviderService } from '../src/server/providers'
import type { TradingService } from '../src/server/trading'

const tempDirs: string[] = []

function bjDate(isoBj: string): Date {
  return new Date(`${isoBj}+08:00`)
}

function makeEnv(opts: { writeArtifactOnRun?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairoden-v15-'))
  tempDirs.push(dir)
  const store = new Store(path.join(dir, 'test.db'))
  const brain = new BrainService(store, {
    vaultPath: path.join(dir, 'brain'),
    backupsDir: path.join(dir, 'backups'),
    templateDir: path.join(dir, 'tpl')
  })
  brain.init()
  const now = new Date().toISOString()
  store.db
    .prepare(
      "INSERT INTO users (username, password_hash, role, status, display_name, created_at) VALUES ('tester', 'hash', 'admin', 'active', 'Tester', ?)"
    )
    .run(now)
  const userId = 1
  const accId = Number(
    store.db
      .prepare(
        "INSERT INTO accounts (user_id, name, type, initial_capital, status, created_at, updated_at) VALUES (?, 'Sim', 'simulated', 200000, 'active', ?, ?)"
      )
      .run(userId, now, now).lastInsertRowid
  )
  store.db
    .prepare(
      "INSERT INTO heartbeat_state (user_id, enabled, interval_min, quiet_start, quiet_end, daily_limit, max_steps, last_phase_dates) VALUES (?, 1, 30, '23:00', '07:30', 24, 24, '{}')"
    )
    .run(userId)

  const seenPrompts: string[] = []
  const fakeAgent = {
    market: {} as MarketService,
    trading: {
      accounts: () => [],
      snapshotAll: vi.fn().mockResolvedValue(undefined)
    } as unknown as TradingService,
    performance: {} as any,
    cognitive: undefined,
    evolution: undefined,
    agenda: undefined,
    createSession: vi.fn((_uid: number, title: string) => {
      const id = `sess-${Math.random().toString(36).slice(2, 10)}`
      store.db
        .prepare("INSERT INTO agent_sessions (id, user_id, title, mode, status, created_at, updated_at) VALUES (?, ?, ?, 'heartbeat', 'active', ?, ?)")
        .run(id, userId, title, now, now)
      return { id, title }
    }),
    run: vi.fn(async (args: { input: string }) => {
      seenPrompts.push(args.input)
      if (opts.writeArtifactOnRun !== false) {
        const m = args.input.match(/`(journal\/diary\/[^`]+\.md)`/)
        if (m) {
          const pad = '核对系统净值、收益 +1.70%、基准 -3.12%、超额 +4.82pct、现金 55.6%、回撤 -2.89%、交易 0 笔、预判 125 条。'.repeat(110)
          const body = [
            '---',
            'type: summary',
            'title: Auto Summary',
            '---',
            '',
            '# Auto Summary',
            '## 一、硬事实与净值概览',
            pad,
            '## 二、归因与回撤分析',
            '本月收益 +1.70%，最大回撤 -2.89%，交易 0 笔，现金 113413 元。',
            '## 三、基准与口径交叉校验',
            '系统快照基准与 sh000300 沪深300 K线自算并列对账，核对差异。',
            '## 四、红队反方质询与辩题',
            '辩题：零交易是纪律还是惰性？',
            '## 五、缺口清单与未核实项',
            '诚实披露缺失快照与未核销预判。',
            '## 六、下期改进假设与行动路线',
            '可验证假设：下月核销率提升至 ≥45%。',
            '## 七、一句话',
            '数据可核、结构完整、不自欺。'
          ].join('\n\n')
          brain.write(m[1], body, userId, {
            mode: 'replace',
            checkDuplicate: false
          })
          return { text: 'summary saved', status: 'done', toolCount: 3, artifacts: [m[1]] }
        }
      }
      return { text: 'finished without writing file', status: 'done', toolCount: 3, artifacts: [] }
    }),
    stop: vi.fn(() => true)
  } as unknown as AgentService

  const fakeProviders = {
    get: () => ({ id: 'p1', name: 'Mock', apiKey: 'k', baseUrl: 'https://example.com/v1', model: 'mock', enabled: true })
  } as unknown as ProviderService

  const fakeTrading = {
    accounts: () => [],
    snapshotAll: vi.fn().mockResolvedValue(undefined)
  } as unknown as TradingService

  const makeHeartbeat = () =>
    new HeartbeatService({
      store,
      agent: fakeAgent,
      brain,
      providers: fakeProviders,
      market: {} as MarketService,
      trading: fakeTrading
    })

  return { dir, store, brain, userId, accId, fakeAgent, seenPrompts, makeHeartbeat }
}

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!
    try {
      fs.rmSync(d, { recursive: true, force: true })
    } catch {
      /* ignore Windows cleanup race */
    }
  }
})

describe('weekly & monthly summary scheduling and catch-up', () => {
  it('computes ISO week and previous month boundaries cleanly across year rollover', () => {
    expect(isoWeekOf('2026-12-31')).toEqual({ isoWeek: '2026-W53', startDate: '2026-12-28', endDate: '2027-01-03' })
    expect(isoWeekOf('2027-01-02')).toEqual({ isoWeek: '2026-W53', startDate: '2026-12-28', endDate: '2027-01-03' })
    expect(isoWeekOf('2027-01-04')).toEqual({ isoWeek: '2027-W01', startDate: '2027-01-04', endDate: '2027-01-10' })
    expect(previousIsoWeekOf(bjDate('2027-01-02T10:00:00'))).toEqual({
      isoWeek: '2026-W52',
      startDate: '2026-12-21',
      endDate: '2026-12-27'
    })
    expect(previousMonthOf(bjDate('2027-01-01T09:00:00'))).toEqual({
      month: '2026-12',
      startDate: '2026-12-01',
      endDate: '2026-12-31'
    })
    expect(previousMonthOf(bjDate('2027-02-01T09:00:00'))).toEqual({
      month: '2027-01',
      startDate: '2027-01-01',
      endDate: '2027-01-31'
    })
    expect(previousMonthOf(bjDate('2027-03-01T09:00:00'))).toEqual({
      month: '2027-02',
      startDate: '2027-02-01',
      endDate: '2027-02-28'
    })
  })

  it('does not trigger bogus historical summaries on a brand-new empty install', () => {
    const env = makeEnv()
    try {
      const hb = env.makeHeartbeat()
      expect(hb.rhythm.resolveDueSummary(env.userId, bjDate('2027-02-01T09:00:00'))).toBeNull()
      // Weekend 10:30 still triggers normal current-week summary
      const normal = hb.rhythm.resolveDueSummary(env.userId, bjDate('2027-02-06T10:30:00'))
      expect(normal?.kind).toBe('weekly')
      expect(normal?.catchUp).toBe(false)
      expect(normal?.periodKey).toBe('2027-W05')
    } finally {
      env.store.close()
    }
  })

  it('auto-heals existing manual backfill artifacts without duplicating runs', () => {
    const env = makeEnv()
    try {
      env.brain.write('journal/diary/2026/12/2026-12-月度反思.md', '---\ntype: monthly\n---\nmanual', env.userId, {
        mode: 'create',
        checkDuplicate: false
      })
      env.brain.write('journal/diary/2026/12/2026-W52.md', '---\ntype: diary\n---\nmanual', env.userId, {
        mode: 'create',
        checkDuplicate: false
      })
      const hb = env.makeHeartbeat()
      expect(hb.rhythm.resolveDueSummary(env.userId, bjDate('2027-01-01T15:00:00'))).toBeNull()
      const dates = JSON.parse(
        (env.store.db.prepare('SELECT last_phase_dates FROM heartbeat_state WHERE user_id = ?').get(env.userId) as { last_phase_dates: string })
          .last_phase_dates
      )
      expect(dates.monthly_summary).toBe('2026-12')
      expect(dates.weekly_summary).toBe('2026-W52')
    } finally {
      env.store.close()
    }
  })

  it('catches up missed monthly summary past a far-future next_wake_at and survives restart idempotently', async () => {
    const env = makeEnv({ writeArtifactOnRun: true })
    try {
      env.store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at) VALUES (?, ?, ?, 200000, 100000, 100000, 0, 0, 0, 0, 0, 1, ?)'
        )
        .run(env.accId, env.userId, '2027-01-31', '2027-01-31T15:00:00+08:00')
      env.store.db
        .prepare("UPDATE heartbeat_state SET next_wake_at = ?, last_phase_dates = ? WHERE user_id = ?")
        .run(
          '2027-02-07T02:00:00.000Z',
          JSON.stringify({ weekly_summary: '2027-W04' }),
          env.userId
        )

      const hb1 = env.makeHeartbeat()
      // Missed Feb 1–5; restart happens on Feb 6 at 09:00 BJ
      await hb1.tick(bjDate('2027-02-06T09:00:00'))
      expect(env.seenPrompts.length).toBeGreaterThanOrEqual(1)
      expect(env.seenPrompts[0]).toContain('2027-01')
      expect(env.seenPrompts[0]).toContain('journal/diary/2027/01/2027-01-月度反思.md')
      expect(hb1.rhythm.findMonthlySummaryArtifact('2027-01')).toBe('journal/diary/2027/01/2027-01-月度反思.md')

      // Simulate restart with a fresh HeartbeatService instance on the same DB
      const runsAfterFirst = env.seenPrompts.length
      const hb2 = env.makeHeartbeat()
      const status = hb2.rhythm.getSummaryStatus(env.userId, bjDate('2027-02-06T09:10:00'))
      expect(status.lastMonthlySummary).toBe('2027-01')
      expect(status.pendingSummary).toBeNull()
      await hb2.tick(bjDate('2027-02-06T09:10:00'))
      expect(env.seenPrompts.length).toBe(runsAfterFirst)
    } finally {
      env.store.close()
    }
  })

  it('catches up a missed weekly summary on Monday morning', () => {
    const env = makeEnv()
    try {
      env.store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at) VALUES (?, ?, ?, 200000, 100000, 100000, 0, 0, 0, 0, 0, 1, ?)'
        )
        .run(env.accId, env.userId, '2027-01-08', '2027-01-08T15:00:00+08:00')
      env.store.db
        .prepare('UPDATE heartbeat_state SET last_phase_dates = ? WHERE user_id = ?')
        .run(JSON.stringify({ monthly_summary: '2026-12' }), env.userId)
      const rhythm: RhythmService = env.makeHeartbeat().rhythm
      const due = rhythm.resolveDueSummary(env.userId, bjDate('2027-01-11T09:00:00'))
      expect(due).toMatchObject({
        kind: 'weekly',
        periodKey: '2027-W01',
        startDate: '2027-01-04',
        endDate: '2027-01-10',
        catchUp: true
      })
    } finally {
      env.store.close()
    }
  })

  it('does not falsely mark a summary done when the file was not written, and caps retries per day', async () => {
    const env = makeEnv({ writeArtifactOnRun: false })
    try {
      env.store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at) VALUES (?, ?, ?, 200000, 100000, 100000, 0, 0, 0, 0, 0, 1, ?)'
        )
        .run(env.accId, env.userId, '2027-01-31', '2027-01-31T15:00:00+08:00')
      env.store.db
        .prepare('UPDATE heartbeat_state SET last_phase_dates = ? WHERE user_id = ?')
        .run(JSON.stringify({ weekly_summary: '2027-W04' }), env.userId)
      const hb = env.makeHeartbeat()
      const now = bjDate('2027-02-01T10:00:00')

      const res1 = await hb.rhythm.executePhase({ userId: env.userId, phase: 'weekly_monthly', trigger: 'schedule', now })
      expect(res1.status).toBe('error')
      expect(res1.error).toContain('未写入目标文件')
      expect(hb.rhythm.getSummaryStatus(env.userId, now).lastMonthlySummary).toBeNull()

      const res2 = await hb.rhythm.executePhase({ userId: env.userId, phase: 'weekly_monthly', trigger: 'schedule', now })
      expect(res2.status).toBe('error')

      // After 2 failed attempts today, stop retrying until next day
      expect(hb.rhythm.resolveDueSummary(env.userId, now)).toBeNull()
      // Next day it becomes eligible again automatically
      expect(hb.rhythm.resolveDueSummary(env.userId, bjDate('2027-02-02T09:00:00'))?.periodKey).toBe('2027-01')
    } finally {
      env.store.close()
    }
  })
})
