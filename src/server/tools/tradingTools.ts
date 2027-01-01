import { normalizeCode } from '../market'
import { calculateTradeFees } from '../trading'
import { money, round } from '../util'
import { enforceSovereignGuard, evolutionOf, firstSimAccount, str, ToolContext, ToolDef } from './types'

function firstRealAccount(ctx: ToolContext): number {
  const row = ctx.store.db
    .prepare("SELECT id FROM accounts WHERE user_id = ? AND type = 'real_record' ORDER BY id LIMIT 1")
    .get(ctx.userId) as { id: number } | undefined
  if (!row) throw new Error('没有可用的真实记录账户')
  return row.id
}

function assertUserLedgerWritable(ctx: ToolContext): void {
  if (ctx.sessionMode === 'heartbeat') throw new Error('心跳运行期间禁止写入用户实盘台账')
}

function optionalNumber(v: unknown): number | undefined {
  if (v == null || v === '') return undefined
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`无效数字：${String(v)}`)
  return n
}

export const tradingTools: ToolDef[] = [
  {
    name: 'estimate_order',
    description: '测算一笔模拟交易的成本与组合变化：成交价（含滑点）、佣金/印花税/过户费、现金变化、成交后成本与仓位。下单前先测算。',
    parameters: {
      type: 'object',
      properties: {
        account_id: { type: 'number' },
        code: { type: 'string' },
        direction: { type: 'string', enum: ['buy', 'sell'] },
        quantity: { type: 'number' },
        order_type: { type: 'string', enum: ['market', 'limit'] },
        price: { type: 'number' }
      },
      required: ['code', 'direction', 'quantity']
    },
    handler: async (ctx, args) => {
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      if (!Number.isFinite(accountId) || accountId <= 0) throw new Error('账户 ID 无效')
      const quantity = Number(args.quantity)
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('数量必须是正数')
      const price = args.price != null ? optionalNumber(args.price) : undefined
      const r = await ctx.trading.previewOrder(ctx.userId, accountId, {
        code: String(args.code),
        direction: String(args.direction) as 'buy' | 'sell',
        quantity,
        orderType: String(args.order_type || 'market') as 'market' | 'limit',
        price,
        reason: 'estimate',
        falsification: 'estimate',
        positionPlan: 'estimate'
      })
      return { text: JSON.stringify(r, null, 2), data: r }
    }
  },
  {
    name: 'position_sizing',
    description: '按风险预算计算仓位：给定账户、止损价、单笔风险占净值比例，输出可买股数、金额、占组合比例与最大亏损。',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        account_id: { type: 'number' },
        risk_pct: { type: 'number', description: '单笔最大亏损占总资产百分比，如 1 表示 1%' },
        stop_loss: { type: 'number', description: '止损价' },
        max_position_pct: { type: 'number', description: '单票最大仓位百分比，默认 20' }
      },
      required: ['code', 'risk_pct', 'stop_loss']
    },
    handler: async (ctx, args) => {
      const code = normalizeCode(str(args.code, 'code'))
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      const acc = await ctx.trading.enrichPositions(ctx.userId, accountId)
      const quote = await ctx.market.getQuote(code, true)
      if (!quote || !quote.price) throw new Error('无法获取行情')
      const price = quote.price
      const stop = Number(args.stop_loss)
      if (!Number.isFinite(stop) || stop <= 0 || stop >= price) throw new Error('止损价必须低于现价')
      const riskPct = Math.max(0.05, Math.min(10, Number(args.risk_pct)))
      const maxPosPct = Math.max(1, Math.min(100, Number(args.max_position_pct || 20)))
      const riskBudget = acc.account.totalAssets * (riskPct / 100)
      const perShareRisk = price - stop
      const fees = ctx.trading.fees()
      const lot = fees.lotSize
      const byRisk = Math.floor(riskBudget / perShareRisk / lot) * lot
      const byCash = Math.floor(acc.account.cash / price / lot) * lot
      const byPosition = Math.floor((acc.account.totalAssets * (maxPosPct / 100)) / price / lot) * lot
      const qty = Math.max(0, Math.min(byRisk, byCash, byPosition))
      const estimatedAmount = money(qty * price)
      const estimatedFees = calculateTradeFees(code, 'buy', estimatedAmount, fees).totalFees
      const out = {
        code,
        name: quote.name,
        price,
        stopLoss: stop,
        riskPct,
        riskBudget: money(riskBudget),
        perShareRisk: money(perShareRisk),
        suggestedQuantity: qty,
        estimatedAmount,
        estimatedFees,
        maxLossAtStop: money(qty * perShareRisk),
        positionPct: acc.account.totalAssets ? round(((qty * price) / acc.account.totalAssets) * 100, 2) : 0,
        limits: { byRisk, byCash, byPosition },
        note: qty === 0 ? '按当前风险预算/资金/仓位上限，不足一手；不要强行下单。' : '仓位是上限，不是必须买满。'
      }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'get_portfolio_risk',
    description: '组合风险快照：行业集中度、单票集中度、当日盈亏、浮盈结构、现金比例与最大回撤。',
    parameters: { type: 'object', properties: { account_id: { type: 'number' } }, required: [] },
    handler: async (ctx, args) => {
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      const r = await ctx.trading.enrichPositions(ctx.userId, accountId)
      const perf = ctx.performance.summary(ctx.userId, accountId)
      const industries = new Map<string, number>()
      for (const p of r.account.positions) {
        const meta = ctx.store.db.prepare('SELECT industry FROM stock_meta WHERE code = ?').get(p.code) as
          | { industry?: string }
          | undefined
        const key = meta?.industry || '未分类'
        industries.set(key, (industries.get(key) || 0) + Number(p.market_value || 0))
      }
      const totalMv = r.account.marketValue || 0
      const denom = r.account.totalAssets > 0 ? r.account.totalAssets : totalMv
      const sector = [...industries.entries()]
        .map(([name, mv]) => ({ name, marketValue: money(mv), weight: denom > 0 ? round((mv / denom) * 100, 2) : 0 }))
        .sort((a, b) => b.weight - a.weight)
      const top = [...r.account.positions]
        .sort((a, b) => Number(b.market_value) - Number(a.market_value))
        .slice(0, 8)
        .map((p) => ({
          code: p.code,
          name: p.name,
          weight: denom > 0 ? round((Number(p.market_value || 0) / denom) * 100, 2) : 0,
          todayPnl: p.today_pnl,
          unrealizedPnl: p.unrealized_pnl
        }))
      const out = {
        account: r.account.name,
        totalAssets: r.account.totalAssets,
        cashPct: r.account.totalAssets ? round((r.account.cash / r.account.totalAssets) * 100, 2) : 0,
        todayPnl: r.account.todayPnl,
        todayPnlPct: r.account.todayPnlPct,
        totalPnlPct: r.account.totalPnlPct,
        maxDrawdown: perf.maxDrawdown,
        maxDrawdownEpisode: perf.maxDrawdownEpisode,
        topPositions: top,
        sectors: sector.slice(0, 10),
        concentration: {
          top1: top[0]?.weight ?? 0,
          top3: round(top.slice(0, 3).reduce((s, p) => s + Number(p.weight || 0), 0), 2),
          hhi: round(sector.reduce((s, x) => s + (x.weight / 100) ** 2, 0), 4)
        }
      }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'place_order',
    description:
      '模拟盘下单（真实账户永远拒绝；协查模式下禁止调用）。买入/卖出必须提供交易逻辑、证伪条件、仓位计划。成交后系统自动写入实盘病例（case_memories）。',
    parameters: {
      type: 'object',
      properties: {
        account_id: { type: 'number' },
        code: { type: 'string' },
        direction: { type: 'string', enum: ['buy', 'sell'] },
        order_type: { type: 'string', enum: ['market', 'limit'] },
        quantity: { type: 'number' },
        price: { type: 'number', description: '限价单必填' },
        reason: { type: 'string' },
        falsification: { type: 'string' },
        position_plan: { type: 'string' },
        strategy: { type: 'string' }
      },
      required: ['code', 'direction', 'quantity', 'reason', 'falsification', 'position_plan']
    },
    write: true,
    handler: async (ctx, args) => {
      enforceSovereignGuard(ctx, '模拟盘下单')
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      const result = await ctx.trading.placeOrder(ctx.userId, accountId, {
        code: String(args.code),
        direction: String(args.direction) as 'buy' | 'sell',
        orderType: String(args.order_type || 'market') as 'market' | 'limit',
        quantity: Number(args.quantity),
        price: args.price != null ? Number(args.price) : undefined,
        reason: String(args.reason),
        falsification: String(args.falsification),
        positionPlan: String(args.position_plan),
        strategy: args.strategy ? String(args.strategy) : 'agent'
      })
      try {
        const orderId = Number((result as { orderId?: number }).orderId || 0)
        const tr = orderId
          ? (ctx.store.db
              .prepare('SELECT id, code, name, direction, quantity, price, pnl, pnl_pct FROM trades WHERE order_id = ? LIMIT 1')
              .get(orderId) as
              | {
                  id: number
                  code: string
                  name: string | null
                  direction: 'buy' | 'sell'
                  quantity: number
                  price: number
                  pnl: number | null
                  pnl_pct: number | null
                }
              | undefined)
          : undefined
        if (tr) {
          evolutionOf(ctx).captureTradeCase(accountId, {
            id: tr.id,
            code: tr.code,
            name: tr.name || undefined,
            direction: tr.direction,
            quantity: tr.quantity,
            price: tr.price,
            pnl: tr.pnl ?? 0,
            pnlPct: tr.pnl_pct ?? 0,
            reason: String(args.reason),
            falsification: String(args.falsification),
            positionPlan: String(args.position_plan)
          })
        }
      } catch {
        /* never fail an executed trade on case capture */
      }
      return { text: JSON.stringify(result, null, 2), data: result }
    }
  },
  {
    name: 'list_orders',
    description: '查看委托记录。',
    parameters: {
      type: 'object',
      properties: {
        account_id: { type: 'number' },
        status: { type: 'string', description: 'pending/filled/cancelled，省略为全部' },
        limit: { type: 'number' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      if (!Number.isFinite(accountId) || accountId <= 0) throw new Error('账户 ID 无效')
      const rawLimit = Number(args.limit || 30)
      const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 30))
      const rows = ctx.store.db
        .prepare(
          'SELECT id, code, name, direction, order_type, quantity, price, filled_qty, filled_price, status, reason, commission, stamp_tax, transfer_fee, created_at FROM orders WHERE account_id = ? AND user_id = ? AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT ?'
        )
        .all(accountId, ctx.userId, args.status || null, args.status || null, limit)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'list_trades',
    description: '查看成交流水（唯一事实源）。',
    parameters: {
      type: 'object',
      properties: { account_id: { type: 'number' }, code: { type: 'string' }, limit: { type: 'number' } },
      required: []
    },
    handler: (ctx, args) => {
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      if (!Number.isFinite(accountId) || accountId <= 0) throw new Error('账户 ID 无效')
      const rawLimit = Number(args.limit || 30)
      const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 30))
      const code = args.code ? normalizeCode(String(args.code)) : null
      const rows = ctx.store.db
        .prepare(
          'SELECT id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, pnl, pnl_pct, reason, falsification, position_plan, traded_at FROM trades WHERE account_id = ? AND user_id = ? AND (? IS NULL OR code = ?) ORDER BY id DESC LIMIT ?'
        )
        .all(accountId, ctx.userId, code, code, limit)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'record_user_positions',
    description:
      '记录用户真实持仓快照（仅写入「我的实盘」real_record 账户，绝不触碰 AI 模拟盘；心跳运行中禁止调用）。可同时更新现金余额与初始资金。',
    parameters: {
      type: 'object',
      properties: {
        account_id: { type: 'number', description: '真实记录账户 id，省略则使用第一个实盘账户' },
        holdings: {
          type: 'array',
          description: '持仓数组；也接受 positions 别名',
          items: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              name: { type: 'string' },
              quantity: { type: 'number' },
              avgCost: { type: 'number' },
              price: { type: 'number' }
            },
            required: ['code', 'quantity', 'avgCost']
          }
        },
        positions: { type: 'array', description: 'holdings 的别名' },
        cash: { type: 'number', description: '当前可用现金，传 null 可清除手工现金' },
        initialCapital: { type: 'number', description: '初始/投入本金' }
      },
      required: []
    },
    write: true,
    handler: async (ctx, args) => {
      assertUserLedgerWritable(ctx)
      const accountId = args.account_id ? Number(args.account_id) : firstRealAccount(ctx)
      const raw = Array.isArray(args.holdings) ? args.holdings : Array.isArray(args.positions) ? args.positions : []
      const holdings = raw.map((h) => {
        const r = h as Record<string, unknown>
        return {
          code: String(r.code || ''),
          name: r.name != null ? String(r.name) : undefined,
          quantity: Number(r.quantity),
          avgCost: Number(r.avgCost ?? r.avg_cost),
          price: r.price != null ? Number(r.price) : undefined
        }
      })
      const cash = args.cash === undefined ? undefined : args.cash === null || args.cash === '' ? null : optionalNumber(args.cash)
      const initialCapital = optionalNumber(args.initialCapital)
      const account = ctx.trading.setRealPositions(ctx.userId, accountId, holdings, { cash, initialCapital })
      return { text: JSON.stringify(account, null, 2), data: account }
    }
  },
  {
    name: 'record_user_trades',
    description:
      '把用户在对话中粘贴/上传的真实成交流水录入「我的实盘」账户（仅 real_record，绝不触碰 AI 模拟盘；心跳运行中禁止调用）。支持结构化 trades 数组或 CSV/TSV/JSON 文本块。',
    parameters: {
      type: 'object',
      properties: {
        account_id: { type: 'number', description: '真实记录账户 id，省略则使用第一个实盘账户' },
        trades: {
          type: 'array',
          description: '结构化成交记录',
          items: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              name: { type: 'string' },
              direction: { type: 'string', enum: ['buy', 'sell'] },
              quantity: { type: 'number' },
              price: { type: 'number' },
              tradedAt: { type: 'string' },
              commission: { type: 'number' },
              stampTax: { type: 'number' },
              transferFee: { type: 'number' },
              reason: { type: 'string' },
              strategy: { type: 'string' }
            },
            required: ['code', 'direction', 'quantity', 'price']
          }
        },
        text: { type: 'string', description: 'CSV/TSV/JSON 文本块，与 trades 二选一' },
        mode: { type: 'string', enum: ['append', 'replace'], description: '默认追加' },
        initialCapital: { type: 'number' },
        cash: { type: 'number' },
        backfillSnapshots: { type: 'boolean', description: '默认 true，回填历史净值曲线' },
        rebuildPositions: { type: 'boolean', description: '默认 true，按成交流水重建持仓' }
      },
      required: []
    },
    write: true,
    handler: async (ctx, args) => {
      assertUserLedgerWritable(ctx)
      const accountId = args.account_id ? Number(args.account_id) : firstRealAccount(ctx)
      const rawText = args.text != null ? String(args.text) : args.rawText != null ? String(args.rawText) : ''
      let trades: Parameters<typeof ctx.trading.recordRealTrades>[2]['trades']
      let skipped: unknown[] = []
      if (Array.isArray(args.trades) && args.trades.length) {
        trades = args.trades.map((t) => {
          const r = t as Record<string, unknown>
          return {
            code: String(r.code || ''),
            name: r.name != null ? String(r.name) : undefined,
            direction: String(r.direction || '').toLowerCase() as 'buy' | 'sell',
            quantity: Number(r.quantity),
            price: Number(r.price),
            tradedAt: r.tradedAt != null ? String(r.tradedAt) : undefined,
            commission: r.commission != null ? Number(r.commission) : undefined,
            stampTax: r.stampTax != null ? Number(r.stampTax) : undefined,
            transferFee: r.transferFee != null ? Number(r.transferFee) : undefined,
            reason: r.reason != null ? String(r.reason) : undefined,
            strategy: r.strategy != null ? String(r.strategy) : undefined
          }
        })
      } else if (rawText.trim()) {
        const parsed = ctx.trading.parseRealTradesText(rawText)
        trades = parsed.trades
        skipped = parsed.skipped
      } else {
        throw new Error('请提供 trades 数组或 text 文本块')
      }
      const result = ctx.trading.recordRealTrades(ctx.userId, accountId, {
        trades,
        mode: args.mode === 'replace' ? 'replace' : 'append',
        initialCapital: optionalNumber(args.initialCapital),
        cash: args.cash === undefined ? undefined : args.cash === null ? null : optionalNumber(args.cash),
        rebuildPositions: args.rebuildPositions !== false,
        backfillSnapshots: args.backfillSnapshots !== false
      })
      return { text: JSON.stringify({ ...result, skipped }, null, 2), data: { ...result, skipped } }
    }
  },
  {
    name: 'compare_with_user_portfolio',
    description:
      '只读对比：把 AI 模拟盘与用户真实实盘放在一起，比较收益率、超额、回撤、夏普、胜率、盈亏比、交易次数以及双方持仓重叠/独有标的，便于在对话中直接复盘。',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: (ctx) => {
      const result = ctx.performance.duelOverview(ctx.userId)
      return { text: JSON.stringify(result, null, 2), data: result }
    }
  },
  {
    name: 'get_performance',
    description: '查看账户 TWR 收益、基准、最大回撤、月度收益、胜率与持仓集中度。',
    parameters: { type: 'object', properties: { account_id: { type: 'number' } }, required: [] },
    handler: (ctx, args) => {
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      const s = ctx.performance.summary(ctx.userId, accountId)
      return { text: JSON.stringify({ ...s, series: s.series.slice(-30) }, null, 2), data: s }
    }
  }
]
