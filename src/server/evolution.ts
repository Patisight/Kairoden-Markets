import { CognitiveRepository } from './cognitiveRepo'
import { Store } from './db'
import { PerformanceService, drawdownEpisodes } from './performance'
import { TradingService } from './trading'
import { round, today } from './util'

export interface MonthlyScorecard {
  month: string
  periodReturnPct: number | null
  benchmarkReturnPct: number | null
  excessReturnPct: number | null
  cumulativeTwrPct: number
  maxDrawdownPct: number
  tradeCount: number
  sellCount: number
  winRatePct: number | null
  profitLossRatio: number | null
  maxConcentrationPct: number | null
  styleWarning: string | null
  predictionStats: ReturnType<CognitiveRepository['predictionStats']>
  driftAudit: ReturnType<CognitiveRepository['driftAudit']>
}

export class EvolutionService {
  store: Store
  performance: PerformanceService
  trading: TradingService
  cog: CognitiveRepository

  constructor(opts: { store: Store; performance: PerformanceService; trading: TradingService }) {
    this.store = opts.store
    this.performance = opts.performance
    this.trading = opts.trading
    this.cog = new CognitiveRepository(opts.store)
  }

  /**
   * Automatically capture a real-combat case memory whenever a simulated trade
   * executes, so future decisions retrieve empirical experience before theory.
   */
  captureTradeCase(
    accountId: number,
    trade: {
      id?: number
      code: string
      name?: string
      direction: 'buy' | 'sell'
      quantity: number
      price: number
      pnl?: number
      pnlPct?: number
      reason: string
      falsification: string
      positionPlan: string
    }
  ): void {
    const thesis = this.cog.getThesis(trade.code)
    const isSell = trade.direction === 'sell'
    const pnl = Number(trade.pnl || 0)
    const pnlPct = Number(trade.pnlPct || 0)
    let attribution = 'entry_execution'
    if (isSell) {
      if (pnl >= 0) attribution = 'thesis_realized_or_trim'
      else if (/证伪|恶化|破坏/.test(trade.reason)) attribution = 'thesis_falsified'
      else attribution = 'timing_or_discipline_exit'
    }
    this.cog.addCaseMemory({
      tradeId: trade.id ?? null,
      code: trade.code,
      name: trade.name || thesis?.name || trade.code,
      direction: trade.direction,
      contextSummary: `${today()} ${isSell ? '卖出' : '买入'} ${trade.quantity}股 @ ${trade.price}｜当时评级:${thesis?.rating || '未入库'}｜仓位计划:${trade.positionPlan}`,
      thesisAtEntry: trade.reason,
      outcomeSummary: isSell ? `实现盈亏 ${round(pnl, 2)} 元 (${round(pnlPct, 2)}%)` : '等待市场验证',
      pnlPct: isSell ? round(pnlPct, 2) : null,
      attributionType: attribution,
      lesson: isSell
        ? `卖出归因[${attribution}]：${trade.reason.slice(0, 120)}｜原证伪线：${trade.falsification.slice(0, 100)}`
        : `建仓/加仓逻辑：${trade.reason.slice(0, 120)}｜预设证伪线：${trade.falsification.slice(0, 100)}`,
      tags: [trade.name || trade.code, trade.direction, attribution]
    })
  }

  computeMonthlyScorecard(userId: number, month = today().slice(0, 7)): MonthlyScorecard {
    const accounts = this.trading.accounts(userId)
    const sim = accounts.find((a) => a.type === 'simulated')
    if (!sim) throw new Error('没有可用的模拟账户')
    const perf = this.performance.summary(userId, sim.id)
    const monthEntry = perf.monthly.find((m) => m.month === month) || null
    const monthSeries = perf.series.filter((p) => p.date.startsWith(month))
    const monthDrawdown = drawdownEpisodes(monthSeries)[0]?.depth ?? 0
    const monthTrades = this.store.db
      .prepare("SELECT direction, pnl FROM trades WHERE account_id = ? AND substr(trade_date, 1, 7) = ?")
      .all(sim.id, month) as { direction: string; pnl: number }[]
    const tradeCount = monthTrades.length
    const monthSells = monthTrades.filter((t) => t.direction === 'sell')
    const sellCount = monthSells.length
    const monthWins = monthSells.filter((t) => Number(t.pnl) > 0)
    const monthLosses = monthSells.filter((t) => Number(t.pnl) < 0)
    const avgWin = monthWins.length ? monthWins.reduce((s, t) => s + Number(t.pnl), 0) / monthWins.length : 0
    const avgLoss = monthLosses.length
      ? Math.abs(monthLosses.reduce((s, t) => s + Number(t.pnl), 0) / monthLosses.length)
      : 0
    const styleWarning =
      tradeCount > 10
        ? `本月交易 ${tradeCount} 笔，显著高于中长线低频节奏（建议 ≤6 笔），存在短线化风格漂移风险`
        : null
    return {
      month,
      periodReturnPct: monthEntry ? monthEntry.ret : null,
      benchmarkReturnPct: monthEntry ? monthEntry.benchmark : null,
      excessReturnPct:
        monthEntry && monthEntry.benchmark != null ? round(monthEntry.ret - monthEntry.benchmark, 2) : null,
      cumulativeTwrPct: perf.twr,
      maxDrawdownPct: monthSeries.length >= 2 ? monthDrawdown : 0,
      tradeCount,
      sellCount,
      winRatePct: sellCount ? round((monthWins.length / sellCount) * 100, 1) : null,
      profitLossRatio: avgLoss > 0 ? round(avgWin / avgLoss, 2) : null,
      maxConcentrationPct: perf.maxConcentration,
      styleWarning,
      predictionStats: this.cog.predictionStats(),
      driftAudit: this.cog.driftAudit(30)
    }
  }
}
