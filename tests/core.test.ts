import Database from 'better-sqlite3'
import yazl from 'yazl'
import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { createUser } from '../src/server/auth'
import { migrateOldDatabase } from '../src/server/migration'
import { BrainService } from '../src/server/brain'
import { BrainPackageService } from '../src/server/brainPackage'
import { TradingService } from '../src/server/trading'
import { PerformanceService, drawdownEpisodes } from '../src/server/performance'
import {
  ProviderService,
  presetById,
  providerHeaders,
  sanitizeBaseUrl
} from '../src/server/providers'
import { nowIso, sha256, today } from '../src/server/util'
import { buildMemoryContext } from '../src/server/memoryContext'
import { MarketService, dailyBarTs, dedupeDailyCandles } from '../src/server/market'

const ROOT = process.cwd()

function tempDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-${name}-`))
}

function createSyntheticLegacyDb(dbPath: string): string {
  const db = new Database(dbPath)
  db.exec(`
    CREATE TABLE accounts (id INTEGER PRIMARY KEY, name TEXT, type TEXT, initial_capital REAL, current_capital REAL, frozen_capital REAL, strategy TEXT, status TEXT, readonly INTEGER, created_at TEXT, updated_at TEXT, last_decision_date TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, account_id INTEGER, code TEXT, name TEXT, direction TEXT, order_type TEXT, quantity INTEGER, price REAL, filled_qty INTEGER, filled_price REAL, status TEXT, reason TEXT, falsification TEXT, position_plan TEXT, strategy TEXT, commission REAL, stamp_tax REAL, transfer_fee REAL, reject_reason TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE trades (id INTEGER PRIMARY KEY, order_id INTEGER, account_id INTEGER, code TEXT, name TEXT, direction TEXT, quantity INTEGER, price REAL, amount REAL, commission REAL, stamp_tax REAL, transfer_fee REAL, net_amount REAL, pnl REAL, pnl_pct REAL, reason TEXT, falsification TEXT, strategy TEXT, traded_at TEXT);
    CREATE TABLE positions (id INTEGER PRIMARY KEY, account_id INTEGER, code TEXT, name TEXT, quantity INTEGER, available_qty INTEGER, avg_cost REAL, current_price REAL, market_value REAL, unrealized_pnl REAL, unrealized_pnl_pct REAL, first_buy_date TEXT, updated_at TEXT);
    CREATE TABLE cash_flows (id INTEGER PRIMARY KEY, account_id INTEGER, flow_type TEXT, amount REAL, balance_after REAL, note TEXT, flow_date TEXT, created_at TEXT);
    CREATE TABLE account_snapshots (id INTEGER PRIMARY KEY, account_id INTEGER, date TEXT, total_capital REAL, cash REAL, market_value REAL, unrealized_pnl REAL, realized_pnl REAL, position_count INTEGER, created_at TEXT);
    CREATE TABLE intel_items (id INTEGER PRIMARY KEY, category TEXT, title TEXT, summary TEXT, content TEXT, source TEXT, source_url TEXT, related_codes TEXT, importance INTEGER, tags TEXT, published_at TEXT, created_at TEXT);
    CREATE TABLE research_items (id INTEGER PRIMARY KEY, title TEXT, category TEXT, summary TEXT, content TEXT, related_codes TEXT, status TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE stock_evaluations (id INTEGER PRIMARY KEY, stock_code TEXT, stock_name TEXT, eval_date TEXT, fundamental_eval TEXT, sector_eval TEXT, supply_chain_eval TEXT, chain_position_eval TEXT, overall_eval TEXT, rating TEXT, deep_analysis TEXT, approval_status TEXT, analysis_date TEXT, approve_comment TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE watchlist (id INTEGER PRIMARY KEY, code TEXT, group_name TEXT, sort INTEGER, note TEXT, added_at TEXT);
    CREATE TABLE stock_meta (code TEXT PRIMARY KEY, name TEXT, market TEXT, industry TEXT, updated_at TEXT);
    CREATE TABLE dividends (code TEXT, ex_date TEXT, plan TEXT, bonus_rmb_per_10 REAL, progress TEXT, notice_date TEXT, record_date TEXT, pay_date TEXT, updated_at TEXT);
    CREATE TABLE holdings_history (id INTEGER PRIMARY KEY, snapshot_date TEXT, source TEXT, stock_code TEXT, stock_name TEXT, shares REAL, cost_price REAL, market_price REAL, amount REAL, ratio REAL, note TEXT, asset_type TEXT, created_at TEXT);
    CREATE TABLE stock_feedback (id INTEGER PRIMARY KEY, code TEXT, name TEXT, content TEXT, reply TEXT, status TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE klines (code TEXT, period TEXT, ts INTEGER, open REAL, high REAL, low REAL, close REAL, volume REAL, turnover REAL, PRIMARY KEY (code, period, ts));
  `)
  const now = '2026-01-15T10:00:00.000Z'
  db.prepare("INSERT INTO accounts VALUES (1,'Demo Sim','simulated',200000,200000,0,'ai_auto','active',0,?,?,NULL)").run(now, now)
  db.prepare("INSERT INTO accounts VALUES (2,'Demo Real','real_record',100000,100000,0,'manual','active',1,?,?,NULL)").run(now, now)
  db.prepare("INSERT INTO orders VALUES (1,1,'sh600000','浦发银行','buy','limit',1000,10,1000,10,'filled','demo','logic','10%','ai_auto',5,0,0.1,NULL,?,?)").run(now, now)
  db.prepare("INSERT INTO trades VALUES (1,1,1,'sh600000','浦发银行','buy',1000,10,10000,5,0,0.1,10005.1,0,0,'demo','logic','ai_auto',?)").run(now)
  db.prepare("INSERT INTO positions VALUES (1,1,'sh600000','浦发银行',1000,1000,10.0051,10.5,10500,494.9,4.95,'2026-01-15',?)").run(now)
  db.prepare("INSERT INTO account_snapshots VALUES (1,1,'2026-01-15',200494.9,189994.9,10500,494.9,0,1,?)").run(now)
  db.prepare("INSERT INTO intel_items VALUES (1,'macro','Synthetic macro note','summary','body','unit-test','https://example.com','sh600000',3,'[]','2026-01-15',?)").run(now)
  db.prepare("INSERT INTO research_items VALUES (1,'Synthetic research','macro','summary','body','sh600000','published',?,?)").run(now, now)
  db.prepare("INSERT INTO stock_evaluations VALUES (1,'sh600000','浦发银行','2026-01-15','ok','ok','ok','ok','ok','watch','demo','approved','2026-01-15',NULL,?,?)").run(now, now)
  db.prepare("INSERT INTO watchlist VALUES (1,'sh600000','核心',0,'demo',?)").run(now)
  db.prepare("INSERT INTO stock_meta VALUES ('sh600000','浦发银行','sh','银行',?)").run(now)
  db.close()
  return dbPath
}

async function createSyntheticBrainZip(zipPath: string): Promise<string> {
  const files: Record<string, string> = {
    'theses/示例标的.md': '---\ntype: thesis\ncode: sh600000\nstatus: 观察\n---\n\n# 示例标的\n\n这是一个用于开源回归测试的脱敏认知示例。\n',
    'facts/stocks/示例标的.md': '---\ntype: fact\ncode: sh600000\n---\n\n# 示例标的事实档案\n\n关联 [[theses/示例标的]]。\n',
    'insights/research/research-2026-01-15-demo.md': '---\ntype: research\ndate: 2026-01-15\n---\n\n# 示例行业调研\n\n引用 [[theses/示例标的]]。\n'
  }
  const manifest = {
    format: 'kairoden-markets-brain-package',
    format_version: '1.0',
    exported_at: nowIso(),
    files: Object.entries(files).map(([rel, body]) => {
      const buf = Buffer.from(body, 'utf8')
      return { path: rel, bytes: buf.length, sha256: sha256(buf) }
    })
  }
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), 'manifest.json')
  for (const [rel, body] of Object.entries(files)) {
    zip.addBuffer(Buffer.from(body, 'utf8'), rel)
  }
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(zipPath)
    out.on('close', () => resolve())
    out.on('error', reject)
    zip.outputStream.pipe(out)
    zip.end()
  })
  return zipPath
}

describe('legacy migration', () => {
  it('imports a synthetic 1.0.x database and reconciles the ledger', () => {
    const dir = tempDir('migration')
    const legacyDb = createSyntheticLegacyDb(path.join(dir, 'synthetic_legacy.db'))
    const store = new Store(path.join(dir, 'test.db'))
    const admin = createUser(store, { username: 'admin', password: 'admin123', role: 'admin', displayName: '管理员' })
    const report = migrateOldDatabase(store, admin.id, legacyDb)
    expect(report.ok).toBe(true)
    expect(report.counts.trades).toBe(1)
    expect(report.counts.account_snapshots).toBe(1)
    expect(report.counts.intel_items).toBe(1)
    expect(report.counts.research_items).toBe(1)
    expect(report.counts.stock_evaluations).toBe(1)
    expect(report.counts.watchlist).toBe(1)
    expect(report.reconciliation?.newPositionCount).toBe(1)
    const accounts = store.db.prepare('SELECT * FROM accounts ORDER BY id').all() as Record<string, unknown>[]
    expect(accounts.length).toBe(2)
    const simulated = accounts.find((a) => a.type === 'simulated')!
    const positions = store.db.prepare('SELECT * FROM positions WHERE account_id = ?').all(Number(simulated.id)) as Record<
      string,
      unknown
    >[]
    expect(positions.length).toBe(1)
    // cash is derived from the trade ledger, not a hand-written number
    const trades = store.db
      .prepare("SELECT COALESCE(SUM(cash_delta),0) v FROM trades WHERE account_id = ?")
      .get(Number(simulated.id)) as { v: number }
    expect(Number(simulated.initial_capital) + Number(trades.v)).toBeCloseTo(189994.9, 1)
    store.close()
  })
})

describe('brain package', () => {
  it('imports a synthetic brain package, exports it encrypted, and imports it again', async () => {
    const dir = tempDir('brain')
    const seedZip = await createSyntheticBrainZip(path.join(dir, 'synthetic-brain.zip'))
    const store = new Store(path.join(dir, 'test.db'))
    const admin = createUser(store, { username: 'brain', password: 'brain123', role: 'admin' })
    void admin
    const vault = path.join(dir, 'brain')
    const brain = new BrainService(store, {
      vaultPath: vault,
      backupsDir: path.join(dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    const init = brain.init()
    expect(init.rootVersion).toBe('6')
    expect(init.restoredRoot).toBe(false)
    const pkg = new BrainPackageService(store, brain, path.join(dir, 'backups'))
    const preview = await pkg.preview(seedZip)
    expect(preview.manifestValid).toBe(true)
    expect(preview.counts.files).toBe(3)
    expect(preview.summary.added).toBe(3)
    expect(preview.hashErrors.length).toBe(0)
    const report = pkg.apply(preview, { mode: 'merge' })
    expect(Number(report.applied)).toBe(3)
    const baseDocs = Number(brain.stats().documents)
    expect(baseDocs).toBeGreaterThanOrEqual(3)
    expect(brain.rootVersion()).toBe('6')
    expect(brain.search('示例标的').length).toBeGreaterThan(0)
    const graph = brain.graph(undefined, 2, 500)
    expect(graph.nodes.length).toBeGreaterThan(0)
    const memory = buildMemoryContext(brain, store, { budgetTokens: 30000 })
    expect(memory.tokens).toBeLessThanOrEqual(30000)
    expect(memory.text).toContain('记忆使用协议')
    expect(memory.sections.some((x) => x.name.includes('记忆目录'))).toBe(true)

    const exportPath = path.join(dir, 'export.zip')
    const exported = await pkg.exportPackage({ destination: exportPath, exportType: 'full' })
    expect(exported.markdown).toBe(baseDocs)
    expect(fs.existsSync(exportPath)).toBe(true)

    const encPath = path.join(dir, 'export-encrypted.zip')
    const encPassword = `pw-${crypto.randomUUID()}`
    const encrypted = await pkg.exportPackage({ destination: encPath, exportType: 'full', encryptPassword: encPassword })
    expect(encrypted.encrypted).toBe(true)
    expect(encrypted.path.endsWith('.km-brain.enc')).toBe(true)
    const encPreview = await pkg.preview(encrypted.path, encPassword)
    expect(encPreview.counts.markdown).toBe(baseDocs)
    await expect(pkg.preview(encrypted.path, 'wrong-password')).rejects.toThrow()

    const vault2 = path.join(dir, 'brain2')
    const brain2 = new BrainService(store, {
      vaultPath: vault2,
      backupsDir: path.join(dir, 'backups2'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    brain2.init()
    const pkg2 = new BrainPackageService(store, brain2, path.join(dir, 'backups2'))
    const preview2 = await pkg2.preview(exportPath)
    expect(preview2.summary.added).toBeGreaterThan(0)
    pkg2.apply(preview2, { mode: 'replace' })
    expect(Number(brain2.stats().documents)).toBe(baseDocs)
    const sample = 'identity/identity.md'
    expect(sha256(fs.readFileSync(path.join(vault, sample)))).toBe(sha256(fs.readFileSync(path.join(vault2, sample))))
    store.close()
  }, 120000)
})

describe('trading engine', () => {
  it('enforces reason, fees, cash and T+1, and rebuilds from the ledger', async () => {
    const dir = tempDir('trading')
    const store = new Store(path.join(dir, 'test.db'))
    const admin = createUser(store, { username: 'trader', password: 'trader123', role: 'admin' })
    const accountId = Number(
      store.db
        .prepare(
          'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, readonly, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
        )
        .run(admin.id, '测试模拟盘', 'simulated', 100000, 100000, nowIso(), nowIso()).lastInsertRowid
    )
    let price = 10
    const market = {
      getQuote: async () => ({
        code: 'sh600000',
        name: '浦发银行',
        price,
        prevClose: price,
        open: price,
        high: price,
        low: price,
        change: 0,
        changePct: 0,
        volume: 0,
        amount: 0,
        turnover: null,
        pe: null,
        pb: null,
        marketCap: null,
        time: nowIso(),
        source: 'local' as const,
        stale: false
      }),
      getQuotes: async () => [],
      indices: async () => []
    }
    const trading = new TradingService(store, market as never)
    await expect(
      trading.placeOrder(admin.id, accountId, {
        code: '600000',
        direction: 'buy',
        orderType: 'market',
        quantity: 100,
        reason: '太短',
        falsification: '证伪',
        positionPlan: '首仓'
      })
    ).rejects.toThrow(/交易逻辑/)
    await expect(
      trading.placeOrder(admin.id, accountId, {
        code: 'sh000001',
        direction: 'buy',
        orderType: 'market',
        quantity: 100,
        reason: '测试指数不可交易，这段理由足够长',
        falsification: '测试证伪',
        positionPlan: '不建仓'
      })
    ).rejects.toThrow(/指数/)
    const preview = await trading.previewOrder(admin.id, accountId, {
      code: '600000',
      direction: 'buy',
      orderType: 'market',
      quantity: 1000,
      reason: 'preview',
      falsification: 'preview',
      positionPlan: 'preview'
    })
    expect(Number(preview.executionPrice)).toBeCloseTo(10, 2)
    expect(Number(preview.totalFees)).toBeCloseTo(5.1, 1)
    expect(Number(preview.avgCostAfter)).toBeCloseTo(10.01, 2)
    expect(Number(preview.cashAfter)).toBeCloseTo(89994.9, 1)
    const buy = await trading.placeOrder(admin.id, accountId, {
      code: '600000',
      direction: 'buy',
      orderType: 'market',
      quantity: 1000,
      reason: '估值低位，基本面稳定，分批建仓',
      falsification: '跌破净资产且不良率上升',
      positionPlan: '首仓 10%'
    })
    expect(Number((buy as { cash: number }).cash)).toBeCloseTo(100000 - 10000 - 5 - 0.1, 1)
    const pos = store.db.prepare('SELECT * FROM positions WHERE account_id = ?').get(accountId) as Record<string, unknown>
    expect(pos.available_qty).toBe(0)
    const ledger = trading.tradeLedger(admin.id, accountId, '600000', 10)
    expect(Number(ledger[0].avg_cost_after)).toBeCloseTo(10.01, 2)
    expect(Number(ledger[0].position_qty_after)).toBe(1000)
    // Account summaries must revalue positions from the quote cache, not just the
    // stale market_value written by the last ledger replay.
    store.db
      .prepare('INSERT OR REPLACE INTO quote_cache (code, payload, fetched_at, source) VALUES (?, ?, ?, ?)')
      .run('sh600000', JSON.stringify({ code: 'sh600000', price: 11, prevClose: 10 }), nowIso(), 'local')
    const live = trading.summary(admin.id, accountId)
    expect(live.marketValue).toBeCloseTo(11000, 1)
    // Today's buy is measured from its all-in cost, not yesterday's close.
    expect(live.todayPnl).toBeCloseTo(994.9, 1)
    expect(live.totalAssets).toBeCloseTo(live.cash + 11000, 1)
    store.db.prepare('DELETE FROM quote_cache WHERE code = ?').run('sh600000')
    await expect(
      trading.placeOrder(admin.id, accountId, {
        code: '600000',
        direction: 'sell',
        orderType: 'market',
        quantity: 1000,
        reason: '止盈离场，验证逻辑结束',
        falsification: '继续上涨则复盘判断',
        positionPlan: '清仓'
      })
    ).rejects.toThrow(/T\+1/)
    // Move the trade to yesterday to simulate the next trading day.
    store.db.prepare("UPDATE trades SET trade_date = date('now','-1 day') WHERE account_id = ?").run(accountId)
    // Availability must be derived on read; no manual replay should be required.
    const nextDay = trading.summary(admin.id, accountId)
    expect(nextDay.positions[0].available_qty).toBe(1000)
    trading.recomputeAccount(accountId)
    expect(
      (store.db.prepare('SELECT available_qty FROM positions WHERE account_id = ?').get(accountId) as { available_qty: number })
        .available_qty
    ).toBe(1000)
    price = 11
    store.db
      .prepare('INSERT OR REPLACE INTO quote_cache (code, payload, fetched_at, source) VALUES (?, ?, ?, ?)')
      .run('sh600000', JSON.stringify({ code: 'sh600000', name: '浦发银行', price: 11 }), nowIso(), 'local')
    const sell = await trading.placeOrder(admin.id, accountId, {
      code: '600000',
      direction: 'sell',
      orderType: 'limit',
      quantity: 1000,
      price: 11,
      reason: '达到目标价，兑现收益并复盘',
      falsification: '若继续上涨则复核卖出纪律',
      positionPlan: '清仓'
    })
    expect(Number((sell as { cash: number }).cash)).toBeCloseTo(100000 - 10000 - 5.1 + 11000 - 5 - 5.5 - 0.11, 1)
    const rebuilt = trading.recomputeAccount(accountId)
    expect(rebuilt.positions.length).toBe(0)
    const sellTrade = store.db
      .prepare("SELECT * FROM trades WHERE account_id = ? AND direction = 'sell'")
      .get(accountId) as Record<string, unknown>
    expect(Number(sellTrade.pnl)).toBeGreaterThan(900)
    expect(store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(accountId)).toEqual({ c: 2 })
    store.close()
  })

  it('lays out the OpenCode Go preset with gateway headers and encrypted keys', () => {
    const preset = presetById('opencode-go')
    expect(preset?.baseUrl).toBe('https://opencode.ai/zen/go/v1')
    expect(preset?.protocol).toBe('openai')
    expect(preset?.defaultModel).toBe('deepseek-v4.1-flash')
    expect(preset?.models.length).toBeGreaterThan(8)
    expect(preset?.models.every((m) => m.tools)).toBe(true)

    expect(sanitizeBaseUrl('https://opencode.ai/zen/go/v1/')).toBe('https://opencode.ai/zen/go/v1')
    expect(() => sanitizeBaseUrl('javascript:alert(1)')).toThrow()
    expect(() => sanitizeBaseUrl('https://user:pass@example.com/v1')).toThrow()

    const dir = tempDir('providers')
    const store = new Store(path.join(dir, 'test.db'))
    const svc = new ProviderService(store, crypto.randomUUID())
    const fakeKey = `sk-${crypto.randomUUID()}`
    const created = svc.add({
      name: '',
      preset: 'opencode-go',
      protocol: 'openai',
      model: 'deepseek-v4.1-flash',
      apiKey: fakeKey
    })
    expect(created.name).toBe('OpenCode Go (Chat)')
    expect(created.presetName).toContain('OpenCode Go')
    expect(created.hasKey).toBe(true)
    expect(created.apiKeyMasked).not.toContain(fakeKey)
    expect(created.models.length).toBeGreaterThan(8)
    expect(created.contextWindow).toBeGreaterThanOrEqual(1000000)
    expect(created.maxTokens).toBeGreaterThanOrEqual(128000)
    const full = svc.get(created.id)
    expect(full?.sessionId).toBeTruthy()
    const headers = providerHeaders(full!, true)
    expect(headers.Authorization).toBe(`Bearer ${fakeKey}`)
    expect(headers['x-opencode-session']).toBe(full!.sessionId)
    expect(headers['Content-Type']).toBe('application/json')

    const custom = svc.add({
      name: 'Local OpenAI Compatible',
      preset: 'custom',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'local-model',
      apiKey: fakeKey
    })
    const cHeaders = providerHeaders(svc.get(custom.id)!, false)
    expect(cHeaders.Authorization).toBe(`Bearer ${fakeKey}`)
    expect(cHeaders['x-opencode-session']).toBeUndefined()
    store.close()
  })

  it('computes TWR cash-flow-neutral performance', () => {
    const dir = tempDir('perf')
    const store = new Store(path.join(dir, 'test.db'))
    const admin = createUser(store, { username: 'perf', password: 'perf123', role: 'admin' })
    const accountId = Number(
      store.db
        .prepare(
          'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(admin.id, '绩效盘', 'simulated', 100000, 100000, nowIso(), nowIso()).lastInsertRowid
    )
    const ins = store.db.prepare(
      'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    ins.run(accountId, admin.id, '2026-01-02', 100000, 100000, 0, nowIso())
    ins.run(accountId, admin.id, '2026-01-05', 110000, 110000, 0, nowIso())
    store.db
      .prepare('INSERT INTO cash_flows (account_id, user_id, date, amount, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(accountId, admin.id, '2026-01-05', 10000, 'deposit', nowIso())
    ins.run(accountId, admin.id, '2026-01-06', 111100, 111100, 0, nowIso())
    const perf = new PerformanceService(store)
    const summary = perf.summary(admin.id, accountId)
    expect(summary.twr).toBeCloseTo(1, 2) // (110000-10000)/100000 * 111100/110000 = 1.01
    store.close()
  })

  it('measures a drawdown as one peak-to-trough wave, not the continuous curve', () => {
    const points = [
      { date: '2026-01-01', twr: 0 },
      { date: '2026-01-02', twr: -5 },
      { date: '2026-01-03', twr: -10 },
      { date: '2026-01-04', twr: -3 },
      { date: '2026-01-05', twr: 1 },
      { date: '2026-01-06', twr: -4 },
      { date: '2026-01-07', twr: -8 }
    ] as never
    const episodes = drawdownEpisodes(points)
    expect(episodes.length).toBe(2)
    expect(episodes[0].peakDate).toBe('2026-01-01')
    expect(episodes[0].troughDate).toBe('2026-01-03')
    expect(episodes[0].recoveryDate).toBe('2026-01-05')
    expect(episodes[0].depth).toBeCloseTo(-10, 1)
    expect(episodes[1].ongoing).toBe(true)
  })
})

describe('daily kline timestamps', () => {
  it('normalizes day bars to Beijing midnight and keeps one row per trading day', () => {
    const bjMidnight = Date.parse('2025-08-12T00:00:00+08:00')
    const utcMidnight = Date.parse('2025-08-12T00:00:00Z') // legacy 08:00 Beijing row
    expect(dailyBarTs(utcMidnight)).toBe(bjMidnight)
    const merged = dedupeDailyCandles([
      { ts: utcMidnight, time: '', open: 1, high: 2, low: 1, close: 2, volume: 10, amount: 20 },
      { ts: bjMidnight, time: '', open: 1.1, high: 2.1, low: 1.1, close: 2.1, volume: 11, amount: 21 }
    ])
    expect(merged.length).toBe(1)
    expect(merged[0].ts).toBe(bjMidnight)
    expect(merged[0].close).toBe(2.1)
  })

  it('dedupes legacy rows on read and cleans them on the next startup', () => {
    const dir = tempDir('daily-klines')
    const dbPath = path.join(dir, 'test.db')
    const first = new Store(dbPath)
    const insert = first.db.prepare(
      'INSERT INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const bjMidnight = Date.parse('2025-08-12T00:00:00+08:00')
    const utcMidnight = Date.parse('2025-08-12T00:00:00Z')
    insert.run('sh600000', 'day', bjMidnight, 1.1, 2.1, 1.1, 2.1, 11, 21)
    insert.run('sh600000', 'day', utcMidnight, 1, 2, 1, 2, 10, 20)
    const market = new MarketService(first)
    const read = market.getLocalKline('sh600000', 'day')
    expect(read.length).toBe(1)
    expect(read[0].ts).toBe(bjMidnight)
    // pretend the cleanup marker was never written (upgrade from an older build)
    first.db.prepare("DELETE FROM app_meta WHERE key = 'klines_daily_ts_v231'").run()
    first.close()

    const second = new Store(dbPath)
    const rows = second.db.prepare("SELECT ts FROM klines WHERE code = 'sh600000'").all() as { ts: number }[]
    expect(rows.length).toBe(1)
    expect(rows[0].ts).toBe(bjMidnight)
    second.close()
  })
})
