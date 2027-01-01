import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import { executeTool } from '../src/server/tools'
import { nowIso, sha256, today } from '../src/server/util'

const ROOT = process.cwd()
const tempDirs: string[] = []

function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-v6-${name}-`))
  tempDirs.push(dir)
  return dir
}

describe('v0.1 unlimited bionic rhythm timeline, unified deep reports, and strict per-stock chart isolation', () => {
  let running: RunningServer
  let base: string
  let token: string
  let userId: number

  beforeAll(async () => {
    const dir = tempDir('v3')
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
    running = await createServer(config)
    base = running.url

    const setup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'v6admin',
        password: 'password1234',
        displayName: 'V6 Tester',
        dataMode: 'empty',
        loadBrain: false
      })
    }).then((r) => r.json())
    token = setup.data.token
    const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json())
    userId = me.data.id

    const store = running.ctx.store
    const now = nowIso()
    store.db
      .prepare('INSERT OR REPLACE INTO stock_meta (code, name, market, category, industry, list_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('sh603893', '示例芯片', 'sh', 'stock', '半导体', '2020-02-07', now)

    const kStmt = store.db.prepare(
      'INSERT OR REPLACE INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const start = Date.parse('2026-09-01T00:00:00+08:00')
    for (let i = 0; i < 40; i++) {
      kStmt.run('sh603893', 'day', start + i * 86400_000, 100 + i, 102 + i, 99 + i, 101 + i, 10000, 1.5)
    }

    // Seed 2 stock evaluations for 示例芯片
    store.db
      .prepare(
        `INSERT INTO stock_evaluations
          (stock_code, stock_name, eval_date, fundamental_eval, sector_eval, supply_chain_eval, chain_position_eval, overall_eval, rating, deep_analysis, approval_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`
      )
      .run(
        'sh603893',
        '示例芯片',
        '2026-11-23',
        '端侧 AIoT SoC 龙头，营收与毛利率同步改善。',
        'AI 终端与汽车电子芯片景气度持续上行。',
        '台积电成熟制程产能充裕，封装成本可控。',
        '具备平台化芯片矩阵与客户粘性。',
        '核心成长逻辑稳固，重点跟踪大客户放量节奏。',
        '持有',
        '# 示例芯片端侧 AI 深度研报\n\n## 一、核心结论\n\n详细基本面与估值拆解。资料来源：2026 年三季报。',
        now,
        now
      )

    // Seed 1 multi-stock weekly portfolio report that merely mentions sh603893 among 5 codes (should NOT pollute chart deepReports)
    store.db
      .prepare(
        `INSERT INTO research_items
          (category, title, summary, content, conclusions, risks, related_codes, tags, importance, status, content_hash, created_at, updated_at, created_by)
         VALUES ('strategy', ?, ?, ?, ?, ?, ?, '', 4, 'active', ?, ?, ?, ?)`
      )
      .run(
        'W48 组合五步法体检与周度作战计划',
        '全组合周度复盘',
        '本周组合覆盖 sh603893、sh601688、sz002179、sh600399、sh603658 五只标的……',
        '组合整体降波为主',
        '市场流动性收紧风险',
        'sh603893,sh601688,sz002179,sh600399,sh603658',
        sha256('w48-multi'),
        now,
        now,
        userId
      )

    // Seed 1 dedicated industry report (should appear in unified deep-reports under industry)
    store.db
      .prepare(
        `INSERT INTO research_items
          (category, title, summary, content, conclusions, risks, related_codes, tags, importance, status, content_hash, created_at, updated_at, created_by)
         VALUES ('industry', ?, ?, ?, ?, ?, ?, '', 5, 'active', ?, ?, ?, ?)`
      )
      .run(
        '成熟制程代工周期与资本开支拐点深度研报',
        '行业产能利用率与折旧拐点',
        '# 成熟制程代工深度研究\n\n涵盖华虹、中芯与联电产能对照。',
        '稼动率触底回升，折旧峰值将过',
        '价格战反复与海外需求疲软',
        'sh688347,sh688981',
        sha256('foundry-ind'),
        now,
        now,
        userId
      )

    // Seed 1 dedicated single-stock research_item specifically for sh603893
    store.db
      .prepare(
        `INSERT INTO research_items
          (category, title, summary, content, conclusions, risks, related_codes, tags, importance, status, content_hash, created_at, updated_at, created_by)
         VALUES ('strategy', ?, ?, ?, ?, ?, ?, '', 4, 'active', ?, ?, ?, ?)`
      )
      .run(
        '示例芯片汽车座舱芯片新品跟踪专题',
        'RK3588M 车载出货验证',
        '# 示例芯片车载芯片专题\n\n定点车型与单车价值量测算。',
        '汽车电子成为第二增长曲线',
        '车规认证周期拉长',
        'sh603893',
        sha256('rk-auto'),
        now,
        now,
        userId
      )
  }, 60000)

  afterAll(async () => {
    await running.close()
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
  })

  it('supports unlimited daily heartbeat (dailyLimit=0) and projects multi-slot scheduleTimeline', async () => {
    const updated = await fetch(`${base}/api/heartbeat/config`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        intervalMin: 25,
        dailyLimit: 0,
        quietStart: '23:00',
        quietEnd: '07:30',
        maxSteps: 24
      })
    }).then((r) => r.json())
    expect(updated.ok).toBe(true)
    expect(updated.data.dailyLimit).toBe(0)
    expect(updated.data.unlimited).toBe(true)
    expect(updated.data.scheduleTimeline).toBeTruthy()
    expect(Array.isArray(updated.data.scheduleTimeline.sleepBands)).toBe(true)
    expect(updated.data.scheduleTimeline.sleepBands.length).toBeGreaterThanOrEqual(1)
    expect(Array.isArray(updated.data.scheduleTimeline.upcoming)).toBe(true)

    // Simulate 50 runs today + past next_wake_at: preview should NOT be blocked by dailyLimit when 0
    running.ctx.store.db
      .prepare('UPDATE heartbeat_state SET runs_today = 50, runs_date = ?, next_wake_at = ? WHERE user_id = ?')
      .run(today(), new Date(Date.now() - 60_000).toISOString(), userId)
    const preview = running.ctx.heartbeat.preview(userId) as Record<string, unknown>
    expect(preview.unlimited).toBe(true)
    if (!preview.quiet) {
      expect(preview.wouldRun).toBe(true)
    }

    // schedule_heartbeat with upcoming_plan persists future slots cleanly
    const t1 = new Date(Date.now() + 35 * 60_000).toISOString()
    const t2 = new Date(Date.now() + 95 * 60_000).toISOString()
    const toolRes = await executeTool(
      'schedule_heartbeat',
      {
        at: t1,
        reason: '追踪半导体板块资金流与示例芯片 K 线结构',
        upcoming_plan: [
          { at: t1, label: '半导体跟踪', focus: '核对示例芯片日周线支撑', phase: 'research_pulse' },
          { at: t2, label: '宏观电报巡检', focus: '梳理晚间政策催化', phase: 'evening_research' }
        ]
      },
      {
        store: running.ctx.store,
        market: running.ctx.market,
        trading: running.ctx.trading,
        performance: running.ctx.performance,
        brain: running.ctx.brain,
        heartbeat: running.ctx.heartbeat,
        userId,
        sessionId: 'test-v6'
      }
    )
    expect(toolRes.success).not.toBe(false)

    const hbState = running.ctx.heartbeat.state(userId) as any
    expect(hbState.upcomingPlan.length).toBe(2)
    expect(hbState.scheduleTimeline.upcoming.some((u: any) => u.source === 'ai_plan' && u.label === '半导体跟踪')).toBe(true)

    const cockpit = await fetch(`${base}/api/cockpit`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(cockpit.ok).toBe(true)
    expect(cockpit.data.scheduleTimeline).toBeTruthy()
    expect(Array.isArray(cockpit.data.latestReports)).toBe(true)
    expect(cockpit.data.latestReports.length).toBeGreaterThanOrEqual(3)
  })

  it('unifies stock evaluations and industry research under /deep-reports and isolates /chart deepReports per stock', async () => {
    const allRes = await fetch(`${base}/api/deep-reports?scope=all`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(allRes.ok).toBe(true)
    expect(allRes.data.counts.stock).toBeGreaterThanOrEqual(1)
    expect(allRes.data.counts.industry).toBeGreaterThanOrEqual(1)

    const evalItem = allRes.data.items.find((x: any) => x.sourceType === 'stock_eval')
    expect(evalItem).toBeTruthy()
    expect(evalItem.stockCode).toBe('sh603893')
    expect(evalItem.title).toContain('示例芯片')

    const evalDetail = await fetch(`${base}/api/deep-reports/stock_eval/${evalItem.id}`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(evalDetail.ok).toBe(true)
    expect(evalDetail.data.content).toContain('端侧 AI 深度研报')
    expect(evalDetail.data.fiveSteps?.fundamental).toContain('AIoT')

    const chart = await fetch(`${base}/api/chart?code=sh603893&period=day`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(chart.ok).toBe(true)
    const titles = (chart.data.deepReports || []).map((r: any) => r.title)
    // Dedicated stock evaluation + dedicated single-stock topic MUST be included
    expect(titles.some((t: string) => t.includes('示例芯片端侧 AI 深度研报'))).toBe(true)
    expect(titles.some((t: string) => t.includes('示例芯片汽车座舱芯片新品跟踪专题'))).toBe(true)
    // Generic multi-stock W48 portfolio review MUST NOT pollute sh603893's deepReports!
    expect(titles.some((t: string) => t.includes('W48 组合五步法体检'))).toBe(false)
  })
})
