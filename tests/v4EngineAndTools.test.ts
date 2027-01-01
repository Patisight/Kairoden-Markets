import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { createUser } from '../src/server/auth'
import { createDefaultAccount } from '../src/server/migration'
import { BrainService } from '../src/server/brain'
import { ProviderService, type ProviderConfig } from '../src/server/providers'
import { AgentService } from '../src/server/agent'
import { TradingService } from '../src/server/trading'
import { PerformanceService } from '../src/server/performance'
import { HeartbeatService } from '../src/server/heartbeat'
import { executeTool, type ToolContext } from '../src/server/tools'
import { brainTools } from '../src/server/tools/brainTools'
import { streamChat } from '../src/server/llm'
import { fetchJson, htmlToText, isPrivateIp } from '../src/server/tools/net'
import { multiSearchWeb } from '../src/server/researchData'
import { nowIso } from '../src/server/util'

const ROOT = process.cwd()
const openedStores: Store[] = []
const tempDirs: string[] = []

interface Candle {
  ts: number
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number
}

interface AnyMarket {
  getQuote: (code: string) => Promise<Record<string, unknown>>
  getQuotes: (codes: string[], opts?: unknown) => Promise<Record<string, unknown>[]>
  indices: () => Promise<unknown[]>
  getKline: (
    code: string,
    period?: string,
    adjust?: number,
    limit?: number
  ) => Promise<{ code: string; period: string; adjust: number; source: string; candles: Candle[] }>
}

interface Harness {
  dir: string
  store: Store
  userId: number
  brain: BrainService
  market: AnyMarket
  trading: TradingService
  performance: PerformanceService
  providers: ProviderService
  agent: AgentService
}

function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-v4-${name}-`))
  tempDirs.push(dir)
  return dir
}

function candle(day: string, close: number, high = close, low = close, open = close): Candle {
  return {
    ts: Date.parse(`${day}T00:00:00+08:00`),
    time: day,
    open,
    high,
    low,
    close,
    volume: 1000,
    amount: 10000
  }
}

function baseMarket(candles: Candle[] = []): AnyMarket {
  return {
    getQuote: async (code: string) => ({ code, name: code, price: 10, prevClose: 10, changePct: 0 }),
    getQuotes: async () => [],
    indices: async () => [],
    getKline: async (code, period = 'day', adjust = 1) => ({ code, period, adjust, source: 'local', candles })
  }
}

function makeHarness(name: string, opts: { market?: AnyMarket } = {}): Harness {
  const dir = tempDir(name)
  const store = new Store(path.join(dir, 'test.db'))
  openedStores.push(store)
  const user = createUser(store, {
    username: `v4${Date.now()}${Math.floor(Math.random() * 100000)}`,
    password: 'secret123',
    role: 'admin'
  })
  createDefaultAccount(store, user.id)
  const brain = new BrainService(store, {
    vaultPath: path.join(dir, 'brain'),
    backupsDir: path.join(dir, 'backups'),
    templateDir: path.join(ROOT, 'resources/brain_template')
  })
  brain.init()
  store.setSetting('agent.autoCompact', false)
  const market = opts.market || baseMarket()
  const trading = new TradingService(store, market as never)
  const performance = new PerformanceService(store)
  const providers = new ProviderService(store, 'v4-test-secret-key-0123456789')
  const agent = new AgentService({ store, providers, brain, market: market as never, trading, performance })
  return { dir, store, userId: user.id, brain, market, trading, performance, providers, agent }
}

function newCtx(
  h: Harness,
  opts: { mode?: 'autonomous' | 'aide' | 'mentor' | 'heartbeat' | 'chat'; asOf?: string; readOnly?: boolean } = {}
): { session: ReturnType<AgentService['createSession']>; ctx: ToolContext } {
  const mode = opts.mode || 'autonomous'
  const session = h.agent.createSession(h.userId, 'v4-test', mode)
  const ctx = h.agent.toolContext(h.userId, session.id, !!opts.readOnly, opts.asOf, mode)
  return { session, ctx }
}

function addProvider(h: Harness, baseUrl: string, protocol: 'openai' = 'openai', extra: Record<string, unknown> = {}): void {
  const p = h.providers.add({
    name: `Mock-${protocol}`,
    protocol,
    baseUrl,
    model: 'mock-model',
    apiKey: 'test-key',
    ...extra
  })
  h.providers.setActive(p.id)
}

function mockProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig & { apiKey: string } {
  return {
    id: 'mock-provider',
    name: 'Mock Provider',
    preset: 'custom',
    protocol: 'openai',
    baseUrl: 'https://mock.local/v1',
    model: 'mock-model',
    subModel: '',
    temperature: 0,
    maxTokens: 8192,
    contextWindow: 32000,
    apiKeyEnc: '',
    enabled: true,
    sessionId: '',
    ...overrides,
    apiKey: 'test-key'
  }
}

function sseResponse(chunks: string[]): Response {
  return new Response(chunks.join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
  })
}

function openAiDelta(delta: Record<string, unknown>): string {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`
}

function openAiFinish(reason: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })}\n\n`
}

function listen(server: http.Server): Promise<number> {
  return new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve(port)
    })
  })
}

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const store of openedStores.splice(0)) store.close()
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

describe('v4 LLM reasoning streaming', () => {
  it('streams OpenAI reasoning_content/reasoning plus content into clean fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        expect(String(input)).toContain('/chat/completions')
        return sseResponse([
          openAiDelta({ role: 'assistant', reasoning_content: '先思考' }),
          openAiDelta({ reasoning: '再推理' }),
          openAiDelta({ content: '最终' }),
          openAiDelta({ content: '结论' }),
          openAiFinish('stop'),
          'data: [DONE]\n\n'
        ])
      })
    )
    const reasoning: string[] = []
    const result = await streamChat(
      mockProvider({ protocol: 'openai' }),
      [{ role: 'user', content: 'ping' }],
      [],
      { onReasoning: (delta) => reasoning.push(delta) }
    )
    expect(reasoning).toEqual(['先思考', '再推理'])
    expect(result.reasoning).toBe('先思考再推理')
    expect(result.content).toBe('最终结论')
    expect(result.toolCalls).toEqual([])
  })
})

describe('v4 agent reasoning persistence, timeout and manual stop', () => {
  it('persists streamed reasoning into agent_messages and session detail', async () => {
    const h = makeHarness('agent-reasoning')
    const server = http.createServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.write(openAiDelta({ role: 'assistant', reasoning_content: '内部推理链' }))
      res.write(openAiDelta({ content: '可见回答' }))
      res.write(openAiFinish('stop'))
      res.write('data: [DONE]\n\n')
      res.end()
    })
    const port = await listen(server)
    addProvider(h, `http://127.0.0.1:${port}/v1`)
    try {
      const session = h.agent.createSession(h.userId, 'reasoning')
      const result = await h.agent.run({ userId: h.userId, sessionId: session.id, input: '请回答' })
      expect(result.status).toBe('done')
      expect(result.text).toBe('可见回答')

      const row = h.store.db
        .prepare("SELECT reasoning, content FROM agent_messages WHERE session_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1")
        .get(session.id) as { reasoning: string | null; content: string }
      expect(row.reasoning).toBe('内部推理链')
      expect(row.content).toBe('可见回答')

      const detail = {
        session: h.agent.session(h.userId, session.id),
        messages: h.agent.messages(h.userId, session.id)
      }
      const assistant = detail.messages.find((m) => m.role === 'assistant' && m.content === '可见回答') as
        | Record<string, unknown>
        | undefined
      expect(assistant?.reasoning).toBe('内部推理链')
    } finally {
      await closeServer(server)
    }
  })

  it('turns a watchdog timeout into an error without writing the manual-stop placeholder', async () => {
    const h = makeHarness('agent-timeout')
    const server = http.createServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.flushHeaders()
    })
    const port = await listen(server)
    addProvider(h, `http://127.0.0.1:${port}/v1`)
    try {
      const session = h.agent.createSession(h.userId, 'timeout')
      const result = await h.agent.run({
        userId: h.userId,
        sessionId: session.id,
        input: '慢慢来',
        timeoutMs: 80
      })
      expect(result.status).toBe('error')
      expect(result.error).toBe('运行超时（已超过执行时间上限）')
      expect(result.text).toContain('运行超时中止')

      const rows = h.store.db
        .prepare("SELECT content FROM agent_messages WHERE session_id = ? AND role = 'assistant' ORDER BY id")
        .all(session.id) as { content: string }[]
      expect(rows.length).toBeGreaterThanOrEqual(1)
      expect(rows.at(-1)?.content).toContain('运行超时中止')
      expect(rows.some((r) => String(r.content).includes('已手动停止生成'))).toBe(false)
    } finally {
      await closeServer(server)
    }
  })

  it('marks a user-initiated stop as stopped and persists the manual-stop placeholder', async () => {
    const h = makeHarness('agent-stop')
    let notifyStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve
    })
    const server = http.createServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.flushHeaders()
      notifyStarted()
    })
    const port = await listen(server)
    addProvider(h, `http://127.0.0.1:${port}/v1`)
    try {
      const session = h.agent.createSession(h.userId, 'manual-stop')
      const pending = h.agent.run({ userId: h.userId, sessionId: session.id, input: '开始长耗时调研' })
      await started
      expect(h.agent.stop(h.userId, session.id)).toBe(true)
      const result = await pending
      expect(result.status).toBe('stopped')
      expect(result.text).toContain('已手动停止生成')

      const rows = h.store.db
        .prepare("SELECT content FROM agent_messages WHERE session_id = ? AND role = 'assistant' ORDER BY id")
        .all(session.id) as { content: string }[]
      expect(rows.at(-1)?.content).toContain('已手动停止生成')
    } finally {
      await closeServer(server)
    }
  })
})

describe('v4 compaction tool_calls boundary safety', () => {
  it('never leaves an orphan tool reply in recent and micro-compacts older tool payloads', async () => {
    const h = makeHarness('compact')
    addProvider(h, 'https://mock.local/v1', 'openai', { contextWindow: 32000, maxTokens: 8192 })
    h.store.setSetting('agent.autoCompact', true)
    h.store.setSetting('agent.compactThreshold', 0.000001)

    const session = h.agent.createSession(h.userId, 'compact-session')
    const big = (label: string): string => `${label}${'历史工具结果细节。'.repeat(300)}`
    const insert = (
      role: string,
      content: string,
      extra: { toolCalls?: string; toolCallId?: string; name?: string } = {}
    ): void => {
      h.store.db
        .prepare(
          'INSERT INTO agent_messages (session_id, role, content, tool_calls, tool_call_id, name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(session.id, role, content, extra.toolCalls || null, extra.toolCallId || null, extra.name || null, 'done', nowIso())
    }
    const toolCalls = (ids: string[]): string =>
      JSON.stringify(ids.map((id) => ({ id, name: 'list_predictions', args: {} })))

    insert('user', '开始调研')
    insert('assistant', '', { toolCalls: toolCalls(['a1', 'a2', 'a3']) })
    insert('tool', big('旧工具A1 '), { toolCallId: 'a1', name: 'list_predictions' })
    insert('tool', big('旧工具A2 '), { toolCallId: 'a2', name: 'list_predictions' })
    insert('tool', big('旧工具A3 '), { toolCallId: 'a3', name: 'list_predictions' })
    insert('assistant', '阶段性判断')
    insert('user', '继续深入')
    insert('assistant', '', { toolCalls: toolCalls(['b1', 'b2', 'b3', 'b4']) })
    insert('tool', big('工具B1 '), { toolCallId: 'b1', name: 'list_predictions' })
    insert('tool', big('工具B2 '), { toolCallId: 'b2', name: 'list_predictions' })
    insert('tool', big('工具B3 '), { toolCallId: 'b3', name: 'list_predictions' })
    insert('tool', big('工具B4 '), { toolCallId: 'b4', name: 'list_predictions' })
    insert('assistant', '阶段二')
    insert('user', '再查一次')
    insert('assistant', '', { toolCalls: toolCalls(['c1', 'c2']) })
    insert('tool', big('新工具C1 '), { toolCallId: 'c1', name: 'list_predictions' })
    insert('tool', big('新工具C2 '), { toolCallId: 'c2', name: 'list_predictions' })
    insert('assistant', '阶段三')
    insert('user', '继续')
    insert('assistant', '马上')
    insert('user', '最后')
    insert('assistant', '收尾')
    insert('user', '还有')
    insert('assistant', '收尾二')
    insert('user', '请总结')

    const bodies: { messages?: { role: string; content?: string | null; tool_calls?: { id: string }[]; tool_call_id?: string }[] }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: unknown, init?: { body?: unknown }) => {
        const body = JSON.parse(String(init?.body || '{}')) as (typeof bodies)[number]
        bodies.push(body)
        const first = String(body.messages?.[0]?.content || '')
        const text = first.includes('你负责压缩投资对话历史') ? '早期摘要内容' : '最终回答'
        return sseResponse([openAiDelta({ content: text }), openAiFinish('stop'), 'data: [DONE]\n\n'])
      })
    )

    const result = await h.agent.run({ userId: h.userId, sessionId: session.id })
    expect(result.status).toBe('done')
    expect(bodies.length).toBeGreaterThanOrEqual(2)

    const summaryCall = bodies.find((b) => String(b.messages?.[0]?.content || '').includes('你负责压缩投资对话历史'))
    expect(summaryCall).toBeTruthy()
    const summaryUser = String(summaryCall?.messages?.[1]?.content || '')
    expect(summaryUser).toContain('[历史工具结果已压缩')

    const mainCall = bodies[bodies.length - 1]
    const mainMessages = mainCall.messages || []
    expect(String(mainMessages[0]?.content || '')).toContain('# 早期对话摘要（自动压缩）')
    const recent = mainMessages.slice(1)
    expect(recent.length).toBeGreaterThan(0)
    expect(recent[0].role).not.toBe('tool')

    const declared = new Set<string>()
    for (const message of mainMessages) {
      if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) declared.add(call.id)
      }
      if (message.role === 'tool') {
        expect(message.tool_call_id).toBeTruthy()
        expect(declared.has(String(message.tool_call_id))).toBe(true)
      }
    }
    expect(declared.size).toBeGreaterThan(0)
    for (const id of declared) {
      expect(mainMessages.some((m) => m.role === 'tool' && m.tool_call_id === id)).toBe(true)
    }
    expect(recent.some((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0)).toBe(true)
  })
})

describe('v4 subagent synthesis fallback and parallel errors', () => {
  it('runs a final tools-disabled synthesis call instead of returning the preamble', async () => {
    const h = makeHarness('subagent-synthesis')
    addProvider(h, 'https://mock.local/v1')
    const session = h.agent.createSession(h.userId, 'subagent')
    let calls = 0
    let synthesisCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: unknown, init?: { body?: unknown }) => {
        calls += 1
        const body = JSON.parse(String(init?.body || '{}')) as { messages?: { content?: string }[] }
        const last = String(body.messages?.[body.messages.length - 1]?.content || '')
        if (last.includes('取证已结束，工具已关闭')) {
          synthesisCalls += 1
          return sseResponse([
            openAiDelta({ content: '最终综合结论：证据充分，建议观察。' }),
            openAiFinish('stop'),
            'data: [DONE]\n\n'
          ])
        }
        return sseResponse([
          openAiDelta({
            role: 'assistant',
            content: '我先查一下…',
            tool_calls: [
              {
                index: 0,
                id: `call_${calls}`,
                type: 'function',
                function: { name: 'list_predictions', arguments: '{}' }
              }
            ]
          }),
          openAiFinish('tool_calls'),
          'data: [DONE]\n\n'
        ])
      })
    )

    const output = await h.agent.subagent(h.userId, session.id, 'research', '测试研究任务')
    expect(output).toContain('最终综合结论')
    expect(output).not.toContain('我先查一下')
    expect(synthesisCalls).toBe(1)
    expect(calls).toBeGreaterThanOrEqual(13)
  })

  it('surfaces a rejected subagent as { ok: false, error } without rejecting the batch', async () => {
    const h = makeHarness('subagent-parallel')
    const session = h.agent.createSession(h.userId, 'parallel')
    const spy = vi.spyOn(h.agent, 'subagent').mockRejectedValueOnce(new Error('subagent exploded'))
    try {
      const results = await h.agent.subagentsParallel(h.userId, session.id, [
        { role: 'redteam', task: 'redteam 故意失败' }
      ])
      expect(results).toHaveLength(1)
      expect(results[0].ok).toBe(false)
      expect(results[0].output).toBe('')
      expect(results[0].error).toContain('subagent exploded')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('v4 heartbeat plan and reschedule preservation', () => {
  it('persists next_plan and preserves a wake scheduled by the agent during a run', async () => {
    const h = makeHarness('heartbeat')
    addProvider(h, 'https://mock.local/v1')
    const heartbeat = new HeartbeatService({
      store: h.store,
      agent: h.agent,
      brain: h.brain,
      providers: h.providers,
      market: h.market as never,
      trading: h.trading
    })
    const { session, ctx } = newCtx(h)

    const plannedAt = new Date(Date.now() + 2 * 3600_000).toISOString()
    const scheduled = await executeTool(
      'schedule_heartbeat',
      { at: plannedAt, reason: '计划巡检', plan: '检查持仓并写日记' },
      ctx
    )
    expect(scheduled.success).not.toBe(false)
    const stored = h.store.db
      .prepare('SELECT next_wake_at, next_reason, next_plan FROM heartbeat_state WHERE user_id = ?')
      .get(h.userId) as { next_wake_at: string | null; next_reason: string | null; next_plan: string | null }
    expect(stored.next_wake_at).toBe(plannedAt)
    expect(stored.next_reason).toBe('计划巡检')
    expect(stored.next_plan).toBe('检查持仓并写日记')

    const stateRes = await executeTool('get_heartbeat_state', {}, ctx)
    expect((stateRes.data as { nextPlan: string | null }).nextPlan).toBe('检查持仓并写日记')
    expect(String(heartbeat.preview(h.userId).plan)).toContain('检查持仓并写日记')

    const beforeWakeAt = stored.next_wake_at
    const agentAt = new Date(Date.now() + 5 * 3600_000).toISOString()
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        if (calls === 1) {
          return sseResponse([
            openAiDelta({
              role: 'assistant',
              content: '安排未来巡检',
              tool_calls: [
                {
                  index: 0,
                  id: 'hb-call',
                  type: 'function',
                  function: {
                    name: 'schedule_heartbeat',
                    arguments: JSON.stringify({
                      at: agentAt,
                      reason: 'agent 自排巡检',
                      plan: 'agent 未来计划'
                    })
                  }
                }
              ]
            }),
            openAiFinish('tool_calls'),
            'data: [DONE]\n\n'
          ])
        }
        return sseResponse([
          openAiDelta({ content: '本轮巡检完成，保持不动。' }),
          openAiFinish('stop'),
          'data: [DONE]\n\n'
        ])
      })
    )

    const run = await heartbeat.runNow(h.userId, 'manual', 'pre_market')
    expect(session.id).toBeTruthy()
    const after = h.store.db
      .prepare('SELECT next_wake_at, next_reason, next_plan FROM heartbeat_state WHERE user_id = ?')
      .get(h.userId) as { next_wake_at: string | null; next_reason: string | null; next_plan: string | null }
    expect(after.next_wake_at).toBe(agentAt)
    expect(after.next_wake_at).not.toBe(beforeWakeAt)
    expect(after.next_reason).toBe('agent 自排巡检')
    expect(after.next_plan).toBe('agent 未来计划')
    expect(run.next_wake_at).toBe(agentAt)
  })
})

describe('v4 tool safety, truncation, network and search ranking', () => {
  it('truncates oversized JSON into parseable JSON with _truncated and _hint', async () => {
    const h = makeHarness('truncate')
    const { ctx } = newCtx(h)
    const insert = h.store.db.prepare(
      'INSERT INTO prediction_items (created_date, target_code, target_name, claim, verify_metric, falsify_condition, verify_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    h.store.tx(() => {
      for (let i = 0; i < 200; i += 1) {
        insert.run(
          '2026-01-01',
          'sh603893',
          '示例芯片',
          `${'超长预测'.repeat(120)}${i}`,
          '扣非净利润同比',
          '低于 30%',
          '2099-12-31',
          'pending',
          nowIso()
        )
      }
    })
    const result = await executeTool('list_predictions', { limit: 200 }, ctx)
    expect(result.text.length).toBeLessThanOrEqual(24000)
    const parsed = JSON.parse(result.text) as { _truncated?: boolean; _hint?: string; items?: unknown[] }
    expect(parsed._truncated).toBe(true)
    expect(typeof parsed._hint).toBe('string')
    expect(Array.isArray(parsed.items)).toBe(true)
  })

  it('blocks special-use and mapped IPv6 addresses', () => {
    for (const ip of ['192.88.99.1', '100.64.1.1', '240.0.0.1', '0.0.0.1', '64:ff9b::1', '::ffff:7f00:1']) {
      expect(isPrivateIp(ip)).toBe(true)
    }
    expect(isPrivateIp('93.184.216.34')).toBe(false)
  })

  it('preserves table cell separators and newlines in htmlToText', () => {
    const text = htmlToText(
      '<h2>指标</h2><table><tr><td>名称</td><td>数值</td></tr><tr><td>营收</td><td>100</td></tr></table><p>第二段</p>'
    )
    expect(text).toContain('名称 | 数值')
    expect(text).toContain('营收 | 100')
    expect(text).toContain('\n')
    expect(text).not.toContain('<td>')
  })

  it('retries fetchJson once after an HTTP 503 and then succeeds', async () => {
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        if (calls === 1) return new Response('busy', { status: 503 })
        return new Response(JSON.stringify({ ok: true, value: 42 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      })
    )
    const data = await fetchJson<{ ok: boolean; value: number }>('https://example.test/api', 'https://example.test')
    expect(calls).toBe(2)
    expect(data).toEqual({ ok: true, value: 42 })
  })

  it('ranks a Tier A query-relevant headline above an unrelated same-day headline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input)
        if (url.includes('search-api-web.eastmoney.com')) {
          return new Response(
            `cb(${JSON.stringify({
              result: {
                cmsArticleWebOld: [
                  {
                    date: '2026-11-20 10:00:00',
                    title: '示例芯片发布三季度业绩说明会公告',
                    content: '示例芯片公告：三季度业绩说明会将于近期召开。',
                    mediaName: '巨潮资讯',
                    url: 'https://www.cninfo.com.cn/new/disclosure/detail?stock=603893&announceId=1'
                  }
                ]
              }
            })})`,
            { status: 200, headers: { 'Content-Type': 'text/plain' } }
          )
        }
        if (url.includes('cn.bing.com/search')) {
          return new Response(
            '<html><body><ol><li class="b_algo"><h2><a href="https://finance.eastmoney.com/a/unrelated.html">行业周报：宏观数据点评</a></h2><div class="b_caption"><p class="b_lineclamp2">2026年11月20日 与查询无关的市场综述。</p></div></li></ol></body></html>',
            { status: 200, headers: { 'Content-Type': 'text/html' } }
          )
        }
        return new Response('<html><body>no results</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' }
        })
      })
    )

    const results = await multiSearchWeb('示例芯片', {
      engine: 'auto',
      limit: 10,
      endDate: '2026-11-21',
      strictDate: true
    })
    expect(results.length).toBeGreaterThanOrEqual(2)
    const relevantIndex = results.findIndex((r) => r.title.includes('示例芯片'))
    const unrelatedIndex = results.findIndex((r) => r.title.includes('行业周报'))
    expect(relevantIndex).toBeGreaterThanOrEqual(0)
    expect(unrelatedIndex).toBeGreaterThan(relevantIndex)
    expect(results[relevantIndex].sourceTier).toBe('A')
  })
})

describe('v4 chunked reading', () => {
  it('supports offset/limit on memory, skill, intel, research and kline reads', async () => {
    const candles = Array.from({ length: 30 }, (_, i) => {
      const day = `2026-03-${String(i + 1).padStart(2, '0')}`
      return candle(day, 10 + i, 11 + i, 9 + i)
    })
    const h = makeHarness('chunks', { market: baseMarket(candles) })
    const { ctx } = newCtx(h)

    const noteBody = `---\ntype: insight\ntitle: 长文记忆\nupdated: 2026-12-01\n---\n\n# 长文记忆\n\n${'记忆正文内容。'.repeat(500)}`
    h.brain.write('insights/long-note.md', noteBody, h.userId, { mode: 'create', checkDuplicate: false })
    const noteFull = h.brain.read('insights/long-note.md').raw
    const noteRead = await executeTool('memory_read', { path: 'insights/long-note.md', offset: 0, limit: 100 }, ctx)
    expect(noteRead.success).not.toBe(false)
    const noteData = noteRead.data as {
      totalChars: number
      hasMore: boolean
      nextOffset: number | null
      pagination: { totalChars: number }
    }
    expect(noteData.totalChars).toBe(noteFull.length)
    expect(noteData.hasMore).toBe(true)
    expect(noteData.nextOffset).toBe(100)
    expect(noteData.pagination.totalChars).toBe(noteFull.length)
    expect(noteRead.text.length).toBe(100)

    const skillBody = `# 技能说明\n\n${'技能正文。'.repeat(400)}`
    h.brain.write('skills/long-skill.md', skillBody, h.userId, { mode: 'create', checkDuplicate: false })
    const skillFull = h.brain.read('skills/long-skill.md').raw
    const skillRead = await executeTool('read_skill', { path: 'skills/long-skill.md', offset: 10, limit: 80 }, ctx)
    const skillData = skillRead.data as { totalChars: number; hasMore: boolean; nextOffset: number | null }
    expect(skillData.totalChars).toBe(skillFull.length)
    expect(skillData.hasMore).toBe(true)
    expect(skillData.nextOffset).toBe(90)

    const intelContent = '资讯正文内容。'.repeat(400)
    const intelId = Number(
      h.store.db
        .prepare(
          'INSERT INTO intel_items (category, stock_code, stock_name, title, summary, content, published_at, created_at, signal_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run('stock', 'sh603893', '示例芯片', '长资讯', '摘要', intelContent, '2026-12-01T10:00:00+08:00', nowIso(), 'A')
        .lastInsertRowid
    )
    const intelRead = await executeTool('get_intel', { id: intelId, offset: 0, limit: 120 }, ctx)
    const intelData = intelRead.data as { totalChars: number; hasMore: boolean; nextOffset: number | null; content: string }
    expect(intelData.totalChars).toBe(intelContent.length)
    expect(intelData.hasMore).toBe(true)
    expect(intelData.nextOffset).toBe(120)
    expect(intelData.content.length).toBe(120)

    const researchContent = '研究正文内容。'.repeat(400)
    const researchId = Number(
      h.store.db
        .prepare(
          'INSERT INTO research_items (category, title, summary, content, conclusions, risks, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run('industry', '长研究', '摘要', researchContent, '结论', '风险', 'active', nowIso(), nowIso())
        .lastInsertRowid
    )
    const researchRead = await executeTool('get_research', { id: researchId, offset: 0, limit: 120 }, ctx)
    const researchData = researchRead.data as {
      totalChars: number
      hasMore: boolean
      nextOffset: number | null
      content: string
    }
    expect(researchData.totalChars).toBe(researchContent.length)
    expect(researchData.hasMore).toBe(true)
    expect(researchData.nextOffset).toBe(120)
    expect(researchData.content.length).toBe(120)

    const klines = await executeTool('get_klines', { code: 'sh603893', limit: 10, offset: 0 }, ctx)
    const klineData = klines.data as {
      total: number
      offset: number
      returned: number
      hasMore: boolean
      nextOffset: number | null
      candles: Candle[]
    }
    expect(klineData.total).toBe(30)
    expect(klineData.candles.length).toBe(10)
    expect(klineData.hasMore).toBe(true)
    expect(klineData.nextOffset).toBe(10)
    expect((JSON.parse(klines.text) as { returned: number }).returned).toBe(10)

    const klinesNext = await executeTool('get_klines', { code: 'sh603893', limit: 10, offset: 10 }, ctx)
    const nextData = klinesNext.data as { total: number; hasMore: boolean; nextOffset: number | null; candles: Candle[] }
    expect(nextData.total).toBe(30)
    expect(nextData.candles.length).toBe(10)
    expect(nextData.hasMore).toBe(true)
    expect(nextData.nextOffset).toBe(20)
  })
})

describe('v4 brain archive/recent and governance guards', () => {
  it('archives a section, rejects sovereign archive paths in aide mode and lists recent docs', async () => {
    const h = makeHarness('brain-archive')
    const { ctx } = newCtx(h)
    h.brain.write(
      'insights/section-test.md',
      `---\ntype: insight\ntitle: 归档测试\nupdated: 2026-12-01\n---\n\n# 归档测试\n\n## 旧章节\n\n${'旧章节正文。'.repeat(50)}\n\n## 保留章节\n\n保留内容。\n`,
      h.userId,
      { mode: 'create', checkDuplicate: false }
    )
    const archived = await executeTool(
      'memory_archive_section',
      { path: 'insights/section-test.md', heading: '旧章节' },
      ctx
    )
    expect(archived.success).not.toBe(false)
    const archivedData = archived.data as { archivePath: string; removedChars: number }
    expect(archivedData.archivePath.startsWith('journal/archive/')).toBe(true)
    expect(archivedData.removedChars).toBeGreaterThan(0)
    const updated = h.brain.read('insights/section-test.md').raw
    expect(updated).toContain('本段已归档至')
    expect(updated).not.toContain('旧章节正文。旧章节正文。')
    expect(h.brain.read(archivedData.archivePath).raw).toContain('旧章节正文')

    const aideSession = h.agent.createSession(h.userId, 'aide', 'aide')
    const aideCtx = h.agent.toolContext(h.userId, aideSession.id, false, undefined, 'aide')
    const blocked = await executeTool(
      'memory_archive_section',
      { path: 'theses/示例芯片.md', heading: '旧章节' },
      aideCtx
    )
    expect(blocked.success).toBe(false)
    expect(blocked.text).toContain('禁止修改自主投资核心区')

    h.brain.write(
      'insights/recent-note.md',
      `---\ntype: insight\ntitle: 最近更新\nupdated: 2026-12-01\n---\n\n# 最近更新\n\n内容。\n`,
      h.userId,
      { mode: 'create', checkDuplicate: false }
    )
    const recent = await executeTool('memory_recent', { layer: 'insights', limit: 20 }, ctx)
    const recentItems = recent.data as { path: string; updatedAt: string }[]
    const hit = recentItems.find((item) => item.path === 'insights/recent-note.md')
    expect(hit).toBeTruthy()
    expect(hit?.updatedAt).toBeTruthy()
  })

  it('forces pending evaluations and rejects bad thesis paths/falsifiers', async () => {
    const h = makeHarness('governance')
    const { ctx } = newCtx(h)

    const evaluation = await executeTool(
      'save_evaluation',
      {
        stock_code: 'sh600123',
        stock_name: '治理测试',
        eval_date: '2026-12-06',
        fundamental_eval: '基本面扎实且现金流健康稳健',
        sector_eval: '行业景气度持续回升明显',
        supply_chain_eval: '供应链配套稳定可靠充足',
        chain_position_eval: '处于产业链核心环节位置',
        overall_eval: '综合评估通过并纳入观察名单',
        rating: '观察',
        deep_analysis: `来源：公司公告与财报。${'深度分析内容。'.repeat(10)}`,
        approval_status: 'approved'
      },
      ctx
    )
    expect(evaluation.success).not.toBe(false)
    expect((evaluation.data as { approvalStatus: string }).approvalStatus).toBe('pending')
    const evalRow = h.store.db
      .prepare('SELECT approval_status FROM stock_evaluations WHERE stock_code = ? AND eval_date = ?')
      .get('sh600123', '2026-12-06') as { approval_status: string }
    expect(evalRow.approval_status).toBe('pending')

    const badPath = await executeTool(
      'update_thesis',
      {
        code: 'sh600111',
        name: '越界测试',
        change_type: 'init',
        reason: '初始建立核心认知台账',
        falsifiers: '单季扣非连续两季下滑',
        brain_path: 'insights/hack.md'
      },
      ctx
    )
    expect(badPath.success).toBe(false)
    expect(badPath.text).toContain('theses/')

    const emptyFalsifiers = await executeTool(
      'update_thesis',
      {
        code: 'sh600222',
        name: '空证伪',
        change_type: 'init',
        reason: '初始建立核心认知台账',
        falsifiers: ''
      },
      ctx
    )
    expect(emptyFalsifiers.success).toBe(false)
    expect(emptyFalsifiers.text).toContain('可证伪')
  })

  it('blocks sovereign memory_supersede targets and keeps aide research in the sandbox', async () => {
    const h = makeHarness('aide-governance')
    const aideSession = h.agent.createSession(h.userId, 'aide', 'aide')
    const aideCtx = h.agent.toolContext(h.userId, aideSession.id, false, undefined, 'aide')

    const supersedeTool = brainTools.find((tool) => tool.name === 'memory_supersede')
    expect(supersedeTool).toBeTruthy()
    expect(() =>
      supersedeTool!.handler(aideCtx, { path: 'insights/old-memory.md', new_path: 'theses/hacked.md' })
    ).toThrow(/禁止修改自主投资核心区/)

    const blocked = await executeTool(
      'memory_supersede',
      { path: 'insights/old-memory.md', new_path: 'theses/hacked.md' },
      aideCtx
    )
    expect(blocked.success).toBe(false)
    expect(blocked.text).toContain('协查沙盒模式')

    const before = (h.store.db.prepare('SELECT COUNT(*) c FROM research_items').get() as { c: number }).c
    const saved = await executeTool(
      'save_research',
      {
        category: 'industry',
        title: '协查治理草稿',
        summary: '仅用于协查交付的研究草稿',
        content: '协查沙盒中的研究正文，不进入自主研究库。',
        conclusions: '结论：该标的主业纯度较高，仍需订单验证。',
        risks: '风险：下游需求不及预期。',
        related_codes: 'sh603893'
      },
      aideCtx
    )
    expect(saved.success).not.toBe(false)
    const brainPath = String((saved.data as { brainPath?: string }).brainPath || '')
    expect(brainPath.startsWith('insights/aide/')).toBe(true)
    expect(h.brain.read(brainPath).raw).toContain('协查治理草稿')
    expect((h.store.db.prepare('SELECT COUNT(*) c FROM research_items').get() as { c: number }).c).toBe(before)
  })
})

describe('v4 asOf look-ahead protection', () => {
  it('filters quotes, overview, evaluations, single evaluations and watchlist to ctx.asOf', async () => {
    const candles = [
      candle('2026-03-01', 10, 11),
      candle('2026-03-02', 12, 13),
      candle('2026-03-03', 99, 100)
    ]
    const h = makeHarness('asof', { market: baseMarket(candles) })
    const { ctx } = newCtx(h, { asOf: '2026-03-02' })

    const quoteRes = await executeTool('get_quote', { codes: ['sh603893'] }, ctx)
    expect(quoteRes.success).not.toBe(false)
    const quotes = quoteRes.data as { price: number; historical: boolean }[]
    expect(quotes).toHaveLength(1)
    expect(quotes[0].price).toBe(12)
    expect(quotes[0].price).not.toBe(99)
    expect(quotes[0].historical).toBe(true)

    const overviewRes = await executeTool('get_stock_overview', { code: 'sh603893' }, ctx)
    const overview = overviewRes.data as {
      price: number
      high52: number
      peTtm: number | null
      historical: boolean
    }
    expect(overview.price).toBe(12)
    expect(overview.high52).toBe(13)
    expect(overview.peTtm).toBeNull()
    expect(overview.historical).toBe(true)

    const insertEval = h.store.db.prepare(
      'INSERT INTO stock_evaluations (stock_code, stock_name, eval_date, overall_eval, rating, approval_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    insertEval.run('sh603893', '示例芯片', '2026-03-01', '截止前评价', '观察', 'pending', '2026-03-01T10:00:00+08:00', '2026-03-01T10:00:00+08:00')
    const futureEvalId = Number(
      insertEval.run(
        'sh603893',
        '示例芯片',
        '2026-03-05',
        '截止后未来评价',
        '核心',
        'pending',
        '2026-03-05T10:00:00+08:00',
        '2026-03-05T10:00:00+08:00'
      ).lastInsertRowid
    )

    const listRes = await executeTool('list_evaluations', { code: 'sh603893' }, ctx)
    const evaluations = listRes.data as { id: number; eval_date: string }[]
    expect(evaluations).toHaveLength(1)
    expect(evaluations[0].eval_date).toBe('2026-03-01')

    const futureRes = await executeTool('get_evaluation', { id: futureEvalId }, ctx)
    expect(futureRes.success).toBe(false)
    expect(futureRes.text).toContain('晚于补录日期')

    const latestRes = await executeTool('get_evaluation', { code: 'sh603893' }, ctx)
    expect((latestRes.data as { eval_date: string }).eval_date).toBe('2026-03-01')

    const insertWatch = h.store.db.prepare(
      'INSERT INTO watchlist (user_id, code, group_name, sort, note, added_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    insertWatch.run(h.userId, 'sh603893', '默认', 1, '截止前', '2026-03-01T10:00:00+08:00')
    insertWatch.run(h.userId, 'sz300750', '默认', 2, '截止后', '2026-03-05T10:00:00+08:00')

    const watchRes = await executeTool('list_watchlist', {}, ctx)
    const watchRows = watchRes.data as { code: string }[]
    expect(watchRows).toHaveLength(1)
    expect(watchRows[0].code).toBe('sh603893')

    expect(ctx.asOf).toBe('2026-03-02')
  })
})

describe('v4 cognitive read tools and governance', () => {
  it('exposes predictions, reflections, revisions, scorecard, mentor dialogues and deduplicates reflections', async () => {
    const h = makeHarness('cognitive-read')
    const { ctx } = newCtx(h)
    const mentorSession = h.agent.createSession(h.userId, 'mentor-session', 'mentor')

    h.agent.cognitive.addPrediction({
      createdDate: '2026-01-01',
      targetCode: 'sh603893',
      targetName: '示例芯片',
      claim: '三季报扣非净利润同比增速超过 40%',
      verifyMetric: '扣非同比增速',
      falsifyCondition: '低于 30%',
      verifyBy: '2026-02-01'
    })
    const predictions = await executeTool('list_predictions', { status: 'pending' }, ctx)
    const predictionRows = predictions.data as { claim: string; status: string }[]
    expect(predictionRows.length).toBeGreaterThanOrEqual(1)
    expect(predictionRows.every((row) => row.status === 'pending')).toBe(true)
    expect(predictionRows.some((row) => row.claim.includes('扣非净利润'))).toBe(true)

    const reflection = h.agent.cognitive.proposeReflection({
      sourceType: 'trade',
      targetDoc: 'identity/rules.md',
      proposedChange: '回撤后先复核核心逻辑再决定是否接回',
      rationale: '多笔病例显示情绪化操作代价较高',
      evidenceRefs: ['case:1']
    })
    const reflections = await executeTool('list_reflections', { status: 'draft' }, ctx)
    const reflectionRows = reflections.data as { id: number }[]
    expect(reflectionRows.some((row) => Number(row.id) === Number(reflection.id))).toBe(true)

    h.agent.cognitive.upsertThesis({
      code: 'sh603893',
      name: '示例芯片',
      rating: '核心',
      changeType: 'init',
      reason: '初始化核心认知台账',
      falsifiers: '单季扣非连续两季下滑'
    })
    const revisions = await executeTool('list_thesis_revisions', { symbol: 'sh603893' }, ctx)
    const revisionRows = revisions.data as { change_type: string }[]
    expect(revisionRows.length).toBeGreaterThanOrEqual(1)
    expect(revisionRows.some((row) => row.change_type === 'init')).toBe(true)

    const scorecard = await executeTool('get_evolution_scorecard', { month: '2026-02' }, ctx)
    const scorecardData = scorecard.data as { month: string; predictionStats: Record<string, unknown> }
    expect(scorecardData.month).toBe('2026-02')
    expect(scorecardData.predictionStats).toBeTruthy()

    h.agent.mentor.recordExchange({
      sessionId: mentorSession.id,
      userInsight: '真正的风险来自认知盲区',
      aiStance: 'agree',
      aiResponse: '以证伪线与仓位计划约束交易',
      evidenceUsed: ['journal/case.md']
    })
    const dialogues = await executeTool('list_mentor_dialogues', { session_id: mentorSession.id }, ctx)
    const dialogueRows = dialogues.data as { user_insight: string }[]
    expect(dialogueRows.length).toBeGreaterThanOrEqual(1)
    expect(dialogueRows.some((row) => row.user_insight.includes('认知盲区'))).toBe(true)

    const invalid = await executeTool(
      'add_prediction',
      { claim: '测试预判', verify_by: '2026-02-30', falsify_condition: '低于预期' },
      ctx
    )
    expect(invalid.success).toBe(false)
    expect(invalid.text).toContain('YYYY-MM-DD')

    const first = await executeTool(
      'propose_reflection',
      {
        source_type: 'trade',
        proposed_change: '卖出后若核心逻辑未变，回撤 8% 即分批接回',
        rationale: '三笔相似病例显示情绪化清仓代价较高',
        evidence_refs: ['case:1']
      },
      ctx
    )
    expect(first.success).not.toBe(false)
    const firstData = first.data as { id: number }
    const second = await executeTool(
      'propose_reflection',
      {
        source_type: 'trade',
        proposed_change: '卖出后若核心逻辑未变，回撤 8% 即分批接回',
        rationale: '三笔相似病例显示情绪化清仓代价较高',
        evidence_refs: ['case:1']
      },
      ctx
    )
    expect((second.data as { id: number }).id).toBe(firstData.id)
    expect(second.text).toContain('不重复登记')
  })
})
