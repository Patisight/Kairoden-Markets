import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { createUser, signToken } from '../src/server/auth'
import { createDefaultAccount } from '../src/server/migration'
import { BrainService } from '../src/server/brain'
import { cleanseAndMigrateBrain, isNoisyPriceIntel } from '../src/server/cleanse'
import { streamChat } from '../src/server/llm'
import type { ProviderConfig } from '../src/server/providers'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import type { ResearchDataPort } from '../src/server/tools'
import { nowIso } from '../src/server/util'

const ROOT = process.cwd()
const opened: Store[] = []

function tempDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-${name}-`))
}

function makeStore(name: string): { dir: string; store: Store; userId: number } {
  const dir = tempDir(name)
  const store = new Store(path.join(dir, 'test.db'))
  opened.push(store)
  const user = createUser(store, {
    username: `u${Date.now()}${Math.floor(Math.random() * 10000)}`,
    password: 'secret123',
    role: 'admin'
  })
  return { dir, store, userId: user.id }
}

afterEach(() => {
  vi.unstubAllGlobals()
  for (const store of opened.splice(0)) store.close()
})

const OPENAI_SSE = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'

function mockProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig & { apiKey: string } {
  return {
    id: 'mock-provider',
    name: 'Mock Provider',
    preset: 'custom',
    protocol: 'openai',
    baseUrl: 'https://mock.local/v1',
    model: 'mock-model',
    subModel: '',
    temperature: 0,
    maxTokens: 8192,
    contextWindow: 32000,
    apiKeyEnc: '',
    enabled: true,
    sessionId: '',
    ...overrides,
    apiKey: 'test-key'
  }
}

function stubLLMFetch(): { bodies: Record<string, unknown>[]; urls: string[] } {
  const bodies: Record<string, unknown>[] = []
  const urls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: unknown }) => {
      const url = String(input)
      urls.push(url)
      bodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>)
      return new Response(OPENAI_SSE, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      })
    })
  )
  return { bodies, urls }
}

describe('LLM max_tokens bounds', () => {
  it('clamps OpenAI chat completions payloads to [512, 32768]', async () => {
    const { bodies, urls } = stubLLMFetch()
    const provider = mockProvider({ protocol: 'openai', maxTokens: 384000 })

    const base = await streamChat(provider, [{ role: 'user', content: 'ping' }], [], {})
    expect(base.content).toBe('ok')
    expect(urls[urls.length - 1]).toContain('/chat/completions')
    expect(bodies[bodies.length - 1].max_tokens).toBe(32768)
    expect(Number(bodies[bodies.length - 1].max_tokens)).toBeLessThanOrEqual(32768)
    expect(Number(bodies[bodies.length - 1].max_tokens)).toBeGreaterThanOrEqual(512)

    await streamChat(provider, [{ role: 'user', content: 'ping' }], [], { maxTokens: 128 })
    expect(bodies[bodies.length - 1].max_tokens).toBe(512)

    await streamChat(provider, [{ role: 'user', content: 'ping' }], [], { maxTokens: 384000 })
    expect(bodies[bodies.length - 1].max_tokens).toBe(32768)

    await streamChat(mockProvider({ protocol: 'openai', maxTokens: 4000 }), [{ role: 'user', content: 'ping' }], [], {})
    expect(bodies[bodies.length - 1].max_tokens).toBe(4000)
  })
})

describe('cleanseAndMigrateBrain v2 closure', () => {
  it('regrades intel, settles legacy evaluations, archives backfill v1 and trims oversized theses idempotently', () => {
    const { dir, store, userId } = makeStore('v3-cleanse')
    const brain = new BrainService(store, {
      vaultPath: path.join(dir, 'brain'),
      backupsDir: path.join(dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    brain.init()
    const now = nowIso()
    store.db
      .prepare('INSERT OR REPLACE INTO stock_meta (code, name, market, industry, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('sh603893', '示例芯片', 'sh', '半导体', now)

    const insIntel = store.db.prepare(
      'INSERT INTO intel_items (category, stock_code, stock_name, sector, title, summary, published_at, created_at, signal_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    insIntel.run(
      'stock',
      'sh603893',
      '示例芯片',
      '半导体',
      '示例芯片发布2026年三季报公告，扣非净利润同比增长52%',
      '公司公告披露三季报业绩，收入与现金流同步改善。',
      '2026-11-09T18:00:00+08:00',
      now,
      'A'
    )
    insIntel.run(
      'stock',
      'sh603893',
      '示例芯片',
      '半导体',
      '示例芯片 11/9 收 212.00',
      '收盘价播报，无新增基本面信息。',
      '2026-11-09T15:00:00+08:00',
      now,
      'A'
    )
    insIntel.run(
      'stock',
      'sh603893',
      '示例芯片',
      '半导体',
      '两融余额连续三日回升',
      '融资融券杠杆资金的短期状态播报。',
      '2026-11-10T15:00:00+08:00',
      now,
      'A'
    )
    insIntel.run(
      'stock',
      'sh603893',
      '示例芯片',
      '半导体',
      '今日大涨还是回调？资深股民情绪两极分化',
      '盘后情绪化评论，缺少可操作事实。',
      '2026-11-10T20:00:00+08:00',
      now,
      'A'
    )
    expect(isNoisyPriceIntel('示例芯片 11/9 收 212.00')).toBe(true)
    expect(isNoisyPriceIntel('两融余额连续三日回升')).toBe(true)
    expect(isNoisyPriceIntel('今日大涨还是回调？资深股民情绪两极分化')).toBe(false)

    const insEval = store.db.prepare(
      'INSERT INTO stock_evaluations (stock_code, stock_name, eval_date, overall_eval, rating, approval_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    insEval.run('sh603893', '示例芯片', '2026-11-15', '旧版待审评价', '观察', 'pending', now, now)
    insEval.run('sh603893', '示例芯片', '2026-12-05', '新版待审评价', '观察', 'pending', now, now)

    brain.write(
      'journal/diary/2026/11/2026-11-24.md',
      '---\ntype: diary\ntitle: 2026-11-24 补录日记\nupdated: 2026-11-24\n---\n\n# 2026-11-24 补录日记\n\n历史补录：旧版条款缺陷自审记录。\n',
      userId,
      { mode: 'create', checkDuplicate: false }
    )
    brain.write(
      'journal/diary/2026/11/2026-11-25.md',
      '---\ntype: diary\ntitle: 2026-11-25 v3 补录日记\nupdated: 2026-11-25\n---\n\n# 2026-11-25 v3 补录日记\n\nv3拟真补录：按真实时点重建的投研日记。\n',
      userId,
      { mode: 'create', checkDuplicate: false }
    )
    brain.write(
      'journal/heartbeat/2026/12/2026-12-01.md',
      '---\ntype: heartbeat\ntitle: 2026-12-01 心跳补录\nupdated: 2026-12-01\n---\n\n# 2026-12-01 心跳补录\n\n历史补录：条款合规检查的旧版心跳记录。\n',
      userId,
      { mode: 'create', checkDuplicate: false }
    )

    const thesisSections = ['# 示例芯片\n\n核心结论：SoC 平台型龙头，AIoT 景气度与客户结构决定阿尔法。']
    for (let i = 1; i <= 70; i++) {
      thesisSections.push(`## 历史推演 ${i}\n\n${'基本面与估值交叉验证，跟踪产能、订单与毛利率变化。'.repeat(18)}`)
    }
    thesisSections.push('## 最新推演与验证\n\n最新结论：三季报扣非高增，等待估值回落后的分批机会。')
    const oversizedThesis = `---\ntype: thesis\ncode: sh603893\nname: 示例芯片\nrating: 核心\nstatus: 核心持仓\nupdated: 2026-11-30\ntags: [芯片, SoC]\n---\n\n${thesisSections.join('\n\n')}`
    expect(Buffer.byteLength(oversizedThesis)).toBeGreaterThan(27 * 1024)
    brain.write('theses/示例芯片.md', oversizedThesis, userId, { mode: 'create', checkDuplicate: false })
    const thesisPath = path.join(brain.vaultPath, 'theses/示例芯片.md')
    const originalThesisBytes = fs.statSync(thesisPath).size

    const report = cleanseAndMigrateBrain(store, brain)
    expect(report.ok).toBe(true)
    expect(report.noisyIntelArchived).toBe(2)
    expect(report.cGradeIntelMarked).toBeGreaterThanOrEqual(1)
    expect(report.legacyEvaluationsSettled).toBe(1)
    expect(report.backfillV1Archived).toBeGreaterThanOrEqual(1)
    expect(report.thesesTrimmed).toBe(1)

    const intel = store.db
      .prepare('SELECT title, signal_grade, deleted_at FROM intel_items ORDER BY id')
      .all() as { title: string; signal_grade: string; deleted_at: string | null }[]
    const announcement = intel.find((row) => row.title.includes('三季报公告'))
    expect(announcement?.deleted_at).toBeNull()
    expect(announcement?.signal_grade).toBe('A')
    const priceChatter = intel.find((row) => row.title === '示例芯片 11/9 收 212.00')
    const marginChatter = intel.find((row) => row.title === '两融余额连续三日回升')
    for (const noisy of [priceChatter, marginChatter]) {
      expect(noisy?.deleted_at).not.toBeNull()
      expect(noisy?.signal_grade).toBe('B')
    }
    const commentary = intel.find((row) => row.title.includes('情绪两极分化'))
    expect(commentary?.deleted_at).toBeNull()
    expect(commentary?.signal_grade).toBe('C')

    const evaluations = store.db
      .prepare('SELECT eval_date, approval_status, approve_comment FROM stock_evaluations ORDER BY eval_date')
      .all() as { eval_date: string; approval_status: string; approve_comment: string | null }[]
    expect(evaluations.find((row) => row.eval_date === '2026-11-15')?.approval_status).toBe('approved')
    expect(evaluations.find((row) => row.eval_date === '2026-11-15')?.approve_comment).toContain('历史评价自动归档发布')
    expect(evaluations.find((row) => row.eval_date === '2026-12-05')?.approval_status).toBe('pending')

    const archiveBackfillDir = path.join(brain.vaultPath, 'journal/archive/backfill-v1-2026-1124-1203')
    expect(fs.existsSync(path.join(brain.vaultPath, 'journal/diary/2026/11/2026-11-24.md'))).toBe(false)
    expect(fs.readFileSync(path.join(archiveBackfillDir, 'diary-2026-11-24.md'), 'utf8')).toContain('历史补录')
    expect(fs.existsSync(path.join(brain.vaultPath, 'journal/diary/2026/11/2026-11-25.md'))).toBe(true)
    expect(fs.existsSync(path.join(archiveBackfillDir, 'diary-2026-11-25.md'))).toBe(false)
    expect(fs.existsSync(path.join(brain.vaultPath, 'journal/heartbeat/2026/12/2026-12-01.md'))).toBe(false)
    expect(fs.existsSync(path.join(archiveBackfillDir, 'heartbeat-2026-12-01.md'))).toBe(true)

    const archiveThesis = path.join(brain.vaultPath, 'journal/archive/theses/示例芯片-history.md')
    expect(fs.existsSync(archiveThesis)).toBe(true)
    expect(fs.statSync(archiveThesis).size).toBe(originalThesisBytes)
    const trimmedThesis = brain.read('theses/示例芯片.md')
    expect(trimmedThesis.bytes).toBeLessThan(originalThesisBytes)
    expect(trimmedThesis.bytes).toBeLessThanOrEqual(26 * 1024)
    expect(trimmedThesis.raw).toContain('# 示例芯片')
    expect(trimmedThesis.raw).toContain('## 最新推演与验证')
    expect(trimmedThesis.raw).toContain('journal/archive/theses/示例芯片-history')

    const second = cleanseAndMigrateBrain(store, brain)
    expect(second.ok).toBe(true)
    expect(second.noisyIntelArchived).toBe(0)
    expect(second.cGradeIntelMarked).toBe(0)
    expect(second.legacyEvaluationsSettled).toBe(0)
    expect(second.backfillV1Archived).toBe(0)
    expect(second.thesesTrimmed).toBe(0)
  }, 20000)
})

describe('cognitive workbench HTTP closure', () => {
  let running: RunningServer
  let token = ''
  let base = ''
  let userId = 0
  const inspectPayload = {
    revenue: {
      code: 'sh603893',
      reportDate: '2026-09-30',
      reportDates: ['2026-09-30'],
      byProduct: [{ name: '智能应用处理器', revenue: 100, ratioPct: 82.5 }],
      byIndustry: [],
      byRegion: [],
      businessScope: 'SoC 芯片设计',
      commentary: 'stub revenue',
      topSegmentRatioPct: 82.5,
      purityNote: 'stub purity'
    },
    flags: {
      code: 'sh603893',
      latestReportDate: '2026-09-30',
      alerts: [{ key: 'stub-alert', level: 'info', text: 'stub flag' }],
      flags: [],
      periods: []
    },
    valuation: {
      code: 'sh603893',
      name: '示例芯片',
      price: 212,
      peTtm: 88.8,
      pb: 12.3,
      peers: [{ code: 'sh600000', name: 'stub peer' }],
      notes: ['stub valuation']
    },
    announcements: [
      {
        artCode: 'STUB-1',
        date: '2026-12-05',
        title: '示例芯片 stub 公告',
        column: '公告',
        detailApiUrl: 'https://example.invalid/detail',
        sourceUrl: 'https://example.invalid/source'
      }
    ]
  }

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
      body = text
    }
    return { status: res.status, body }
  }

  beforeAll(async () => {
    const dir = tempDir('v3-http')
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
    const user = createUser(running.ctx.store, {
      username: `v3${Date.now()}`,
      password: 'secret123',
      role: 'admin'
    })
    userId = user.id
    token = signToken(user, running.ctx.secret)
    const researchStub: ResearchDataPort = {
      getRevenueBreakdown: async () => inspectPayload.revenue as never,
      getStepZeroRedFlags: async () => inspectPayload.flags as never,
      getValuationAndPeers: async () => inspectPayload.valuation as never,
      listAnnouncements: async () => inspectPayload.announcements as never,
      getAnnouncementDetail: async () => ({}) as never,
      searchWeb: async () => []
    }
    running.ctx.researchData = researchStub
  })

  afterAll(async () => {
    await running.close()
  })

  it('POST /api/cognitive/theses upserts and syncs the thesis markdown', async () => {
    const res = await req('/cognitive/theses', {
      method: 'POST',
      body: JSON.stringify({
        code: 'sh603893',
        name: '示例芯片',
        rating: '核心',
        track_beta: 'AIoT 芯片景气',
        moat_alpha: 'SoC 平台型龙头与客户粘性',
        valuation_ruler: 'PE 30-45x 历史分位',
        key_catalysts: '旗舰新品放量与汽车电子定点',
        falsifiers: '单季扣非连续两季下滑',
        target_pct: 12,
        change_type: 'init',
        reason: 'HTTP 层创建核心认知台账'
      })
    })
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.data.revised).toBe(true)
    expect(res.body.data.thesis.code).toBe('sh603893')
    expect(res.body.data.thesis.version).toBe(1)

    const doc = running.ctx.brain.read('theses/示例芯片.md')
    expect(doc.raw).toContain('示例芯片（sh603893）')
    expect(doc.raw).toContain('AIoT 芯片景气')
    expect(doc.raw).toContain('单季扣非连续两季下滑')
  })

  it('GET /api/stock/:code/cognitive returns the full cognitive envelope', async () => {
    const res = await req('/stock/sh603893/cognitive')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    const data = res.body.data
    expect(data.code).toBe('sh603893')
    expect(data.thesis.code).toBe('sh603893')
    expect(data.thesis.rating).toBe('核心')
    expect(Array.isArray(data.revisions)).toBe(true)
    expect(data.revisions.length).toBeGreaterThanOrEqual(1)
    for (const key of ['thesis', 'revisions', 'cases', 'predictions', 'aSignals']) {
      expect(data).toHaveProperty(key)
    }
  })

  it('POST /api/stock/:code/inspect returns deterministic researchData payloads', async () => {
    const res = await req('/stock/sh603893/inspect', { method: 'POST', body: JSON.stringify({}) })
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    const data = res.body.data
    expect(data.code).toBe('sh603893')
    expect(data.revenueBreakdown).toEqual(inspectPayload.revenue)
    expect(data.stepZeroRedFlags).toEqual(inspectPayload.flags)
    expect(data.valuationAndPeers).toEqual(inspectPayload.valuation)
    expect(data.announcements).toEqual(inspectPayload.announcements)
  })

  it('GET /api/positions/cognitive joins holdings, theses, intel and due predictions', async () => {
    const store = running.ctx.store
    const accountId = createDefaultAccount(store, userId, 'v3 闭环模拟盘', 1_000_000)
    const now = nowIso()
    store.db
      .prepare(
        'INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(accountId, userId, 'sh603893', '示例芯片', 1000, 1000, 100, 250000, 150000, 150, now, 'manual')
    running.ctx.cognitive.addPrediction({
      createdDate: '2026-11-01',
      targetCode: 'sh603893',
      targetName: '示例芯片',
      claim: '三季报扣非净利润同比增速超过 40%',
      verifyMetric: '扣非同比增速',
      falsifyCondition: '扣非同比增速低于 30%',
      verifyBy: '2026-11-20'
    })
    running.ctx.cognitive.addPrediction({
      createdDate: '2026-11-01',
      targetCode: 'sh603893',
      targetName: '示例芯片',
      claim: '明年旗舰新品按期量产',
      verifyMetric: '量产节点',
      falsifyCondition: '延期超过一个季度',
      verifyBy: '2099-01-01'
    })
    const insIntel = store.db.prepare(
      'INSERT INTO intel_items (category, stock_code, stock_name, title, summary, published_at, created_at, signal_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    insIntel.run(
      'stock',
      'sh603893',
      '示例芯片',
      '示例芯片发布三季报公告，扣非净利润同比增长52%',
      '业绩公告',
      '2026-12-01T18:00:00+08:00',
      now,
      'A'
    )
    insIntel.run(
      'stock',
      'sh603893',
      '示例芯片',
      '示例芯片公告：新一代 SoC 量产订单落地',
      '公司公告订单进展',
      '2026-12-05T18:00:00+08:00',
      now,
      'A'
    )

    const res = await req('/positions/cognitive')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    const data = res.body.data
    expect(data.totalAssets).toBe(1_250_000)
    const entry = data.byCode.sh603893
    expect(entry).toBeTruthy()
    expect(entry.actualPct).toBe(20)
    expect(entry.thesis.code).toBe('sh603893')
    expect(entry.thesis.rating).toBe('核心')
    expect(entry.latestSignal.title).toBe('示例芯片公告：新一代 SoC 量产订单落地')
    expect(entry.duePredictionsCount).toBe(1)
  })

  it('POST /api/mentor/exchange stages without writing and promotes on adoption', async () => {
    const staged = await req('/mentor/exchange', {
      method: 'POST',
      body: JSON.stringify({
        sessionId: 'v3-mentor',
        userInsight: '真正的风险来自认知盲区，而不是波动本身',
        aiStance: 'partial',
        aiResponse: '认同盲区风险，但波动率对仓位约束同样可以量化',
        evidenceUsed: ['journal/case-v3.md'],
        adoptAsPrinciple: false
      })
    })
    expect(staged.status).toBe(200)
    expect(staged.body.data.status).toBe('staged')
    expect(staged.body.data.principle_path).toBeNull()
    expect(() => running.ctx.brain.read('system/mentor-principles.md')).toThrow()

    const adopted = await req('/mentor/exchange', {
      method: 'POST',
      body: JSON.stringify({
        sessionId: 'v3-mentor',
        userInsight: '持仓纪律优先于短期预测的胜负',
        aiStance: 'agree',
        aiResponse: '以证伪线和仓位计划约束交易，可降低情绪化追涨杀跌',
        evidenceUsed: ['journal/case-v3.md', 'identity/lessons.md'],
        adoptAsPrinciple: true
      })
    })
    expect(adopted.status).toBe(200)
    expect(adopted.body.data.status).toBe('adopted')
    expect(adopted.body.data.principle_path).toBe('system/mentor-principles.md')
    const principles = running.ctx.brain.read('system/mentor-principles.md')
    expect(principles.raw).toContain('持仓纪律优先于短期预测的胜负')
    expect(principles.raw).toContain('以证伪线和仓位计划约束交易')
  })

  it('GET /api/aide/drafts returns excerpted draft metadata', async () => {
    const content =
      '---\ntype: insight\ntitle: Aide 闭环草稿\nupdated: 2026-12-06\n---\n\n# Aide 闭环草稿\n\n这是协查沙盒交付的示例草稿正文，用于验证草稿箱元数据与摘要。\n'
    running.ctx.brain.write('insights/aide/sample-check.md', content, userId, {
      mode: 'create',
      checkDuplicate: false
    })
    running.ctx.brain.reindex()

    const res = await req('/aide/drafts')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    const rows = res.body.data as { path: string; title: string; doc_id: string; excerpt: string }[]
    expect(Array.isArray(rows)).toBe(true)
    const draft = rows.find((row) => row.path === 'insights/aide/sample-check.md')
    expect(draft).toBeTruthy()
    expect(draft?.title).toBe('Aide 闭环草稿')
    expect(draft?.doc_id).toBeTruthy()
    expect(draft?.excerpt).toContain('协查沙盒交付')
  })

  it('POST /api/rhythm/toggle persists enabled state and next wake time', async () => {
    const enabled = await req('/rhythm/toggle', { method: 'POST', body: JSON.stringify({ enabled: true }) })
    expect(enabled.status).toBe(200)
    expect(enabled.body.ok).toBe(true)
    expect(enabled.body.data.enabled).toBe(true)
    expect(enabled.body.data.nextWakeAt).toBeTruthy()
    expect(Date.parse(enabled.body.data.nextWakeAt)).toBeGreaterThan(Date.now())
    const onRow = running.ctx.store.db
      .prepare('SELECT enabled, next_wake_at FROM heartbeat_state WHERE user_id = ?')
      .get(userId) as { enabled: number; next_wake_at: string | null }
    expect(onRow.enabled).toBe(1)
    expect(onRow.next_wake_at).toBe(enabled.body.data.nextWakeAt)

    const disabled = await req('/rhythm/toggle', { method: 'POST', body: JSON.stringify({ enabled: false }) })
    expect(disabled.status).toBe(200)
    expect(disabled.body.data.enabled).toBe(false)
    expect(disabled.body.data.nextWakeAt).toBeNull()
    const offRow = running.ctx.store.db
      .prepare('SELECT enabled, next_wake_at FROM heartbeat_state WHERE user_id = ?')
      .get(userId) as { enabled: number; next_wake_at: string | null }
    expect(offRow.enabled).toBe(0)
    expect(offRow.next_wake_at).toBeNull()
  })

  it('POST /api/agent/sessions/:id/stream survives client disconnect and reconnects cleanly via /events', async () => {
    let phase = 0
    let releaseSecondChunk!: () => void
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve
    })
    let firstChunkSent!: () => void
    const firstChunkAck = new Promise<void>((resolve) => {
      firstChunkSent = resolve
    })

    const mockLlm = http.createServer((_req, res) => {
      phase += 1
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      if (phase === 1) {
        res.write('data: {"choices":[{"delta":{"role":"assistant","content":"正在进行反方论证："}}]}\n\n')
        firstChunkSent()
        void secondChunkGate.then(() => {
          res.write('data: {"choices":[{"delta":{"content":"核心风险已验证完毕。"}}]}\n\n')
          res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
          res.write('data: [DONE]\n\n')
          res.end()
        })
        return
      }
      res.write('data: {"choices":[{"delta":{"role":"assistant","content":"（备选）"}}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()))
    const addr = mockLlm.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    const prevProvider = running.ctx.providers.get()
    const mockProvider = running.ctx.providers.add({
      name: 'MockDetachLlm',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-detach',
      apiKey: 'test-key'
    })
    running.ctx.providers.setActive(mockProvider.id)

    try {
      const created = await req('/agent/sessions', {
        method: 'POST',
        body: JSON.stringify({ title: '断线重连验证', mode: 'autonomous' })
      })
      expect(created.status).toBe(200)
      const sessionId = created.body.data.id as string

      // 1) Start SSE stream and abort the HTTP client right after first chunk arrives (simulates navigating away).
      const streamAc = new AbortController()
      const streamRes = await fetch(`${base}/api/agent/sessions/${sessionId}/stream`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ content: '请做反方论证', mode: 'autonomous' }),
        signal: streamAc.signal
      })
      expect(streamRes.status).toBe(200)
      await firstChunkAck
      const reader1 = streamRes.body!.getReader()
      const decoder1 = new TextDecoder()
      let gotPartial = false
      while (!gotPartial) {
        const { done, value } = await reader1.read()
        if (done) break
        const text = decoder1.decode(value, { stream: true })
        if (text.includes('正在进行反方论证：')) gotPartial = true
      }
      expect(gotPartial).toBe(true)
      streamAc.abort()

      // Give server event loop a tick after socket close, confirm agent run is STILL running in backend.
      await new Promise((r) => setTimeout(r, 40))
      const listDuring = await req('/agent/sessions')
      expect(listDuring.status).toBe(200)
      const listRow = (listDuring.body.data as { id: string; running?: boolean }[]).find((s) => s.id === sessionId)
      expect(listRow?.running).toBe(true)

      const msgDuring = await req(`/agent/sessions/${sessionId}/messages`)
      expect(msgDuring.status).toBe(200)
      expect(msgDuring.body.data.running).toBe(true)
      expect(msgDuring.body.data.liveState?.streamText).toContain('正在进行反方论证：')

      // 2) Reconnect via GET /events while running -> expects snapshot first, then remaining live deltas until done.
      const eventsRes = await fetch(`${base}/api/agent/sessions/${sessionId}/events`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      expect(eventsRes.status).toBe(200)
      const reader2 = eventsRes.body!.getReader()
      const decoder2 = new TextDecoder()
      let buf = ''
      const events: { type: string; text?: string; status?: string; meta?: Record<string, any> }[] = []
      const drainAvailable = async (until: () => boolean): Promise<void> => {
        while (!until()) {
          const { done, value } = await reader2.read()
          if (done) break
          buf += decoder2.decode(value, { stream: true })
          let idx: number
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const raw = buf.slice(0, idx)
            buf = buf.slice(idx + 2)
            for (const line of raw.split('\n')) {
              if (line.startsWith('data:')) events.push(JSON.parse(line.slice(5).trim()))
            }
          }
        }
      }
      await drainAvailable(() => events.some((e) => e.type === 'snapshot'))
      expect(events[0]?.type).toBe('snapshot')
      expect(events[0]?.meta?.running).toBe(true)
      expect(String(events[0]?.meta?.liveState?.streamText || '')).toContain('正在进行反方论证：')

      // 3) Release backend LLM completion and verify reconnected client receives completion cleanly.
      releaseSecondChunk()
      await drainAvailable(() => false)
      const doneEvent = events.find((e) => e.type === 'done')
      expect(doneEvent).toBeTruthy()
      expect(doneEvent?.status).toBe('done')
      const liveReattachedText = events
        .filter((e) => e.type === 'delta')
        .map((e) => e.text || '')
        .join('')
      expect(liveReattachedText).toContain('核心风险已验证完毕。')

      // 4) Confirm final persisted messages in DB match full answer and running flag is cleared.
      const msgAfter = await req(`/agent/sessions/${sessionId}/messages`)
      expect(msgAfter.status).toBe(200)
      expect(msgAfter.body.data.running).toBe(false)
      expect(msgAfter.body.data.liveState).toBeNull()
      const assistantMsgs = (msgAfter.body.data.messages as { role: string; content: string }[]).filter(
        (m) => m.role === 'assistant'
      )
      expect(assistantMsgs.at(-1)?.content).toBe('正在进行反方论证：核心风险已验证完毕。')
    } finally {
      if (prevProvider) running.ctx.providers.setActive(prevProvider.id)
      running.ctx.providers.remove(mockProvider.id)
      mockLlm.closeAllConnections?.()
      await new Promise<void>((resolve) => mockLlm.close(() => resolve()))
    }
  })

  it('POST /api/agent/sessions/:id/stop still aborts detached run and persists stop placeholder', async () => {
    let providerReqStarted!: () => void
    const reqStarted = new Promise<void>((resolve) => {
      providerReqStarted = resolve
    })
    let finishHangingRes: (() => void) | null = null

    const mockLlm = http.createServer((reqNode, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      })
      res.flushHeaders()
      providerReqStarted()
      finishHangingRes = () => {
        if (!res.writableEnded) res.end()
      }
      reqNode.on('close', () => {
        if (!res.writableEnded) res.end()
      })
    })
    await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()))
    const addr = mockLlm.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    const prevProvider = running.ctx.providers.get()
    const mockProvider = running.ctx.providers.add({
      name: 'MockStopLlm',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-stop',
      apiKey: 'test-key'
    })
    running.ctx.providers.setActive(mockProvider.id)

    try {
      const created = await req('/agent/sessions', {
        method: 'POST',
        body: JSON.stringify({ title: '手动停止验证', mode: 'autonomous' })
      })
      const sessionId = created.body.data.id as string

      const ac = new AbortController()
      void fetch(`${base}/api/agent/sessions/${sessionId}/stream`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '开始长耗时调研', mode: 'autonomous' }),
        signal: ac.signal
      }).catch(() => {})

      await reqStarted
      ac.abort()
      await new Promise((r) => setTimeout(r, 30))

      const stopRes = await req(`/agent/sessions/${sessionId}/stop`, { method: 'POST' })
      expect(stopRes.status).toBe(200)
      expect(stopRes.body.ok).toBe(true)

      // Poll until run finalizes cleanly in DB
      let stopped = false
      let lastContent = ''
      for (let i = 0; i < 30; i += 1) {
        const res = await req(`/agent/sessions/${sessionId}/messages`)
        if (!res.body.data.running) {
          stopped = true
          const assistantMsgs = (res.body.data.messages as { role: string; content: string }[]).filter(
            (m) => m.role === 'assistant'
          )
          lastContent = assistantMsgs.at(-1)?.content || ''
          break
        }
        await new Promise((r) => setTimeout(r, 30))
      }
      expect(stopped).toBe(true)
      expect(lastContent).toBe('（已手动停止生成）')
    } finally {
      finishHangingRes?.()
      if (prevProvider) running.ctx.providers.setActive(prevProvider.id)
      running.ctx.providers.remove(mockProvider.id)
      mockLlm.closeAllConnections?.()
      await new Promise<void>((resolve) => mockLlm.close(() => resolve()))
    }
  })

  it('streamChat recovers automatically from mid-stream terminated drop and SSE 503 error chunks', { timeout: 15000 }, async () => {
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        call += 1
        if (call === 1) {
          // Attempt 1 delivers partial chunk first, then drops mid-stream on subsequent read
          let step = 0
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              step += 1
              if (step === 1) {
                controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"部分草稿"}}]}\n\n'))
                return
              }
              controller.error(new TypeError('terminated'))
            }
          })
          return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        if (call === 2) {
          // Attempt 2 returns SSE JSON error frame with code 503
          return new Response('data: {"error":{"message":"upstream overloaded","code":503}}\n\ndata: [DONE]\n\n', {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          })
        }
        return new Response('data: {"choices":[{"delta":{"content":"恢复后的完整分析"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' }
        })
      })
    )

    const resets: number[] = []
    const retries: number[] = []
    const deltas: string[] = []
    const res = await streamChat(mockProvider({ protocol: 'openai' }), [{ role: 'user', content: 'test' }], [], {
      onText: (d) => deltas.push(d),
      onReset: (chars) => resets.push(chars),
      onRetry: (attempt) => retries.push(attempt)
    })

    expect(call).toBe(3)
    expect(res.content).toBe('恢复后的完整分析')
    expect(resets).toEqual([4])
    expect(retries).toEqual([1, 2])
    expect(deltas).toEqual(['部分草稿', '恢复后的完整分析'])
  })

  it('multi-step agent failure persists actual error reason instead of duplicating earlier step text', async () => {
    let turn = 0
    const mockLlm = http.createServer((_req, res) => {
      turn += 1
      if (turn === 1) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write('data: {"choices":[{"delta":{"role":"assistant","content":"前置检索说明"}}]}\n\n')
        res.write(
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_portfolio","arguments":"{}"}}]}}]}\n\n'
        )
        res.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad upstream payload' } }))
    })
    await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()))
    const addr = mockLlm.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    const prevProvider = running.ctx.providers.get()
    const mockProvider = running.ctx.providers.add({
      name: 'MockFailStepLlm',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-fail',
      apiKey: 'test-key'
    })
    running.ctx.providers.setActive(mockProvider.id)

    try {
      const created = await req('/agent/sessions', {
        method: 'POST',
        body: JSON.stringify({ title: '失败原因落盘验证', mode: 'autonomous' })
      })
      const sessionId = created.body.data.id as string
      const result = await running.ctx.agent.run({
        userId,
        sessionId,
        input: '检查持仓后输出结论'
      })
      expect(result.status).toBe('error')

      const msgRes = await req(`/agent/sessions/${sessionId}/messages`)
      expect(msgRes.status).toBe(200)
      const assistantMsgs = (
        msgRes.body.data.messages as { role: string; content: string; status: string; error?: string | null }[]
      ).filter((m) => m.role === 'assistant')
      expect(assistantMsgs.length).toBe(2)
      expect(assistantMsgs[0]?.content).toBe('前置检索说明')
      expect(assistantMsgs[1]?.status).toBe('failed')
      expect(assistantMsgs[1]?.error).toContain('400')
      expect(assistantMsgs[1]?.content).toContain('（生成失败）')
      expect(assistantMsgs[1]?.content).not.toContain('前置检索说明')
    } finally {
      if (prevProvider) running.ctx.providers.setActive(prevProvider.id)
      running.ctx.providers.remove(mockProvider.id)
      mockLlm.closeAllConnections?.()
      await new Promise<void>((resolve) => mockLlm.close(() => resolve()))
    }
  })
})
