import type { Store } from './db'
import type { MarketService } from './market'
import { normalizeCode } from './market'
import { fetchMacroWires, listAnnouncements, multiSearchWeb, type MacroWireItem } from './researchData'
import { nowIso, parseTags, sha256 } from './util'

export type IntelSignalGrade = 'A' | 'B' | 'C'

export interface IntelClassification {
  grade: IntelSignalGrade
  reason: string
}

export interface IntelIngestItem {
  title: string
  summary?: string
  content?: string
  stockCode?: string
  stockName?: string
  category?: string
  sourceName?: string
  sourceUrl?: string
  publishedAt?: string
  date?: string
  tags?: string[] | string
  importance?: number
  signalGrade?: IntelSignalGrade
}

export interface IntelIngestResult {
  received: number
  ingested: number
  ingestedA: number
  filteredNoise: number
  duplicates: number
  skipped: number
  grades: Record<IntelSignalGrade, number>
  items: { title: string; grade: IntelSignalGrade; reason: string; status: 'ingested' | 'archived' | 'skipped' | 'duplicate' }[]
}

export interface IntelRadarOptions {
  store: Store
  market?: MarketService
  storeNoise?: boolean
  config?: { storeNoise?: boolean }
}

const A_TERMS = [
  '公告',
  '披露',
  '年报',
  '季报',
  '中报',
  '业绩',
  '营收',
  '营业收入',
  '净利',
  '净利润',
  '扣非',
  '毛利',
  '毛利率',
  '现金流',
  'EPS',
  'OCF',
  '订单',
  '中标',
  '签约',
  '合同',
  '产能',
  '扩产',
  '投产',
  '量产',
  '流片',
  '涨价',
  '提价',
  '降价',
  '缺货',
  '库存',
  '政策',
  '新政',
  '规划',
  '意见',
  '部委',
  '部门',
  '国务院',
  '发改委',
  '工信部',
  '财政部',
  '商务部',
  '央行',
  '证监会',
  '交易所',
  '监管',
  '关税',
  '出口管制',
  '补贴',
  '试点',
  '标准',
  '并购',
  '收购',
  '重组',
  '增持',
  '减持',
  '回购',
  '分红',
  '定增',
  '配股',
  '股权激励',
  '解禁',
  '股权转让',
  '诉讼',
  '仲裁',
  '处罚',
  '立案',
  '问询',
  '冻结',
  '质押',
  '风险提示',
  '退市',
  'ST',
  '战略合作',
  '合作',
  '获批',
  '注册',
  '上市',
  '招股',
  '调研',
  '投资者关系',
  '新品',
  '发布',
  '技术突破',
  '专利',
  'CPI',
  'PPI',
  'GDP',
  'PMI',
  '社融',
  '信贷',
  '降准',
  '降息',
  'LPR',
  '出口',
  '进口',
  '美联储',
  '财报',
  '预告',
  '快报'
]

const B_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /(?<![营吸回])收\s*(?:于)?\s*[+-]?\d+(?:\.\d+)?/, label: '收盘价播报' },
  { re: /(?:跌破|突破|站上|失守|逼近|超线|上线|触及)\s*[+-]?\d+(?:\.\d+)?/, label: '价格阈值触发' },
  { re: /今日涨停|今日跌停|涨停|跌停|封板|炸板|连板/, label: '涨跌停状态' },
  { re: /主力资金|资金净流入|资金净流出|主力净流入|主力净流出|北向资金|融资余额|融资净买入/, label: '资金流向' },
  { re: /换手率|量比|成交额|成交量|放量|缩量/, label: '交易指标' },
  { re: /龙虎榜|大宗交易|竞价|盘口/, label: '交易异动' },
  { re: /(?:涨幅|跌幅|涨跌幅|收涨|收跌)\s*[+-]?\d+(?:\.\d+)?%?/, label: '涨跌幅播报' },
  { re: /指数.*点|沪指|深成指|创业板指|科创50/, label: '指数点位' },
  { re: /超线\s*\d+\s*\/\s*\d+/, label: '价格模型触发' }
]

const GENERIC_WRAP =
  /收评|午评|早评|早报|午报|盘前|盘后|复盘|市场综述|行情回顾|今日A股|两市|三大指数|沪指|深成指|创业板指|科创50|隔夜外盘|财经早报|财经晚报|每日复盘|资金流向榜|资金净流入榜|行业资金流|龙虎榜播报|板块异动拉升|板块异动|涨停板复盘|中证快报|投资资讯|每周研选|每周精选/
const CLICKBAIT =
  /震惊|重磅|突发|速看|速递|炸裂|沸腾|疯狂|暴涨|暴增|翻倍|牛股|妖股|涨停潮|抄底|上车|必看|点击|揭秘|内幕|独家|疯了|火了|刷屏|刷爆|利好来了|重大利好|大消息|午后突然|尾盘异动/

const OFFICIAL_SOURCE =
  /交易所|证监会|巨潮|公司公告|上交所|深交所|北交所|国务院|发改委|工信部|财政部|统计局|人民银行|央行|商务部|药监局|能源局/
const AUTHORITY_SOURCE = /财联社|证券时报|上证报|上海证券报|中证报|中国证券报|新华/
const ADMIN_BOILERPLATE =
  /关于召开.*股东大会.*通知|独立董事.*候选人|独立董事.*述职|独立董事.*声明|变更签字注册会计师|监事会决议|职工代表监事|证券事务代表.*辞职|修改公司章程/
const CONTROL_ANOMALY =
  /业绩|营收|营业收入|净利|净利润|扣非|订单|中标|合同|回购|增持|减持|并购|收购|重组|立案|处罚|问询|冻结|质押|退市|风险提示|控制权|实控人|权益变动|重大资产|诉讼|仲裁|分红|定增|股权激励|资金占用|违规|担保|破产|重整|业绩预告|业绩快报|产能|扩产/
const CONCRETE_FACT =
  /业绩|营收|营业收入|净利|净利润|扣非|订单|中标|合同|产能|扩产|投产|量产|涨价|提价|回购|增持|减持|并购|收购|重组|获批|临床|流片|立案|处罚|问询|降准|降息|财政|关税|出口管制|指引|预告|快报/
const KEY_POLICY =
  /降准|降息|LPR|财政|货币|关税|出口管制|补贴|试点|规划|政策|新政|意见|发改委|国务院|工信部|财政部|央行|证监会|交易所/

export interface IntelMateriality {
  importance: number
  tier: 'S' | 'A' | 'B' | 'C'
  reason: string
}

function matchesATerm(hay: string, term: string): boolean {
  if (term === 'ST') return /(?:^|[^A-Za-z])\*?ST(?:[^A-Za-z]|$)/.test(hay)
  if (/^[A-Z]+$/.test(term)) return new RegExp(`(?:^|[^A-Za-z])${term}(?:[^A-Za-z]|$)`, 'i').test(hay)
  return hay.includes(term)
}

export function classifyIntelSignal(title: string, summary = '', sourceName = ''): IntelClassification {
  const headline = String(title || '').replace(/\s+/g, ' ').trim()
  const hay = `${headline} ${String(summary || '').replace(/\s+/g, ' ').trim()}`.trim()
  if (!hay) return { grade: 'C', reason: '空标题与摘要，属于无效信号' }

  const hasFundamental = A_TERMS.some((term) => matchesATerm(hay, term))
  const official = OFFICIAL_SOURCE.test(sourceName)
  const announcementLike = /公告|披露|年报|季报|中报|招股|上市公告书|权益变动|股东大会|董事会决议/.test(headline)
  const controlAnomaly = CONTROL_ANOMALY.test(hay)

  if (ADMIN_BOILERPLATE.test(headline) && !controlAnomaly) {
    return { grade: 'C', reason: '例行程序性公告/治理事务，缺少业绩、控制权或监管异常，降级为 C 级' }
  }
  if (CLICKBAIT.test(headline) && !official && !announcementLike) {
    return { grade: 'C', reason: '标题含情绪化营销或点击诱饵词汇，降级为 C 级' }
  }
  if (GENERIC_WRAP.test(headline) && !official && !announcementLike) {
    return { grade: 'C', reason: '泛市场资讯汇编/快报类内容，降级为 C 级' }
  }
  if (official && announcementLike) {
    return { grade: 'A', reason: '来自交易所/官方公告源的法定披露信息' }
  }
  if (announcementLike && hasFundamental) {
    return { grade: 'A', reason: '公告/定期报告类法定披露，含可操作事实' }
  }
  if (hasFundamental) {
    return { grade: 'A', reason: '包含业绩、订单、产能、政策或公司行动等可操作事实' }
  }
  const priceChatter = B_PATTERNS.find((p) => p.re.test(hay))
  if (priceChatter) {
    return { grade: 'B', reason: `属于${priceChatter.label}类价格/资金状态播报，缺少基本面或产业催化` }
  }
  return { grade: 'C', reason: '未识别到可操作事实或明确催化，降低优先级' }
}

/** Authority-weighted 1–5 materiality score used for ranking and storage. */
export function scoreIntelMateriality(
  title: string,
  summary = '',
  sourceName = '',
  grade?: IntelSignalGrade
): number {
  return scoreIntelMaterialityDetail(title, summary, sourceName, grade).importance
}

export function scoreIntelMaterialityDetail(
  title: string,
  summary = '',
  sourceName = '',
  grade?: IntelSignalGrade
): IntelMateriality {
  const hay = `${String(title || '')} ${String(summary || '')}`
  const resolved = grade || classifyIntelSignal(title, summary, sourceName).grade
  if (resolved === 'C') {
    return { importance: 1, tier: 'C', reason: '噪声、营销或程序性内容，不具材料性' }
  }
  if (resolved === 'B') {
    return { importance: 2, tier: 'B', reason: '价格/资金状态播报，材料性有限' }
  }
  const official = OFFICIAL_SOURCE.test(sourceName)
  const authority = AUTHORITY_SOURCE.test(sourceName)
  const concrete = CONCRETE_FACT.test(hay)
  const policy = KEY_POLICY.test(hay)
  if (official) {
    const tier = /证监会|交易所|巨潮|公司公告|国务院|发改委|工信部|财政部|央行|人民银行|统计局/.test(sourceName)
      ? 'S'
      : 'A'
    const importance = tier === 'S' && (concrete || policy) ? 5 : 4
    return { importance, tier, reason: `权威官方来源（${sourceName || '官方公告'}）且含可操作事实` }
  }
  if (authority && (concrete || policy)) {
    return { importance: 4, tier: 'A', reason: '高信号财经媒体，含具体政策/业绩/订单事实' }
  }
  return { importance: 3, tier: 'A', reason: '含可操作事实，但来源权威性或具体程度一般' }
}

function similarityTokens(input: string): string[] {
  const text = String(input || '')
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
  const tokens = new Set<string>()
  const cjkRuns = text.match(/[\u3400-\u9fff]+/g) || []
  for (const run of cjkRuns) {
    if (run.length === 1) tokens.add(run)
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2))
  }
  const latin = text.match(/[a-z0-9]+/g) || []
  for (const word of latin) {
    tokens.add(word)
    if (word.length > 2) {
      for (let i = 0; i < word.length - 1; i += 1) tokens.add(word.slice(i, i + 2))
    }
  }
  return [...tokens]
}

/** Bigram Jaccard similarity for near-duplicate syndication detection. */
export function titleSimilarity(a: string, b: string): number {
  const ta = similarityTokens(a)
  const tb = similarityTokens(b)
  if (!ta.length || !tb.length) return 0
  const setB = new Set(tb)
  let intersection = 0
  for (const token of ta) if (setB.has(token)) intersection += 1
  const union = ta.length + tb.length - intersection
  return union > 0 ? intersection / union : 0
}

export class IntelRadarService {
  private readonly store: Store
  readonly market?: MarketService
  private readonly storeNoise: boolean
  private timer: ReturnType<typeof setInterval> | null = null
  private scanning = false

  constructor(options: IntelRadarOptions) {
    this.store = options.store
    this.market = options.market
    this.storeNoise = options.config?.storeNoise ?? options.storeNoise ?? false
  }

  private exists(contentHash: string): boolean {
    const row = this.store.db.prepare('SELECT id FROM intel_items WHERE content_hash = ?').get(contentHash)
    return !!row
  }

  ingestItems(items: IntelIngestItem[]): IntelIngestResult {
    const result: IntelIngestResult = {
      received: Array.isArray(items) ? items.length : 0,
      ingested: 0,
      ingestedA: 0,
      filteredNoise: 0,
      duplicates: 0,
      skipped: 0,
      grades: { A: 0, B: 0, C: 0 },
      items: []
    }
    if (!Array.isArray(items) || !items.length) return result
    const insert = this.store.db.prepare(
      `INSERT OR IGNORE INTO intel_items
        (category, stock_code, stock_name, sector, title, summary, content, extended, source_url, source_name,
         importance, tags, content_hash, published_at, created_at, news_type, content_type, signal_grade,
         deleted_at, deleted_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )

    const parseTs = (value: string): number => {
      const ts = Date.parse(String(value || '').replace(' ', 'T'))
      return Number.isFinite(ts) ? ts : Date.now()
    }
    const activeTitles: { code: string; title: string; ts: number }[] = []
    try {
      const recent = this.store.db
        .prepare(
          `SELECT stock_code, title, published_at, created_at FROM intel_items
           WHERE COALESCE(deleted_at, '') = '' ORDER BY id DESC LIMIT 500`
        )
        .all() as { stock_code: string | null; title: string; published_at: string | null; created_at: string | null }[]
      const nowMs = Date.now()
      const finiteTs = (value: unknown): number => {
        const ts = Date.parse(String(value || '').replace(' ', 'T'))
        return Number.isFinite(ts) ? ts : 0
      }
      for (const row of recent) {
        const ts = Math.max(finiteTs(row.published_at), finiteTs(row.created_at))
        if (!ts || nowMs - ts > 72 * 3600_000) continue
        activeTitles.push({ code: row.stock_code || '', title: row.title, ts })
      }
    } catch {
      /* recent-title scan is best-effort; exact hash still applies */
    }

    for (const item of items) {
      const title = String(item.title || '').trim()
      if (!title) {
        result.skipped += 1
        continue
      }
      const stockCode = item.stockCode ? normalizeCode(String(item.stockCode)) : ''
      const publishedDate = String(item.publishedAt || item.date || nowIso()).trim()
      const label: IntelClassification = item.signalGrade
        ? { grade: item.signalGrade, reason: '使用调用方指定的信号等级' }
        : classifyIntelSignal(title, item.summary || '', item.sourceName || '')
      const grade = label.grade
      const reason = label.reason
      result.grades[grade] += 1
      if (grade !== 'A' && !this.storeNoise) {
        result.filteredNoise += 1
        result.items.push({ title, grade, reason, status: 'skipped' })
        continue
      }
      const contentHash = sha256(title + stockCode + publishedDate)
      if (this.exists(contentHash)) {
        result.duplicates += 1
        result.items.push({ title, grade, reason, status: 'duplicate' })
        continue
      }

      const publishedTs = parseTs(publishedDate)
      const threshold = stockCode ? 0.5 : 0.6
      const nearDuplicate = activeTitles.some((entry) => {
        if (titleSimilarity(title, entry.title) < threshold) return false
        if (stockCode) return entry.code === stockCode
        if (entry.code) return false
        return Math.abs(publishedTs - entry.ts) <= 48 * 3600_000
      })
      if (nearDuplicate) {
        result.duplicates += 1
        result.items.push({ title, grade, reason, status: 'duplicate' })
        continue
      }

      const active = grade === 'A'
      const tags = Array.isArray(item.tags) ? JSON.stringify(item.tags) : item.tags ? JSON.stringify(parseTags(item.tags)) : null
      const materialityScore = scoreIntelMateriality(title, item.summary || '', item.sourceName || '', grade)
      const info = insert.run(
        item.category || 'radar',
        stockCode || null,
        item.stockName || null,
        null,
        title,
        item.summary || null,
        item.content || null,
        null,
        item.sourceUrl || null,
        item.sourceName || null,
        item.importance ?? materialityScore,
        tags,
        contentHash,
        publishedDate,
        nowIso(),
        'radar',
        grade === 'A' ? 'fact' : 'noise',
        grade,
        active ? null : nowIso(),
        active ? null : 'radar:noise-filtered'
      )
      if (active) {
        result.ingested += 1
        result.ingestedA += 1
        result.items.push({ title, grade, reason, status: 'ingested' })
        if (info.changes) activeTitles.push({ code: stockCode, title, ts: publishedTs })
      } else {
        result.filteredNoise += 1
        result.items.push({ title, grade, reason, status: info.changes ? 'archived' : 'duplicate' })
      }
    }
    return result
  }

  async scanTarget(
    codeInput: string,
    name?: string,
    opts?: { signal?: AbortSignal }
  ): Promise<{
    code: string
    name: string
    announcements: number
    news: number
    ingestedA: number
    filteredNoise: number
    duplicates: number
    errors: string[]
  }> {
    const code = normalizeCode(codeInput)
    if (!code) throw new Error('股票代码无效')
    const stockName = String(name || '').trim()
    const feed: IntelIngestItem[] = []
    const errors: string[] = []
    let announcementCount = 0
    let newsCount = 0

    try {
      const announcements = await listAnnouncements(code, { limit: 8, signal: opts?.signal })
      announcementCount = announcements.length
      for (const ann of announcements) {
        feed.push({
          title: ann.title,
          summary: ann.column,
          stockCode: code,
          stockName,
          category: 'announcement',
          sourceName: '公司公告',
          sourceUrl: ann.detailApiUrl,
          publishedAt: ann.date
        })
      }
    } catch (err) {
      errors.push(`公告: ${err instanceof Error ? err.message : String(err)}`)
    }

    try {
      const news = await multiSearchWeb(stockName || code, {
        engine: 'eastmoney',
        limit: 8,
        signal: opts?.signal
      })
      newsCount = news.length
      for (const item of news) {
        feed.push({
          title: item.title,
          summary: item.snippet,
          stockCode: code,
          stockName,
          category: 'news',
          sourceName: item.source,
          sourceUrl: item.url,
          publishedAt: item.date || nowIso()
        })
      }
    } catch (err) {
      errors.push(`新闻: ${err instanceof Error ? err.message : String(err)}`)
    }

    const ingested = this.ingestItems(feed)
    return {
      code,
      name: stockName,
      announcements: announcementCount,
      news: newsCount,
      ingestedA: ingested.ingestedA,
      filteredNoise: ingested.filteredNoise,
      duplicates: ingested.duplicates,
      errors
    }
  }

  async scanUniverse(
    userId: number,
    opts: { signal?: AbortSignal; totalTimeoutMs?: number; concurrency?: number } = {}
  ): Promise<{
    scannedCodes: string[]
    macroWires: MacroWireItem[]
    ingestedA: number
    filteredNoise: number
    duplicates: number
    errors: { code: string; error: string }[]
  }> {
    const startedAt = Date.now()
    const totalTimeoutMs = Math.max(1000, Math.floor(Number(opts.totalTimeoutMs ?? 90_000)) || 90_000)
    const concurrency = Math.max(1, Math.floor(Number(opts.concurrency ?? 4)) || 4)
    const ctrl = new AbortController()
    let timedOut = false
    const onParentAbort = (): void => {
      if (!ctrl.signal.aborted) ctrl.abort(new Error('已停止'))
    }
    if (opts.signal?.aborted) onParentAbort()
    else opts.signal?.addEventListener('abort', onParentAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      if (!ctrl.signal.aborted) ctrl.abort(new Error('情报雷达扫描超时'))
    }, totalTimeoutMs)
    timer.unref?.()

    const names = new Map<string, string>()
    const codes = new Set<string>()
    let scannedCodes: string[] = []
    const errors: { code: string; error: string }[] = []
    let macroWires: MacroWireItem[] = []
    let ingestedA = 0
    let filteredNoise = 0
    let duplicates = 0

    try {
      const add = (raw: unknown, name: unknown): void => {
        const code = normalizeCode(String(raw || ''))
        if (!code) return
        codes.add(code)
        const label = String(name || '').trim()
        if (label && !names.has(code)) names.set(code, label)
      }

      const positions = this.store.db
        .prepare('SELECT code, name FROM positions WHERE user_id = ? AND quantity > 0 GROUP BY code')
        .all(userId) as { code: string; name: string | null }[]
      for (const row of positions) add(row.code, row.name)

      const theses = this.store.db
        .prepare("SELECT code, name FROM theses_meta WHERE COALESCE(status, 'active') != 'archived'")
        .all() as { code: string; name: string | null }[]
      for (const row of theses) add(row.code, row.name)

      const watchlist = this.store.db
        .prepare(
          `SELECT w.code AS code, MAX(s.name) AS name FROM watchlist w
           LEFT JOIN stock_meta s ON s.code = w.code
           WHERE w.user_id = ? GROUP BY w.code`
        )
        .all(userId) as { code: string; name: string | null }[]
      for (const row of watchlist) add(row.code, row.name)

      scannedCodes = [...codes].slice(0, 30)

      if (!ctrl.signal.aborted) {
        try {
          macroWires = await fetchMacroWires(25, ctrl.signal)
        } catch (err) {
          errors.push({ code: 'macro', error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (macroWires.length) {
        const macroFeed: IntelIngestItem[] = macroWires.map((wire) => ({
          title: wire.title,
          summary: wire.summary || wire.content,
          content: wire.content,
          category: wire.category === 'sector' ? 'sector' : 'overall',
          sourceName: wire.sourceName,
          sourceUrl: wire.sourceUrl,
          publishedAt: wire.publishedAt,
          tags: wire.subjects
        }))
        const macroResult = this.ingestItems(macroFeed)
        ingestedA += macroResult.ingestedA
        filteredNoise += macroResult.filteredNoise
        duplicates += macroResult.duplicates
      }

      let cursor = 0
      const worker = async (): Promise<void> => {
        while (!ctrl.signal.aborted) {
          const index = cursor
          cursor += 1
          if (index >= scannedCodes.length) return
          const code = scannedCodes[index]
          try {
            const scan = await this.scanTarget(code, names.get(code), { signal: ctrl.signal })
            if (ctrl.signal.aborted) return
            ingestedA += scan.ingestedA
            filteredNoise += scan.filteredNoise
            duplicates += scan.duplicates
            if (scan.errors.length) errors.push({ code, error: scan.errors.join('; ') })
          } catch (err) {
            if (ctrl.signal.aborted) return
            errors.push({ code, error: err instanceof Error ? err.message : String(err) })
          }
        }
      }
      const workerCount = Math.min(concurrency, scannedCodes.length)
      await Promise.all(Array.from({ length: workerCount }, () => worker()))
    } finally {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onParentAbort)
    }

    const stats = {
      lastScanAt: nowIso(),
      macroWires: macroWires.length,
      scannedCodesCount: scannedCodes.length,
      ingestedA,
      filteredNoise,
      duplicates,
      timedOut,
      durationMs: Date.now() - startedAt
    }
    try {
      this.store.db
        .prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('intel_radar_last_stats', ?)")
        .run(JSON.stringify(stats))
    } catch {
      /* telemetry persistence is best-effort */
    }
    return { scannedCodes, macroWires, ingestedA, filteredNoise, duplicates, errors }
  }

  lastStats(): {
    lastScanAt: string | null
    macroWires: number
    scannedCodesCount: number
    ingestedA: number
    filteredNoise: number
    duplicates: number
    timedOut: boolean
    durationMs: number
  } {
    const fallback = {
      lastScanAt: null,
      macroWires: 0,
      scannedCodesCount: 0,
      ingestedA: 0,
      filteredNoise: 0,
      duplicates: 0,
      timedOut: false,
      durationMs: 0
    }
    try {
      const row = this.store.db
        .prepare("SELECT value FROM app_meta WHERE key = 'intel_radar_last_stats'")
        .get() as { value?: string } | undefined
      if (!row?.value) return fallback
      const parsed = JSON.parse(row.value) as Partial<typeof fallback>
      return { ...fallback, ...parsed }
    } catch {
      return fallback
    }
  }

  startScheduler(userIdProvider: () => number[]): void {
    if (this.timer) return
    const tick = async (): Promise<void> => {
      if (!this.store.db.open) return
      const beijing = new Date(Date.now() + 8 * 3600_000)
      const dow = beijing.getUTCDay()
      const hour = beijing.getUTCHours()
      // Skip weekends and overnight dead hours (00:00-06:59 BJT) to avoid unnecessary requests.
      if (dow < 1 || dow > 5 || hour < 7 || this.scanning) return
      this.scanning = true
      try {
        for (const userId of userIdProvider()) {
          if (!this.store.db.open) break
          try {
            await this.scanUniverse(userId)
          } catch {
            /* isolated per user */
          }
        }
      } finally {
        this.scanning = false
      }
    }
    this.timer = setInterval(() => {
      void tick()
    }, 4 * 3600_000)
    this.timer.unref?.()
  }

  stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  schedulerRunning(): boolean {
    return this.timer != null
  }
}
