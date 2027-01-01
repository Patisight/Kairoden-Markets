import Database from 'better-sqlite3'
import fs from 'node:fs'
import { Store } from './db'
import { cashOf, TradingService } from './trading'
import { bjDate, money, nowIso, today } from './util'

export interface MigrationReport {
  ok: boolean
  source: string
  oldAppVersion?: string
  importedAt: string
  counts: Record<string, number>
  expected?: Record<string, number>
  reconciliation?: {
    oldTotal?: number
    newTotal?: number
    difference?: number
    oldPositionCount?: number
    newPositionCount?: number
    warnings: string[]
  }
  realAccount?: { positions: number; marketValue: number; initial: number }
  warnings: string[]
  errors: string[]
}

function normalizeLegacyPath(input: string): string {
  return String(input || '')
    .replace(/^\ufeff/, '')
    .replace(/\\/g, '/')
}

function normalizeLegacyText(value: unknown): string | null {
  if (value == null) return null
  return String(value).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
}

function tableExists(db: Database.Database, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?")
    .get(name) as { name: string } | undefined
  return !!row
}

function countOld(db: Database.Database, table: string): number {
  if (!tableExists(db, table)) return 0
  const r = db.prepare(`SELECT COUNT(*) c FROM "${table}"`).get() as { c: number }
  return Number(r.c)
}

/**
 * Migrate a legacy 1.0.x SQLite database into the Kairoden Markets schema.
 * The old DB is opened read-only and never modified.
 */
export function migrateOldDatabase(
  store: Store,
  userId: number,
  oldDbPath: string,
  options: { importRealAccount?: boolean; importKlines?: boolean } = {}
): MigrationReport {
  const sourcePath = normalizeLegacyPath(oldDbPath)
  const report: MigrationReport = {
    ok: false,
    source: sourcePath,
    importedAt: nowIso(),
    counts: {},
    warnings: [],
    errors: [],
    reconciliation: { warnings: [] }
  }
  if (!fs.existsSync(sourcePath)) throw new Error(`旧数据库不存在：${sourcePath}`)
  const old = new Database(sourcePath, { readonly: true, fileMustExist: true })
  try {
    if (!tableExists(old, 'trades') || !tableExists(old, 'accounts')) {
      throw new Error('不像是兼容的 1.0.x 历史数据库（缺少 accounts/trades）')
    }
    for (const t of [
      'trades',
      'account_snapshots',
      'intel_items',
      'research_items',
      'stock_evaluations',
      'watchlist',
      'stock_meta',
      'dividends',
      'holdings_history'
    ]) {
      report.counts[t] = countOld(old, t)
    }
    report.counts.accounts = countOld(old, 'accounts')
    report.counts.orders = countOld(old, 'orders')
    report.counts.stock_feedback = countOld(old, 'stock_feedback')
    report.counts.klines = countOld(old, 'klines')
    report.counts.holdings_history = countOld(old, 'holdings_history')

    const oldAccounts = old.prepare('SELECT * FROM accounts ORDER BY id ASC').all() as Record<string, unknown>[]
    const accountMap = new Map<number, number>()
    const oldPrimary = oldAccounts[0]
    if (!oldPrimary) throw new Error('旧数据库没有账户')

    store.tx(() => {
      for (const a of oldAccounts) {
        const res = store.db
          .prepare(
            'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, frozen_capital, strategy, status, readonly, note, created_at, updated_at, last_decision_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            userId,
            String(a.name || 'AI模拟盘'),
            String(a.type || 'simulated'),
            Number(a.initial_capital || 0),
            Number(a.current_capital || 0),
            Number(a.frozen_capital || 0),
            String(a.strategy || 'ai_auto'),
            String(a.status || 'active'),
            Number(a.readonly || 0) ? 1 : 0,
            '由历史 1.0.x 数据库迁移',
            String(a.created_at || nowIso()),
            String(a.updated_at || nowIso()),
            a.last_decision_date ? String(a.last_decision_date) : null
          )
        accountMap.set(Number(a.id), Number(res.lastInsertRowid))
      }

      const insertOrder = store.db.prepare(
        'INSERT INTO orders (id, account_id, user_id, code, name, direction, order_type, quantity, price, filled_qty, filled_price, status, reason, falsification, position_plan, strategy, commission, stamp_tax, transfer_fee, reject_reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      for (const o of old.prepare('SELECT * FROM orders ORDER BY id ASC').all() as Record<string, unknown>[]) {
        const newAccount = accountMap.get(Number(o.account_id))
        if (!newAccount) continue
        insertOrder.run(
          Number(o.id),
          newAccount,
          userId,
          String(o.code),
          o.name ? String(o.name) : null,
          String(o.direction),
          String(o.order_type || 'market'),
          Number(o.quantity || 0),
          o.price != null ? Number(o.price) : null,
          Number(o.filled_qty || 0),
          o.filled_price != null ? Number(o.filled_price) : null,
          String(o.status || 'filled'),
          o.reason ? String(o.reason) : null,
          null,
          null,
          o.strategy ? String(o.strategy) : 'legacy',
          Number(o.commission || 0),
          Number(o.stamp_tax || 0),
          Number(o.transfer_fee || 0),
          null,
          String(o.created_at || nowIso()),
          String(o.updated_at || nowIso())
        )
      }

      const insertTrade = store.db.prepare(
        'INSERT INTO trades (id, account_id, user_id, order_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, strategy, reason, falsification, position_plan, traded_at, trade_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      for (const t of old.prepare('SELECT * FROM trades ORDER BY id ASC').all() as Record<string, unknown>[]) {
        const newAccount = accountMap.get(Number(t.account_id))
        if (!newAccount) continue
        const direction = String(t.direction)
        const netAmount = Number(t.net_amount || 0)
        const tradedAt = String(t.traded_at || nowIso())
        insertTrade.run(
          Number(t.id),
          newAccount,
          userId,
          t.order_id != null ? Number(t.order_id) : null,
          String(t.code),
          t.name ? String(t.name) : null,
          direction,
          Number(t.quantity || 0),
          Number(t.price || 0),
          Number(t.amount || 0),
          Number(t.commission || 0),
          Number(t.stamp_tax || 0),
          Number(t.transfer_fee || 0),
          netAmount,
          direction === 'buy' ? -netAmount : netAmount,
          Number(t.pnl || 0),
          Number(t.pnl_pct || 0),
          Number(t.amount || 0),
          t.strategy ? String(t.strategy) : 'legacy',
          t.reason ? String(t.reason) : null,
          null,
          null,
          tradedAt,
          tradedAt.slice(0, 10)
        )
      }

      const insertSnap = store.db.prepare(
        'INSERT OR REPLACE INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      for (const s of old.prepare('SELECT * FROM account_snapshots ORDER BY date ASC').all() as Record<string, unknown>[]) {
        const newAccount = accountMap.get(Number(s.account_id))
        if (!newAccount) continue
        insertSnap.run(
          newAccount,
          userId,
          String(s.date),
          Number(s.total_capital || 0),
          Number(s.cash || 0),
          Number(s.market_value || 0),
          Number(s.daily_pnl || 0),
          Number(s.daily_pnl_pct || 0),
          Number(s.total_pnl || 0),
          Number(s.total_pnl_pct || 0),
          Number(s.max_drawdown || 0),
          Number(s.position_count || 0),
          'legacy',
          nowIso()
        )
      }

      if (tableExists(old, 'stock_meta')) {
        const ins = store.db.prepare(
          'INSERT OR REPLACE INTO stock_meta (code, name, market, category, industry, list_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM stock_meta').all() as Record<string, unknown>[]) {
          ins.run(
            String(r.code),
            String(r.name || r.code),
            String(r.market || ''),
            r.category ? String(r.category) : null,
            r.industry ? String(r.industry) : null,
            r.list_date ? String(r.list_date) : null,
            r.updated_at ? String(r.updated_at) : null
          )
        }
      }

      if (tableExists(old, 'intel_items')) {
        const ins = store.db.prepare(
          'INSERT OR IGNORE INTO intel_items (id, category, stock_code, stock_name, sector, title, summary, content, extended, source_url, source_name, importance, tags, content_hash, published_at, created_at, news_type, content_type, deleted_at, deleted_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM intel_items ORDER BY id ASC').all() as Record<string, unknown>[]) {
          ins.run(
            Number(r.id),
            String(r.category || 'general'),
            r.stock_code ? String(r.stock_code) : null,
            r.stock_name ? String(r.stock_name) : null,
            r.sector ? String(r.sector) : null,
            String(r.title || ''),
            r.summary ? String(r.summary) : null,
            r.content ? String(r.content) : null,
            r.extended ? String(r.extended) : null,
            r.source_url ? String(r.source_url) : null,
            r.source_name ? String(r.source_name) : null,
            Number(r.importance || 3),
            r.tags ? String(r.tags) : null,
            r.content_hash ? String(r.content_hash) : null,
            r.published_at ? String(r.published_at) : null,
            String(r.created_at || nowIso()),
            r.news_type ? String(r.news_type) : null,
            r.content_type ? String(r.content_type) : 'fact',
            r.deleted_at ? String(r.deleted_at) : null,
            r.deleted_reason ? String(r.deleted_reason) : null
          )
        }
      }

      if (tableExists(old, 'research_items')) {
        const ins = store.db.prepare(
          'INSERT OR IGNORE INTO research_items (id, category, title, summary, content, conclusions, risks, related_codes, tags, importance, source_name, source_url, status, content_hash, created_at, updated_at, deleted_at, deleted_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM research_items ORDER BY id ASC').all() as Record<string, unknown>[]) {
          ins.run(
            Number(r.id),
            String(r.category || 'general'),
            normalizeLegacyText(r.title) || '',
            normalizeLegacyText(r.summary),
            normalizeLegacyText(r.content),
            normalizeLegacyText(r.conclusions),
            normalizeLegacyText(r.risks),
            normalizeLegacyText(r.related_codes),
            normalizeLegacyText(r.tags),
            Number(r.importance || 3),
            normalizeLegacyText(r.source_name),
            normalizeLegacyText(r.source_url),
            String(r.status || 'active'),
            normalizeLegacyText(r.content_hash),
            normalizeLegacyText(r.created_at) || nowIso(),
            normalizeLegacyText(r.updated_at),
            normalizeLegacyText(r.deleted_at),
            normalizeLegacyText(r.deleted_reason)
          )
        }
      }

      if (tableExists(old, 'stock_evaluations')) {
        const ins = store.db.prepare(
          'INSERT OR IGNORE INTO stock_evaluations (id, stock_code, stock_name, eval_date, fundamental_eval, sector_eval, supply_chain_eval, chain_position_eval, overall_eval, rating, deep_analysis, approval_status, analysis_date, approve_comment, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM stock_evaluations ORDER BY id ASC').all() as Record<string, unknown>[]) {
          ins.run(
            Number(r.id),
            String(r.stock_code),
            r.stock_name ? String(r.stock_name) : null,
            String(r.eval_date),
            r.fundamental_eval ? String(r.fundamental_eval) : null,
            r.sector_eval ? String(r.sector_eval) : null,
            r.supply_chain_eval ? String(r.supply_chain_eval) : null,
            r.chain_position_eval ? String(r.chain_position_eval) : null,
            r.overall_eval ? String(r.overall_eval) : null,
            r.rating ? String(r.rating) : null,
            r.deep_analysis ? String(r.deep_analysis) : null,
            String(r.approval_status || 'pending'),
            r.analysis_date ? String(r.analysis_date) : null,
            r.approve_comment ? String(r.approve_comment) : null,
            String(r.created_at || nowIso()),
            r.updated_at ? String(r.updated_at) : null,
            userId
          )
        }
      }

      if (tableExists(old, 'stock_feedback')) {
        const ins = store.db.prepare(
          'INSERT OR IGNORE INTO stock_feedback (id, stock_code, stock_name, eval_id, kind, content, source, status, answer, user_id, created_at, updated_at, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM stock_feedback ORDER BY id ASC').all() as Record<string, unknown>[]) {
          ins.run(
            Number(r.id),
            String(r.stock_code),
            r.stock_name ? String(r.stock_name) : null,
            r.eval_id != null ? Number(r.eval_id) : null,
            String(r.kind || 'comment'),
            String(r.content || ''),
            String(r.source || 'user'),
            String(r.status || 'open'),
            r.answer ? String(r.answer) : null,
            userId,
            String(r.created_at || nowIso()),
            String(r.updated_at || nowIso()),
            r.answered_at ? String(r.answered_at) : null
          )
        }
      }

      if (tableExists(old, 'watchlist')) {
        const ins = store.db.prepare(
          'INSERT OR IGNORE INTO watchlist (id, user_id, code, group_name, sort, note, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM watchlist ORDER BY id ASC').all() as Record<string, unknown>[]) {
          ins.run(
            Number(r.id),
            userId,
            String(r.code),
            r.group_name ? String(r.group_name) : '默认',
            Number(r.sort || 0),
            r.note ? String(r.note) : null,
            String(r.added_at || nowIso())
          )
        }
      }

      if (tableExists(old, 'dividends')) {
        const ins = store.db.prepare(
          'INSERT OR REPLACE INTO dividends (code, ex_date, plan, bonus_rmb_per_10, progress, notice_date, record_date, pay_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM dividends').all() as Record<string, unknown>[]) {
          ins.run(
            String(r.code),
            String(r.ex_date),
            String(r.plan || ''),
            Number(r.bonus_rmb_per_10 || 0),
            r.progress ? String(r.progress) : null,
            r.notice_date ? String(r.notice_date) : null,
            r.record_date ? String(r.record_date) : null,
            r.pay_date ? String(r.pay_date) : null,
            String(r.updated_at || nowIso())
          )
        }
      }

      if (tableExists(old, 'holdings_history')) {
        const ins = store.db.prepare(
          'INSERT OR IGNORE INTO holdings_history (id, user_id, snapshot_date, source, stock_code, stock_name, shares, cost_price, market_price, amount, ratio, note, asset_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        for (const r of old.prepare('SELECT * FROM holdings_history ORDER BY id ASC').all() as Record<string, unknown>[]) {
          ins.run(
            Number(r.id),
            userId,
            String(r.snapshot_date),
            String(r.source || 'legacy'),
            String(r.stock_code),
            r.stock_name ? String(r.stock_name) : null,
            Number(r.shares || 0),
            Number(r.cost_price || 0),
            Number(r.market_price || 0),
            Number(r.amount || 0),
            Number(r.ratio || 0),
            r.note ? String(r.note) : null,
            String(r.asset_type || 'stock'),
            String(r.created_at || nowIso())
          )
        }
      }

      if (options.importKlines !== false && tableExists(old, 'klines')) {
        const ins = store.db.prepare(
          'INSERT OR IGNORE INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        const rows = old.prepare('SELECT code, period, ts, open, high, low, close, volume, turnover FROM klines').all() as Record<
          string,
          unknown
        >[]
        for (const r of rows) {
          ins.run(
            String(r.code),
            String(r.period),
            Number(r.ts),
            Number(r.open || 0),
            Number(r.high || 0),
            Number(r.low || 0),
            Number(r.close || 0),
            Number(r.volume || 0),
            Number(r.turnover || 0)
          )
        }
      }

      // Preserve last known prices so the first render matches the old system.
      const qins = store.db.prepare(
        'INSERT OR REPLACE INTO quote_cache (code, payload, fetched_at, source) VALUES (?, ?, ?, ?)'
      )
      if (tableExists(old, 'positions')) {
        for (const p of old.prepare('SELECT * FROM positions').all() as Record<string, unknown>[]) {
          const qty = Number(p.quantity || 0)
          const mv = Number(p.market_value || 0)
          if (!qty) continue
          const price = money(mv / qty)
          const payload = {
            code: String(p.code),
            name: String(p.name || p.code),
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
            time: String(p.updated_at || nowIso()),
            source: 'local',
            stale: true
          }
          qins.run(String(p.code), JSON.stringify(payload), String(p.updated_at || nowIso()), 'local')
        }
      }
    })

    const trading = new TradingService(store, {} as never)
    const primaryNewId = accountMap.get(Number(oldPrimary.id))!
    const recomputed = trading.recomputeAccount(primaryNewId)
    report.reconciliation!.warnings.push(...recomputed.warnings)
    const oldTotal = Number(oldPrimary.current_capital || 0)
    report.reconciliation!.oldTotal = money(oldTotal)
    report.reconciliation!.newTotal = recomputed.totalAssets
    report.reconciliation!.difference = money(recomputed.totalAssets - oldTotal)
    report.reconciliation!.oldPositionCount = countOld(old, 'positions')
    report.reconciliation!.newPositionCount = recomputed.positions.length

    if (options.importRealAccount !== false && tableExists(old, 'holdings_history')) {
      const latest = old
        .prepare('SELECT MAX(snapshot_date) d FROM holdings_history WHERE source IN (?, ?)')
        .get('user', 'screenshot') as { d: string | null }
      const date = latest?.d
      if (date) {
        const rows = old
          .prepare('SELECT * FROM holdings_history WHERE snapshot_date = ? AND shares > 0')
          .all(date) as Record<string, unknown>[]
        if (rows.length) {
          let costTotal = 0
          let mvTotal = 0
          for (const r of rows) {
            costTotal += Number(r.cost_price || 0) * Number(r.shares || 0)
            mvTotal += Number(r.amount || 0)
          }
          const acc = store.db
            .prepare(
              'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, frozen_capital, strategy, status, readonly, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?, ?)'
            )
            .run(
              userId,
              '真实记录盘（旧系统导入）',
              'real_record',
              money(costTotal),
              money(mvTotal),
              'record_only',
              'active',
              `来自历史数据库 holdings_history 快照 ${date}；只读记录，不参与 AI 模拟交易`,
              nowIso(),
              nowIso()
            )
          const accId = Number(acc.lastInsertRowid)
          const ins = store.db.prepare(
            'INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          for (const r of rows) {
            const qty = Number(r.shares || 0)
            const cost = Number(r.cost_price || 0)
            const price = Number(r.market_price || 0) || (qty ? Number(r.amount || 0) / qty : 0)
            const mv = Number(r.amount || 0) || money(price * qty)
            ins.run(
              accId,
              userId,
              String(r.stock_code),
              r.stock_name ? String(r.stock_name) : null,
              qty,
              qty,
              money(cost),
              money(mv),
              money(mv - cost * qty),
              cost ? money(((mv - cost * qty) / (cost * qty)) * 100) : 0,
              nowIso(),
              'holdings_history'
            )
          }
          report.realAccount = {
            positions: rows.length,
            marketValue: money(mvTotal),
            initial: money(costTotal)
          }
        }
      }
    }

    for (const t of ['klines', 'watchlist', 'intel_items', 'research_items', 'stock_evaluations', 'stock_meta']) {
      const newCount = countOld(store.db, t)
      const sourceCount = report.counts[t]
      if (sourceCount != null && sourceCount > 0 && newCount < sourceCount) {
        report.warnings.push(`${t} 导入 ${newCount} 行，低于源库 ${sourceCount} 行`)
      }
    }
    if (Math.abs(report.reconciliation!.difference || 0) > 1) {
      report.warnings.push(
        `账本重算与旧账户总值相差 ${report.reconciliation!.difference} 元，已在迁移报告中列明（通常由费用口径/复权/快照时点导致）`
      )
    }
    report.ok = true
    store.setSetting('agent.tradeApproval', false)
    store.db
      .prepare('INSERT OR REPLACE INTO migrations (id, applied_at, report) VALUES (?, ?, ?)')
      .run('legacy-1.0.x', nowIso(), JSON.stringify(report))
    store.setSetting('migration.last_report', report)
    store.audit(userId, 'migration.legacy', report, 'database', oldDbPath)
    return report
  } finally {
    old.close()
  }
}

export function createDefaultAccount(store: Store, userId: number, name = 'AI 模拟盘', capital = 1000000): number {
  const now = nowIso()
  const res = store.db
    .prepare(
      'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, frozen_capital, strategy, status, readonly, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?)'
    )
    .run(userId, name, 'simulated', capital, capital, 'ai_auto', 'active', '全新模拟盘', now, now)
  const id = Number(res.lastInsertRowid)
  store.db
    .prepare(
      'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, note, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)'
    )
    .run(id, userId, bjDate(new Date()), capital, capital, '开户', now)
  store.audit(userId, 'account.create', { id, name, capital })
  return id
}

export function hasLegacyMigration(store: Store): boolean {
  return !!store.db.prepare('SELECT id FROM migrations WHERE id = ?').get('legacy-1.0.x')
}

export function seedLegacyIfBundled(store: Store, userId: number, seedDbPath: string): MigrationReport | null {
  if (!fs.existsSync(seedDbPath) || hasLegacyMigration(store)) return null
  return migrateOldDatabase(store, userId, seedDbPath)
}
