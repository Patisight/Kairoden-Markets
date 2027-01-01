import Database from 'better-sqlite3'
import yazl from 'yazl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import { nowIso, sha256 } from '../src/server/util'

const ROOT = process.cwd()
const ADMIN_PASSWORD = `test-${crypto.randomUUID()}`
const ALICE_PASSWORD = `test-${crypto.randomUUID()}`
let running: RunningServer
let token = ''
let base = ''
let expectedBrainDocs = 0

function tempDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `km-api-${name}-`))
}

function writeSyntheticLegacyDb(dbPath: string): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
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
  const now = '2026-11-23T10:00:00.000Z'
  db.prepare("INSERT INTO accounts VALUES (1,'Demo Sim','simulated',200000,200000,0,'ai_auto','active',0,?,?,NULL)").run(now, now)
  db.prepare("INSERT INTO accounts VALUES (2,'Demo Real','real_record',100000,100000,0,'manual','active',1,?,?,NULL)").run(now, now)
  db.prepare("INSERT INTO stock_meta VALUES ('sh600000','浦发银行','sh','银行',?)").run(now)
  db.prepare("INSERT INTO orders VALUES (1,1,'sh600000','浦发银行','buy','limit',1000,10,1000,10,'filled','demo','logic','10%','ai_auto',5,0,0.1,NULL,?,?)").run(now, now)
  db.prepare("INSERT INTO trades VALUES (1,1,1,'sh600000','浦发银行','buy',1000,10,10000,5,0,0.1,10005.1,0,0,'demo','logic','ai_auto',?)").run(now)
  db.prepare("INSERT INTO positions VALUES (1,1,'sh600000','浦发银行',1000,1000,10.0051,10.5,10500,494.9,4.95,'2026-11-10',?)").run(now)
  const snapIns = db.prepare('INSERT INTO account_snapshots VALUES (?,?,?,?,?,?,?,?,?,?)')
  const start = Date.parse('2026-11-01T00:00:00+08:00')
  for (let i = 0; i < 12; i++) {
    const day = new Date(start + i * 86400_000).toISOString().slice(0, 10)
    const cap = i < 4 ? 200000 + i * 500 : 202000 - (i - 4) * 400
    snapIns.run(i + 1, 1, day, cap, cap - 10500, 10500, cap - 200000, 0, 1, now)
  }
  const klIns = db.prepare('INSERT INTO klines VALUES (?,?,?,?,?,?,?,?,?)')
  for (let i = 0; i < 65; i++) {
    const ts = Date.parse('2026-09-01T00:00:00+08:00') + i * 86400_000
    klIns.run('sh600000', 'day', ts, 10, 10.6, 9.8, 10.2 + (i % 5) * 0.1, 100000, 1020000)
  }
  const intelIns = db.prepare('INSERT INTO intel_items VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
  for (let i = 0; i < 5; i++) {
    intelIns.run(i + 1, 'macro', `Synthetic intel ${i}`, 'summary', 'body', 'unit-test', 'https://example.com', 'sh600000', 3, '[]', '2026-11-23', now)
  }
  const resIns = db.prepare('INSERT INTO research_items VALUES (?,?,?,?,?,?,?,?,?)')
  for (let i = 0; i < 4; i++) {
    resIns.run(i + 1, `Synthetic research ${i}`, 'macro', 'summary', 'body', 'sh600000', 'published', now, now)
  }
  db.prepare("INSERT INTO stock_evaluations VALUES (1,'sh600000','浦发银行','2026-11-23','ok','ok','ok','ok','ok','watch','demo','approved','2026-11-23',NULL,?,?)").run(now, now)
  db.prepare("INSERT INTO watchlist VALUES (1,'sh600000','核心',0,'demo',?)").run(now)
  db.close()
}

async function writeSyntheticBrainZip(zipPath: string): Promise<void> {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true })
  const files: Record<string, string> = {
    'theses/示例标的.md': '---\ntype: thesis\ncode: sh600000\nstatus: 观察\n---\n\n# 示例标的\n\n开源回归测试脱敏认知页。\n',
    'journal/diary/2026/11/2026-11-23.md': '---\ntype: diary\ndate: 2026-11-23\n---\n\n# 2026-11-23 日记\n\n合成日记记录。\n',
    'journal/heartbeat/2026-11-23-post.md': '---\ntype: heartbeat\ndate: 2026-11-23\n---\n\n# 2026-11-23 盘后节律\n\n合成心跳记录。\n'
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
    /* text */
  }
  return { status: res.status, body }
}

describe('local data service API', () => {
  beforeAll(async () => {
    const dir = tempDir('api')
    writeSyntheticLegacyDb(path.join(dir, 'seed', 'legacy_seed.db'))
    await writeSyntheticBrainZip(path.join(dir, 'seed', 'Kairoden_Markets_Brain_seed.zip'))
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
      appVersion: '0.1.0-beta.1',
      isDev: true
    }
    running = await createServer(config)
    base = running.url
  }, 120000)

  afterAll(async () => {
    await running.close()
  })

  it('starts uninitialized and exposes health', async () => {
    const status = await req('/auth/status')
    expect(status.body.data.setupRequired).toBe(true)
    expect(status.body.data.hasLegacySeed).toBe(true)
    expect(status.body.data.hasBrainSeed).toBe(true)
    const health = await req('/health')
    expect(health.body.data.ok).toBe(true)
  })

  it('rejects unauthenticated API access', async () => {
    const r = await fetch(`${base}/api/overview`)
    expect(r.status).toBe(401)
  })

  it('initializes admin, migrates synthetic 1.0.x data, imports Brain', async () => {
    const setup = await req('/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        username: 'tester',
        password: ADMIN_PASSWORD,
        displayName: 'Tester',
        dataMode: 'legacy',
        loadBrain: true
      })
    })
    expect(setup.status).toBe(200)
    expect(setup.body.data.token).toBeTruthy()
    token = setup.body.data.token
    expect(setup.body.data.migration.counts.trades).toBe(1)
    expect(setup.body.data.brainImport.documents).toBeGreaterThanOrEqual(3)
    expectedBrainDocs = Number(setup.body.data.brainImport.documents)
    const me = await req('/me')
    expect(me.body.data.username).toBe('tester')
  }, 30000)

  it('serves migrated synthetic data through core endpoints', async () => {
    const overview = await req('/overview')
    expect(overview.status).toBe(200)
    const accounts = overview.body.data.accounts as any[]
    expect(accounts.length).toBe(2)
    expect(accounts.some((a) => a.type === 'simulated')).toBe(true)
    expect(accounts.some((a) => a.type === 'real_record')).toBe(true)
    const perf = await req('/performance')
    expect(perf.body.data.series.length).toBe(12)
    expect(perf.body.data.tradeCount).toBe(1)
    const chart = await req('/chart?code=sh600000&period=day&limit=120')
    expect(chart.body.data.kline.candles.length).toBeGreaterThan(50)
    expect(chart.body.data.trades.length).toBeGreaterThan(0)
    const intel = await req('/intel?limit=3')
    expect(intel.body.data.total).toBeGreaterThanOrEqual(5)
    const research = await req('/research?limit=3')
    expect(research.body.data.length).toBe(3)
    const evals = await req('/evaluations?limit=3')
    expect(evals.body.data.length).toBeGreaterThan(0)
    const brain = await req('/brain/stats')
    expect(brain.body.data.documents).toBe(expectedBrainDocs)
    expect(brain.body.data.rootVersion).toBe('6')
    const search = await req('/brain/search?q=' + encodeURIComponent('示例标的'))
    expect(search.body.data.length).toBeGreaterThan(0)
    expect(perf.body.data.drawdownEpisodes.length).toBeGreaterThan(0)
    expect(perf.body.data.maxDrawdownEpisode).toBeTruthy()
    const settings = await req('/settings')
    expect(settings.body.data.agent.maxContextTokens).toBe(300000)
    expect(settings.body.data.agent.tradeApproval).toBe(false)
    expect(settings.body.data.trading.slippageBps).toBe(2)
    const refreshed = await req('/auth/refresh', { method: 'POST' })
    expect(refreshed.status).toBe(200)
    expect(refreshed.body.data.token).toBeTruthy()
    const humanOrder = await req('/orders', {
      method: 'POST',
      body: JSON.stringify({ accountId: 1, code: 'sh600519', direction: 'buy', quantity: 100 })
    })
    expect(humanOrder.status).toBe(403)
    expect(String(humanOrder.body.code)).toBe('HUMAN_TRADING_DISABLED')
  }, 15000)

  it('reads heartbeat diaries and lists hand-written diaries first', async () => {
    const tree = await req('/diary/tree')
    expect(tree.status).toBe(200)
    const items = tree.body.data as any[]
    const heartbeats = items.filter((x) => x.heartbeat)
    const diaries = items.filter((x) => !x.heartbeat)
    expect(heartbeats.length).toBeGreaterThan(0)
    expect(diaries.length).toBeGreaterThan(0)
    expect(items.findIndex((x) => x.heartbeat)).toBeGreaterThan(items.map((x) => x.heartbeat).lastIndexOf(false))
    const hb = heartbeats[0]
    expect(hb.id).toMatch(/^[a-f0-9]{24}$/)
    const doc = await req(`/diary?id=${hb.id}`)
    expect(doc.status).toBe(200)
    expect(doc.body.data.path.startsWith('journal/heartbeat/')).toBe(true)
    expect(String(doc.body.data.body).length).toBeGreaterThan(0)
    const edit = await req('/diary', { method: 'PUT', body: JSON.stringify({ id: hb.id, body: '# edited' }) })
    expect(edit.status).toBe(400)
  })

  it('detects the diary gap and plans historical backfill', async () => {
    const plan = await req('/backfill/plan')
    expect(plan.status).toBe(200)
    expect(plan.body.data.lastDiary).toBe('2026-11-23')
    expect(plan.body.data.primary[0]).toBe('2026-11-24')
    expect(plan.body.data.primary[plan.body.data.primary.length - 1]).toBe(plan.body.data.today)
    expect(plan.body.data.tradingDays).toBeGreaterThan(0)
    expect(plan.body.data.items.some((i: any) => i.phase === 'pre')).toBe(true)
    expect(plan.body.data.items.some((i: any) => i.phase === 'post')).toBe(true)
    const status = await req('/backfill/status')
    expect(status.status).toBe(200)
    expect(status.body.data.job).toBeNull()
  })

  it('rejects root writes and enforces evaluation quality', async () => {
    const resolved = await req('/brain/resolve?path=' + encodeURIComponent('root/00-constitution.md'))
    expect(resolved.status).toBe(200)
    const rootWrite = await req('/brain/doc', {
      method: 'POST',
      body: JSON.stringify({ id: resolved.body.data.id, content: '# hacked', mode: 'replace' })
    })
    expect(rootWrite.status).toBe(400)
    expect(String(rootWrite.body.error)).toContain('只读')
    const badEval = await req('/evaluations', {
      method: 'POST',
      body: JSON.stringify({
        stock_code: 'sh600000',
        rating: '观察',
        fundamental_eval: '短',
        sector_eval: '',
        supply_chain_eval: '',
        chain_position_eval: '',
        overall_eval: '',
        deep_analysis: '短'
      })
    })
    expect(badEval.status).toBe(400)
  })

  it('exports a verifiable Brain package and previews it', async () => {
    const dir = tempDir('export')
    const out = path.join(dir, 'brain.zip')
    const exp = await req('/brain/export', {
      method: 'POST',
      body: JSON.stringify({ destination: out, exportType: 'full' })
    })
    expect(exp.status).toBe(200)
    expect(exp.body.data.markdown).toBe(expectedBrainDocs)
    expect(fs.existsSync(out)).toBe(true)
    const preview = await req('/brain/import/preview', {
      method: 'POST',
      body: JSON.stringify({ sourcePath: out })
    })
    expect(preview.status).toBe(200)
    expect(preview.body.data.summary.added).toBe(0)
    expect(preview.body.data.hashErrors.length).toBe(0)
    expect(preview.body.data.summary.deleted).toBe(0)
  }, 15000)

  it('creates users with isolated accounts and enforces admin', async () => {
    const created = await req('/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice', password: ALICE_PASSWORD, displayName: 'Alice' })
    })
    expect(created.status).toBe(200)
    const login = await req('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice', password: ALICE_PASSWORD })
    })
    expect(login.status).toBe(200)
    const aliceToken = login.body.data.token
    const aliceOverview = await fetch(`${base}/api/overview`, { headers: { Authorization: `Bearer ${aliceToken}` } })
    const aliceData = await aliceOverview.json()
    expect(aliceData.data.accounts.length).toBe(1)
    expect(aliceData.data.accounts[0].type).toBe('simulated')
    const aliceAdmin = await fetch(`${base}/api/admin/users`, { headers: { Authorization: `Bearer ${aliceToken}` } })
    expect(aliceAdmin.status).toBe(403)
    const sharedResearch = await fetch(`${base}/api/research?limit=3`, { headers: { Authorization: `Bearer ${aliceToken}` } })
    const shared = await sharedResearch.json()
    expect(shared.data.length).toBe(3)
  })

  it('creates a backup and queues a database restore', async () => {
    const backup = await req('/settings/backup', { method: 'POST', body: JSON.stringify({}) })
    expect(backup.status).toBe(200)
    const list = await req('/settings/backups')
    expect(list.body.data.length).toBeGreaterThan(0)
    const id = list.body.data[0].id
    const restore = await req('/settings/restore-db', { method: 'POST', body: JSON.stringify({ backupId: id }) })
    expect(restore.status).toBe(200)
    expect(restore.body.data.restartRequired).toBe(true)
    const pointer = path.join(running.ctx.paths.dataRoot, 'pending-restore.json')
    expect(fs.existsSync(pointer)).toBe(true)
  })
})
