import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { createUser } from '../src/server/auth'
import { AgendaService } from '../src/server/agenda'
import { classifyIntelSignal, IntelRadarService, scoreIntelMateriality, titleSimilarity } from '../src/server/intelRadar'
import { BrainService } from '../src/server/brain'
import { buildMemoryContext } from '../src/server/memoryContext'
import { executeTool, findTool } from '../src/server/tools'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import { nowIso, today } from '../src/server/util'

const ROOT = process.cwd()
const tempDirs: string[] = []

function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-v5-${name}-`))
  tempDirs.push(dir)
  return dir
}

describe('v5 autonomous agenda, macro anti-noise funnel, screener and quantitative technicals', () => {
  let running: RunningServer
  let store: Store
  let userId: number
  let token: string
  let base: string

  beforeAll(async () => {
    const dir = tempDir('api')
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
      appVersion: '2.5.0-test',
      isDev: true
    }
    running = await createServer(config)
    store = running.ctx.store
    base = running.url
    const setup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'v5admin',
        password: 'password1234',
        displayName: 'V5 Tester',
        dataMode: 'empty',
        loadBrain: false
      })
    }).then((r) => r.json())
    token = setup.data.token
    const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json())
    userId = me.data.id

    const now = nowIso()
    store.db
      .prepare('INSERT OR REPLACE INTO stock_meta (code, name, market, category, industry, list_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('sh600519', '贵州茅台', 'sh', 'stock', '白酒', '2001-08-27', now)
    store.db
      .prepare('INSERT OR REPLACE INTO stock_meta (code, name, market, category, industry, list_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('sh603893', '示例芯片', 'sh', 'stock', '半导体', '2020-02-07', now)

    const stmt = store.db.prepare(
      'INSERT OR REPLACE INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const start = Date.parse('2026-01-05T00:00:00+08:00')
    for (let i = 0; i < 140; i++) {
      const ts = start + i * 86400_000
      const basePrice = 100 + i * 0.35 + Math.sin(i / 6) * 3
      stmt.run('sh603893', 'day', ts, basePrice - 0.8, basePrice + 1.4, basePrice - 1.5, basePrice + 0.4, 15000 + i * 50, 1.8)
    }
  }, 60000)

  afterAll(async () => {
    await running.close()
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
  })

  it('AgendaService manages queue priority, deduplication, auto-replenishment, and memory injection', () => {
    const agenda = new AgendaService(store)
    const first = agenda.add(userId, {
      taskType: 'deep_stock_eval',
      title: '示例芯片深度估值与产能校验',
      targetCode: 'sh603893',
      targetName: '示例芯片',
      priority: 65,
      rationale: '边缘侧AI芯片放量跟踪',
      source: 'agent'
    })
    expect(first.deduplicated).toBe(false)

    // Same target + taskType deduplicates and boosts priority cleanly
    const dup = agenda.add(userId, {
      taskType: 'deep_stock_eval',
      title: '重复触发的示例芯片研究',
      targetCode: '603893',
      priority: 90,
      source: 'auto_radar'
    })
    expect(dup.deduplicated).toBe(true)
    expect(dup.task.priority).toBe(90)

    const mem = buildMemoryContext(running.ctx.brain, store, { mode: 'heartbeat' })
    expect(mem.text).toContain('自主研究议程队列')
    expect(mem.text).toContain('示例芯片')

    const next = agenda.pickNext(userId)
    expect(next?.id).toBe(first.task.id)
    const completed = agenda.complete(first.task.id, '已完成五步法评估并更新台账', ['research/603893.md'])
    expect(completed?.status).toBe('done')

    const added = agenda.replenishAutoBacklog(userId)
    expect(added).toBeGreaterThanOrEqual(1)
    const open = agenda.list(userId).filter((t) => t.status === 'pending')
    expect(open.some((t) => t.task_type === 'macro_news' || t.task_type === 'discover_targets')).toBe(true)
  })

  it('IntelRadar filters boilerplate spam and suppresses syndicated near-duplicates', () => {
    expect(classifyIntelSignal('关于召开2026年第二次临时股东大会的通知', '', '公司公告').grade).toBe('C')
    expect(classifyIntelSignal('关于独立董事辞职及补选独立董事候选人的公告', '', '公司公告').grade).toBe('C')
    expect(classifyIntelSignal('关于股票价格今日上涨的股吧热议', '', '网络自媒体').grade).not.toBe('A')

    const strong = classifyIntelSignal('宁德时代：拟投资 120 亿元扩产新一代固态电池项目', '产能预计提升 40%', '交易所')
    expect(strong.grade).toBe('A')
    expect(scoreIntelMateriality('宁德时代：拟投资 120 亿元扩产新一代固态电池项目', '产能预计提升 40%', '交易所')).toBe(5)

    const sim = titleSimilarity(
      '宁德时代公告拟投资120亿元扩产固态电池产能',
      '宁德时代拟投120亿元扩大固态电池新产能'
    )
    expect(sim).toBeGreaterThanOrEqual(0.5)

    const radar = new IntelRadarService({ store })
    const res = radar.ingestItems([
      {
        title: '示例芯片发布年度业绩快报：净利润同比增长 85%，AIoT 芯片订单饱满',
        stockCode: 'sh603893',
        stockName: '示例芯片',
        sourceName: '上交所公告',
        publishedAt: today()
      },
      {
        title: '示例芯片发布年度业绩快报：净利润同比大增 85%，AIoT 订单饱满',
        stockCode: 'sh603893',
        stockName: '示例芯片',
        sourceName: '财经资讯',
        publishedAt: today()
      },
      {
        title: '关于召开2026年第一次临时股东大会的通知',
        stockCode: 'sh603893',
        stockName: '示例芯片',
        sourceName: '公司公告',
        publishedAt: today()
      }
    ])
    expect(res.ingestedA).toBe(1)
    expect(res.duplicates).toBe(1)
    expect(res.filteredNoise).toBe(1)
  })

  it('screen_stocks and analyze_technicals execute cleanly and enforce historical asOf guard', async () => {
    expect(findTool('screen_stocks')).toBeTruthy()
    expect(findTool('analyze_technicals')).toBeTruthy()

    const ctx = {
      store,
      market: running.ctx.market,
      trading: running.ctx.trading,
      performance: running.ctx.performance,
      brain: running.ctx.brain,
      userId,
      sessionId: 'test-v5',
      asOf: '2026-05-01'
    }
    const screened = await executeTool('screen_stocks', { industry: '半导体', limit: 10 }, ctx)
    const sData = screened.data as any
    expect(sData.asOf).toBe('2026-05-01')
    expect(sData.stocks.some((s: any) => s.code === 'sh603893')).toBe(true)

    const tech = await executeTool('analyze_technicals', { code: 'sh603893', period: 'both' }, ctx)
    const tData = tech.data as any
    expect(tData.daily.bars).toBeGreaterThan(80)
    expect(tData.daily.ma.ma20).toBeTypeOf('number')
    expect(tData.daily.macd).toHaveProperty('dif')
    expect(tData.daily.rsi.rsi14).toBeTypeOf('number')
    expect(tData.daily.boll).toHaveProperty('upper')
    expect(tData.daily.atr14).toBeTypeOf('number')
    expect(tData.daily.atr.atrPct).toBeTypeOf('number')
    expect(tData.weekly.bars).toBeGreaterThan(10)
    expect(String(tData.daily.lastDate).slice(0, 10) <= '2026-05-01').toBe(true)
  })

  it('HTTP endpoints /agenda and /intel/stats expose agenda queue and radar funnel stats', async () => {
    const created = await fetch(`${base}/api/agenda`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '跟踪电力设备出海板块景气度',
        task_type: 'sector_chain',
        sector: '电力设备',
        priority: 82
      })
    }).then((r) => r.json())
    expect(created.ok).toBe(true)
    const id = created.data.task.id

    const list = await fetch(`${base}/api/agenda`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(list.data.items.some((t: any) => t.id === id)).toBe(true)

    const skipped = await fetch(`${base}/api/agenda/${id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'skipped', outcome_summary: '测试跳过' })
    }).then((r) => r.json())
    expect(skipped.data.status).toBe('skipped')

    const camel = await fetch(`${base}/api/agenda`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '验证 camelCase 任务字段兼容',
        taskType: 'discover_targets',
        targetCode: '600519',
        targetName: '贵州茅台',
        priority: 75
      })
    }).then((r) => r.json())
    expect(camel.ok).toBe(true)
    expect(camel.data.task.task_type).toBe('discover_targets')
    expect(camel.data.task.target_code).toBe('sh600519')

    const intelStats = await fetch(`${base}/api/intel/stats`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(intelStats.ok).toBe(true)
    expect(intelStats.data).toHaveProperty('A')
    expect(intelStats.data).toHaveProperty('lastScan')
  })
})
