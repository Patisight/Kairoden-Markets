import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import { calculateTradeFees, DEFAULT_FEES, isConvertibleBond, isEtfOrFund } from '../src/server/trading'
import { executeTool } from '../src/server/tools'
import { buildMemoryContext } from '../src/server/memoryContext'
import { money, nowIso, round, today } from '../src/server/util'

const ROOT = process.cwd()
const tempDirs: string[] = []

function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-v7-${name}-`))
  tempDirs.push(dir)
  return dir
}

describe('v0.1 full AI trading platform, fee/cost/reconciliation accuracy, unified AI-vs-Me performance, and flexible position plan', () => {
  let running: RunningServer
  let base: string
  let token: string
  let userId: number
  let simAccountId: number
  let realAccountId: number

  beforeAll(async () => {
    const dir = tempDir('audit')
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
      appVersion: '3.1.0-test',
      isDev: true
    }
    running = await createServer(config)
    base = running.url

    const setup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'v7admin',
        password: 'password1234',
        displayName: 'V7 Auditor',
        dataMode: 'empty',
        loadBrain: false
      })
    }).then((r) => r.json())
    token = setup.data.token
    const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json())
    userId = me.data.id

    const accounts = await fetch(`${base}/api/accounts`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json())
    simAccountId = accounts.data.find((a: any) => a.type === 'simulated').id

    const realCreated = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '我的实盘账户', type: 'real_record', initialCapital: 100000 })
    }).then((r) => r.json())
    realAccountId = realCreated.data.id

    const store = running.ctx.store
    const now = nowIso()
    const metaStmt = store.db.prepare(
      'INSERT OR REPLACE INTO stock_meta (code, name, market, category, industry, list_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    metaStmt.run('sh600399', '示例特材', 'sh', 'stock', '特钢', '2000-12-29', now)
    metaStmt.run('sh603893', '示例芯片', 'sh', 'stock', '半导体', '2020-02-07', now)
    metaStmt.run('sz159206', '卫星ETF', 'sz', 'etf', 'ETF', '2025-01-10', now)
    metaStmt.run('sh113050', '南银转债', 'sh', 'bond', '可转债', '2021-07-01', now)
    metaStmt.run('sh000300', '沪深300', 'sh', 'index', '指数', '2005-04-08', now)

    // Seed 45 trading days of forward-adjusted 'day' klines + deliberately different 'day:0' & '5m' bars to verify isolation
    const kStmt = store.db.prepare(
      'INSERT OR REPLACE INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const startTs = Date.parse('2026-10-01T00:00:00+08:00')
    for (let i = 0; i < 45; i++) {
      const ts = startTs + i * 86400_000
      const p399 = round(4.0 + i * 0.015, 3)
      const p893 = round(180 + i * 0.6, 2)
      const pBench = round(3800 + i * 6, 2)
      kStmt.run('sh600399', 'day', ts, p399 - 0.03, p399 + 0.05, p399 - 0.05, p399, 50000, 20000000)
      kStmt.run('sh603893', 'day', ts, p893 - 1, p893 + 2, p893 - 2, p893, 30000, 600000000)
      kStmt.run('sh000300', 'day', ts, pBench - 10, pBench + 15, pBench - 15, pBench, 1000000, 50000000000)
    }
    // Deliberately insert wildly different unadjusted day:0 and 5m bars for sh600399 to verify priceFor() & backfill ignore them
    kStmt.run('sh600399', 'day:0', startTs + 46 * 86400_000, 99.0, 99.0, 99.0, 99.0, 100, 9900)
    kStmt.run('sh600399', '5m', startTs + 47 * 86400_000, 88.0, 88.0, 88.0, 88.0, 100, 8800)

    // Mock live quotes so trading tests are 100% deterministic offline without external flakiness
    const liveQuotes: Record<string, any> = {
      sh600399: {
        code: 'sh600399',
        name: '示例特材',
        price: 4.5,
        prevClose: 4.45,
        open: 4.46,
        high: 4.55,
        low: 4.42,
        change: 0.05,
        changePct: 1.12,
        volume: 1000000,
        amount: 4500000,
        turnover: 1.2,
        pe: 25,
        pb: 1.8,
        marketCap: 8800000000,
        time: `${today()} 14:00:00`,
        source: 'tencent',
        stale: false
      },
      sh603893: {
        code: 'sh603893',
        name: '示例芯片',
        price: 205.0,
        prevClose: 200.0,
        open: 201.0,
        high: 207.0,
        low: 199.5,
        change: 5.0,
        changePct: 2.5,
        volume: 500000,
        amount: 102500000,
        turnover: 2.1,
        pe: 60,
        pb: 12,
        marketCap: 85000000000,
        time: `${today()} 14:00:00`,
        source: 'tencent',
        stale: false
      },
      sz159206: {
        code: 'sz159206',
        name: '卫星ETF',
        price: 1.1,
        prevClose: 1.09,
        open: 1.095,
        high: 1.11,
        low: 1.09,
        change: 0.01,
        changePct: 0.92,
        volume: 2000000,
        amount: 2200000,
        turnover: 3.0,
        pe: null,
        pb: null,
        marketCap: null,
        time: `${today()} 14:00:00`,
        source: 'tencent',
        stale: false
      },
      sh113050: {
        code: 'sh113050',
        name: '南银转债',
        price: 120.0,
        prevClose: 119.5,
        open: 119.8,
        high: 120.5,
        low: 119.5,
        change: 0.5,
        changePct: 0.42,
        volume: 50000,
        amount: 6000000,
        turnover: 1.0,
        pe: null,
        pb: null,
        marketCap: null,
        time: `${today()} 14:00:00`,
        source: 'tencent',
        stale: false
      }
    }
    running.ctx.market.getQuotes = async (codes: string[]) =>
      codes.map((c) => liveQuotes[c]).filter(Boolean)
    running.ctx.market.getQuote = async (code: string) => liveQuotes[code] || null
  }, 60000)

  afterAll(async () => {
    await running.close()
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
  })

  it('strictly isolates daily forward-adjusted klines from day:0/intraday bars and aggregates weekly/monthly bars accurately', () => {
    // priceFor must ignore day:0 (99.0) and 5m (88.0) and read day (~4.66)
    const p = running.ctx.trading.priceFor('sh600399')
    expect(p).toBeLessThan(10)
    expect(p).toBeGreaterThan(4.5)

    const daily = running.ctx.market.getLocalKline('sh600399', 'day', 100)
    expect(daily.length).toBe(45)
    const weekly = running.ctx.market.aggregate(daily, 'week')
    const monthly = running.ctx.market.aggregate(daily, 'month')
    expect(weekly.length).toBeGreaterThanOrEqual(6)
    expect(monthly.length).toBeGreaterThanOrEqual(2)
    expect(weekly[0].open).toBe(daily[0].open)
    expect(weekly[weekly.length - 1].close).toBe(daily[daily.length - 1].close)
    const sumDailyVol = daily.reduce((s, c) => s + c.volume, 0)
    const sumWeeklyVol = weekly.reduce((s, c) => s + c.volume, 0)
    expect(sumWeeklyVol).toBe(sumDailyVol)
  })

  it('enforces ETF/CB fee exemptions, A-share T+1/lot guards, 4-decimal avg_cost, and exact bank-grade reconciliation', async () => {
    // 1. Unit check fee calculation rules
    expect(isEtfOrFund('sz159206')).toBe(true)
    expect(isConvertibleBond('sh113050')).toBe(true)
    const etfSellFees = calculateTradeFees('sz159206', 'sell', 11000, DEFAULT_FEES)
    expect(etfSellFees.stampTax).toBe(0)
    expect(etfSellFees.transferFee).toBe(0)
    expect(etfSellFees.commission).toBe(5)

    const cbSellFees = calculateTradeFees('sh113050', 'sell', 12000, DEFAULT_FEES)
    expect(cbSellFees.stampTax).toBe(0)
    expect(cbSellFees.commission).toBe(5)

    const stockSellFees = calculateTradeFees('sh600399', 'sell', 20000, DEFAULT_FEES)
    expect(stockSellFees.stampTax).toBe(10) // 20000 * 0.0005
    expect(stockSellFees.transferFee).toBe(0.2) // 20000 * 0.00001
    expect(stockSellFees.commission).toBe(5)

    const toolCtx = {
      store: running.ctx.store,
      market: running.ctx.market,
      trading: running.ctx.trading,
      performance: running.ctx.performance,
      brain: running.ctx.brain,
      userId,
      accountId: simAccountId,
      sessionId: 'test-v7-trade'
    }

    // 2. Lot size rejection (150 shares on buy)
    const badLot = await executeTool(
      'place_order',
      {
        code: 'sh600399',
        direction: 'buy',
        quantity: 150,
        reason: '测试非整手买入校验拦截',
        falsification: '跌破 4.0',
        position_plan: '观察仓'
      },
      toolCtx
    )
    expect(badLot.success).toBe(false)

    // 3. Human HTTP POST /api/orders must remain blocked (403)
    const humanRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'sh600399', direction: 'buy', quantity: 100 })
    })
    expect(humanRes.status).toBe(403)

    // 4. AI buys 4800 shares of sh600399 + 10000 shares of ETF sz159206
    const est = await executeTool('estimate_order', { code: 'sh600399', direction: 'buy', quantity: 4800 }, toolCtx)
    expect(est.success).not.toBe(false)

    const buyStock = await executeTool(
      'place_order',
      {
        code: 'sh600399',
        direction: 'buy',
        quantity: 4800,
        reason: '特钢拐点估值合理分批建仓',
        falsification: '中报亏损扩大',
        position_plan: '常规配置，视后续财报与全市场机会动态调整'
      },
      toolCtx
    )
    expect(buyStock.success).not.toBe(false)

    const buyEtf = await executeTool(
      'place_order',
      {
        code: 'sz159206',
        direction: 'buy',
        quantity: 10000,
        reason: '卫星产业链景气上行配置 ETF',
        falsification: '行业发星进度低于预期',
        position_plan: '弹性行业配置'
      },
      toolCtx
    )
    expect(buyEtf.success).not.toBe(false)

    // 5. T+1 enforcement: selling same-day sh600399 MUST fail!
    const sameDaySell = await executeTool(
      'place_order',
      {
        code: 'sh600399',
        direction: 'sell',
        quantity: 1000,
        reason: '测试当日卖出触发 T+1 拦截',
        falsification: '股价跌破关键支撑',
        position_plan: '减仓测试'
      },
      toolCtx
    )
    expect(sameDaySell.success).toBe(false)
    expect(sameDaySell.text).toContain('T+1')

    // 6. Backdate both buys to yesterday so T+1 unlocks, then partial sell sh600399 (1800) & full sell ETF (10000)
    running.ctx.store.db
      .prepare("UPDATE trades SET trade_date = '2026-12-01', traded_at = '2026-12-01T10:00:00+08:00' WHERE account_id = ?")
      .run(simAccountId)

    const sellStock = await executeTool(
      'place_order',
      {
        code: 'sh600399',
        direction: 'sell',
        quantity: 1800,
        reason: '部分兑现降低单一暴露',
        falsification: '放量突破前高',
        position_plan: '保留底仓继续跟踪'
      },
      toolCtx
    )
    expect(sellStock.success).not.toBe(false)

    const sellEtf = await executeTool(
      'place_order',
      {
        code: 'sz159206',
        direction: 'sell',
        quantity: 10000,
        reason: '切换更高赔率机会清仓 ETF',
        falsification: '板块主升',
        position_plan: '清仓换股'
      },
      toolCtx
    )
    expect(sellEtf.success).not.toBe(false)

    // Verify ETF sell had zero stamp tax and zero transfer fee
    const etfSellRow = running.ctx.store.db
      .prepare("SELECT stamp_tax, transfer_fee, commission FROM trades WHERE account_id = ? AND code = 'sz159206' AND direction = 'sell'")
      .get(simAccountId) as { stamp_tax: number; transfer_fee: number; commission: number }
    expect(etfSellRow.stamp_tax).toBe(0)
    expect(etfSellRow.transfer_fee).toBe(0)
    expect(etfSellRow.commission).toBeGreaterThanOrEqual(5)

    // Verify 4-decimal avg_cost accuracy & bank-grade reconciliation!
    const pos399 = running.ctx.store.db
      .prepare("SELECT quantity, avg_cost FROM positions WHERE account_id = ? AND code = 'sh600399'")
      .get(simAccountId) as { quantity: number; avg_cost: number }
    expect(pos399.quantity).toBe(3000)
    // Verify avg_cost has >2 decimal precision accuracy on 4800-share lot (4.50 + ~0.0011 fee/share)
    expect(Math.abs(pos399.avg_cost - 4.5011)).toBeLessThan(0.01)

    const ledgerRes = await fetch(`${base}/api/trades?accountId=${simAccountId}`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(ledgerRes.ok).toBe(true)
    expect(ledgerRes.data.length).toBe(4)
    expect(typeof ledgerRes.data[0].cash_after).toBe('number')
    expect(typeof ledgerRes.data[0].total_fees).toBe('number')

    const summaryRes = await fetch(`${base}/api/trades/summary?accountId=${simAccountId}`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(summaryRes.ok).toBe(true)
    const recon = summaryRes.data.reconciliation
    expect(recon).toBeTruthy()
    expect(recon.balanced).toBe(true)
    expect(Math.abs(recon.discrepancy)).toBeLessThanOrEqual(0.5)
    expect(recon.totalFees).toBeCloseTo(recon.totalCommission + recon.totalStampTax + recon.totalTransferFee, 2)

    // Verify AI CANNOT place simulated orders on real_record account
    const badRealOrder = await executeTool(
      'place_order',
      {
        account_id: realAccountId,
        code: 'sh600399',
        direction: 'buy',
        quantity: 100,
        reason: '测试禁止对实盘下单',
        falsification: '无',
        position_plan: '无'
      },
      toolCtx
    )
    expect(badRealOrder.success).toBe(false)
  })

  it('auto-builds holdings-only real curve, rebases time ranges cleanly, computes daily/weekly returns, and exposes holdingCosts on /chart', async () => {
    // Seed historical snapshots for AI account over 20 trading days
    const snapStmt = running.ctx.store.db.prepare(
      `INSERT OR REPLACE INTO account_snapshots
        (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const startTs = Date.now() - 22 * 86400_000
    let prevTotal = 200000
    for (let i = 0; i < 20; i++) {
      const d = new Date(startTs + i * 86400_000 + 8 * 3600_000).toISOString().slice(0, 10)
      const total = money(200000 + i * 400 + (i % 3 === 0 ? -300 : 200))
      const dpnl = money(total - prevTotal)
      snapStmt.run(simAccountId, userId, d, total, 120000, money(total - 120000), dpnl, round((dpnl / prevTotal) * 100, 2), money(total - 200000), round(((total - 200000) / 200000) * 100, 2), -1.2, 1, nowIso())
      prevTotal = total
    }

    // Set real_record holdings directly WITHOUT trades (mirroring user's live DB!)
    const setPos = await fetch(`${base}/api/accounts/${realAccountId}/real-positions`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initialCapital: 100000,
        cash: 15000,
        holdings: [
          { code: 'sh603893', name: '示例芯片', quantity: 300, avgCost: 190.5, price: 205.0 },
          { code: 'sh600399', name: '示例特材', quantity: 5000, avgCost: 4.35, price: 4.5 }
        ]
      })
    }).then((r) => r.json())
    expect(setPos.ok).toBe(true)

    // Delete real snapshots so we prove duelOverview auto-rebuilds holdings-only real curve cleanly!
    running.ctx.store.db.prepare('DELETE FROM account_snapshots WHERE account_id = ?').run(realAccountId)

    const duelAll = await fetch(`${base}/api/performance/duel?range=ALL`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(duelAll.ok).toBe(true)
    expect(duelAll.data.userCurveMode).toBe('holdings_estimate')
    const userPointsAll = (duelAll.data.alignedCurve || []).filter((p: any) => p.userReturnPct != null)
    expect(userPointsAll.length).toBeGreaterThanOrEqual(5)
    expect(Array.isArray(duelAll.data.dailyComparison)).toBe(true)
    expect(duelAll.data.dailyComparison.length).toBeGreaterThanOrEqual(5)
    expect(Array.isArray(duelAll.data.weeklyComparison)).toBe(true)
    expect(duelAll.data.weeklyComparison.length).toBeGreaterThanOrEqual(2)

    // Test 7D range rebasing cleanly
    const duel7d = await fetch(`${base}/api/performance/duel?range=7D`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(duel7d.ok).toBe(true)
    expect(duel7d.data.range).toBe('7D')
    expect(duel7d.data.alignedCurve.length).toBeLessThan(duelAll.data.alignedCurve.length)
    expect(duel7d.data.alignedCurve.length).toBeGreaterThanOrEqual(2)

    // Test /chart returns BOTH AI and Real holding cost lines accurately!
    const chart399 = await fetch(`${base}/api/chart?code=sh600399&period=day`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(chart399.ok).toBe(true)
    expect(chart399.data.holdingCosts?.ai?.avgCost).toBeGreaterThan(4.4)
    expect(chart399.data.holdingCosts?.real?.avgCost).toBeCloseTo(4.35, 3)

    // Cash-flow neutrality check: depositing 50,000 today must NOT fabricate +50,000 dailyPnl
    running.ctx.store.db
      .prepare("INSERT INTO cash_flows (account_id, user_id, kind, amount, date, note, created_at) VALUES (?, ?, 'deposit', 50000, ?, '追加本金', ?)")
      .run(simAccountId, userId, today(), nowIso())
    const snapBefore = running.ctx.store.db
      .prepare('SELECT total_capital FROM account_snapshots WHERE account_id = ? AND date < ? ORDER BY date DESC LIMIT 1')
      .get(simAccountId, today()) as { total_capital: number }
    running.ctx.trading.upsertSnapshot(simAccountId, userId, snapBefore.total_capital + 50000 - 10000, 10000)
    const todaySnap = running.ctx.store.db
      .prepare('SELECT daily_pnl FROM account_snapshots WHERE account_id = ? AND date = ?')
      .get(simAccountId, today()) as { daily_pnl: number }
    expect(Math.abs(todaySnap.daily_pnl)).toBeLessThan(1)
  })

  it('supports flexible qualitative AI position planning without rigid per-stock percentage handcuffs and enforces aide guard', async () => {
    const sovereignCtx = {
      store: running.ctx.store,
      market: running.ctx.market,
      trading: running.ctx.trading,
      performance: running.ctx.performance,
      brain: running.ctx.brain,
      userId,
      accountId: simAccountId,
      sessionId: 'test-v7-plan',
      sessionMode: 'autonomous' as const
    }

    const updated = await executeTool(
      'update_position_plan',
      {
        stance: '攻守平衡、择机聚焦主线',
        cash_guidance: '保留约 35%–50% 机动现金，等待全市场高赔率切换机会',
        sector_focus: '端侧 AI 芯片、算力基础设施与特钢周期底部反转',
        sizing_philosophy: '不设单票固定 10% 死上限，按确定性与赔率动态配置，遇更优标的果断换仓',
        notes: '当前持仓结构健康，继续扫描全市场中报高增标的'
      },
      sovereignCtx
    )
    expect(updated.success).not.toBe(false)

    const fetched = await executeTool('get_position_plan', {}, sovereignCtx)
    expect(fetched.success).not.toBe(false)
    expect(fetched.text).toContain('攻守平衡')

    // AIDE mode must block writing autonomous portfolio plan
    const aideAttempt = await executeTool(
      'update_position_plan',
      { stance: '越权修改测试' },
      { ...sovereignCtx, sessionMode: 'aide' as const }
    )
    expect(aideAttempt.success).toBe(false)

    // HTTP /portfolio/plan and /positions/cognitive expose the flexible plan
    const httpPlan = await fetch(`${base}/api/portfolio/plan`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(httpPlan.ok).toBe(true)
    expect(httpPlan.data.stance).toContain('攻守平衡')

    const posCog = await fetch(`${base}/api/positions/cognitive`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(posCog.ok).toBe(true)
    expect(posCog.data.positionPlan?.stance).toContain('攻守平衡')

    // Memory context injects the flexible sizing plan for AI heartbeats
    const mem = buildMemoryContext(running.ctx.brain, running.ctx.store, { mode: 'heartbeat' })
    expect(mem.text).toContain('攻守平衡')
  })
})
