import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { classifyIntelSignal, IntelRadarService } from '../src/server/intelRadar'
import {
  classifySourceTier,
  getFinancialRedFlags,
  getRevenueBreakdown,
  listAnnouncements,
  multiSearchWeb,
  ssrfSafeFetch
} from '../src/server/researchData'

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }])
  }
}))

const fetchMock = vi.fn()

function tempDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-research-${name}-`))
}

function urlOf(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  if (input && typeof input === 'object' && 'url' in input) return String((input as { url: string }).url)
  return String(input)
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

function htmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' }
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('classifyIntelSignal', () => {
  it('labels price chatter as B and actionable facts as A', () => {
    const closeChatter = classifyIntelSignal('示例芯片 11/9 收 212.00：超线 3/3 正式成立')
    expect(closeChatter.grade).toBe('B')
    expect(closeChatter.reason).toContain('价格')

    const flowChatter = classifyIntelSignal('主力资金今日净流入 3.2 亿元，电子板块领涨')
    expect(flowChatter.grade).toBe('B')

    const earnings = classifyIntelSignal('示例芯片 Q3：营收环比 -5.88%、OCF/净利降至 0.66')
    expect(earnings.grade).toBe('A')

    const policy = classifyIntelSignal('六部门适老用品新政发布，明确 2027 年产业规模目标')
    expect(policy.grade).toBe('A')
  })

  it('marks generic market wraps and clickbait as C', () => {
    expect(classifyIntelSignal('A股收评：三大指数涨跌不一，成交额萎缩').grade).toBe('C')
    expect(classifyIntelSignal('震惊！这只牛股即将翻倍').grade).toBe('C')
  })
})

describe('IntelRadarService.ingestItems', () => {
  it('deduplicates identical items, keeps A-grade facts, and filters B-grade noise', () => {
    const dir = tempDir('ingest')
    const store = new Store(path.join(dir, 'test.db'))
    try {
      const radar = new IntelRadarService({ store })
      const fact = {
        title: '示例芯片 Q3：营收环比 -5.88%、OCF/净利降至 0.66',
        stockCode: 'SH603893',
        stockName: '示例芯片',
        publishedAt: '2026-10-27 00:00:00',
        sourceName: '公司公告'
      }
      const result = radar.ingestItems([
        fact,
        { ...fact },
        {
          title: '示例芯片 11/9 收 212.00：超线 3/3 正式成立',
          stockCode: 'SH603893',
          publishedAt: '2026-11-09 00:00:00'
        },
        {
          title: '主力资金今日净流入 3.2 亿元，电子板块领涨',
          stockCode: 'SH603893',
          publishedAt: '2026-11-10 00:00:00'
        }
      ])
      expect(result.ingestedA).toBe(1)
      expect(result.duplicates).toBe(1)
      expect(result.filteredNoise).toBe(2)
      expect(result.grades).toEqual({ A: 2, B: 2, C: 0 })

      const rows = store.db
        .prepare('SELECT title, signal_grade, deleted_at, deleted_reason FROM intel_items ORDER BY id')
        .all() as { title: string; signal_grade: string; deleted_at: string | null; deleted_reason: string | null }[]
      expect(rows.length).toBe(1)
      expect(rows[0].signal_grade).toBe('A')
      expect(rows[0].deleted_at).toBeNull()
    } finally {
      store.close()
    }
  })

  it('soft-archives noise when storeNoise is enabled', () => {
    const dir = tempDir('noise')
    const store = new Store(path.join(dir, 'test.db'))
    try {
      const radar = new IntelRadarService({ store, config: { storeNoise: true } })
      const result = radar.ingestItems([
        {
          title: '示例芯片 11/9 收 212.00：超线 3/3 正式成立',
          stockCode: 'SH603893',
          publishedAt: '2026-11-09 00:00:00'
        }
      ])
      expect(result.ingestedA).toBe(0)
      expect(result.filteredNoise).toBe(1)
      const row = store.db
        .prepare('SELECT signal_grade, deleted_at, deleted_reason FROM intel_items')
        .get() as { signal_grade: string; deleted_at: string | null; deleted_reason: string | null }
      expect(row.signal_grade).toBe('B')
      expect(row.deleted_at).not.toBeNull()
      expect(row.deleted_reason).toBe('radar:noise-filtered')
    } finally {
      store.close()
    }
  })
})

describe('getRevenueBreakdown', () => {
  it('parses business scope, commentary and the latest two report dates', async () => {
    const payload = {
      zyfw: [{ BUSINESS_SCOPE: '集成电路设计、销售与技术服务。' }],
      jyps: [
        { REPORT_DATE: '2026-06-30 00:00:00', BUSINESS_REVIEW: '上半年端侧 AI 需求旺盛，营收同比增长。' },
        { REPORT_DATE: '2025-12-31 00:00:00', BUSINESS_REVIEW: '旧年度回顾。' }
      ],
      zygcfx: [
        {
          REPORT_DATE: '2026-06-30 00:00:00',
          MAINOP_TYPE: '2',
          ITEM_NAME: '智能应用处理器芯片',
          MAIN_BUSINESS_INCOME: 900,
          MBI_RATIO: 0.9,
          MAIN_BUSINESS_RPOFIT: 400,
          MBR_RATIO: 0.8,
          GROSS_RPOFIT_RATIO: 0.45
        },
        {
          REPORT_DATE: '2026-06-30 00:00:00',
          MAINOP_TYPE: '2',
          ITEM_NAME: '数模混合芯片',
          MAIN_BUSINESS_INCOME: 100,
          MBI_RATIO: 0.1,
          MAIN_BUSINESS_RPOFIT: 20,
          MBR_RATIO: 0.2,
          GROSS_RPOFIT_RATIO: 0.2
        },
        {
          REPORT_DATE: '2026-06-30 00:00:00',
          MAINOP_TYPE: '1',
          ITEM_NAME: '集成电路',
          MAIN_BUSINESS_INCOME: 1000,
          MBI_RATIO: 1,
          MAIN_BUSINESS_RPOFIT: 420,
          MBR_RATIO: 1,
          GROSS_RPOFIT_RATIO: 0.42
        },
        {
          REPORT_DATE: '2026-06-30 00:00:00',
          MAINOP_TYPE: '3',
          ITEM_NAME: '境内',
          MAIN_BUSINESS_INCOME: 700,
          MBI_RATIO: 0.7,
          MAIN_BUSINESS_RPOFIT: 300,
          MBR_RATIO: 0.7,
          GROSS_RPOFIT_RATIO: 0.43
        },
        {
          REPORT_DATE: '2025-12-31 00:00:00',
          MAINOP_TYPE: '2',
          ITEM_NAME: '旧产品',
          MAIN_BUSINESS_INCOME: 500,
          MBI_RATIO: 1,
          MAIN_BUSINESS_RPOFIT: 200,
          MBR_RATIO: 1,
          GROSS_RPOFIT_RATIO: 0.4
        }
      ]
    }
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = urlOf(input)
      if (url.includes('BusinessAnalysis/PageAjax')) return jsonResponse(payload)
      return new Response('not found', { status: 404 })
    })

    const result = await getRevenueBreakdown('SH603893')
    expect(result.code).toBe('sh603893')
    expect(result.reportDate).toBe('2026-06-30')
    expect(result.reportDates).toEqual(['2026-06-30', '2025-12-31'])
    expect(result.businessScope).toContain('集成电路设计')
    expect(result.commentary).toContain('端侧 AI')
    expect(result.byProduct.length).toBe(2)
    expect(result.byProduct[0].name).toBe('智能应用处理器芯片')
    expect(result.byProduct[0].ratioPct).toBe(90)
    expect(result.byProduct[0].income).toBe(900)
    expect(result.byProduct[0].grossMarginPct).toBe(45)
    expect(result.byIndustry[0].name).toBe('集成电路')
    expect(result.byRegion[0].name).toBe('境内')
    expect(result.topSegmentRatioPct).toBe(90)
    expect(result.purityNote).toContain('高度集中')
    expect(result.previous?.reportDate).toBe('2025-12-31')
    expect(result.previous?.byProduct[0].name).toBe('旧产品')
  })
})

describe('getFinancialRedFlags', () => {
  const zybPayload = {
    data: [
      {
        REPORT_DATE: '2026-09-30 00:00:00',
        REPORT_TYPE: '三季报',
        TOTALOPERATEREVE: 1000,
        TOTALOPERATEREVETZ: 20,
        PARENTNETPROFIT: 100,
        PARENTNETPROFITTZ: 10,
        KCFJCXSYJLR: 90,
        ROEJQ: 15,
        XSMLL: 40,
        XSJLL: 10,
        ZCFZL: 70,
        MGJYXJJE: 0.5,
        EPSJB: 1,
        NCO_NETPROFIT: 0.5
      },
      {
        REPORT_DATE: '2026-06-30 00:00:00',
        REPORT_TYPE: '中报',
        TOTALOPERATEREVE: 600,
        PARENTNETPROFIT: 50,
        ZCFZL: 68
      }
    ]
  }
  const balancePayload = {
    data: [
      {
        REPORT_DATE: '2026-09-30 00:00:00',
        REPORT_TYPE: '三季报',
        MONETARYFUNDS: 100,
        SHORT_LOAN: 200,
        NONCURRENT_LIAB_1YEAR: 0,
        ACCOUNTS_RECE: 10,
        INVENTORY: 20,
        GOODWILL: 50,
        TOTAL_EQUITY: 1000,
        TOTAL_ASSETS: 2000,
        TOTAL_LIABILITIES: 700
      }
    ]
  }
  const unlockDate = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10)
  const shareholderPayload = {
    gdrs: [{ END_DATE: '2026-09-30 00:00:00', HOLDER_TOTAL_NUM: 12345, TOTAL_NUM_RATIO: 35 }],
    xsjj: [
      {
        LIFT_DATE: `${unlockDate} 00:00:00`,
        LIFT_NUM: 100000,
        LIFT_TYPE: '定向增发机构配售股份',
        TOTAL_SHARES_RATIO: 2.5
      }
    ]
  }
  const operationsPayload = {
    dstx: {
      data: [[{ EVENT_TYPE: '减持', NOTICE_DATE: '2026-11-01', LEVEL1_CONTENT: '股东拟减持不超过1%股份' }]]
    },
    hxtc: [{ KEYWORD: '端侧AI', MAINPOINT_CONTENT: 'AIoT 芯片平台', KEY_CLASSIF: '核心题材' }],
    jgyc: [{ PUBLISH_DATE: '2026-12-01 00:00:00', ORG_NAME_ABBR: '机构一致', EPS2: 2.1, PE2: 40 }]
  }

  function mockFinancialSources(withBalance: boolean): void {
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = urlOf(input)
      if (url.includes('ZYZBAjaxNew')) return jsonResponse(zybPayload)
      if (url.includes('zcfzbAjaxNew')) {
        const dated = /[?&]dates=[^&]+/.test(url)
        const companyType = /companyType=(\d)/.exec(url)?.[1]
        if (withBalance && dated && companyType === '4') return jsonResponse(balancePayload)
        return jsonResponse({ data: [] })
      }
      if (url.includes('ShareholderResearch/PageAjax')) return jsonResponse(shareholderPayload)
      if (url.includes('OperationsRequired/PageAjax')) return jsonResponse(operationsPayload)
      return new Response('not found', { status: 404 })
    })
  }

  it('computes cash, cash-flow, goodwill, leverage and unlock red flags', async () => {
    mockFinancialSources(true)
    const result = await getFinancialRedFlags('SH603893')
    expect(result.code).toBe('sh603893')
    expect(result.latestReportDate).toBe('2026-09-30')
    expect(result.cashToShortDebt).toBe(0.5)
    expect(result.ocfToNetProfit).toBe(0.5)
    expect(result.goodwillToEquityPct).toBe(5)
    expect(result.debtRatioPct).toBe(70)
    expect(result.recentShareholderChangePct).toBe(35)
    expect(result.upcomingUnlocks.length).toBe(1)
    expect(result.alerts.length).toBe(1)
    expect(result.balanceCompanyType).toBe(4)
    expect(result.balanceSheet?.monetaryFunds).toBe(100)
    expect(result.missing).not.toContain('资产负债表')
    const items = result.flags.map((f) => f.item)
    expect(items).toEqual(
      expect.arrayContaining(['现金/短期债务', 'OCF/净利润', '商誉/净资产', '资产负债率', '股东户数变化', '限售解禁', '公司风险提醒'])
    )
    expect(result.flags.find((f) => f.item === '现金/短期债务')?.level).toBe('warn')
    expect(result.flags.find((f) => f.item === '资产负债率')?.level).toBe('warn')
    expect(result.flags.find((f) => f.item === '公司风险提醒')?.level).toBe('warn')
    expect(result.flags.find((f) => f.item === '商誉/净资产')?.level).toBe('pass')
  })

  it('does not throw when the balance sheet endpoint returns nothing', async () => {
    mockFinancialSources(false)
    const result = await getFinancialRedFlags('SH603893')
    expect(result.balanceSheet).toBeNull()
    expect(result.missing).toContain('资产负债表')
    expect(result.flags.find((f) => f.item === '资产负债表')?.level).toBe('warn')
  })
})

describe('listAnnouncements', () => {
  it('filters announcements after endDate to prevent future leakage', async () => {
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = urlOf(input)
      if (url.includes('np-anotice-stock.eastmoney.com/api/security/ann')) {
        return jsonResponse({
          data: {
            list: [
              {
                art_code: 'AN_FUTURE',
                notice_date: '2026-12-01 00:00:00',
                title: '12月调研活动',
                columns: [{ column_name: '调研活动' }]
              },
              {
                art_code: 'AN_RECENT',
                notice_date: '2026-11-20 00:00:00',
                title: '11月投资者关系活动',
                columns: [{ column_name: '调研活动' }]
              },
              {
                art_code: 'AN_OLD',
                notice_date: '2026-10-10 00:00:00',
                title: '10月公告',
                columns: []
              }
            ]
          }
        })
      }
      return new Response('not found', { status: 404 })
    })

    const filtered = await listAnnouncements('SH603893', { endDate: '2026-11-30', limit: 10 })
    expect(filtered.map((x) => x.artCode)).toEqual(['AN_RECENT', 'AN_OLD'])
    expect(filtered.some((x) => x.artCode === 'AN_FUTURE')).toBe(false)
    expect(filtered[0].detailApiUrl).toContain('AN_RECENT')
    expect(filtered[0].detailApiUrl).toContain('np-cnotice-stock.eastmoney.com')

    const limited = await listAnnouncements('SH603893', { endDate: '2026-11-30', limit: 1 })
    expect(limited.length).toBe(1)
    expect(limited[0].artCode).toBe('AN_RECENT')
  })
})

describe('multiSearchWeb', () => {
  it('classifies source tiers, deduplicates and drops future-dated results', async () => {
    const eastmoneyJsonp = `cb(${JSON.stringify({
      result: {
        cmsArticleWebOld: [
          {
            date: '2026-12-05 10:47:00',
            title: '示例芯片发布新一代芯片',
            content: '未来日期的文章，应被过滤。',
            mediaName: '东方财富',
            url: 'https://finance.eastmoney.com/a/future.html'
          },
          {
            date: '2026-11-20 09:30:00',
            title: '示例芯片获机构调研',
            content: '机构关注端侧 AI 进展。',
            mediaName: '中国证券报',
            url: 'https://www.cs.com.cn/ssgs/202611/t20261120_1.html'
          },
          {
            date: '2026-11-19 08:00:00',
            title: '示例芯片获机构调研',
            content: '重复文章，按标题去重。',
            mediaName: '中国证券报',
            url: 'https://www.cs.com.cn/ssgs/202611/t20261120_1.html'
          }
        ]
      }
    })})`
    const bingHtml = `
      <html><body><ol>
        <li class="b_algo"><h2><a href="https://www.cninfo.com.cn/new/disclosure/detail?stock=603893">巨潮资讯：示例芯片公告</a></h2><div class="b_caption"><p class="b_lineclamp2">2026年11月10日 公司披露调研公告。</p></div></li>
        <li class="b_algo"><h2><a href="https://www.stcn.com/article/detail/future.html">证券时报：示例芯片收评</a></h2><div class="b_caption"><p class="b_lineclamp2">2026年12月04日 收盘播报。</p></div></li>
        <li class="b_algo"><h2><a href="https://blog.example.com/post/1">某博客分析示例芯片</a></h2><div class="b_caption"><p class="b_lineclamp2">没有日期的个人观点。</p></div></li>
      </ol></body></html>`
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = urlOf(input)
      if (url.includes('search-api-web.eastmoney.com')) return htmlResponse(eastmoneyJsonp)
      if (url.includes('cn.bing.com/search')) return htmlResponse(bingHtml)
      if (url.includes('www.baidu.com/s')) return htmlResponse('<html><body>no results</body></html>')
      return new Response('not found', { status: 404 })
    })

    const results = await multiSearchWeb('示例芯片', {
      engine: 'auto',
      limit: 10,
      endDate: '2026-12-01',
      strictDate: true
    })
    expect(results.length).toBe(2)
    expect(results.every((r) => !r.date || r.date.slice(0, 10) <= '2026-12-01')).toBe(true)
    expect(results.map((r) => r.title)).toEqual(expect.arrayContaining(['巨潮资讯：示例芯片公告', '示例芯片获机构调研']))
    expect(results.find((r) => r.title.includes('巨潮'))?.sourceTier).toBe('A')
    expect(results.find((r) => r.title.includes('机构调研'))?.sourceTier).toBe('B')
    expect(results.some((r) => r.title.includes('博客'))).toBe(false)
    expect(results.some((r) => r.title.includes('新一代芯片'))).toBe(false)

    expect(classifySourceTier('https://www.cninfo.com.cn/new/disclosure/detail?x=1')).toBe('A')
    expect(classifySourceTier('https://www.gov.cn/zhengce/content/2026.htm')).toBe('A')
    expect(classifySourceTier('https://www.stcn.com/article/detail/1.html')).toBe('B')
    expect(classifySourceTier('https://finance.eastmoney.com/a/1.html')).toBe('B')
    expect(classifySourceTier('https://blog.example.com/post/1')).toBe('C')
  })
})

describe('ssrfSafeFetch', () => {
  it('rejects loopback, link-local and IPv6 loopback targets', async () => {
    await expect(ssrfSafeFetch('http://127.0.0.1:8080/secret')).rejects.toThrow()
    await expect(ssrfSafeFetch('http://169.254.169.254/latest/meta-data')).rejects.toThrow()
    await expect(ssrfSafeFetch('http://[::1]/admin')).rejects.toThrow()
    await expect(ssrfSafeFetch('http://localhost/health')).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
