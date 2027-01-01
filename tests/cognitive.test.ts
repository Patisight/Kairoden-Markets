import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { createUser } from '../src/server/auth'
import { createDefaultAccount } from '../src/server/migration'
import { BrainService } from '../src/server/brain'
import { CognitiveRepository } from '../src/server/cognitiveRepo'
import { cleanseAndMigrateBrain, isNoisyPriceIntel } from '../src/server/cleanse'
import { EvolutionService } from '../src/server/evolution'
import { MentorService } from '../src/server/mentor'
import { cashOf, TradingService } from '../src/server/trading'
import { PerformanceService } from '../src/server/performance'
import { money, nowIso, round } from '../src/server/util'

const ROOT = process.cwd()
const opened: Store[] = []

function tempDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-${name}-`))
}

function makeStore(name: string): { dir: string; store: Store; userId: number } {
  const dir = tempDir(name)
  const store = new Store(path.join(dir, 'test.db'))
  opened.push(store)
  const user = createUser(store, { username: `u${Date.now()}${Math.floor(Math.random() * 10000)}`, password: 'secret123', role: 'admin' })
  return { dir, store, userId: user.id }
}

function quote(overrides: Record<string, unknown>): Record<string, unknown> {
  const price = Number(overrides.price ?? 10)
  const prevClose = Number(overrides.prevClose ?? price)
  return {
    code: 'sh600001',
    name: '测试股份',
    price,
    prevClose,
    open: prevClose,
    high: Math.max(price, prevClose),
    low: Math.min(price, prevClose),
    change: money(price - prevClose),
    changePct: prevClose ? round(((price - prevClose) / prevClose) * 100, 2) : 0,
    volume: 10000,
    amount: 100000,
    turnover: null,
    pe: null,
    pb: null,
    marketCap: null,
    time: nowIso(),
    source: 'local',
    stale: false,
    ...overrides
  }
}

function fakeMarket(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    getQuote: async () => quote(overrides),
    getQuotes: async () => [],
    indices: async () => [],
    getKline: async () => ({ code: 'sh000001', period: 'day', adjust: 1, source: 'local', candles: [] })
  }
}

function orderInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    code: 'sh600001',
    direction: 'buy',
    orderType: 'market',
    quantity: 100,
    reason: '估值合理且基本面稳定，分批建仓',
    falsification: '跌破净资产且扣非转负',
    positionPlan: '首仓百分之十',
    ...overrides
  }
}

afterEach(() => {
  for (const store of opened.splice(0)) store.close()
})

describe('CognitiveRepository L1-L3 lifecycle', () => {
  it('enforces reason, versions only core edits and flags frequent flippers', () => {
    const { store } = makeStore('cog-thesis')
    const cog = new CognitiveRepository(store)
    expect(() =>
      cog.upsertThesis({ code: 'sh603893', changeType: 'init', reason: '短' })
    ).toThrow(/变更原因/)

    const init = cog.upsertThesis({
      code: 'SH603893',
      name: '示例芯片',
      trackBeta: 'AIoT 芯片设计景气周期',
      moatAlpha: 'SoC 平台型龙头与客户粘性',
      valuationRuler: 'PE 30-45x 历史分位',
      falsifiers: '单季扣非连续两季下滑',
      rating: '观察',
      changeType: 'init',
      reason: '创建示例芯片初始认知台账'
    })
    expect(init.thesis.code).toBe('sh603893')
    expect(init.thesis.version).toBe(1)
    expect(init.revised).toBe(true)
    expect(cog.listThesisRevisions('sh603893').length).toBe(1)
    expect(cog.listThesisRevisions('sh603893')[0].change_type).toBe('init')

    const nonCore = cog.upsertThesis({
      code: 'sh603893',
      valuationRuler: 'PS 8-12x 与产业景气交叉验证',
      keyCatalysts: '旗舰新品放量与汽车电子定点',
      targetPct: 12,
      changeType: 'fact',
      reason: '补充非核心的估值与催化信息'
    })
    expect(nonCore.revised).toBe(false)
    expect(nonCore.thesis.version).toBe(1)
    expect(cog.listThesisRevisions('sh603893').length).toBe(1)

    const core = cog.upsertThesis({
      code: 'sh603893',
      rating: '核心',
      changeType: 'earnings',
      reason: '三季报扣非净利润同比增长 52%，上调评级'
    })
    expect(core.revised).toBe(true)
    expect(core.thesis.version).toBe(2)
    expect(cog.listThesisRevisions('sh603893').length).toBe(2)

    const coreAgain = cog.upsertThesis({
      code: 'sh603893',
      falsifiers: '单季扣非下滑且新品延期超过一个季度',
      changeType: 'fact',
      reason: '依据三季报更新可证伪边界'
    })
    expect(coreAgain.thesis.version).toBe(3)

    const audit = cog.driftAudit(30) as {
      totalThesisRevisions: number
      frequentFlippers: { code: string; count: number }[]
      driftRisk: string
    }
    expect(audit.totalThesisRevisions).toBe(3)
    expect(audit.frequentFlippers).toEqual([{ code: 'sh603893', count: 3 }])
    expect(audit.driftRisk).toBe('elevated')
  })

  it('tracks due predictions, settlement and hit rate statistics', () => {
    const { store } = makeStore('cog-prediction')
    const cog = new CognitiveRepository(store)
    const p1 = cog.addPrediction({
      createdDate: '2026-01-01',
      targetCode: 'sh603893',
      targetName: '示例芯片',
      claim: '三季报扣非净利润同比增速超过 40%',
      verifyMetric: '扣非同比增速',
      falsifyCondition: '扣非同比增速低于 30%',
      verifyBy: '2026-02-01'
    })
    const p2 = cog.addPrediction({
      createdDate: '2026-01-01',
      claim: '年度毛利率维持 45% 以上',
      verifyBy: '2026-12-31'
    })
    const p3 = cog.addPrediction({
      createdDate: '2026-01-01',
      claim: '无固定验收日的观察项'
    })
    expect(p1.status).toBe('pending')
    const due = cog.listDuePredictions('2026-02-15')
    expect(due.map((p) => p.id)).toEqual([p1.id])
    expect(due.some((p) => p.id === p2.id)).toBe(false)
    expect(due.some((p) => p.id === p3.id)).toBe(false)

    const hit = cog.resolvePrediction(p1.id, 'hit', '实际增长 52%，命中', 'journal/scorecard.md')
    expect(hit.status).toBe('hit')
    expect(hit.outcome_note).toContain('52%')
    expect(hit.evidence_path).toBe('journal/scorecard.md')
    expect(hit.resolved_at).toBeTruthy()

    let stats = cog.predictionStats()
    expect(stats.total).toBe(3)
    expect(stats.pending).toBe(2)
    expect(stats.hit).toBe(1)
    expect(stats.miss).toBe(0)
    expect(stats.hitRatePct).toBe(100)

    const p4 = cog.addPrediction({ createdDate: '2026-02-02', claim: '新品量产按期落地', verifyBy: '2026-03-01' })
    cog.resolvePrediction(p4.id, 'miss', '延期一个季度，落空')
    cog.resolvePrediction(p2.id, 'expired', '窗口结束仍未验证')
    stats = cog.predictionStats()
    expect(stats.total).toBe(4)
    expect(stats.hit).toBe(1)
    expect(stats.miss).toBe(1)
    expect(stats.pending).toBe(1)
    expect(stats.expired).toBe(1)
    expect(stats.hitRatePct).toBe(50)
    expect(cog.listDuePredictions('2026-12-31').length).toBe(0)
    expect(() => cog.resolvePrediction(99999, 'hit', '不存在')).toThrow(/不存在/)
  })

  it('gates reflection promotion behind three evidence refs or mentor override', () => {
    const { store } = makeStore('cog-reflection')
    const cog = new CognitiveRepository(store)
    const r1 = cog.proposeReflection({
      sourceType: 'trade',
      proposedChange: '卖出后若核心逻辑未变，回撤 8% 即分批接回',
      rationale: '三笔相似病例显示情绪化清仓代价较高',
      evidenceRefs: ['case:1']
    })
    expect(Number(r1.evidence_count)).toBe(1)
    expect(() => cog.reviewReflection(Number(r1.id), 'promote')).toThrow(/闸门/)
    const override = cog.reviewReflection(Number(r1.id), 'promote', { mentorOverride: true })
    expect(override.status).toBe('promoted')

    const r2 = cog.proposeReflection({
      sourceType: 'prediction',
      proposedChange: '盘中异动需同时满足量价与公告双确认',
      rationale: '单量价信号误报率偏高',
      evidenceRefs: ['prediction:1']
    })
    const validated = cog.reviewReflection(Number(r2.id), 'validate', { addEvidenceRef: 'case:2' })
    expect(validated.status).toBe('validated')
    expect(Number(validated.evidence_count)).toBeGreaterThanOrEqual(2)
    const validated2 = cog.reviewReflection(Number(r2.id), 'validate', { addEvidenceRef: 'case:3' })
    expect(Number(validated2.evidence_count)).toBeGreaterThanOrEqual(3)
    const promoted = cog.reviewReflection(Number(r2.id), 'promote')
    expect(promoted.status).toBe('promoted')

    const r3 = cog.proposeReflection({
      sourceType: 'weekly',
      proposedChange: '每周复盘最多确认一条新规则',
      rationale: '防止规则通胀',
      evidenceRefs: ['journal:1']
    })
    const rejected = cog.reviewReflection(Number(r3.id), 'reject')
    expect(rejected.status).toBe('rejected')
    expect(cog.listReflections('rejected').length).toBe(1)
  })

  it('stores case memories and searches by code, name and lesson text', () => {
    const { store } = makeStore('cog-cases')
    const cog = new CognitiveRepository(store)
    const c1 = cog.addCaseMemory({
      tradeId: 11,
      code: 'SH603893',
      name: '示例芯片',
      direction: 'sell',
      contextSummary: '2026-11-20 高位分批减仓',
      thesisAtEntry: '三季报超预期但估值进入高分位',
      outcomeSummary: '实现盈亏 4800 元 (18.5%)',
      pnlPct: 18.5,
      attributionType: 'thesis_hit',
      lesson: '上涨兑现需要分批，不追求卖在最高点',
      tags: ['芯片', '止盈']
    })
    cog.addCaseMemory({
      tradeId: 12,
      code: 'sz300750',
      name: '宁德时代',
      direction: 'buy',
      contextSummary: '2026-11-21 首仓',
      thesisAtEntry: '储能景气度回升',
      outcomeSummary: '等待验证',
      attributionType: 'entry',
      lesson: '首仓只用计划仓位的一半',
      tags: ['新能源']
    })
    expect(c1.code).toBe('sh603893')
    expect(cog.searchCaseMemories('示例芯片')[0].trade_id).toBe(11)
    expect(cog.searchCaseMemories('SH603893')[0].id).toBe(c1.id)
    expect(cog.searchCaseMemories('分批').some((m) => m.id === c1.id)).toBe(true)
    expect(cog.searchCaseMemories('', 1).length).toBe(1)
    expect(cog.searchCaseMemories('', 10).length).toBe(2)
  })
})

describe('cleanseAndMigrateBrain idempotent migration', () => {
  it('archives noise, migrates scoreboard/lessons, seeds cases and theses exactly once', () => {
    const { dir, store, userId } = makeStore('cleanse')
    const brain = new BrainService(store, {
      vaultPath: path.join(dir, 'brain'),
      backupsDir: path.join(dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    brain.init()
    createDefaultAccount(store, userId, '清洗模拟盘')
    store.db
      .prepare('INSERT OR REPLACE INTO stock_meta (code, name, market, industry, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('sh603893', '示例芯片', 'sh', '半导体', nowIso())

    const insIntel = store.db.prepare(
      'INSERT INTO intel_items (category, stock_code, stock_name, sector, title, summary, published_at, created_at, signal_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const now = nowIso()
    insIntel.run('stock', 'sh603893', '示例芯片', '半导体', '示例芯片 11/9 收 212.00', '收盘价噪声', '2026-11-09T15:00:00+08:00', now, 'A')
    insIntel.run('stock', null, null, null, '某股资金今日流出 5000万', '资金流噪声', '2026-11-10T15:00:00+08:00', now, 'A')
    insIntel.run('stock', 'sh603893', '示例芯片', '半导体', '示例芯片 11/9 收 212.00，三季报扣非净利润同比增长52%', '收盘播报附带业绩', '2026-11-09T15:05:00+08:00', now, 'A')
    insIntel.run('stock', 'sh603893', '示例芯片', '半导体', '示例芯片发布三季报，扣非净利润同比增长52%', '真实业绩公告', '2026-11-09T18:00:00+08:00', now, 'A')

    store.db
      .prepare(
        'INSERT INTO research_items (category, title, summary, content, conclusions, risks, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('strategy', '条款缺陷第3类：预注册证伪口径不清', '元条款自审', '正文', '结论', '风险', 'active', '2026-11-01T10:00:00+08:00', now)
    store.db
      .prepare(
        'INSERT INTO research_items (category, title, summary, content, conclusions, risks, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('industry', '半导体行业景气复盘', '景气跟踪', '正文', '结论', '风险', 'active', '2026-11-02T10:00:00+08:00', now)

    const trade = store.db
      .prepare(
        'INSERT INTO trades (account_id, user_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, reason, falsification, position_plan, traded_at, trade_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        firstAccountId(store, userId),
        userId,
        'sh603893',
        '示例芯片',
        'sell',
        100,
        15,
        1500,
        0.38,
        0.75,
        0.02,
        1498.85,
        1498.85,
        480.5,
        47.2,
        1020,
        '三季报超预期，达到目标价分批兑现',
        '若扣非增速低于30%则重新评估',
        '清仓',
        '2026-11-21T10:00:00+08:00',
        '2026-11-21'
      )
    const tradeId = Number(trade.lastInsertRowid)

    const statusRows = ['✅ 命中', '❌ 失误', '⏳ 待验证']
    const pad = '扣非净利润与主营结构验证'.repeat(8)
    let expectedHit = 0
    let expectedMiss = 0
    let expectedPending = 0
    let tableRows = ''
    for (let i = 1; i <= 90; i++) {
      const status = statusRows[(i - 1) % 3]
      if (status === statusRows[0]) expectedHit++
      else if (status === statusRows[1]) expectedMiss++
      else expectedPending++
      tableRows += `| ${i} | 2026-02-01 | 示例芯片 ${pad} 预判${i} | 扣非净利同比 | 2099-12-31 | ${status} |\n`
    }
    const scoreboard = `---\ntype: scorecard\ntitle: 预测记分卡\nupdated: 2026-11-30\n---\n\n# 预测记分卡\n\n| # | 登记日 | 预测（可证伪表述） | 验证指标 | 验证窗口 | 状态 |\n|---|---|---|---|---|---|\n${tableRows}`
    expect(Buffer.byteLength(scoreboard)).toBeGreaterThan(30 * 1024)
    brain.write('journal/prediction-scoreboard.md', scoreboard, userId, { mode: 'replace', checkDuplicate: false })

    let lessons = `---\ntype: identity\ntitle: 长期教训\nupdated: 2026-11-30\n---\n\n# 长期教训\n\n`
    for (let i = 1; i <= 50; i++) {
      lessons += `## 教训 ${i}：波动纪律\n\n${'长期历史教训原文与复盘证据。'.repeat(22)}\n\n`
    }
    expect(Buffer.byteLength(lessons)).toBeGreaterThan(30 * 1024)
    brain.write('identity/lessons.md', lessons, userId, { mode: 'create', checkDuplicate: false })

    brain.write(
      'theses/示例芯片.md',
      `---\ntype: thesis\ncode: sh603893\nname: 示例芯片\nrating: 核心\nstatus: 核心持仓\nupdated: 2026-11-30\ntags: [芯片, SoC]\n---\n\n# 示例芯片\n\n- 行业贝塔：AIoT 芯片景气度回升\n- 核心证伪线：单季扣非连续两季下滑\n- 目标仓位：12%\n`,
      userId,
      { mode: 'create', checkDuplicate: false }
    )

    expect(isNoisyPriceIntel('示例芯片 11/9 收 212.00')).toBe(true)
    expect(isNoisyPriceIntel('某股资金今日流出 5000万')).toBe(true)
    expect(isNoisyPriceIntel('示例芯片发布三季报，扣非净利润同比增长52%')).toBe(false)
    expect(isNoisyPriceIntel('示例芯片 11/9 收 212.00，三季报扣非净利润同比增长52%')).toBe(true)

    const report = cleanseAndMigrateBrain(store, brain)
    expect(report.ok).toBe(true)
    expect(report.noisyIntelArchived).toBe(3)
    expect(report.clauseResearchArchived).toBe(1)
    expect(report.predictionsMigrated).toBe(90)
    expect(report.scoreboardTrimmed).toBe(true)
    expect(report.lessonsArchived).toBe(true)
    expect(report.caseMemoriesSeeded).toBe(1)
    expect(report.thesesIndexed).toBe(1)

    const intel = store.db.prepare('SELECT title, signal_grade, deleted_at FROM intel_items ORDER BY id').all() as {
      title: string
      signal_grade: string
      deleted_at: string | null
    }[]
    const earnings = intel.find((row) => row.title === '示例芯片发布三季报，扣非净利润同比增长52%')
    expect(earnings?.deleted_at).toBeNull()
    const archivedNoise = intel.filter((row) => row.deleted_at !== null)
    expect(archivedNoise.length).toBe(3)
    expect(archivedNoise.every((row) => row.signal_grade === 'B')).toBe(true)

    const research = store.db.prepare('SELECT title, status FROM research_items ORDER BY id').all() as {
      title: string
      status: string
    }[]
    expect(research.find((row) => row.title.startsWith('条款缺陷'))?.status).toBe('archived')
    expect(research.find((row) => row.title === '半导体行业景气复盘')?.status).toBe('active')

    const stats = new CognitiveRepository(store).predictionStats()
    expect(stats.total).toBe(90)
    expect(stats.hit).toBe(expectedHit)
    expect(stats.miss).toBe(expectedMiss)
    expect(stats.pending).toBe(expectedPending)
    expect(stats.hitRatePct).toBe(Math.round((expectedHit / (expectedHit + expectedMiss)) * 1000) / 10)
    const migrated = store.db
      .prepare('SELECT target_code, evidence_path FROM prediction_items')
      .all() as { target_code: string | null; evidence_path: string }[]
    expect(migrated.every((row) => row.target_code === 'sh603893')).toBe(true)
    expect(migrated.every((row) => row.evidence_path === 'journal/archive/prediction-scoreboard-2026-history.md')).toBe(true)

    const activeScoreboard = brain.read('journal/prediction-scoreboard.md')
    expect(activeScoreboard.bytes).toBeLessThan(30 * 1024)
    expect(activeScoreboard.body).toContain('活跃待验证窗口')
    const archiveFile = path.join(brain.vaultPath, 'journal/archive/prediction-scoreboard-2026-history.md')
    expect(fs.existsSync(archiveFile)).toBe(true)
    expect(fs.statSync(archiveFile).size).toBeGreaterThan(30 * 1024)

    const lessonsDoc = brain.read('identity/lessons.md')
    expect(lessonsDoc.bytes).toBeLessThan(30 * 1024)
    expect(fs.existsSync(path.join(brain.vaultPath, 'identity/archive/lessons-2026-08~11-history.md'))).toBe(true)

    const cases = store.db.prepare('SELECT * FROM case_memories').all() as {
      trade_id: number
      code: string
      attribution_type: string
    }[]
    expect(cases.length).toBe(1)
    expect(cases[0].trade_id).toBe(tradeId)
    expect(cases[0].code).toBe('sh603893')
    expect(cases[0].attribution_type).toBe('thesis_realized_or_trim')

    const theses = store.db.prepare('SELECT code, rating, version, brain_path FROM theses_meta').all() as {
      code: string
      rating: string
      version: number
      brain_path: string
    }[]
    expect(theses.length).toBe(1)
    expect(theses[0].code).toBe('sh603893')
    expect(theses[0].rating).toBe('核心')
    expect(theses[0].version).toBe(1)
    expect(theses[0].brain_path).toBe('theses/示例芯片.md')

    const before = {
      predictions: (store.db.prepare('SELECT COUNT(*) c FROM prediction_items').get() as { c: number }).c,
      cases: (store.db.prepare('SELECT COUNT(*) c FROM case_memories').get() as { c: number }).c,
      theses: (store.db.prepare('SELECT COUNT(*) c FROM theses_meta').get() as { c: number }).c
    }
    const second = cleanseAndMigrateBrain(store, brain)
    expect(second.ok).toBe(true)
    expect(second.noisyIntelArchived).toBe(0)
    expect(second.clauseResearchArchived).toBe(0)
    expect(second.predictionsMigrated).toBe(0)
    expect(second.scoreboardTrimmed).toBe(false)
    expect(second.lessonsArchived).toBe(false)
    expect(second.caseMemoriesSeeded).toBe(0)
    expect(second.thesesIndexed).toBe(0)
    expect((store.db.prepare('SELECT COUNT(*) c FROM prediction_items').get() as { c: number }).c).toBe(before.predictions)
    expect((store.db.prepare('SELECT COUNT(*) c FROM case_memories').get() as { c: number }).c).toBe(before.cases)
    expect((store.db.prepare('SELECT COUNT(*) c FROM theses_meta').get() as { c: number }).c).toBe(before.theses)
  }, 20000)
})

function firstAccountId(store: Store, userId: number): number {
  const row = store.db.prepare('SELECT id FROM accounts WHERE user_id = ? ORDER BY id LIMIT 1').get(userId) as { id: number }
  return row.id
}

describe('EvolutionService and MentorService', () => {
  it('auto-captures buy and sell trade attribution', () => {
    const { store, userId } = makeStore('evolution')
    const performance = new PerformanceService(store)
    const trading = new TradingService(store, fakeMarket() as never)
    const evolution = new EvolutionService({ store, performance, trading })
    const cog = new CognitiveRepository(store)
    cog.upsertThesis({
      code: 'sh603893',
      name: '示例芯片',
      rating: '核心',
      changeType: 'init',
      reason: '建立病例捕获所需台账'
    })
    const base = {
      code: 'sh603893',
      name: '示例芯片',
      quantity: 100,
      price: 15,
      reason: '三季报超预期，按计划分批操作',
      falsification: '扣非增速低于30%',
      positionPlan: '核心仓不超过15%'
    }
    evolution.captureTradeCase(1, { ...base, id: 1, direction: 'buy' })
    let cases = cog.searchCaseMemories('sh603893', 10)
    expect(cases[0].attribution_type).toBe('entry_execution')
    expect(cases[0].name).toBe('示例芯片')
    expect(cases[0].context_summary).toContain('当时评级:核心')

    evolution.captureTradeCase(1, { ...base, id: 2, direction: 'sell', pnl: 2000, pnlPct: 13.3, reason: '达到目标价分批兑现' })
    cases = cog.searchCaseMemories('sh603893', 10)
    expect(cases[0].attribution_type).toBe('thesis_realized_or_trim')

    evolution.captureTradeCase(1, { ...base, id: 3, direction: 'sell', pnl: -800, pnlPct: -5.3, reason: '核心逻辑被证伪，止损离场' })
    cases = cog.searchCaseMemories('sh603893', 10)
    expect(cases[0].attribution_type).toBe('thesis_falsified')

    evolution.captureTradeCase(1, { ...base, id: 4, direction: 'sell', pnl: -300, pnlPct: -2, reason: '纪律止损，控制组合回撤' })
    cases = cog.searchCaseMemories('sh603893', 10)
    expect(cases[0].attribution_type).toBe('timing_or_discipline_exit')
    expect(cases.length).toBe(4)
    expect(userId).toBeGreaterThan(0)
  })

  it('stages mentor exchanges and only writes principles on adoption', () => {
    const { dir, store, userId } = makeStore('mentor')
    const brain = new BrainService(store, {
      vaultPath: path.join(dir, 'brain'),
      backupsDir: path.join(dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    brain.init()
    const mentor = new MentorService(store, brain)
    const staged = mentor.recordExchange({
      sessionId: 'sess-1',
      userInsight: '真正的风险来自认知盲区，而不是波动本身',
      aiStance: 'partial',
      aiResponse: '认同盲区风险，但波动率对仓位约束同样可量化',
      evidenceUsed: ['journal/case-1.md']
    })
    expect(staged.status).toBe('staged')
    expect(staged.principle_path).toBeNull()
    expect(() => brain.read('system/mentor-principles.md')).toThrow()

    const adopted = mentor.adoptDialogue(Number(staged.id), userId)
    expect(adopted.status).toBe('adopted')
    expect(adopted.principle_path).toBe('system/mentor-principles.md')
    const principles = brain.read('system/mentor-principles.md')
    expect(principles.raw).toContain('认知盲区')
    expect(principles.raw).toContain('波动率对仓位约束')

    const second = mentor.recordExchange({
      userInsight: '只买垄断型公司',
      aiStance: 'challenge',
      aiResponse: '垄断也可能是阶段性的，需要结合技术替代曲线',
      evidenceUsed: []
    })
    const rejected = mentor.rejectDialogue(Number(second.id))
    expect(rejected.status).toBe('rejected')
    expect(brain.read('system/mentor-principles.md').raw).not.toContain('只买垄断型公司')
  })
})

describe('trading engine cash, price limits and performance math', () => {
  it('reconciles deposits and withdrawals without cash leaks', () => {
    const { store, userId } = makeStore('cashflows')
    const accountId = Number(
      store.db
        .prepare(
          'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, readonly, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
        )
        .run(userId, '现金流测试盘', 'simulated', 100000, 100000, nowIso(), nowIso()).lastInsertRowid
    )
    const insFlow = store.db.prepare(
      'INSERT INTO cash_flows (account_id, user_id, date, amount, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    insFlow.run(accountId, userId, '2026-01-05', 50000, 'deposit', nowIso())
    insFlow.run(accountId, userId, '2026-01-06', 20000, 'withdraw', nowIso())
    expect(cashOf(store, accountId)).toBe(130000)
    const trading = new TradingService(store, fakeMarket() as never)
    const rebuilt = trading.recomputeAccount(accountId)
    expect(rebuilt.cash).toBe(130000)
    expect(rebuilt.marketValue).toBe(0)
    expect(rebuilt.totalAssets).toBe(130000)
    expect((store.db.prepare('SELECT current_capital FROM accounts WHERE id = ?').get(accountId) as { current_capital: number }).current_capital).toBe(130000)
    expect(trading.summary(userId, accountId).cash).toBe(130000)
    expect(trading.recomputeAccount(accountId).cash).toBe(130000)
  })

  it('rejects limit orders outside board-specific bands and blocked sealed buys/sells', async () => {
    const { store, userId } = makeStore('pricelimits')
    const accountId = Number(
      store.db
        .prepare(
          'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, readonly, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
        )
        .run(userId, '涨跌停测试盘', 'simulated', 1000000, 1000000, nowIso(), nowIso()).lastInsertRowid
    )
    let current = quote({ code: 'sh600001', name: '测试主板', price: 10, prevClose: 10 })
    const market = fakeMarket()
    market.getQuote = async () => current
    const trading = new TradingService(store, market as never)

    current = quote({ code: 'sh600001', name: '测试主板', price: 10, prevClose: 10 })
    await expect(
      trading.placeOrder(userId, accountId, orderInput({ orderType: 'limit', price: 11.5 }) as never)
    ).rejects.toThrow(/涨跌停/)

    current = quote({ code: 'sz300750', name: '创业板测试', price: 10, prevClose: 10 })
    await expect(
      trading.placeOrder(userId, accountId, orderInput({ code: 'sz300750', orderType: 'limit', price: 12.5 }) as never)
    ).rejects.toThrow(/涨跌停/)

    current = quote({ code: 'sh688111', name: '科创板测试', price: 10, prevClose: 10 })
    await expect(
      trading.placeOrder(userId, accountId, orderInput({ code: 'sh688111', orderType: 'limit', price: 12.5 }) as never)
    ).rejects.toThrow(/涨跌停/)

    current = quote({ code: 'sh600001', name: 'ST测试', price: 10, prevClose: 10 })
    await expect(
      trading.placeOrder(userId, accountId, orderInput({ orderType: 'limit', price: 11 }) as never)
    ).rejects.toThrow(/涨跌停/)

    current = quote({ code: 'bj430047', name: '北交所测试', price: 10, prevClose: 10 })
    await expect(
      trading.placeOrder(userId, accountId, orderInput({ code: 'bj430047', orderType: 'limit', price: 13.5 }) as never)
    ).rejects.toThrow(/涨跌停/)

    current = quote({ code: 'sh600001', name: '测试主板', price: 11, prevClose: 10 })
    await expect(
      trading.placeOrder(userId, accountId, orderInput({ orderType: 'market' }) as never)
    ).rejects.toThrow(/涨停/)

    current = quote({ code: 'sh600001', name: '测试主板', price: 10, prevClose: 10 })
    const bought = await trading.placeOrder(userId, accountId, orderInput({ orderType: 'market' }) as never)
    expect(Number((bought.trade as { quantityAfter: number }).quantityAfter)).toBe(100)

    current = quote({ code: 'sh600001', name: '测试主板', price: 9, prevClose: 10 })
    await expect(
      trading.placeOrder(
        userId,
        accountId,
        orderInput({ direction: 'sell', orderType: 'market', quantity: 100 }) as never
      )
    ).rejects.toThrow(/跌停/)
  })

  it('uses period daily returns for volatility/sharpe and prior month close for monthly benchmark', () => {
    const { store, userId } = makeStore('performance')
    const accountId = Number(
      store.db
        .prepare(
          'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, readonly, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
        )
        .run(userId, '绩效数学盘', 'simulated', 100000, 100000, nowIso(), nowIso()).lastInsertRowid
    )
    const insSnap = store.db.prepare(
      'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)'
    )
    const points: [string, number][] = [
      ['2026-01-28', 95000],
      ['2026-01-29', 100000],
      ['2026-01-30', 110000],
      ['2026-02-02', 99000],
      ['2026-02-03', 118800],
      ['2026-02-04', 112860]
    ]
    for (const [date, total] of points) insSnap.run(accountId, userId, date, total, total, nowIso())

    const insKline = store.db.prepare(
      'INSERT INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const bench: [string, number][] = [
      ['2026-01-28', 3950],
      ['2026-01-29', 4000],
      ['2026-01-30', 4100],
      ['2026-02-02', 4200],
      ['2026-02-03', 4150],
      ['2026-02-04', 4180]
    ]
    for (const [date, close] of bench) {
      insKline.run('sh000300', 'day', Date.parse(`${date}T00:00:00+08:00`), close, close, close, close, 1, 1)
    }

    const summary = new PerformanceService(store).summary(userId, accountId)
    const daily: number[] = []
    for (let i = 1; i < points.length; i++) {
      daily.push((points[i][1] - points[i - 1][1]) / points[i - 1][1])
    }
    const mean = daily.reduce((sum, value) => sum + value, 0) / daily.length
    const variance = daily.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (daily.length - 1)
    const volRaw = Math.sqrt(variance) * Math.sqrt(252)
    const expectedVolatility = round(volRaw * 100, 2)
    const expectedSharpe = round((mean * 252 - 0.02) / volRaw, 2)
    const naiveDiffs: number[] = []
    const twr = summary.series.map((point) => point.twr)
    for (let i = 1; i < twr.length; i++) naiveDiffs.push(twr[i] - twr[i - 1])
    const naiveMean = naiveDiffs.reduce((sum, value) => sum + value, 0) / naiveDiffs.length
    const naiveVariance = naiveDiffs.reduce((sum, value) => sum + (value - naiveMean) ** 2, 0) / (naiveDiffs.length - 1)
    const naiveVolatility = round(Math.sqrt(naiveVariance) * Math.sqrt(252), 2)
    expect(summary.volatility).toBe(expectedVolatility)
    expect(summary.volatility).not.toBe(naiveVolatility)
    expect(summary.sharpe).toBe(expectedSharpe)

    const feb = summary.monthly.find((month) => month.month === '2026-02')
    const jan30BenchRet = (4100 / 3950 - 1) * 100
    const feb04BenchRet = (4180 / 3950 - 1) * 100
    const anchored = round(((1 + feb04BenchRet / 100) / (1 + jan30BenchRet / 100) - 1) * 100, 2)
    const wrongAnchor = round((4180 / 4200 - 1) * 100, 2)
    expect(feb?.benchmark).toBe(anchored)
    expect(feb?.benchmark).not.toBe(wrongAnchor)
  })
})
