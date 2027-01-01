import express, { Router } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { AppContext } from '../context'
import { AuthedRequest, createUser, login, makeAuthMiddleware, requireAdmin, signToken, verifyPassword, hashPassword } from '../auth'
import { createDefaultAccount, migrateOldDatabase, hasLegacyMigration } from '../migration'
import { computeIndicators, marketStatus, normalizeCode } from '../market'
import { normalizePerfRange } from '../performance'
import { cashOf, parseRealTradeDate } from '../trading'
import { money, nowIso, round, safeJsonParse, sha256, today } from '../util'
import { extractReportSummary, extractReportTitle } from './content'

function ok(res: express.Response, data: unknown): void {
  res.json({ ok: true, data })
}

function finiteInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

function rateLimiter(max = 8, windowMs = 60_000) {
  const hits = new Map<string, { count: number; reset: number }>()
  const MAX_KEYS = 1000
  return (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    const key = req.ip || 'local'
    const now = Date.now()
    if (hits.size > 500) {
      for (const [k, v] of hits) {
        if (v.reset < now) hits.delete(k)
      }
      while (hits.size >= MAX_KEYS) {
        const oldest = hits.keys().next().value
        if (oldest === undefined) break
        hits.delete(oldest)
      }
    }
    const cur = hits.get(key)
    if (!cur || cur.reset < now) {
      hits.set(key, { count: 1, reset: now + windowMs })
      next()
      return
    }
    cur.count++
    if (cur.count > max) {
      res.status(429).json({ error: '请求过于频繁，请稍后再试' })
      return
    }
    next()
  }
}

function seedPath(ctx: AppContext, name: string): string {
  const local = path.join(ctx.paths.dataRoot, 'seed', name)
  return fs.existsSync(local) ? local : path.join(ctx.paths.seedDir, name)
}

export function createCoreRouter(ctx: AppContext): Router {
  const r = Router()
  r.use(express.json({ limit: '40mb' }))
  const auth = makeAuthMiddleware(ctx.store, ctx.secret)
  const authLimit = rateLimiter(10, 60_000)

  r.get('/health', (_req, res) => {
    ok(res, {
      ok: true,
      version: ctx.config.appVersion,
      time: nowIso(),
      market: marketStatus(),
      brain: ctx.brain.stats()
    })
  })

  r.get('/auth/status', (_req, res) => {
    const users = ctx.store.db.prepare('SELECT COUNT(*) c FROM users').get() as { c: number }
    const legacyPath = seedPath(ctx, 'legacy_seed.db')
    const brainZip = seedPath(ctx, 'Kairoden_Markets_Brain_seed.zip')
    ok(res, {
      setupRequired: users.c === 0,
      appVersion: ctx.config.appVersion,
      hasLegacySeed: fs.existsSync(legacyPath),
      hasBrainSeed: fs.existsSync(brainZip),
      legacyMigrated: hasLegacyMigration(ctx.store),
      dataMode: ctx.config.dataMode || 'os-default',
      dataRoot: ctx.paths.dataRoot,
      brain: ctx.brain.stats()
    })
  })

  r.post('/auth/setup', authLimit, async (req, res) => {
    const users = ctx.store.db.prepare('SELECT COUNT(*) c FROM users').get() as { c: number }
    if (users.c > 0) {
      res.status(403).json({ error: '系统已完成初始化' })
      return
    }
    const body = req.body as {
      username?: string
      password?: string
      displayName?: string
      dataMode?: 'legacy' | 'empty'
      loadBrain?: boolean
    }
    let user: ReturnType<typeof createUser>
    try {
      user = ctx.store.tx(() => {
        const currentUsers = ctx.store.db.prepare('SELECT COUNT(*) c FROM users').get() as { c: number }
        if (currentUsers.c > 0) {
          const err = new Error('系统已完成初始化') as Error & { status?: number }
          err.status = 403
          throw err
        }
        const created = createUser(ctx.store, {
          username: String(body.username || ''),
          password: String(body.password || ''),
          displayName: body.displayName,
          role: 'admin'
        })
        return created
      })
    } catch (e) {
      if ((e as { status?: number }).status === 403) {
        res.status(403).json({ error: '系统已完成初始化' })
        return
      }
      throw e
    }
    let migration: unknown = null
    let brainImport: unknown = null
    const warnings: string[] = []
    if (body.dataMode !== 'empty') {
      const legacyPath = seedPath(ctx, 'legacy_seed.db')
      if (fs.existsSync(legacyPath) && !hasLegacyMigration(ctx.store)) {
        try {
          migration = migrateOldDatabase(ctx.store, user.id, legacyPath)
        } catch (e) {
          warnings.push(`历史数据迁移失败：${(e as Error).message}`)
        }
      }
    }
    ctx.store.tx(() => {
      const accounts = ctx.store.db.prepare('SELECT COUNT(*) c FROM accounts WHERE user_id = ?').get(user.id) as {
        c: number
      }
      if (accounts.c === 0) createDefaultAccount(ctx.store, user.id)
    })
    if (body.loadBrain !== false) {
      const brainZip = seedPath(ctx, 'Kairoden_Markets_Brain_seed.zip')
      if (fs.existsSync(brainZip)) {
        try {
          const preview = await ctx.brainPackages.preview(brainZip)
          brainImport = ctx.brainPackages.apply(preview, { mode: 'replace', sourceLabel: '首次启动导入随附 Brain' })
        } catch (e) {
          warnings.push(`Brain 导入失败：${(e as Error).message}`)
        }
      }
    }
    const token = login(ctx.store, user.username, String(body.password || ''), ctx.secret, 365).token
    ctx.store.audit(user.id, 'app.setup', { dataMode: body.dataMode || 'legacy', loadBrain: body.loadBrain !== false })
    ok(res, { token, user, migration, brainImport, warnings })
  })

  r.post('/auth/login', authLimit, (req, res) => {
    const body = req.body as { username?: string; password?: string; remember?: boolean }
    const result = login(
      ctx.store,
      String(body.username || ''),
      String(body.password || ''),
      ctx.secret,
      body.remember === false ? 1 : 365
    )
    ok(res, result)
  })

  r.post('/auth/refresh', auth, (req: AuthedRequest, res) => {
    // Sliding session: opening the app extends a remembered login without asking
    // the user to type the password again.
    const token = signToken(req.user!, ctx.secret, 365)
    ok(res, { token, user: req.user })
  })

  r.get('/me', auth, (req: AuthedRequest, res) => {
    ok(res, req.user)
  })

  r.post('/me/password', auth, (req: AuthedRequest, res) => {
    const body = req.body as { current?: string; next?: string }
    const row = ctx.store.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as {
      password_hash: string
    }
    if (!verifyPassword(String(body.current || ''), row.password_hash)) throw new Error('当前密码错误')
    if (String(body.next || '').length < 6) throw new Error('新密码至少 6 位')
    ctx.store.db
      .prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
      .run(hashPassword(String(body.next)), req.user!.id)
    const fresh = ctx.store.db.prepare('SELECT token_version FROM users WHERE id = ?').get(req.user!.id) as {
      token_version: number
    }
    const token = login(ctx.store, req.user!.username, String(body.next), ctx.secret).token
    void fresh
    ctx.store.audit(req.user!.id, 'user.password.change', {})
    ok(res, { token })
  })

  r.get('/accounts', auth, (req: AuthedRequest, res) => {
    ok(res, ctx.trading.accounts(req.user!.id))
  })

  r.post('/accounts', auth, (req: AuthedRequest, res) => {
    const body = req.body as { name?: string; type?: 'simulated' | 'real_record'; capital?: number }
    const type = body.type === 'real_record' ? 'real_record' : 'simulated'
    const name = String(body.name || (type === 'simulated' ? 'AI 模拟盘' : '真实记录盘')).slice(0, 60)
    const requestedCapital = Number(body.capital)
    const capital =
      type === 'simulated'
        ? Math.max(
            10000,
            Math.min(100000000, Number.isFinite(requestedCapital) && requestedCapital > 0 ? requestedCapital : 1000000)
          )
        : Number.isFinite(requestedCapital) && requestedCapital >= 0
          ? money(Math.min(100000000, requestedCapital))
          : 0
    const now = nowIso()
    const resIns = ctx.store.db
      .prepare(
        'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, frozen_capital, strategy, status, readonly, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        req.user!.id,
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
      )
    const id = Number(resIns.lastInsertRowid)
    if (type === 'simulated') {
      ctx.store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, note, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)'
        )
        .run(id, req.user!.id, today(), capital, capital, '开户', now)
    }
    ctx.store.audit(req.user!.id, 'account.create', { id, name, type })
    ok(res, { id })
  })

  r.get('/accounts/:id/positions', auth, async (req: AuthedRequest, res) => {
    const account = ctx.store.db
      .prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?')
      .get(Number(req.params.id), req.user!.id)
    if (!account) throw new Error('账户不存在')
    const enriched = await ctx.trading.enrichPositions(req.user!.id, Number(req.params.id))
    ok(res, enriched)
  })

  r.post('/accounts/:id/recompute', auth, (req: AuthedRequest, res) => {
    const account = ctx.store.db
      .prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?')
      .get(Number(req.params.id), req.user!.id) as Record<string, unknown> | undefined
    if (!account) throw new Error('账户不存在')
    if (String(account.type) !== 'simulated' || Number(account.readonly)) {
      throw new Error('真实记录账户为只读快照，不能按成交流水重算')
    }
    const result = ctx.trading.recomputeAccount(Number(req.params.id))
    ctx.trading.upsertSnapshot(Number(req.params.id), req.user!.id, result.cash, result.marketValue)
    ctx.store.audit(req.user!.id, 'account.recompute', { accountId: req.params.id, result: { totalAssets: result.totalAssets } })
    ok(res, result)
  })

  r.put('/accounts/:id/real-positions', auth, (req: AuthedRequest, res) => {
    const body = req.body as {
      holdings?: { code: string; name?: string; quantity: number; avgCost: number; price?: number }[]
      positions?: { code: string; name?: string; quantity: number; avgCost: number; price?: number }[]
      cash?: number | null
      initialCapital?: number
    }
    const holdings = Array.isArray(body.holdings) ? body.holdings : Array.isArray(body.positions) ? body.positions : []
    const account = ctx.trading.setRealPositions(req.user!.id, Number(req.params.id), holdings, {
      cash: body.cash,
      initialCapital: body.initialCapital != null ? Number(body.initialCapital) : undefined
    })
    ok(res, { updated: true, account })
  })

  r.post('/accounts/:id/real-trades', auth, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as Parameters<typeof ctx.trading.recordRealTrades>[2] & { allowUnmatchedSell?: boolean }
    const result = ctx.trading.recordRealTrades(req.user!.id, Number(req.params.id), {
      ...body,
      strictSellCheck: body.strictSellCheck ?? !body.allowUnmatchedSell
    })
    ok(res, result)
  })

  r.post('/accounts/:id/real-trades/import-text', auth, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as {
      rawText?: string
      dryRun?: boolean
      mode?: 'append' | 'replace'
      anchorMode?: 'incremental' | 'rebuild'
      previewHash?: string
      expectedCount?: number
      skipDuplicates?: boolean
      allowUnmatchedSell?: boolean
      initialCapital?: number
      cash?: number | null
      rebuildPositions?: boolean
      backfillSnapshots?: boolean
    }
    const accountId = Number(req.params.id)
    const rawText = String(body.rawText || '')
    const mode = body.mode === 'replace' ? 'replace' : 'append'
    const parsed = ctx.trading.parseRealTradesText(rawText)
    const existingSigs = mode === 'replace' ? new Set<string>() : ctx.trading.duplicateTradeSignatures(accountId)
    const batchSigs = new Set<string>()
    let duplicateCount = 0
    const annotated = parsed.trades.map((t) => {
      const td = (() => {
        try {
          return parseRealTradeDate(t.tradedAt).tradeDate
        } catch {
          return ''
        }
      })()
      const sig = `${td}|${t.code}|${t.direction}|${Number(t.quantity)}|${round(Number(t.price), 4)}|${money(Number(t.commission || 0))}|${money(Number(t.stampTax || 0))}|${money(Number(t.transferFee || 0))}`
      const isDuplicate = existingSigs.has(sig) || batchSigs.has(sig)
      batchSigs.add(sig)
      if (isDuplicate) duplicateCount += 1
      return { ...t, isDuplicate }
    })
    const previewHash = sha256(`${mode}\n${annotated.length}\n${rawText}`)
    if (body.dryRun) {
      ok(res, { preview: annotated, skipped: parsed.skipped, duplicateCount, previewHash })
      return
    }
    if (body.previewHash && body.previewHash !== previewHash) {
      throw new Error('预览内容已过期或被修改，请重新点击「先解析预览」后再导入')
    }
    if (body.expectedCount != null && Number(body.expectedCount) !== annotated.length) {
      throw new Error('有效交易笔数与预览不一致，请重新预览后再导入')
    }
    if (mode === 'replace' && annotated.length === 0) {
      throw new Error('覆盖导入至少需要 1 笔有效交易，已拒绝清空历史记录')
    }
    const result = ctx.trading.recordRealTrades(req.user!.id, accountId, {
      trades: parsed.trades,
      mode,
      anchorMode: body.anchorMode,
      skipDuplicates: body.skipDuplicates,
      strictSellCheck: mode === 'append' ? !body.allowUnmatchedSell && false : false,
      initialCapital: body.initialCapital != null ? Number(body.initialCapital) : undefined,
      cash: body.cash,
      rebuildPositions: body.rebuildPositions,
      backfillSnapshots: body.backfillSnapshots
    })
    ok(res, { ...result, skipped: parsed.skipped, duplicateCount })
  })

  r.delete('/accounts/:id/real-trades/:tradeId', auth, (req: AuthedRequest, res) => {
    const account = ctx.trading.deleteRealTrade(req.user!.id, Number(req.params.id), Number(req.params.tradeId))
    ok(res, { deleted: true, account })
  })

  r.post('/accounts/:id/backfill-snapshots', auth, async (req: AuthedRequest, res) => {
    const snapshotsCount = await ctx.trading.syncRealCurve(req.user!.id, Number(req.params.id))
    const account = ctx.trading.summary(req.user!.id, Number(req.params.id))
    ok(res, { snapshotsCount, account })
  })

  r.get('/overview', auth, async (req: AuthedRequest, res) => {
    const overview = await ctx.trading.overview(req.user!.id)
    const accounts = overview.accounts
    const primary = accounts.find((a) => a.type === 'simulated') || accounts[0]
    const recentTrades = primary
      ? (ctx.store.db
          .prepare('SELECT * FROM trades WHERE account_id = ? ORDER BY id DESC LIMIT 8')
          .all(primary.id) as Record<string, unknown>[])
      : []
    const approvals = ctx.store.db
      .prepare("SELECT COUNT(*) c FROM approvals WHERE user_id = ? AND status = 'pending'")
      .get(req.user!.id) as { c: number }
    const watch = ctx.store.db
      .prepare(
        'SELECT w.code, w.group_name, w.note, s.name FROM watchlist w LEFT JOIN stock_meta s ON s.code = w.code WHERE w.user_id = ? ORDER BY w.sort ASC LIMIT 12'
      )
      .all(req.user!.id) as Record<string, unknown>[]
    const heartbeat = ctx.heartbeat.state(req.user!.id)
    ok(res, {
      ...overview,
      recentTrades,
      pendingApprovals: approvals.c,
      watchlist: watch,
      heartbeat,
      notifications: ctx.store.db
        .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 8')
        .all(req.user!.id)
    })
  })

  r.get('/orders', auth, (req: AuthedRequest, res) => {
    const accountId = finiteInt(req.query.accountId, 0, 0, Number.MAX_SAFE_INTEGER)
    const status = String(req.query.status || '')
    const limit = finiteInt(req.query.limit, 100, 1, 300)
    const rows = ctx.store.db
      .prepare(
        'SELECT * FROM orders WHERE user_id = ? AND (? = 0 OR account_id = ?) AND (? = ? OR status = ?) ORDER BY id DESC LIMIT ?'
      )
      .all(req.user!.id, accountId, accountId, status, '', status, limit)
    ok(res, rows)
  })

  r.post('/orders', auth, async (_req: AuthedRequest, res) => {
    // Independent AI investor world: humans observe and talk to the agent, but do
    // not place orders. Agent trades use the internal tool path.
    res.status(403).json({
      error: '这是Kairoden独立运作的模拟投资世界，人类不参与买卖。请通过对话影响它的判断。',
      code: 'HUMAN_TRADING_DISABLED'
    })
  })

  r.post('/accounts/:id/order-preview', auth, async (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const r = await ctx.trading.previewOrder(req.user!.id, Number(req.params.id), {
      code: String(b.code || ''),
      direction: String(b.direction || 'buy') as 'buy' | 'sell',
      orderType: String(b.orderType || 'market') as 'market' | 'limit',
      quantity: Number(b.quantity || 0),
      price: b.price != null ? Number(b.price) : undefined,
      reason: 'preview',
      falsification: 'preview',
      positionPlan: 'preview'
    })
    ok(res, r)
  })

  r.delete('/orders/:id', auth, (req: AuthedRequest, res) => {
    ctx.trading.cancelOrder(req.user!.id, Number(req.params.id))
    ok(res, { cancelled: true })
  })

  r.get('/trades', auth, (req: AuthedRequest, res) => {
    const accountId = finiteInt(req.query.accountId, 0, 0, Number.MAX_SAFE_INTEGER)
    const code = String(req.query.code || '')
    const limit = finiteInt(req.query.limit, 200, 1, 500)
    // Running avg cost after each trade is derived from the ledger so the UI can
    // show how cost basis changed, including fees and partial sells.
    ok(res, ctx.trading.tradeLedger(req.user!.id, accountId, code, limit))
  })

  // Aggregates over the immutable ledger, independent of the paginated trade list.
  r.get('/trades/summary', auth, (req: AuthedRequest, res) => {
    const accountId = finiteInt(req.query.accountId, 0, 0, Number.MAX_SAFE_INTEGER)
    const rows = ctx.store.db
      .prepare(
        `SELECT direction, code, pnl, commission, stamp_tax, transfer_fee
         FROM trades WHERE user_id = ? AND (? = 0 OR account_id = ?)`
      )
      .all(req.user!.id, accountId, accountId) as {
      direction: string
      code: string
      pnl: number
      commission: number
      stamp_tax: number
      transfer_fee: number
    }[]
    let fees = 0
    let commissionTotal = 0
    let stampTaxTotal = 0
    let transferFeeTotal = 0
    let realized = 0
    let sells = 0
    let wins = 0
    let losses = 0
    let winSum = 0
    let lossSum = 0
    const byCode: Record<string, { realized: number; sellCount: number }> = {}
    for (const t of rows) {
      const commission = Number(t.commission || 0)
      const stampTax = Number(t.stamp_tax || 0)
      const transferFee = Number(t.transfer_fee || 0)
      commissionTotal += commission
      stampTaxTotal += stampTax
      transferFeeTotal += transferFee
      fees += commission + stampTax + transferFee
      if (t.direction !== 'sell') continue
      const pnl = Number(t.pnl || 0)
      realized += pnl
      sells += 1
      if (pnl > 0) {
        wins += 1
        winSum += pnl
      } else if (pnl < 0) {
        losses += 1
        lossSum += Math.abs(pnl)
      }
      const entry = byCode[t.code] || { realized: 0, sellCount: 0 }
      entry.realized = money(entry.realized + pnl)
      entry.sellCount += 1
      byCode[t.code] = entry
    }
    ok(res, {
      count: rows.length,
      sellCount: sells,
      fees: money(fees),
      commission: money(commissionTotal),
      stampTax: money(stampTaxTotal),
      transferFee: money(transferFeeTotal),
      realized: money(realized),
      winRate: sells ? (wins / sells) * 100 : null,
      profitLossRatio: losses > 0 && wins > 0 ? winSum / wins / (lossSum / losses) : null,
      byCode,
      reconciliation: accountId ? ctx.trading.reconcileAccount(req.user!.id, accountId) : null
    })
  })

  r.get('/performance', auth, (req: AuthedRequest, res) => {
    const accountId = Number(req.query.accountId || 0)
    const range = normalizePerfRange(req.query.range)
    if (!accountId) {
      const acc = ctx.store.db
        .prepare("SELECT id FROM accounts WHERE user_id = ? AND type = 'simulated' ORDER BY id LIMIT 1")
        .get(req.user!.id) as { id: number } | undefined
      if (!acc) throw new Error('没有模拟账户')
      ok(res, ctx.performance.summary(req.user!.id, acc.id, 'sh000300', range))
      return
    }
    ok(res, ctx.performance.summary(req.user!.id, accountId, 'sh000300', range))
  })

  r.get('/performance/compare', auth, (req: AuthedRequest, res) => {
    ok(res, ctx.performance.compareAccounts(req.user!.id))
  })

  r.get('/performance/duel', auth, (req: AuthedRequest, res) => {
    ok(res, ctx.performance.duelOverview(req.user!.id, 'sh000300', normalizePerfRange(req.query.range)))
  })

  r.get('/market/quotes', auth, async (req: AuthedRequest, res) => {
    const codes = String(req.query.codes || '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
    ok(res, await ctx.market.getQuotes(codes, { force: String(req.query.force || '') === '1' }))
  })

  r.get('/market/indices', auth, async (_req, res) => {
    ok(res, await ctx.market.indices())
  })

  r.get('/market/kline', auth, async (req, res) => {
    const code = String(req.query.code || '')
    const period = String(req.query.period || 'day')
    const rawAdj = req.query.adjust == null ? 1 : Number(req.query.adjust)
    const adjust = rawAdj === 0 || rawAdj === 1 || rawAdj === 2 ? rawAdj : 1
    const limit = finiteInt(req.query.limit, 600, 20, 30000)
    const force = String(req.query.force || '') === '1'
    ok(res, await ctx.market.getKline(code, period, adjust, limit, force))
  })

  r.post('/market/backfill', auth, requireAdmin, async (req: AuthedRequest, res) => {
    const b = req.body as { codes?: string[]; all?: boolean }
    let codes = Array.isArray(b.codes) ? b.codes.map(String) : []
    if (b.all !== false) {
      const rows = ctx.store.db
        .prepare(
          `SELECT code FROM watchlist WHERE user_id = ?
           UNION SELECT code FROM positions WHERE user_id = ? AND quantity > 0
           UNION SELECT 'sh000300'`
        )
        .all(req.user!.id, req.user!.id) as { code: string }[]
      codes = [...new Set([...codes, ...rows.map((r) => r.code)])]
    }
    const report = await ctx.market.backfill(codes, 1, 'day')
    ctx.store.audit(req.user!.id, 'market.backfill', { count: report.length })
    ok(res, { total: report.length, report })
  })

  r.get('/chart', auth, async (req: AuthedRequest, res) => {
    const code = normalizeCode(String(req.query.code || ''))
    if (!code) throw new Error('缺少代码')
    const period = String(req.query.period || 'day')
    const rawAdj = req.query.adjust == null ? 1 : Number(req.query.adjust)
    const adjust = rawAdj === 0 || rawAdj === 1 || rawAdj === 2 ? rawAdj : 1
    const limit = finiteInt(req.query.limit, 20000, 20, 30000)
    const force = String(req.query.force || '') === '1'
    const kline = await ctx.market.getKline(code, period, adjust, limit, force)
    const indicators = computeIndicators(kline.candles)
    const quote = (await ctx.market.getQuotes([code]))[0] || null
    const latestPrice = Number(
      quote?.price || (kline.candles.length ? kline.candles[kline.candles.length - 1]?.close : 0) || 0
    )
    const accounts = ctx.store.db
      .prepare("SELECT id FROM accounts WHERE user_id = ? AND type = 'simulated' ORDER BY id LIMIT 1")
      .get(req.user!.id) as { id: number } | undefined
    const realAccount = ctx.store.db
      .prepare("SELECT id FROM accounts WHERE user_id = ? AND type = 'real_record' ORDER BY id LIMIT 1")
      .get(req.user!.id) as { id: number } | undefined
    const holdingFor = (
      accountId: number | undefined
    ): {
      avgCost: number
      quantity: number
      marketValue: number
      unrealizedPnl: number
      unrealizedPnlPct: number
    } | null => {
      if (!accountId) return null
      const pos = ctx.store.db
        .prepare(
          'SELECT avg_cost, quantity, market_value, unrealized_pnl, unrealized_pnl_pct FROM positions WHERE account_id = ? AND code = ? AND quantity > 0'
        )
        .get(accountId, code) as
        | {
            avg_cost: number
            quantity: number
            market_value: number
            unrealized_pnl: number
            unrealized_pnl_pct: number
          }
        | undefined
      if (!pos) return null
      const avgCost = Number(pos.avg_cost || 0)
      const quantity = Number(pos.quantity || 0)
      if (latestPrice > 0 && quantity > 0) {
        const marketValue = money(latestPrice * quantity)
        const unrealizedPnl = money((latestPrice - avgCost) * quantity)
        const unrealizedPnlPct = avgCost > 0 ? money(((latestPrice - avgCost) / avgCost) * 100) : 0
        return { avgCost, quantity, marketValue, unrealizedPnl, unrealizedPnlPct }
      }
      return {
        avgCost,
        quantity,
        marketValue: money(Number(pos.market_value || 0)),
        unrealizedPnl: money(Number(pos.unrealized_pnl || 0)),
        unrealizedPnlPct: money(Number(pos.unrealized_pnl_pct || 0))
      }
    }
    const holdingCosts = {
      ai: holdingFor(accounts?.id),
      real: holdingFor(realAccount?.id)
    }
    const trades = accounts
      ? (ctx.store.db
          .prepare('SELECT * FROM trades WHERE user_id = ? AND account_id = ? AND code = ? ORDER BY traded_at ASC')
          .all(req.user!.id, accounts.id, code) as Record<string, unknown>[])
      : []
    const drawings = ctx.store.db
      .prepare('SELECT * FROM drawings WHERE user_id = ? AND code = ? AND period IN (?, ?) ORDER BY id ASC')
      .all(req.user!.id, code, period, 'all')
    const evaluation = ctx.store.db
      .prepare('SELECT * FROM stock_evaluations WHERE stock_code = ? ORDER BY eval_date DESC LIMIT 1')
      .get(code) as Record<string, unknown> | undefined
    const stockMeta = ctx.store.db.prepare('SELECT name FROM stock_meta WHERE code = ?').get(code) as
      | { name?: string | null }
      | undefined
    const stockName = String((evaluation?.stock_name as string) || stockMeta?.name || '').trim()
    const intel = ctx.store.db
      .prepare(
        'SELECT id, title, summary, content, source_name, source_url, importance, signal_grade, published_at FROM intel_items WHERE stock_code = ? AND deleted_at IS NULL ORDER BY published_at DESC, id DESC LIMIT 25'
      )
      .all(code)
    // Strict per-stock research: only reports genuinely dedicated to this stock.
    // A single code in related_codes, or the stock name in the title — never a
    // macro/portfolio scan that merely mentions the code somewhere in its body.
    const research = ctx.store.db
      .prepare(
        `SELECT id, title, category, created_at, substr(conclusions,1,200) conclusions
         FROM research_items
         WHERE deleted_at IS NULL
           AND (TRIM(related_codes) = ? OR (? <> '' AND length(?) >= 2 AND title LIKE ?))
         ORDER BY created_at DESC, id DESC LIMIT 8`
      )
      .all(code, stockName, stockName, `%${stockName}%`)

    const evalDeepRows = ctx.store.db
      .prepare(
        `SELECT id, stock_code, stock_name, eval_date, overall_eval, rating,
                fundamental_eval, sector_eval, supply_chain_eval, chain_position_eval,
                substr(deep_analysis,1,2000) deep_preview,
                length(COALESCE(deep_analysis,'')) char_count
         FROM stock_evaluations WHERE stock_code = ? ORDER BY eval_date DESC, id DESC LIMIT 20`
      )
      .all(code) as {
      id: number
      stock_code: string | null
      stock_name: string | null
      eval_date: string | null
      overall_eval: string | null
      rating: string | null
      fundamental_eval: string | null
      sector_eval: string | null
      supply_chain_eval: string | null
      chain_position_eval: string | null
      deep_preview: string | null
      char_count: number
    }[]
    const researchDeepRows = ctx.store.db
      .prepare(
        `SELECT id, title, category, summary, conclusions, risks, related_codes,
                length(COALESCE(content,'')) char_count, created_at
         FROM research_items
         WHERE deleted_at IS NULL
           AND (TRIM(related_codes) = ? OR (? <> '' AND length(?) >= 2 AND title LIKE ?))
         ORDER BY created_at DESC, id DESC LIMIT 20`
      )
      .all(code, stockName, stockName, `%${stockName}%`) as {
      id: number
      title: string
      category: string | null
      summary: string | null
      conclusions: string | null
      risks: string | null
      related_codes: string | null
      char_count: number
      created_at: string | null
    }[]
    const deepReports: Record<string, unknown>[] = evalDeepRows.map((row) => ({
      uid: `eval:${row.id}`,
      id: row.id,
      sourceType: 'stock_eval',
      scope: 'stock',
      title: extractReportTitle(row.deep_preview, `${row.stock_name || row.stock_code || ''} · 五步法深度研报`),
      date: String(row.eval_date || ''),
      rating: row.rating || null,
      summary: extractReportSummary(row.overall_eval, row.deep_preview),
      charCount: Number(row.char_count || 0),
      hasFiveSteps: Boolean(row.fundamental_eval || row.sector_eval),
      fiveSteps: {
        fundamental: Boolean(row.fundamental_eval),
        sector: Boolean(row.sector_eval),
        supplyChain: Boolean(row.supply_chain_eval),
        chainPosition: Boolean(row.chain_position_eval),
        overall: Boolean(row.overall_eval)
      }
    }))
    for (const row of researchDeepRows) {
      deepReports.push({
        uid: `research:${row.id}`,
        id: row.id,
        sourceType: 'research',
        scope: row.category === 'stock' ? 'stock' : 'industry',
        subCategory: row.category || null,
        title: String(row.title || ''),
        date: String(row.created_at || '').slice(0, 10),
        summary: String(row.summary || row.conclusions || ''),
        relatedCodes: row.related_codes || null,
        charCount: Number(row.char_count || 0)
      })
    }
    deepReports.sort(
      (a, b) => String(b.date || '').localeCompare(String(a.date || '')) || Number(b.id) - Number(a.id)
    )
    const watch = ctx.store.db
      .prepare('SELECT * FROM watchlist WHERE user_id = ? AND code = ?')
      .get(req.user!.id, code) as Record<string, unknown> | undefined
    ok(res, {
      code,
      period,
      adjust,
      kline,
      indicators,
      quote,
      trades,
      holdingCosts,
      drawings,
      evaluation: evaluation || null,
      intel,
      research,
      deepReports,
      watch: watch || null
    })
  })

  r.get('/market/search', auth, (req: AuthedRequest, res) => {
    const q = String(req.query.q || '').trim()
    if (!q) {
      ok(res, [])
      return
    }
    const like = `%${q}%`
    const rows = ctx.store.db
      .prepare(
        'SELECT code, name, market, category, industry FROM stock_meta WHERE code LIKE ? OR name LIKE ? ORDER BY CASE WHEN code = ? THEN 0 WHEN name = ? THEN 1 ELSE 2 END, code LIMIT 30'
      )
      .all(like, like, normalizeCode(q), q)
    ok(res, rows)
  })

  r.get('/search', auth, (req: AuthedRequest, res) => {
    const q = String(req.query.q || '').trim()
    if (!q) {
      ok(res, { stocks: [], intel: [], research: [], brain: [] })
      return
    }
    const like = `%${q}%`
    const stocks = ctx.store.db
      .prepare('SELECT code, name, market, industry FROM stock_meta WHERE code LIKE ? OR name LIKE ? LIMIT 10')
      .all(like, like)
    const intel = ctx.store.db
      .prepare(
        'SELECT id, title, summary, published_at FROM intel_items WHERE deleted_at IS NULL AND (title LIKE ? OR summary LIKE ?) ORDER BY published_at DESC LIMIT 8'
      )
      .all(like, like)
    const research = ctx.store.db
      .prepare(
        'SELECT id, title, category, conclusions FROM research_items WHERE deleted_at IS NULL AND (title LIKE ? OR summary LIKE ? OR conclusions LIKE ?) ORDER BY created_at DESC LIMIT 8'
      )
      .all(like, like, like)
    const brain = ctx.brain.search(q, 8).map((b) => ({ path: b.path, title: b.title, snippet: b.snippet, score: b.score }))
    ok(res, { stocks, intel, research, brain })
  })

  r.get('/drawings', auth, (req: AuthedRequest, res) => {
    const code = String(req.query.code || '')
    const rows = ctx.store.db
      .prepare('SELECT * FROM drawings WHERE user_id = ? AND (? = ? OR code = ?) ORDER BY id ASC')
      .all(req.user!.id, code, '', code)
    ok(res, rows)
  })

  r.post('/drawings', auth, (req: AuthedRequest, res) => {
    const b = req.body as { code?: string; period?: string; type?: string; points?: unknown; color?: string; label?: string }
    const now = nowIso()
    const ins = ctx.store.db
      .prepare(
        'INSERT INTO drawings (user_id, code, period, type, points, color, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        req.user!.id,
        normalizeCode(String(b.code || '')),
        String(b.period || 'all'),
        String(b.type || 'hline'),
        JSON.stringify(b.points || []),
        String(b.color || '#d8b45a'),
        b.label ? String(b.label) : null,
        now,
        now
      )
    ok(res, { id: Number(ins.lastInsertRowid) })
  })

  r.delete('/drawings/:id', auth, (req: AuthedRequest, res) => {
    ctx.store.db.prepare('DELETE FROM drawings WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user!.id)
    ok(res, { deleted: true })
  })

  r.get('/notifications', auth, (req: AuthedRequest, res) => {
    ok(
      res,
      ctx.store.db
        .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50')
        .all(req.user!.id)
    )
  })

  r.post('/notifications/read', auth, (req: AuthedRequest, res) => {
    ctx.store.db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(nowIso(), req.user!.id)
    ok(res, { read: true })
  })

  r.get('/audit', auth, requireAdmin, (req: AuthedRequest, res) => {
    ok(
      res,
      ctx.store.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(Math.min(500, Number(req.query.limit || 200)))
    )
  })

  // ---- admin ----
  r.get('/admin/users', auth, requireAdmin, (req: AuthedRequest, res) => {
    ok(
      res,
      ctx.store.db
        .prepare(
          'SELECT u.id, u.username, u.display_name, u.role, u.status, u.created_at, u.last_login_at, (SELECT COUNT(*) FROM accounts a WHERE a.user_id = u.id) accounts FROM users u ORDER BY u.id'
        )
        .all()
    )
  })

  r.post('/admin/users', auth, requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as { username?: string; password?: string; displayName?: string; role?: 'admin' | 'user' }
    const user = createUser(ctx.store, {
      username: String(b.username || ''),
      password: String(b.password || ''),
      displayName: b.displayName,
      role: b.role === 'admin' ? 'admin' : 'user'
    })
    createDefaultAccount(ctx.store, user.id)
    ok(res, user)
  })

  r.post('/admin/users/:id/status', auth, requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as { status?: string }
    const status = b.status === 'disabled' ? 'disabled' : 'active'
    if (Number(req.params.id) === req.user!.id) throw new Error('不能停用自己')
    ctx.store.db
      .prepare('UPDATE users SET status = ?, token_version = token_version + 1 WHERE id = ?')
      .run(status, Number(req.params.id))
    ctx.store.audit(req.user!.id, 'admin.user.status', { id: req.params.id, status })
    ok(res, { status })
  })

  r.post('/admin/users/:id/reset-password', auth, requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as { password?: string }
    const password = String(b.password || '')
    if (password.length < 6) throw new Error('密码至少 6 位')
    ctx.store.db
      .prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
      .run(hashPassword(password), Number(req.params.id))
    ctx.store.audit(req.user!.id, 'admin.user.reset_password', { id: req.params.id })
    ok(res, { reset: true })
  })

  r.get('/admin/audit', auth, requireAdmin, (req: AuthedRequest, res) => {
    ok(res, ctx.store.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300').all())
  })

  r.get('/admin/migration-report', auth, requireAdmin, (req: AuthedRequest, res) => {
    ok(res, ctx.store.getSetting('migration.last_report', null) || safeJsonParse(String((ctx.store.db.prepare('SELECT report FROM migrations WHERE id = ?').get('legacy-1.0.x') as { report?: string } | undefined)?.report || 'null'), null))
  })

  return r
}

export function accountCash(store: AppContext['store'], accountId: number): number {
  return money(cashOf(store, accountId))
}
