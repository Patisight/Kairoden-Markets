import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { createUser } from '../src/server/auth'
import { createDefaultAccount } from '../src/server/migration'
import { BrainService } from '../src/server/brain'
import { ProviderService } from '../src/server/providers'
import { AgentService } from '../src/server/agent'
import { TradingService } from '../src/server/trading'
import { PerformanceService } from '../src/server/performance'
import { executeTool, toolSpecs, ToolContext } from '../src/server/tools'
import { RhythmService } from '../src/server/rhythm'
import { HeartbeatService } from '../src/server/heartbeat'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import { money, nowIso, round, today } from '../src/server/util'

const ROOT = process.cwd()

function tempDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-${name}-`))
}

function makeStore(name: string): { dir: string; store: Store; userId: number } {
  const dir = tempDir(name)
  const store = new Store(path.join(dir, 'test.db'))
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

function baseMarket(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    getQuote: async () => quote(overrides),
    getQuotes: async () => [],
    indices: async () => [],
    getKline: async () => ({ code: 'sh000001', period: 'day', adjust: 1, source: 'local', candles: [] })
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('3-mode sandbox isolation and parallel subagents', () => {
  let providerServer: http.Server
  let store: Store
  let userId: number
  let brain: BrainService
  let agent: AgentService
  let sessionId = ''
  let maxActive = 0
  let active = 0

  beforeAll(async () => {
    providerServer = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: { role: string; content?: string }[]
        }
        const joined = (body.messages || []).map((message) => String(message.content || '')).join('\n')
        const role = ['industry_beta', 'company_alpha', 'redteam'].find((candidate) => joined.includes(candidate)) || 'research'
        active++
        maxActive = Math.max(maxActive, active)
        setTimeout(() => {
          active--
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', content: `子代理报告:${role}` } }] })}\n\n`)
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
        }, 60)
      })
    })
    await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', () => resolve()))
    const address = providerServer.address()
    const port = typeof address === 'object' && address ? address.port : 0

    const made = makeStore('sandbox')
    store = made.store
    userId = made.userId
    createDefaultAccount(store, userId)
    brain = new BrainService(store, {
      vaultPath: path.join(made.dir, 'brain'),
      backupsDir: path.join(made.dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    brain.init()
    const market = baseMarket()
    const trading = new TradingService(store, market as never)
    const performance = new PerformanceService(store)
    const providers = new ProviderService(store, 'test-secret-key-1234567890')
    const provider = providers.add({
      name: 'Mock',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-model',
      apiKey: 'test'
    })
    providers.setActive(provider.id)
    agent = new AgentService({ store, providers, brain, market: market as never, trading, performance })
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => providerServer.close(() => resolve()))
    store.close()
  })

  it('hides sovereign tools and blocks sovereign writes in aide mode', async () => {
    const session = agent.createSession(userId, '协查', 'aide')
    sessionId = session.id
    const ctx = agent.toolContext(userId, sessionId, false, undefined, 'aide')
    const names = toolSpecs(ctx).map((spec) => spec.name)
    for (const blocked of [
      'place_order',
      'update_thesis',
      'add_watchlist',
      'save_evaluation',
      'propose_reflection',
      'add_prediction',
      'resolve_prediction',
      'schedule_heartbeat'
    ]) {
      expect(names).not.toContain(blocked)
    }
    expect(names).toContain('save_research')
    expect(names).toContain('memory_write')

    const order = await executeTool('place_order', {}, ctx)
    expect(order.success).toBe(false)
    expect(order.text).toContain('协查沙盒模式')

    const thesis = await executeTool('update_thesis', { code: 'sh603893', change_type: 'fact', reason: '测试' }, ctx)
    expect(thesis.success).toBe(false)
    expect(thesis.text).toContain('禁止调用')

    const memory = await executeTool(
      'memory_write',
      { path: 'identity/rules.md', content: '---\ntype: identity\ntitle: 规则\nupdated: 2026-12-06\n---\n\n越权写入\n' },
      ctx
    )
    expect(memory.success).toBe(false)
    expect(memory.text).toContain('禁止修改自主投资核心区')

    const beforeResearch = (store.db.prepare('SELECT COUNT(*) c FROM research_items').get() as { c: number }).c
    const beforeTheses = (store.db.prepare('SELECT COUNT(*) c FROM theses_meta').get() as { c: number }).c
    const saved = await executeTool(
      'save_research',
      {
        category: 'industry',
        title: '协查模式沙盒研究',
        summary: '仅用于协查交付的草稿',
        content: '这是协查沙盒中的研究正文，不进入自主研究库。',
        conclusions: '结论：该标的主业纯度较高，仍需验证订单兑现。',
        risks: '风险：下游需求不及预期。',
        related_codes: 'sh603893'
      },
      ctx
    )
    expect(saved.success).not.toBe(false)
    const savedPath = String((saved.data as { brainPath?: string }).brainPath || '')
    expect(savedPath.startsWith('insights/aide/')).toBe(true)
    expect(brain.read(savedPath).raw).toContain('协查模式沙盒研究')
    expect((store.db.prepare('SELECT COUNT(*) c FROM research_items').get() as { c: number }).c).toBe(beforeResearch)
    expect((store.db.prepare('SELECT COUNT(*) c FROM theses_meta').get() as { c: number }).c).toBe(beforeTheses)
  })

  it('permits memory, dual-write research and pending evaluations in autonomous mode', async () => {
    const session = agent.createSession(userId, '自主', 'autonomous')
    const ctx = agent.toolContext(userId, session.id, false, undefined, 'autonomous')
    const note = await executeTool(
      'memory_write',
      {
        path: 'insights/autonomous-note.md',
        content: '---\ntype: insight\ntitle: 自主模式笔记\nupdated: 2026-12-06\n---\n\n# 自主模式笔记\n\n允许写入。\n'
      },
      ctx
    )
    expect(note.success).not.toBe(false)
    expect(brain.read('insights/autonomous-note.md').raw).toContain('允许写入')

    const research = await executeTool(
      'save_research',
      {
        category: 'industry',
        title: '自主模式双写研究',
        summary: '自主模式研究与台账联动',
        content: '自主模式下的研究正文，应当同时写入 SQLite 与 Brain。',
        conclusions: '结论：双写闭环成立，研究库应当新增一行。',
        risks: '风险：双写失败时需要回退。',
        related_codes: 'sh603893'
      },
      ctx
    )
    expect(research.success).not.toBe(false)
    const researchData = research.data as { id: number; brainPath: string }
    expect(researchData.id).toBeGreaterThan(0)
    expect(researchData.brainPath.startsWith('insights/research/')).toBe(true)
    expect(brain.read(researchData.brainPath).raw).toContain('自主模式双写研究')
    expect((store.db.prepare('SELECT COUNT(*) c FROM research_items WHERE title = ?').get('自主模式双写研究') as { c: number }).c).toBe(1)

    const evaluation = await executeTool(
      'save_evaluation',
      {
        stock_code: 'sh603893',
        stock_name: '示例芯片',
        eval_date: '2026-12-06',
        fundamental_eval: '基本面：主营 SoC 纯度较高，扣非增速亮眼。',
        sector_eval: '行业：AIoT 芯片景气度持续回升。',
        supply_chain_eval: '供应链：代工产能与封测配套稳定。',
        chain_position_eval: '链位：处于设计端核心环节，议价力较强。',
        overall_eval: '综合：五步法通过，纳入观察并等待估值回落。',
        rating: '观察',
        deep_analysis: '来源：公司三季报与调研纪要。公司主业纯度高，客户结构稳定，订单能见度尚可，但估值处于历史中枢上方，需要等待更好的安全边际。',
        approval_status: 'pending'
      },
      ctx
    )
    expect(evaluation.success).not.toBe(false)
    const evalRow = store.db
      .prepare('SELECT approval_status FROM stock_evaluations WHERE stock_code = ? AND eval_date = ?')
      .get('sh603893', '2026-12-06') as { approval_status: string }
    expect(evalRow.approval_status).toBe('pending')
  })

  it('runs parallel subagents concurrently and tolerates partial rejection', async () => {
    const session = agent.createSession(userId, '并行子代理', 'autonomous')
    maxActive = 0
    const parallel = await agent.subagentsParallel(userId, session.id, [
      { role: 'industry_beta', task: 'industry_beta 分析半导体行业景气与供需格局' },
      { role: 'company_alpha', task: 'company_alpha 分析公司阿尔法与主业纯度' },
      { role: 'redteam', task: 'redteam 提出三条强反方理由' }
    ])
    expect(parallel.length).toBe(3)
    expect(parallel.every((result) => result.ok)).toBe(true)
    expect(parallel.map((result) => result.role)).toEqual(['industry_beta', 'company_alpha', 'redteam'])
    expect(parallel[0].output).toContain('industry_beta')
    expect(parallel[1].output).toContain('company_alpha')
    expect(parallel[2].output).toContain('redteam')
    // Bounded concurrency semaphore caps parallel LLM calls at 2 while remaining genuinely parallel.
    expect(maxActive).toBe(2)

    const spy = vi.spyOn(agent, 'subagent').mockImplementation(async (_u, _s, role) => {
      if (role === 'redteam') throw new Error('redteam provider exploded')
      await new Promise((resolve) => setTimeout(resolve, 20))
      return `${role} partial success`
    })
    try {
      const partial = await agent.subagentsParallel(userId, session.id, [
        { role: 'industry_beta', task: 'industry_beta 部分成功' },
        { role: 'redteam', task: 'redteam 故意失败' }
      ])
      expect(partial[0].ok).toBe(true)
      expect(partial[0].output).toContain('partial success')
      expect(partial[1].ok).toBe(false)
      expect(partial[1].error).toContain('redteam provider exploded')
      expect(partial[1].output).toBe('')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('RhythmService and HeartbeatService', () => {
  let store: Store
  let userId: number
  let rhythm: RhythmService
  let heartbeat: HeartbeatService

  beforeAll(() => {
    const made = makeStore('rhythm')
    store = made.store
    userId = made.userId
    const accountId = createDefaultAccount(store, userId)
    store.db
      .prepare(
        'INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(accountId, userId, 'sh600001', '持仓测试', 100, 100, 9, 1020, 120, 13.33, nowIso(), 'manual')
    const market = baseMarket()
    market.getQuotes = async () => [quote({ code: 'sh600001', name: '持仓测试', price: 10.2, prevClose: 10 })]
    const trading = new TradingService(store, market as never)
    const performance = new PerformanceService(store)
    const brain = new BrainService(store, {
      vaultPath: path.join(made.dir, 'brain'),
      backupsDir: path.join(made.dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    const providers = new ProviderService(store, 'test-secret-key-1234567890')
    const agent = new AgentService({ store, providers, brain, market: market as never, trading, performance })
    heartbeat = new HeartbeatService({ store, agent, brain, providers, market: market as never, trading })
    rhythm = new RhythmService({ store, agent, brain, providers, market: market as never, trading })
  })

  afterAll(() => {
    store.close()
  })

  it('determines Beijing weekday/weekend phases and prevents same-day reruns', () => {
    heartbeat.state(userId)
    const at = (iso: string): Date => new Date(iso)
    expect(rhythm.determineDuePhase(userId, at('2026-12-07T08:45:00+08:00'))).toBe('pre_market')
    rhythm.markPhaseDone(userId, 'pre_market', at('2026-12-07T08:45:00+08:00'))
    expect(rhythm.determineDuePhase(userId, at('2026-12-07T08:46:00+08:00'))).toBeNull()

    expect(rhythm.determineDuePhase(userId, at('2026-12-07T13:45:00+08:00'))).toBe('intraday_check')
    rhythm.markPhaseDone(userId, 'intraday_check', at('2026-12-07T13:45:00+08:00'))
    expect(rhythm.determineDuePhase(userId, at('2026-12-07T13:50:00+08:00'))).toBeNull()

    expect(rhythm.determineDuePhase(userId, at('2026-12-07T15:15:00+08:00'))).toBe('post_close')
    rhythm.markPhaseDone(userId, 'post_close', at('2026-12-07T15:15:00+08:00'))
    expect(rhythm.determineDuePhase(userId, at('2026-12-07T15:20:00+08:00'))).toBeNull()

    expect(rhythm.determineDuePhase(userId, at('2026-12-07T20:15:00+08:00'))).toBe('evening_research')
    rhythm.markPhaseDone(userId, 'evening_research', at('2026-12-07T20:15:00+08:00'))
    expect(rhythm.determineDuePhase(userId, at('2026-12-07T20:30:00+08:00'))).toBeNull()

    expect(rhythm.determineDuePhase(userId, at('2026-12-12T10:30:00+08:00'))).toBe('weekly_monthly')
    rhythm.markPhaseDone(userId, 'weekly_monthly', at('2026-12-12T10:30:00+08:00'))
    expect(rhythm.determineDuePhase(userId, at('2026-12-12T11:30:00+08:00'))).toBeNull()
  })

  it('quietly skips a scheduled intraday check with no anomaly and no A-grade signal', async () => {
    const result = await rhythm.executePhase({ userId, phase: 'intraday_check', trigger: 'schedule' })
    expect(result.quietOk).toBe(true)
    expect(result.toolCount).toBe(0)
    expect(result.sessionId).toBe('')
    expect(result.status).toBe('done')
    expect(result.finalText).toContain('盘中冷静巡检')
    const row = store.db.prepare('SELECT * FROM rhythm_runs WHERE id = ?').get(result.rhythmRunId) as {
      phase: string
      trigger_type: string
      status: string
      quiet_ok: number
      ended_at: string | null
    }
    expect(row.phase).toBe('intraday_check')
    expect(row.trigger_type).toBe('schedule')
    expect(row.status).toBe('done')
    expect(row.quiet_ok).toBe(1)
    expect(row.ended_at).toBeTruthy()
    const state = store.db.prepare('SELECT last_phase_dates FROM heartbeat_state WHERE user_id = ?').get(userId) as {
      last_phase_dates: string
    }
    expect(JSON.parse(state.last_phase_dates).intraday_check).toBe(today())
  })

  it('exposes the five bionic phases through heartbeat state', () => {
    const state = heartbeat.state(userId)
    const phases = state.phases as { id: string }[]
    expect(phases.map((phase) => phase.id)).toEqual([
      'pre_market',
      'intraday_check',
      'post_close',
      'evening_research',
      'weekly_monthly'
    ])
    expect(['pre_market', 'intraday_check', 'post_close', 'evening_research', 'weekly_monthly']).toContain(
      String(state.currentPhase)
    )
    expect(state.runsToday).toBe(0)
  })
})

describe('BackfillService asOf cutoff guards', () => {
  let store: Store
  let userId: number
  let ctx: ToolContext

  beforeAll(() => {
    const made = makeStore('asof')
    store = made.store
    userId = made.userId
    createDefaultAccount(store, userId)
    const inserted = store.db
      .prepare(
        'INSERT INTO intel_items (category, stock_code, stock_name, title, summary, published_at, created_at, signal_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('stock', 'sh603893', '示例芯片', '示例芯片 补录截止前的 A 级公告', '旧闻', '2026-03-01T10:00:00+08:00', nowIso(), 'A')
    store.db
      .prepare(
        'INSERT INTO intel_items (category, stock_code, stock_name, title, summary, published_at, created_at, signal_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('stock', 'sh603893', '示例芯片', '示例芯片 补录截止后的未来新闻', '未来信息', '2026-03-05T10:00:00+08:00', nowIso(), 'A')
    store.db
      .prepare(
        'INSERT INTO intel_items (category, stock_code, stock_name, title, summary, published_at, created_at, signal_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('stock', 'sh603893', '示例芯片', '示例芯片 可被单条读取的未来公告', '未来详情', '2026-03-06T10:00:00+08:00', nowIso(), 'A')
    const market = baseMarket()
    market.getKline = async () => ({
      code: 'sh603893',
      period: 'day',
      adjust: 1,
      source: 'local',
      candles: [
        { ts: Date.parse('2026-03-01T00:00:00+08:00'), time: '2026-03-01', open: 10, high: 11, low: 9, close: 10.5, volume: 1, amount: 1 },
        { ts: Date.parse('2026-03-02T00:00:00+08:00'), time: '2026-03-02', open: 10.5, high: 11.5, low: 10, close: 11, volume: 1, amount: 1 },
        { ts: Date.parse('2026-03-03T00:00:00+08:00'), time: '2026-03-03', open: 11, high: 12, low: 10.5, close: 11.8, volume: 1, amount: 1 },
        { ts: Date.parse('2026-03-04T00:00:00+08:00'), time: '2026-03-04', open: 11.8, high: 12.5, low: 11, close: 12, volume: 1, amount: 1 }
      ]
    })
    const trading = new TradingService(store, market as never)
    const performance = new PerformanceService(store)
    const brain = new BrainService(store, {
      vaultPath: path.join(made.dir, 'brain'),
      backupsDir: path.join(made.dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    ctx = {
      store,
      market: market as never,
      trading,
      performance,
      brain,
      userId,
      sessionId: 'asof-session',
      sessionMode: 'autonomous',
      asOf: '2026-03-02'
    }
    expect(inserted.changes).toBe(1)
  })

  afterAll(() => {
    store.close()
  })

  it('clamps future kline bars to the asOf close', async () => {
    const result = await executeTool('get_klines', { code: 'sh603893' }, ctx)
    const candles = (result.data as { candles: { ts: number }[] }).candles
    const cutoff = Date.parse('2026-03-02T23:59:59+08:00')
    expect(candles.length).toBe(2)
    expect(candles.every((candle) => candle.ts <= cutoff)).toBe(true)

    const narrowed = await executeTool('get_klines', { code: 'sh603893', endDate: '2026-03-01' }, ctx)
    expect((narrowed.data as { candles: unknown[] }).candles.length).toBe(1)
  })

  it('filters stock news, announcements and intel search to records on or before asOf', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          `cb(${JSON.stringify({
            result: {
              cmsArticleWebOld: [
                { date: '2026-03-01 10:00:00', title: '截止前新闻', content: '旧闻', mediaName: '测试', url: 'https://example.com/1' },
                { date: '2026-03-02 15:00:00', title: '截止日新闻', content: '当日', mediaName: '测试', url: 'https://example.com/2' },
                { date: '2026-03-04 09:00:00', title: '未来新闻', content: '未来', mediaName: '测试', url: 'https://example.com/3' }
              ]
            }
          })})`,
          { status: 200, headers: { 'Content-Type': 'text/plain' } }
        )
      )
    )
    const news = await executeTool('get_stock_news', { query: '示例芯片' }, ctx)
    const newsItems = news.data as { date: string; title: string }[]
    expect(newsItems.length).toBe(2)
    expect(newsItems.every((item) => item.date.slice(0, 10) <= '2026-03-02')).toBe(true)
    expect(newsItems.some((item) => item.title === '未来新闻')).toBe(false)

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: {
              list: [
                { art_code: 'A1', notice_date: '2026-03-01 00:00:00', title: '截止前公告' },
                { art_code: 'A2', notice_date: '2026-03-02 00:00:00', title: '截止日公告' },
                { art_code: 'A3', notice_date: '2026-03-05 00:00:00', title: '未来公告' }
              ]
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    )
    const announcements = await executeTool('get_announcements', { code: 'sh603893' }, ctx)
    const noticeItems = announcements.data as { date: string; title: string }[]
    expect(noticeItems.length).toBe(2)
    expect(noticeItems.every((item) => item.date <= '2026-03-02')).toBe(true)
    expect(noticeItems.some((item) => item.title === '未来公告')).toBe(false)

    const intel = await executeTool('search_intel', { query: '示例芯片' }, ctx)
    const intelItems = intel.data as { title: string; published_at: string }[]
    expect(intelItems.length).toBe(1)
    expect(intelItems[0].title).toBe('示例芯片 补录截止前的 A 级公告')

    const future = await executeTool('get_intel', { id: 3 }, ctx)
    expect(future.success).toBe(false)
    expect(future.text).toContain('晚于补录日期')
  })
})

describe('cognitive and rhythm HTTP API smoke', () => {
  let running: RunningServer
  let token = ''
  let base = ''

  async function req(pathname: string, options: RequestInit = {}): Promise<{ status: number; body: any }> {
    const headers = new Headers(options.headers || {})
    if (token) headers.set('Authorization', `Bearer ${token}`)
    if (options.body) headers.set('Content-Type', 'application/json')
    const res = await fetch(`${base}/api${pathname}`, { ...options, headers })
    const text = await res.text()
    let body: any = text
    try {
      body = JSON.parse(text)
    } catch {
      /* text */
    }
    return { status: res.status, body }
  }

  beforeAll(async () => {
    const dir = tempDir('cognitive-api')
    const resourcesDir = path.join(ROOT, 'resources')
    const config: AppConfig = {
      paths: {
        dataRoot: dir,
        dbPath: path.join(dir, 'kairoden-markets.db'),
        brainPath: path.join(dir, 'brain'),
        backupsDir: path.join(dir, 'backups'),
        logsDir: path.join(dir, 'logs'),
        secretPath: path.join(dir, 'secret.key'),
        resourcesDir,
        staticDir: path.join(ROOT, 'out/renderer'),
        seedDir: path.join(resourcesDir, 'seed'),
        brainTemplateDir: path.join(resourcesDir, 'brain_template')
      },
      appVersion: '3.0.0-test',
      isDev: true
    }
    running = await createServer(config, { port: 0 })
    base = running.url
    const setup = await req('/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'admin123', dataMode: 'empty', loadBrain: false })
    })
    expect(setup.status).toBe(200)
    token = String(setup.body.data.token)
  })

  afterAll(async () => {
    await running.close()
  })

  it('creates aide sessions and switches to mentor mode', async () => {
    const created = await req('/agent/sessions', {
      method: 'POST',
      body: JSON.stringify({ title: '协查会话', mode: 'aide' })
    })
    expect(created.status).toBe(200)
    expect(created.body.data.mode).toBe('aide')
    const id = String(created.body.data.id)
    const updated = await req(`/agent/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ mode: 'mentor' })
    })
    expect(updated.status).toBe(200)
    expect(updated.body.data.mode).toBe('mentor')
  })

  it('serves cockpit, theses, predictions, drift audit and scorecard', async () => {
    const cockpit = await req('/cockpit')
    expect(cockpit.status).toBe(200)
    expect(cockpit.body.data.phases.length).toBe(5)
    expect(cockpit.body.data.rhythm).toBeTruthy()

    const thesis = await req('/cognitive/theses', {
      method: 'POST',
      body: JSON.stringify({
        code: 'sh603893',
        name: '示例芯片',
        rating: '核心',
        track_beta: 'AIoT 芯片景气',
        moat_alpha: 'SoC 平台型龙头',
        falsifiers: '单季扣非连续两季下滑',
        change_type: 'init',
        reason: 'HTTP 层创建核心台账'
      })
    })
    expect(thesis.status).toBe(200)
    expect(thesis.body.data.thesis.code).toBe('sh603893')
    expect(thesis.body.data.thesis.version).toBe(1)

    const revisions = await req('/cognitive/revisions?code=sh603893')
    expect(revisions.status).toBe(200)
    expect(revisions.body.data.length).toBe(1)
    expect(revisions.body.data[0].change_type).toBe('init')

    const prediction = await req('/cognitive/predictions', {
      method: 'POST',
      body: JSON.stringify({
        target_code: 'sh603893',
        target_name: '示例芯片',
        claim: '三季报扣非净利润同比增速超过 40%',
        verify_metric: '扣非增速',
        falsify_condition: '低于 30%',
        verify_by: '2026-01-15'
      })
    })
    expect(prediction.status).toBe(200)
    expect(prediction.body.data.status).toBe('pending')

    const resolved = await req(`/cognitive/predictions/${prediction.body.data.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ status: 'hit', outcomeNote: '实际增长 52%，命中' })
    })
    expect(resolved.status).toBe(200)
    expect(resolved.body.data.status).toBe('hit')

    const drift = await req('/cognitive/drift-audit')
    expect(drift.status).toBe(200)
    expect(drift.body.data.totalThesisRevisions).toBeGreaterThanOrEqual(1)

    const scorecard = await req('/cognitive/scorecard')
    expect(scorecard.status).toBe(200)
    expect(scorecard.body.data.predictionStats.hit).toBe(1)
    expect(scorecard.body.data.month).toMatch(/^\d{4}-\d{2}$/)
  })

  it('runs brain cleanse and exposes rhythm state', async () => {
    const cleanse = await req('/brain/cleanse', { method: 'POST', body: JSON.stringify({}) })
    expect(cleanse.status).toBe(200)
    expect(cleanse.body.data.summary.ok).toBe(true)
    expect(cleanse.body.data.docs).toBeGreaterThan(0)

    const rhythm = await req('/rhythm/state')
    expect(rhythm.status).toBe(200)
    expect(rhythm.body.data.phases.length).toBe(5)
    expect(rhythm.body.data.state).toBeTruthy()
    expect(Array.isArray(rhythm.body.data.runs)).toBe(true)
  })
})
