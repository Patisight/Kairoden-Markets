import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import iconv from 'iconv-lite'
import yazl from 'yazl'
import { Store } from '../src/server/db'
import { createUser } from '../src/server/auth'
import { migrateOldDatabase } from '../src/server/migration'
import { TradingService, cashOf } from '../src/server/trading'
import { PerformanceService } from '../src/server/performance'
import { tradingTools } from '../src/server/tools/tradingTools'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import { money, nowIso, sha256, today } from '../src/server/util'

const ROOT = process.cwd()
const tempDirs: string[] = []

function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-v4-${name}-`))
  tempDirs.push(dir)
  return dir
}

function user(store: Store, label: string): number {
  const safe = label.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 12) || 'u'
  return createUser(store, {
    username: `${safe}${Date.now()}${Math.floor(Math.random() * 100000)}`.slice(0, 32),
    password: 'secret123',
    role: 'admin'
  }).id
}

function insertAccount(store: Store, userId: number, type: 'simulated' | 'real_record', name: string, capital: number): number {
  const now = nowIso()
  return Number(
    store.db
      .prepare(
        'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, frozen_capital, manual_cash, strategy, status, readonly, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        userId,
        name,
        type,
        capital,
        capital,
        type === 'simulated' ? 'ai_auto' : 'record_only',
        'active',
        type === 'real_record' ? 1 : 0,
        type === 'real_record' ? '只读记录账户，不参与自动交易' : '',
        now,
        now
      ).lastInsertRowid
  )
}

function fakeMarket(): Record<string, unknown> {
  return {
    getQuote: async (code: string) => ({
      code,
      name: '测试股份',
      price: 10,
      prevClose: 10,
      open: 10,
      high: 10,
      low: 10,
      change: 0,
      changePct: 0,
      volume: 0,
      amount: 0,
      turnover: null,
      pe: null,
      pb: null,
      marketCap: null,
      time: nowIso(),
      source: 'local',
      stale: false
    }),
    getQuotes: async () => [],
    indices: async () => [],
    getKline: async () => ({ code: 'sh000001', period: 'day', adjust: 1, source: 'local', candles: [] })
  }
}

function seedKline(store: Store, code: string, date: string, close: number): void {
  const ts = Date.parse(`${date}T00:00:00+08:00`)
  store.db
    .prepare(
      'INSERT OR REPLACE INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(code, 'day', ts, close, close, close, close, 1, 1)
}

function insertTradeRow(
  store: Store,
  row: {
    accountId: number
    userId: number
    code: string
    name?: string
    direction: 'buy' | 'sell'
    quantity: number
    price: number
    pnl?: number
    pnlPct?: number
    date: string
    costBasis?: number
  }
): number {
  const amount = money(row.quantity * row.price)
  const tradedAt = `${row.date}T10:00:00+08:00`
  return Number(
    store.db
      .prepare(
        'INSERT INTO trades (account_id, user_id, order_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, strategy, reason, falsification, position_plan, traded_at, trade_date) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)'
      )
      .run(
        row.accountId,
        row.userId,
        row.code,
        row.name || row.code,
        row.direction,
        row.quantity,
        money(row.price),
        amount,
        amount,
        money(row.direction === 'buy' ? -amount : amount),
        money(row.pnl ?? 0),
        money(row.pnlPct ?? 0),
        money(row.costBasis ?? amount),
        'seed',
        'seed',
        tradedAt,
        row.date
      ).lastInsertRowid
  )
}

function insertPositionRow(
  store: Store,
  row: {
    accountId: number
    userId: number
    code: string
    name?: string
    quantity: number
    avgCost: number
    price: number
  }
): void {
  const mv = money(row.quantity * row.price)
  const cost = money(row.quantity * row.avgCost)
  store.db
    .prepare(
      'INSERT OR REPLACE INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      row.accountId,
      row.userId,
      row.code,
      row.name || row.code,
      row.quantity,
      row.quantity,
      money(row.avgCost),
      mv,
      money(mv - cost),
      cost ? money(((mv - cost) / cost) * 100) : 0,
      nowIso(),
      'manual'
    )
}

interface ServiceEnv {
  dir: string
  store: Store
  userId: number
  simId: number
  realId: number
  trading: TradingService
  performance: PerformanceService
  market: Record<string, unknown>
}

const openedStores: Store[] = []

function makeEnv(name: string): ServiceEnv {
  const dir = tempDir(name)
  const store = new Store(path.join(dir, 'test.db'))
  openedStores.push(store)
  const userId = user(store, name)
  const simId = insertAccount(store, userId, 'simulated', 'AI 模拟盘', 100000)
  const realId = insertAccount(store, userId, 'real_record', '我的实盘', 100000)
  const market = fakeMarket()
  const trading = new TradingService(store, market as never)
  const performance = new PerformanceService(store)
  return { dir, store, userId, simId, realId, trading, performance, market }
}

afterAll(() => {
  for (const store of openedStores.splice(0)) {
    try {
      store.close()
    } catch {
      /* already closed */
    }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// 1. TradingService real_record isolation, parsing and ledger rebuild
// ---------------------------------------------------------------------------
describe('TradingService real_record ledger and strict isolation', () => {
  const orderInput = {
    code: 'sh600519',
    direction: 'buy' as const,
    orderType: 'market' as const,
    quantity: 100,
    reason: '估值合理且基本面稳定，分批建仓',
    falsification: '跌破净资产且扣非转负',
    positionPlan: '首仓百分之十'
  }

  it('rejects real_record accounts for simulated order placement and preview', async () => {
    const { userId, realId, trading } = makeEnv('isolation-orders')
    await expect(trading.previewOrder(userId, realId, orderInput)).rejects.toThrow(/真实记录账户/)
    await expect(trading.placeOrder(userId, realId, orderInput)).rejects.toThrow(/真实记录账户/)
  })

  it('rejects simulated accounts for user ledger write operations', async () => {
    const { store, userId, simId, realId, trading } = makeEnv('isolation-ledger')
    const err = /只有真实记录账户/
    expect(() =>
      trading.recordRealTrades(userId, simId, {
        trades: [{ code: 'sh600519', direction: 'buy', quantity: 100, price: 10 }]
      })
    ).toThrow(err)
    expect(() =>
      trading.setRealPositions(userId, simId, [{ code: 'sh600519', quantity: 100, avgCost: 10 }])
    ).toThrow(err)
    expect(() => trading.deleteRealTrade(userId, simId, 1)).toThrow(err)
    // real account is writable and empty
    expect((store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(realId) as { c: number }).c).toBe(0)
  })

  it('parses Chinese-header CSV (comma/tab), JSON arrays, BOM and loose numbers', () => {
    const { trading } = makeEnv('parse-text')
    const bom = '\ufeff'
    const csv =
      bom +
      '成交日期,证券代码,证券名称,买卖,成交数量,成交均价,佣金,印花税,过户费,备注\n' +
      '2026-01-05,sh600519,贵州茅台,买入,"1,000",10.00,5.00,0,0.10,建仓\n' +
      '2026-01-06,600519,贵州茅台,卖出,200,12.50,5.00,1.25,0.03,减仓\n' +
      '2026-01-07,sh600519,贵州茅台,红利入账,0,0,0,0,0,派息\n' +
      '2026-01-08,ABC,,买入,100,10,0,0,0,错误代码\n' +
      '2026-01-09,sh600519,贵州茅台,买入,0,10,0,0,0,零数量\n'
    const comma = trading.parseRealTradesText(csv)
    expect(comma.trades.length).toBe(2)
    expect(comma.trades[0].code).toBe('sh600519')
    expect(comma.trades[0].direction).toBe('buy')
    expect(comma.trades[0].quantity).toBe(1000)
    expect(comma.trades[0].price).toBe(10)
    expect(comma.trades[0].commission).toBe(5)
    expect(comma.trades[0].transferFee).toBeCloseTo(0.1, 2)
    expect(comma.trades[1].code).toBe('sh600519')
    expect(comma.trades[1].direction).toBe('sell')
    expect(comma.trades[1].quantity).toBe(200)
    expect(comma.trades[1].price).toBeCloseTo(12.5, 2)
    expect(comma.skipped.length).toBe(3)
    expect(comma.skipped.map((s) => s.reason).join('|')).toContain('买卖方向')
    expect(comma.skipped.map((s) => s.reason).join('|')).toContain('证券代码无效')
    expect(comma.skipped.map((s) => s.reason).join('|')).toContain('成交数量必须大于 0')

    const tab = trading.parseRealTradesText(
      '成交日期\t证券代码\t买卖\t成交数量\t成交均价\n2026-02-01\tsz000001\t买\t300\t5.5\n'
    )
    expect(tab.trades.length).toBe(1)
    expect(tab.trades[0].code).toBe('sz000001')
    expect(tab.trades[0].direction).toBe('buy')
    expect(tab.trades[0].quantity).toBe(300)
    expect(tab.skipped.length).toBe(0)

    const json =
      bom +
      JSON.stringify([
        { 证券代码: 'sh600519', 买卖: '买', 成交数量: '100', 成交均价: '10.5', 日期: '2026-02-02', 备注: 'JSON 买入' },
        { 证券代码: 'sh600519', 买卖: '红利', 成交数量: 0, 成交均价: 0 },
        { name: '无代码', direction: 'buy', quantity: 10, price: 1 }
      ])
    const parsedJson = trading.parseRealTradesText(json)
    expect(parsedJson.trades.length).toBe(1)
    expect(parsedJson.trades[0].code).toBe('sh600519')
    expect(parsedJson.trades[0].quantity).toBe(100)
    expect(parsedJson.trades[0].price).toBeCloseTo(10.5, 2)
    expect(parsedJson.skipped.length).toBe(2)
  })

  it('imports buys/sells and an unmatched sell without fabricating profit, then deletes cleanly', () => {
    const { store, userId, realId, trading } = makeEnv('real-ledger')
    const dates = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08']
    const closes = [12, 10.5, 11.5, 13]
    dates.forEach((date, index) => seedKline(store, 'sh600519', date, closes[index]))
    dates.forEach((date, index) => seedKline(store, 'sh000300', date, 4000 + index * 40))

    const result = trading.recordRealTrades(userId, realId, {
      initialCapital: 100000,
      trades: [
        { code: 'sh600519', name: '贵州茅台', direction: 'sell', quantity: 100, price: 12, tradedAt: '2026-01-05' },
        { code: 'sh600519', name: '贵州茅台', direction: 'buy', quantity: 100, price: 10, tradedAt: '2026-01-06' },
        { code: 'sh600519', name: '贵州茅台', direction: 'buy', quantity: 100, price: 11, tradedAt: '2026-01-07' },
        { code: 'sh600519', name: '贵州茅台', direction: 'sell', quantity: 100, price: 13, tradedAt: '2026-01-08' }
      ]
    })
    expect(result.inserted).toBe(4)
    expect(result.tradesCount).toBe(4)
    expect(result.snapshotsCreated).toBeGreaterThanOrEqual(4)

    const summary = result.account
    expect(summary.positions.length).toBe(1)
    expect(summary.positions[0].code).toBe('sh600519')
    expect(summary.positions[0].quantity).toBe(100)
    expect(summary.positions[0].avg_cost).toBeCloseTo(10.5, 2)
    expect(summary.cash).toBeCloseTo(100400, 2)
    expect(summary.marketValue).toBeCloseTo(1300, 2)
    expect(summary.totalPnl).toBeCloseTo(1700, 2)
    expect(cashOf(store, realId)).toBeCloseTo(100400, 2)

    const sells = store.db
      .prepare("SELECT * FROM trades WHERE account_id = ? AND direction = 'sell' ORDER BY trade_date ASC")
      .all(realId) as { id: number; trade_date: string; pnl: number; pnl_pct: number }[]
    const unmatched = sells.find((s) => s.trade_date === '2026-01-05')!
    // The unmatched historical sell must not invent profit: its cost equals its proceeds.
    expect(unmatched.pnl).toBeCloseTo(0, 2)
    expect(unmatched.pnl_pct).toBeCloseTo(0, 2)
    const matched = sells.find((s) => s.trade_date === '2026-01-08')!
    expect(matched.pnl).toBeGreaterThan(200)

    const snap = store.db
      .prepare('SELECT * FROM account_snapshots WHERE account_id = ? AND date = ?')
      .get(realId, '2026-01-08') as
      | { total_capital: number; cash: number; market_value: number; benchmark_close: number | null }
      | undefined
    expect(snap).toBeTruthy()
    expect(snap!.total_capital).toBeCloseTo(101700, 2)
    expect(snap!.cash).toBeCloseTo(100400, 2)
    expect(snap!.market_value).toBeCloseTo(1300, 2)
    expect(snap!.benchmark_close).toBeCloseTo(4120, 2)

    const buyToDelete = store.db
      .prepare("SELECT id FROM trades WHERE account_id = ? AND direction = 'buy' AND trade_date = '2026-01-07'")
      .get(realId) as { id: number }
    const afterDelete = trading.deleteRealTrade(userId, realId, buyToDelete.id)
    expect(afterDelete.positions.length).toBe(0)
    expect(afterDelete.cash).toBeCloseTo(101500, 2)
    expect((store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(realId) as { c: number }).c).toBe(3)
  })

  it('updates manual cash, initial capital and today snapshot from explicit positions', () => {
    const { store, userId, realId, trading } = makeEnv('real-positions')
    const account = trading.setRealPositions(
      userId,
      realId,
      [{ code: 'sh600519', name: '贵州茅台', quantity: 100, avgCost: 10, price: 12 }],
      { cash: 5000, initialCapital: 20000 }
    )
    expect(account.cash).toBe(5000)
    expect(account.marketValue).toBeCloseTo(1200, 2)
    expect(account.totalAssets).toBeCloseTo(6200, 2)
    expect(account.totalPnl).toBeCloseTo(-13800, 2)

    const row = store.db
      .prepare('SELECT initial_capital, manual_cash FROM accounts WHERE id = ?')
      .get(realId) as { initial_capital: number; manual_cash: number | null }
    expect(row.initial_capital).toBe(20000)
    expect(row.manual_cash).toBe(5000)

    const snap = store.db
      .prepare('SELECT total_capital, cash, market_value FROM account_snapshots WHERE account_id = ? AND date = ?')
      .get(realId, today()) as { total_capital: number; cash: number; market_value: number } | undefined
    expect(snap).toBeTruthy()
    expect(snap!.total_capital).toBeCloseTo(6200, 2)
    expect(snap!.cash).toBeCloseTo(5000, 2)
    expect(snap!.market_value).toBeCloseTo(1200, 2)
  })

  it('exposes writable user tools in interactive modes but blocks writes during heartbeat', async () => {
    const { store, userId, realId, trading, performance, market } = makeEnv('trading-tools')
    const find = (name: string) => {
      const tool = tradingTools.find((t) => t.name === name)
      if (!tool) throw new Error(`missing tool ${name}`)
      return tool
    }
    const ctx = (sessionMode: 'autonomous' | 'mentor' | 'heartbeat') =>
      ({ store, market, trading, performance, userId, sessionId: 'sess', sessionMode }) as never

    const positionsTool = find('record_user_positions')
    const tradesTool = find('record_user_trades')
    const compareTool = find('compare_with_user_portfolio')

    const placed = (await positionsTool.handler(ctx('autonomous'), {
      holdings: [{ code: 'sh600519', quantity: 100, avgCost: 10, price: 11 }],
      cash: 20000,
      initialCapital: 20000
    })) as { data: { positions: { code: string }[] } }
    expect(placed.data.positions.some((p) => p.code === 'sh600519')).toBe(true)

    const recorded = (await tradesTool.handler(ctx('autonomous'), {
      account_id: realId,
      trades: [{ code: 'sh600519', direction: 'buy', quantity: 100, price: 10, tradedAt: '2026-01-05' }]
    })) as { data: { inserted: number } }
    expect(recorded.data.inserted).toBe(1)

    const compared = (await compareTool.handler(ctx('mentor'), {})) as {
      data: { metrics: { aiReturnPct: number; userReturnPct: number } }
    }
    expect(typeof compared.data.metrics.aiReturnPct).toBe('number')
    expect(typeof compared.data.metrics.userReturnPct).toBe('number')

    // Mentor is still interactive and may write.
    await expect(
      positionsTool.handler(ctx('mentor'), {
        holdings: [{ code: 'sh600519', quantity: 100, avgCost: 10, price: 12 }],
        cash: 10000
      })
    ).resolves.toBeTruthy()
    await expect(
      tradesTool.handler(ctx('mentor'), {
        trades: [{ code: 'sh600519', direction: 'buy', quantity: 100, price: 9, tradedAt: '2026-01-06' }]
      })
    ).resolves.toBeTruthy()

    // Heartbeat runs must never mutate the human's real ledger.
    await expect(
      positionsTool.handler(ctx('heartbeat'), { holdings: [{ code: 'sh600519', quantity: 1, avgCost: 1 }] })
    ).rejects.toThrow(/心跳/)
    await expect(
      tradesTool.handler(ctx('heartbeat'), {
        trades: [{ code: 'sh600519', direction: 'buy', quantity: 100, price: 10 }]
      })
    ).rejects.toThrow(/心跳/)
    expect(await compareTool.handler(ctx('heartbeat'), {})).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// 2-4. HTTP endpoints: ledger import, duel, attachments, SSE, Brain migration
// ---------------------------------------------------------------------------
describe('v4 HTTP API end-to-end', () => {
  const ADMIN_PASSWORD = `test-${crypto.randomUUID()}`
  let running: RunningServer
  let base = ''
  let token = ''
  let llmServer: http.Server
  let llmPort = 0
  let simId = 0
  let realId = 0
  let agentSessionId = ''

  function authReq(pathname: string, options: RequestInit = {}): Promise<{ status: number; body: any }> {
    return req(pathname, options)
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
      /* SSE / text response */
    }
    return { status: res.status, body }
  }

  beforeAll(async () => {
    // Mock OpenAI-compatible streaming endpoint with reasoning + content.
    llmServer = http.createServer((request, res) => {
      const chunks: Buffer[] = []
      request.on('data', (c: Buffer) => chunks.push(c))
      request.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', reasoning_content: '先读取并解析附件内容。' } }] })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '附件已收到，结构化结论如下。' } }] })}\n\n`
        )
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      })
    })
    await new Promise<void>((resolve) => llmServer.listen(0, '127.0.0.1', () => resolve()))
    const address = llmServer.address()
    llmPort = typeof address === 'object' && address ? address.port : 0

    const dir = tempDir('http')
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
      appVersion: '2.3.1-test',
      isDev: true
    }
    running = await createServer(config)
    base = running.url

    const setup = await req('/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        username: 'v4admin',
        password: ADMIN_PASSWORD,
        displayName: 'V4 Admin',
        dataMode: 'empty',
        loadBrain: false
      })
    })
    expect(setup.status).toBe(200)
    token = setup.body.data.token

    const real = await authReq('/accounts', {
      method: 'POST',
      body: JSON.stringify({ name: '我的真实台账', type: 'real_record', capital: 100000 })
    })
    expect(real.status).toBe(200)
    realId = Number(real.body.data.id)

    const accounts = await authReq('/accounts')
    const list = accounts.body.data as { id: number; type: string }[]
    simId = list.find((a) => a.type === 'simulated')!.id
    realId = list.find((a) => a.type === 'real_record')!.id

    // Seed the simulated account with a deterministic equity curve, two
    // positions and trades so the AI-vs-user duel has real numbers.
    const store = running.ctx.store
    store.db.prepare('DELETE FROM account_snapshots WHERE account_id = ?').run(simId)
    const insSnap = store.db.prepare(
      'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    insSnap.run(simId, 1, '2026-01-02', 100000, 100000, 0, nowIso())
    insSnap.run(simId, 1, '2026-01-05', 110000, 110000, 0, nowIso())
    insSnap.run(simId, 1, '2026-01-06', 105000, 105000, 0, nowIso())

    insertPositionRow(store, { accountId: simId, userId: 1, code: 'sh600519', name: '贵州茅台', quantity: 100, avgCost: 10, price: 13 })
    insertPositionRow(store, { accountId: simId, userId: 1, code: 'sh600000', name: '浦发银行', quantity: 100, avgCost: 8, price: 9 })
    insertTradeRow(store, {
      accountId: simId,
      userId: 1,
      code: 'sh600519',
      direction: 'buy',
      quantity: 100,
      price: 10,
      date: '2026-01-02'
    })
    insertTradeRow(store, {
      accountId: simId,
      userId: 1,
      code: 'sh600519',
      direction: 'sell',
      quantity: 100,
      price: 12,
      pnl: 200,
      pnlPct: 20,
      costBasis: 1000,
      date: '2026-01-05'
    })
    insertTradeRow(store, {
      accountId: simId,
      userId: 1,
      code: 'sh600000',
      direction: 'sell',
      quantity: 50,
      price: 8,
      pnl: -100,
      pnlPct: -20,
      costBasis: 500,
      date: '2026-01-06'
    })

    // Configure the mock LLM provider and create an agent session.
    const provider = await authReq('/providers', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Mock OpenAI',
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${llmPort}/v1`,
        model: 'mock-model',
        apiKey: 'test-key'
      })
    })
    expect(provider.status).toBe(200)
    const providerId = provider.body.data.id
    await authReq(`/providers/${providerId}/activate`, { method: 'POST' })

    const session = await authReq('/agent/sessions', {
      method: 'POST',
      body: JSON.stringify({ title: '附件与推理测试', mode: 'autonomous' })
    })
    expect(session.status).toBe(200)
    agentSessionId = session.body.data.id
  }, 180000)

  afterAll(async () => {
    if (running) await running.close()
    if (llmServer) await new Promise<void>((resolve) => llmServer.close(() => resolve()))
  })

  it('previews and records imported real trades, deletes, updates holdings, backfills and duels', async () => {
    const rawText =
      '成交日期,证券代码,证券名称,买卖,成交数量,成交均价\n' +
      '2026-01-05,sh600519,贵州茅台,买入,100,10\n' +
      '2026-01-06,sz000001,平安银行,买入,200,5\n' +
      '2026-01-07,sz000001,平安银行,卖出,100,6\n'

    // dryRun must not touch the ledger.
    const dry = await authReq(`/accounts/${realId}/real-trades/import-text`, {
      method: 'POST',
      body: JSON.stringify({ rawText, dryRun: true })
    })
    expect(dry.status).toBe(200)
    expect(dry.body.data.preview.length).toBe(3)
    expect(Array.isArray(dry.body.data.skipped)).toBe(true)
    expect(
      (running.ctx.store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(realId) as { c: number }).c
    ).toBe(0)

    // Real import records trades and rebuilds the daily equity curve.
    const imported = await authReq(`/accounts/${realId}/real-trades/import-text`, {
      method: 'POST',
      body: JSON.stringify({ rawText, dryRun: false, initialCapital: 100000 })
    })
    expect(imported.status).toBe(200)
    expect(imported.body.data.inserted).toBe(3)
    expect(imported.body.data.tradesCount).toBe(3)
    expect(imported.body.data.snapshotsCreated).toBeGreaterThan(0)
    expect(imported.body.data.account.positions.map((p: { code: string }) => p.code).sort()).toEqual(['sh600519', 'sz000001'])

    // DELETE removes a trade and recomputes positions/cash.
    const sellTrade = running.ctx.store.db
      .prepare("SELECT id FROM trades WHERE account_id = ? AND direction = 'sell' AND code = 'sz000001'")
      .get(realId) as { id: number }
    const deleted = await authReq(`/accounts/${realId}/real-trades/${sellTrade.id}`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
    expect(deleted.body.data.deleted).toBe(true)
    const szPosition = deleted.body.data.account.positions.find((p: { code: string }) => p.code === 'sz000001')
    expect(szPosition.quantity).toBe(200)
    expect(
      (running.ctx.store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(realId) as { c: number }).c
    ).toBe(2)

    // PUT explicit holdings + cash + initial capital.
    const put = await authReq(`/accounts/${realId}/real-positions`, {
      method: 'PUT',
      body: JSON.stringify({
        holdings: [
          { code: 'sh600519', name: '贵州茅台', quantity: 100, avgCost: 10, price: 12 },
          { code: 'sz000001', name: '平安银行', quantity: 200, avgCost: 5, price: 6 }
        ],
        cash: 5000,
        initialCapital: 20000
      })
    })
    expect(put.status).toBe(200)
    expect(put.body.data.updated).toBe(true)
    expect(put.body.data.account.cash).toBe(5000)
    expect(put.body.data.account.positionCount).toBe(2)
    const manual = running.ctx.store.db
      .prepare('SELECT initial_capital, manual_cash FROM accounts WHERE id = ?')
      .get(realId) as { initial_capital: number; manual_cash: number }
    expect(manual.initial_capital).toBe(20000)
    expect(manual.manual_cash).toBe(5000)

    // Backfill rebuilds the real account curve.
    const backfill = await authReq(`/accounts/${realId}/backfill-snapshots`, { method: 'POST' })
    expect(backfill.status).toBe(200)
    expect(backfill.body.data.snapshotsCount).toBeGreaterThan(0)
    expect(backfill.body.data.account).toBeTruthy()

    // Duel must agree with the per-account performance summaries.
    const aiPerf = await authReq(`/performance?accountId=${simId}`)
    const userPerf = await authReq(`/performance?accountId=${realId}`)
    expect(aiPerf.status).toBe(200)
    expect(userPerf.status).toBe(200)

    const duel = await authReq('/performance/duel')
    expect(duel.status).toBe(200)
    const data = duel.body.data
    expect(data.aiAccount.type === undefined || data.aiAccount.id === simId).toBe(true)
    expect(data.metrics.aiReturnPct).toBeCloseTo(aiPerf.body.data.twr, 2)
    expect(data.metrics.aiReturnPct).toBeCloseTo(5, 2)
    expect(data.metrics.userReturnPct).toBeCloseTo(userPerf.body.data.twr, 2)
    expect(data.metrics.alphaAiVsUserPct).toBeCloseTo(money(data.metrics.aiReturnPct - data.metrics.userReturnPct), 2)
    expect(data.metrics.aiTradeCount).toBe(aiPerf.body.data.tradeCount)
    expect(data.metrics.userTradeCount).toBe(userPerf.body.data.tradeCount)
    expect(data.metrics.aiWinRatePct).toBe(aiPerf.body.data.winRate)
    expect(data.metrics.userWinRatePct).toBe(userPerf.body.data.winRate)
    expect(data.metrics.aiMaxDrawdownPct).toBe(aiPerf.body.data.maxDrawdown)
    expect(data.metrics.userMaxDrawdownPct).toBe(userPerf.body.data.maxDrawdown)
    expect(data.metrics.aiWinRatePct).toBe(50)
    expect(data.metrics.aiTradeCount).toBe(3)

    expect(Array.isArray(data.alignedCurve)).toBe(true)
    expect(data.alignedCurve.length).toBeGreaterThanOrEqual(3)
    const dates = data.alignedCurve.map((p: { date: string }) => p.date)
    expect([...dates].sort()).toEqual(dates)
    const jan6 = data.alignedCurve.find((p: { date: string }) => p.date === '2026-01-06')
    expect(jan6.aiReturnPct).toBeCloseTo(5, 2)

    const codes = (rows: { code: string }[]) => rows.map((r) => r.code).sort()
    expect(codes(data.holdingsComparison.overlap)).toEqual(['sh600519'])
    expect(codes(data.holdingsComparison.aiOnly)).toEqual(['sh600000'])
    expect(codes(data.holdingsComparison.userOnly)).toEqual(['sz000001'])
  }, 60000)

  it('parses GB18030 CSV, HTML, JSON and Markdown attachments and rejects >5 files', async () => {
    const gbCsv =
      '成交日期,证券代码,证券名称,买卖,成交数量,成交均价\n' +
      '2026-01-05,sh600519,贵州茅台,买入,100,10\n' +
      '2026-01-06,sz000001,平安银行,卖出,200,6\n'
    const gbBuf = iconv.encode(gbCsv, 'gb18030')
    const html = '<html><body><h1>贵州茅台收盘观察</h1><p>高端白酒需求稳定，批价坚挺。</p><script>bad()</script></body></html>'

    const parsed = await authReq('/agent/attachments/parse', {
      method: 'POST',
      body: JSON.stringify({
        files: [
          { name: 'broker.csv', mimeType: 'text/csv', contentBase64: gbBuf.toString('base64') },
          { name: 'quote.html', mimeType: 'text/html', contentBase64: Buffer.from(html, 'utf8').toString('base64') },
          { name: 'trades.json', contentBase64: Buffer.from('[{"code":"sh600519","qty":100}]', 'utf8').toString('base64') },
          { name: 'note.md', contentBase64: Buffer.from('# 复盘\n\n逻辑清晰。', 'utf8').toString('base64') }
        ]
      })
    })
    expect(parsed.status).toBe(200)
    const files = parsed.body.data.files as {
      name: string
      kind: string
      encoding: string
      text: string
      bytes: number
      chars: number
    }[]
    const csv = files.find((f) => f.name === 'broker.csv')!
    expect(csv.kind).toBe('csv')
    expect(csv.encoding).toBe('gb18030')
    expect(csv.text).toContain('贵州茅台')
    expect(csv.text).not.toContain('\ufffd')
    expect(csv.text.length).toBe(csv.chars)

    const htmlFile = files.find((f) => f.name === 'quote.html')!
    expect(htmlFile.text).toContain('贵州茅台收盘观察')
    expect(htmlFile.text).toContain('高端白酒需求稳定')
    expect(htmlFile.text).not.toContain('<script')
    expect(htmlFile.text).not.toContain('<h1>')

    expect(files.find((f) => f.name === 'trades.json')!.kind).toBe('json')
    expect(files.find((f) => f.name === 'trades.json')!.text).toContain('sh600519')
    expect(files.find((f) => f.name === 'note.md')!.kind).toBe('markdown')
    expect(files.find((f) => f.name === 'note.md')!.text).toContain('复盘')

    const tooMany = await authReq('/agent/attachments/parse', {
      method: 'POST',
      body: JSON.stringify({
        files: Array.from({ length: 6 }, (_, i) => ({
          name: `f${i}.txt`,
          contentBase64: Buffer.from('hello').toString('base64')
        }))
      })
    })
    expect(tooMany.status).toBe(400)
    expect(String(tooMany.body.error)).toContain('最多')
  }, 30000)

  it('streams reasoning + delta for attachment messages and persists reasoning in agent_messages', async () => {
    const attachmentText = '成交日期,证券代码,证券名称,买卖,成交数量,成交均价\n2026-01-05,sh600519,贵州茅台,买入,100,10\n'
    const stream = await req(`/agent/sessions/${agentSessionId}/stream`, {
      method: 'POST',
      body: JSON.stringify({
        content: '',
        mode: 'autonomous',
        attachments: [
          {
            name: 'broker.csv',
            kind: 'csv',
            text: attachmentText,
            chars: attachmentText.length,
            bytes: Buffer.byteLength(attachmentText)
          }
        ]
      })
    })
    expect(stream.status).toBe(200)
    const events = String(stream.body)
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
    const types = events.map((e) => e.type)
    expect(types).toContain('reasoning')
    expect(types).toContain('delta')
    expect(types).toContain('done')
    expect(events.find((e) => e.type === 'reasoning')!.delta).toContain('附件')
    expect(events.find((e) => e.type === 'delta')!.text).toContain('附件已收到')

    const messages = await authReq(`/agent/sessions/${agentSessionId}/messages`)
    expect(messages.status).toBe(200)
    const rows = messages.body.data.messages as { role: string; content: string; reasoning?: string | null }[]
    const userMessage = rows.find((m) => m.role === 'user')!
    expect(userMessage.content).toContain('[附件：broker.csv')
    expect(userMessage.content).toContain('```')
    expect(userMessage.content).toContain('贵州茅台')
    const assistant = rows.filter((m) => m.role === 'assistant').pop()!
    expect(assistant.reasoning).toContain('先读取并解析附件内容')
    expect(assistant.content).toContain('附件已收到')
  }, 60000)

  it('imports a Windows CRLF+BOM Brain zip, detects identical files, cleanses and hydrates theses_meta', async () => {
    const vault = running.ctx.brain.vaultPath
    const normalize = (buf: Buffer) =>
      Buffer.from(buf.toString('utf8').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), 'utf8')

    let identicalRel = 'SCHEMA.md'
    if (!fs.existsSync(path.join(vault, identicalRel))) {
      identicalRel = running.ctx.brain.allFiles().find((f) => f.endsWith('.md') && !f.startsWith('root/')) || identicalRel
    }
    const originalText = fs.readFileSync(path.join(vault, identicalRel), 'utf8').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
    const identicalWin = Buffer.from('\ufeff' + originalText.replace(/\n/g, '\r\n'), 'utf8')

    const thesisText =
      '---\ntype: thesis\ncode: sh600519\nname: 贵州茅台\nrating: 核心\nstatus: 核心持仓\nupdated: 2026-12-01\ntags: [消费, 白酒]\n---\n\n' +
      '# 贵州茅台\n\n- 行业贝塔：高端白酒需求稳定\n- 核心证伪线：批价连续两个季度下行\n- 目标仓位：10%\n'
    const thesisWin = Buffer.from('\ufeff' + thesisText.replace(/\n/g, '\r\n'), 'utf8')

    const manifest = {
      format: 'kairoden-markets-brain-package',
      format_version: '1.0',
      package_name: 'Windows Brain Test',
      source: { app: 'Kairoden Markets', root_version: '6' },
      counts: { files: 2, markdown: 2, total_bytes: identicalWin.length + thesisWin.length },
      files: [
        // One hash computed over normalized text, one over the raw CRLF+BOM bytes.
        { path: identicalRel, sha256: sha256(normalize(identicalWin)) },
        { path: 'theses/win-sample.md', sha256: sha256(thesisWin) }
      ]
    }

    const zipBuf = await new Promise<Buffer>((resolve, reject) => {
      const zip = new yazl.ZipFile()
      zip.addBuffer(identicalWin, identicalRel)
      zip.addBuffer(thesisWin, 'theses/win-sample.md')
      zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), 'manifest.json')
      zip.end()
      const chunks: Buffer[] = []
      zip.outputStream.on('data', (c: Buffer) => chunks.push(c))
      zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
      zip.outputStream.on('error', reject)
    })

    const upload = await authReq('/brain/import/upload', {
      method: 'POST',
      body: JSON.stringify({ name: 'windows-brain.zip', contentBase64: zipBuf.toString('base64') })
    })
    expect(upload.status).toBe(200)
    const sourcePath = upload.body.data.sourcePath as string
    expect(fs.existsSync(sourcePath)).toBe(true)

    const preview = await authReq('/brain/import/preview', {
      method: 'POST',
      body: JSON.stringify({ sourcePath })
    })
    expect(preview.status).toBe(200)
    expect(preview.body.data.manifestValid).toBe(true)
    expect(preview.body.data.hashErrors.length).toBe(0)
    const same = (preview.body.data.items as { path: string; change: string }[]).find((i) => i.path === identicalRel)
    expect(same?.change).toBe('same')
    const added = (preview.body.data.items as { path: string; change: string }[]).find(
      (i) => i.path === 'theses/win-sample.md'
    )
    expect(added?.change).toBe('added')

    const applied = await authReq('/brain/import/apply', {
      method: 'POST',
      body: JSON.stringify({ sourcePath, mode: 'merge' })
    })
    expect(applied.status).toBe(200)
    expect(applied.body.data.cleansed).toBeTruthy()
    expect(applied.body.data.cleansed.thesesIndexed).toBeGreaterThanOrEqual(1)

    const onDisk = fs.readFileSync(path.join(vault, 'theses/win-sample.md'))
    expect(onDisk[0]).not.toBe(0xef)
    const onDiskText = onDisk.toString('utf8')
    expect(onDiskText.includes('\r')).toBe(false)
    expect(onDiskText).toContain('# 贵州茅台')

    const thesis = running.ctx.store.db
      .prepare('SELECT code, version, brain_path FROM theses_meta WHERE code = ?')
      .get('sh600519') as { code: string; version: number; brain_path: string } | undefined
    expect(thesis).toBeTruthy()
    expect(thesis!.version).toBe(1)
    expect(thesis!.brain_path).toBe('theses/win-sample.md')

    const cleanse = await authReq('/brain/cleanse', { method: 'POST' })
    expect(cleanse.status).toBe(200)
    expect(cleanse.body.data.ok).toBe(true)
    expect(typeof cleanse.body.data.docs).toBe('number')
  }, 60000)
})

// ---------------------------------------------------------------------------
// 4b. Legacy migration disables human trade approval by default
// ---------------------------------------------------------------------------
describe('LegacyMigration', () => {
  it('imports a synthetic legacy database and leaves agent.tradeApproval false', async () => {
    const dir = tempDir('legacy-migration')
    const legacyDbPath = path.join(dir, 'synthetic_legacy.db')
    const { default: Database } = await import('better-sqlite3')
    const ldb = new Database(legacyDbPath)
    ldb.exec(`
      CREATE TABLE accounts (id INTEGER PRIMARY KEY, name TEXT, type TEXT, initial_capital REAL, current_capital REAL, frozen_capital REAL, strategy TEXT, status TEXT, readonly INTEGER, created_at TEXT, updated_at TEXT, last_decision_date TEXT);
      CREATE TABLE orders (id INTEGER PRIMARY KEY, account_id INTEGER, code TEXT, name TEXT, direction TEXT, order_type TEXT, quantity INTEGER, price REAL, filled_qty INTEGER, filled_price REAL, status TEXT, reason TEXT, falsification TEXT, position_plan TEXT, strategy TEXT, commission REAL, stamp_tax REAL, transfer_fee REAL, reject_reason TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE trades (id INTEGER PRIMARY KEY, order_id INTEGER, account_id INTEGER, code TEXT, name TEXT, direction TEXT, quantity INTEGER, price REAL, amount REAL, commission REAL, stamp_tax REAL, transfer_fee REAL, total_cost REAL, realized_pnl REAL, reason TEXT, falsification TEXT, strategy TEXT, trade_date TEXT, created_at TEXT);
      CREATE TABLE positions (id INTEGER PRIMARY KEY, account_id INTEGER, code TEXT, name TEXT, quantity INTEGER, available_qty INTEGER, avg_cost REAL, current_price REAL, market_value REAL, unrealized_pnl REAL, unrealized_pnl_pct REAL, first_buy_date TEXT, updated_at TEXT);
      CREATE TABLE cash_flows (id INTEGER PRIMARY KEY, account_id INTEGER, flow_type TEXT, amount REAL, balance_after REAL, note TEXT, flow_date TEXT, created_at TEXT);
      CREATE TABLE account_snapshots (id INTEGER PRIMARY KEY, account_id INTEGER, date TEXT, total_capital REAL, cash REAL, market_value REAL, unrealized_pnl REAL, realized_pnl REAL, position_count INTEGER, created_at TEXT);
      CREATE TABLE intel_items (id INTEGER PRIMARY KEY, category TEXT, title TEXT, summary TEXT, content TEXT, source TEXT, source_url TEXT, related_codes TEXT, importance INTEGER, tags TEXT, published_at TEXT, created_at TEXT);
      CREATE TABLE research_items (id INTEGER PRIMARY KEY, title TEXT, category TEXT, summary TEXT, content TEXT, related_codes TEXT, status TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE stock_evaluations (id INTEGER PRIMARY KEY, code TEXT, name TEXT, rating TEXT, score REAL, thesis TEXT, summary TEXT, content TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE watchlist (id INTEGER PRIMARY KEY, code TEXT, name TEXT, group_name TEXT, reason TEXT, status TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE stock_meta (code TEXT PRIMARY KEY, name TEXT, market TEXT, industry TEXT, updated_at TEXT);
      CREATE TABLE dividends (id INTEGER PRIMARY KEY, code TEXT, name TEXT, ex_date TEXT, cash_per_share REAL, shares_per_share REAL, created_at TEXT);
      CREATE TABLE holdings_history (id INTEGER PRIMARY KEY, snapshot_date TEXT, source TEXT, stock_code TEXT, stock_name TEXT, shares REAL, cost_price REAL, market_price REAL, amount REAL, created_at TEXT);
      CREATE TABLE stock_feedback (id INTEGER PRIMARY KEY, code TEXT, name TEXT, content TEXT, reply TEXT, status TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE klines (code TEXT, period TEXT, ts INTEGER, open REAL, high REAL, low REAL, close REAL, volume REAL, turnover REAL, PRIMARY KEY (code, period, ts));
    `)
    const ts = '2026-01-15T10:00:00.000Z'
    ldb.prepare("INSERT INTO accounts VALUES (1,'Demo Sim','simulated',100000,100000,0,'ai_auto','active',0,?,?,NULL)").run(ts, ts)
    ldb.prepare("INSERT INTO accounts VALUES (2,'Demo Real','real_record',50000,50000,0,'manual','active',1,?,?,NULL)").run(ts, ts)
    ldb.prepare("INSERT INTO orders VALUES (1,1,'sh600000','浦发银行','buy','limit',100,10,100,10,'filled','demo','logic','1%','ai_auto',5,0,0.01,NULL,?,?)").run(ts, ts)
    ldb.prepare("INSERT INTO trades VALUES (1,1,1,'sh600000','浦发银行','buy',100,10,1000,5,0,0.01,1005.01,0,'demo','logic','ai_auto','2026-01-15',?)").run(ts)
    ldb.close()

    const store = new Store(path.join(dir, 'test.db'))
    openedStores.push(store)
    const userId = user(store, 'legacy')
    const report = migrateOldDatabase(store, userId, legacyDbPath)
    expect(report.ok).toBe(true)
    expect(report.counts.trades).toBe(1)
    expect(store.getSetting('agent.tradeApproval', null)).toBe(false)
    const accounts = store.db.prepare('SELECT type FROM accounts ORDER BY id').all() as { type: string }[]
    expect(accounts.some((a) => a.type === 'simulated')).toBe(true)
    expect(accounts.some((a) => a.type === 'real_record')).toBe(true)
  }, 60000)
})
