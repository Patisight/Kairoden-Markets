import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createServer } from '../src/server/server'
import { normalizeCode } from '../src/server/market'
import { PerfPoint, sliceAndRebase } from '../src/server/performance'
import { parseRealTradeDate } from '../src/server/trading'
import { sha256 } from '../src/server/util'

const temps: string[] = []
const servers: Array<{ close: () => Promise<void> }> = []

async function makeApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairoden-v12-'))
  temps.push(dir)
  const resourcesDir = path.resolve('resources')
  const srv = await createServer(
    {
      paths: {
        dataRoot: dir,
        dbPath: path.join(dir, 'kairoden-markets.db'),
        brainPath: path.join(dir, 'brain'),
        backupsDir: path.join(dir, 'backups'),
        logsDir: path.join(dir, 'logs'),
        secretPath: path.join(dir, 'secret.key'),
        resourcesDir,
        staticDir: path.resolve('out/renderer'),
        seedDir: path.join(resourcesDir, 'seed'),
        brainTemplateDir: path.join(resourcesDir, 'brain_template')
      },
      appVersion: '3.4.2',
      isDev: true
    },
    { port: 0 }
  )
  servers.push(srv)
  const call = async (urlPath: string, opts: RequestInit = {}, token = '') => {
    const headers = new Headers(opts.headers)
    if (opts.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await fetch(`${srv.url}/api${urlPath}`, { ...opts, headers })
    const body = await res.json().catch(() => ({}))
    return { status: res.status, body }
  }
  const setup = await call('/auth/setup', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin01',
      displayName: 'Admin',
      password: 'password123',
      dataMode: 'empty',
      loadBrain: false
    })
  })
  const adminToken = setup.body.data.token as string
  return { srv, call, adminToken }
}

afterEach(async () => {
  while (servers.length) {
    await servers.pop()!.close().catch(() => {})
  }
  while (temps.length) {
    try {
      fs.rmSync(temps.pop()!, { recursive: true, force: true })
    } catch {
      /* ignore Windows handle race */
    }
  }
})

describe('QA feedback fixes (XH-01..XH-47)', () => {
  it('XH-01..XH-13: hardens code normalization, date validation, import parsing, replace guard, incremental snapshots & oversell checks', async () => {
    expect(normalizeCode('600000.SH')).toBe('sh600000')
    expect(normalizeCode('000001.SZ')).toBe('sz000001')
    expect(normalizeCode('430047.BJ')).toBe('bj430047')
    expect(normalizeCode('00700.HK')).toBe('hk00700')
    expect(() => parseRealTradeDate('2026-02-30')).toThrow(/不存在/)
    expect(parseRealTradeDate('20261221').tradeDate).toBe('2026-12-21')

    const { srv, call, adminToken } = await makeApp()
    const acc = await call(
      '/accounts',
      { method: 'POST', body: JSON.stringify({ type: 'real_record', name: '个人盘', capital: 10000 }) },
      adminToken
    )
    const accId = acc.body.data.id as number

    // XH-04, XH-06, XH-07, XH-09, XH-10, XH-11, XH-12 parser checks
    const futureDate = new Date(Date.now() + 7 * 86400_000 + 8 * 3600_000).toISOString().slice(0, 10)
    const badCsv = [
      '成交时间,代码,方向,数量（股）,价格,佣金,印花税',
      '2026-12-21,600000.SH,买入,100,10,5,0',
      '2026-12-21,600000,买入撤单,100,10,5,0',
      '2026-12-21,600000,买入,100.9,10,5,0',
      '2026-12-21,600000,买入,100,10,错误,0',
      '2026-12-21,600000,买入,100,10,-5,0',
      '2026-12-21,600000,买入,100,10,5,8',
      '2026-02-30,600000,买入,100,10,5,0',
      `${futureDate},600000,买入,100,10,5,0`
    ].join('\n')
    const parsed = srv.ctx.trading.parseRealTradesText(badCsv)
    expect(parsed.trades).toHaveLength(1)
    expect(parsed.trades[0].code).toBe('sh600000')
    expect(parsed.skipped).toHaveLength(7)

    // XH-02: manual snapshot followed by incremental trade preserves both holdings and deducts cash
    const putPos = await call(
      `/accounts/${accId}/real-positions`,
      {
        method: 'PUT',
        body: JSON.stringify({
          initialCapital: 10000,
          cash: 9000,
          holdings: [{ code: '600000.SH', name: '浦发银行', quantity: 100, avgCost: 10, price: 11 }]
        })
      },
      adminToken
    )
    expect(putPos.status).toBe(200)
    const addBuy = await call(
      `/accounts/${accId}/real-trades`,
      {
        method: 'POST',
        body: JSON.stringify({
          mode: 'append',
          trades: [{ code: '000001', direction: 'buy', quantity: 100, price: 12, commission: 5, tradedAt: '2026-12-21T10:15:00+08:00' }]
        })
      },
      adminToken
    )
    expect(addBuy.status).toBe(200)
    expect(addBuy.body.data.account.cash).toBeCloseTo(7795, 2)
    expect(addBuy.body.data.account.positions).toHaveLength(2)

    // XH-03: manual oversell is rejected by strictSellCheck
    const oversell = await call(
      `/accounts/${accId}/real-trades`,
      {
        method: 'POST',
        body: JSON.stringify({
          mode: 'append',
          trades: [{ code: 'sh600000', direction: 'sell', quantity: 200, price: 12, commission: 5, stampTax: 1, tradedAt: '2026-12-22T10:15:00+08:00' }]
        })
      },
      adminToken
    )
    expect(oversell.status).toBe(400)
    expect(String(oversell.body.error)).toContain('超过当前持仓')

    // XH-08: exact stored unit price matches amount
    const precision = await call(
      `/accounts/${accId}/real-trades`,
      {
        method: 'POST',
        body: JSON.stringify({
          mode: 'append',
          trades: [{ code: 'sz000002', direction: 'buy', quantity: 100, price: 10.128, commission: 0, tradedAt: '2026-12-22T10:15:00+08:00' }]
        })
      },
      adminToken
    )
    expect(precision.status).toBe(200)
    const tr = srv.ctx.store.db.prepare("SELECT price, quantity, amount FROM trades WHERE code = 'sz000002'").get() as {
      price: number
      quantity: number
      amount: number
    }
    expect(tr.price * tr.quantity).toBeCloseTo(tr.amount, 2)

    // XH-01: invalid/empty replace rejected + previewHash mismatch rejected
    const emptyReplace = await call(
      `/accounts/${accId}/real-trades/import-text`,
      {
        method: 'POST',
        body: JSON.stringify({ rawText: '成交日期,证券代码,方向,成交数量,成交价格\n坏数据', mode: 'replace', dryRun: false })
      },
      adminToken
    )
    expect(emptyReplace.status).toBe(400)
    const staleHash = await call(
      `/accounts/${accId}/real-trades/import-text`,
      {
        method: 'POST',
        body: JSON.stringify({
          rawText: '成交日期,证券代码,方向,成交数量,成交价格\n2026-12-21,600000,买入,100,10',
          mode: 'replace',
          dryRun: false,
          previewHash: sha256('tampered')
        })
      },
      adminToken
    )
    expect(staleHash.status).toBe(400)

    // XH-05: duplicate detection on dryRun and skipDuplicates on apply
    const dupCsv = '成交日期,证券代码,方向,成交数量,成交价格,佣金\n2026-12-21,000001,买入,100,12,5'
    const dryDup = await call(
      `/accounts/${accId}/real-trades/import-text`,
      { method: 'POST', body: JSON.stringify({ rawText: dupCsv, mode: 'append', dryRun: true }) },
      adminToken
    )
    expect(dryDup.body.data.duplicateCount).toBe(1)
    const skipRes = await call(
      `/accounts/${accId}/real-trades/import-text`,
      { method: 'POST', body: JSON.stringify({ rawText: dupCsv, mode: 'append', dryRun: false, skipDuplicates: true }) },
      adminToken
    )
    expect(skipRes.body.data.inserted).toBe(0)
    expect(skipRes.body.data.skippedDuplicates).toBe(1)
  })

  it('XH-20, XH-22, XH-30, XH-32..34, XH-37, XH-44..46: enforces diary isolation, watchlist preservation, intel filters, sliceAndRebase & settings validation', async () => {
    const { srv, call, adminToken } = await makeApp()

    // XH-22: watchlist duplicate preserves group and note, reports invalid codes
    const w1 = await call('/watchlist', { method: 'POST', body: JSON.stringify({ codes: ['603893'], group: '芯片', note: '跌到目标价再看' }) }, adminToken)
    expect(w1.body.data.added).toBe(1)
    const w2 = await call('/watchlist', { method: 'POST', body: JSON.stringify({ codes: ['603893.SH', 'abc', '00700'], group: '观察', note: '' }) }, adminToken)
    expect(w2.body.data.duplicates).toContain('sh603893')
    expect(w2.body.data.invalid.length).toBe(2)
    const wl = await call('/watchlist', {}, adminToken)
    const row = wl.body.data.items.find((x: { code: string }) => x.code === 'sh603893')
    expect(row.group_name).toBe('芯片')
    expect(row.note).toBe('跌到目标价再看')

    // XH-37: quick diary initializes full 8-section template
    await call('/diary/quick', { method: 'POST', body: JSON.stringify({ body: '收盘复盘速记' }) }, adminToken)
    const treeA = await call('/diary/tree', {}, adminToken)
    const adminDiaryId = treeA.body.data[0].id as string
    const adminDiary = await call(`/diary?id=${adminDiaryId}`, {}, adminToken)
    expect(adminDiary.body.data.body).toContain('盘前计划')
    expect(adminDiary.body.data.body).toContain('一句话')
    expect(adminDiary.body.data.body).toContain('收盘复盘速记')

    // XH-20: non-admin user cannot read or overwrite admin's diary
    await call('/admin/users', { method: 'POST', body: JSON.stringify({ username: 'user02', displayName: '乙', password: 'password456' }) }, adminToken)
    const login2 = await call('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'user02', password: 'password456', remember: false }) })
    const user2Token = login2.body.data.token as string
    const readBlocked = await call(`/diary?id=${adminDiaryId}`, {}, user2Token)
    expect(readBlocked.status).toBe(400)
    const editBlocked = await call('/diary', { method: 'PUT', body: JSON.stringify({ id: adminDiaryId, body: '越权修改' }) }, user2Token)
    expect(editBlocked.status).toBe(400)
    const treeB = await call('/diary/tree', {}, user2Token)
    expect(treeB.body.data).toHaveLength(0)

    // XH-30: sliceAndRebase 7D must not pull in a 42-day-old point
    const pts: PerfPoint[] = [
      { date: '2026-11-16', total: 100, twr: 0, benchmark: 4000, drawdown: 0, dailyRet: 0, dailyPnl: 0, netFlow: 0 },
      { date: '2026-12-28', total: 105, twr: 5, benchmark: 4100, drawdown: 0, dailyRet: 5, dailyPnl: 5, netFlow: 0 }
    ]
    const sliced = sliceAndRebase(pts, '7D')
    expect(sliced.every((p) => p.date >= '2026-12-21')).toBe(true)

    // XH-32..34: intel content search, importanceMin, deletedOnly
    const now = new Date().toISOString()
    srv.ctx.store.db
      .prepare("INSERT INTO intel_items (category, signal_grade, title, summary, content, importance, content_hash, published_at, created_at) VALUES ('stock', 'A', '标题甲', '摘要甲', '独特正文暗号：Kairoden电网回款周期', 5, 'h1', ?, ?)")
      .run(now, now)
    const deletedId = Number(
      srv.ctx.store.db
        .prepare("INSERT INTO intel_items (category, signal_grade, title, summary, content, importance, content_hash, published_at, created_at, deleted_at) VALUES ('stock', 'B', '已删条目', '摘要乙', '正文乙', 2, 'h2', ?, ?, ?)")
        .run(now, now, now).lastInsertRowid
    )
    const byContent = await call(`/intel?q=${encodeURIComponent('Kairoden电网回款周期')}`, {}, adminToken)
    expect(byContent.body.data.total).toBe(1)
    const byImp = await call('/intel?importanceMin=5', {}, adminToken)
    expect(byImp.body.data.total).toBe(1)
    const delOnly = await call('/intel?deleted=1', {}, adminToken)
    expect(delOnly.body.data.total).toBe(1)
    expect(delOnly.body.data.items[0].id).toBe(deletedId)

    // XH-44..46: reject past heartbeat schedule, accept memoryBudgetTokens=8000, reject blank commission
    const pastSched = await call('/heartbeat/schedule', { method: 'POST', body: JSON.stringify({ at: '2025-12-01T00:00:00Z' }) }, adminToken)
    expect(pastSched.status).toBe(400)
    const memOk = await call('/settings/agent', { method: 'PUT', body: JSON.stringify({ memoryBudgetTokens: 8000 }) }, adminToken)
    expect(memOk.status).toBe(200)
    const memRead = await call('/settings', {}, adminToken)
    expect(memRead.body.data.agent.memoryBudgetTokens).toBe(8000)
    const blankFee = await call('/settings/trading', { method: 'PUT', body: JSON.stringify({ commissionRate: '' }) }, adminToken)
    expect(blankFee.status).toBe(400)
    const zeroFee = await call('/settings/trading', { method: 'PUT', body: JSON.stringify({ commissionRate: 0, minCommission: 0 }) }, adminToken)
    expect(zeroFee.status).toBe(200)
    expect(zeroFee.body.data.commissionRate).toBe(0)
  })
})
