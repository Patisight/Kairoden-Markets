import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/server/db'
import { createUser } from '../src/server/auth'
import { createDefaultAccount } from '../src/server/migration'
import { BrainService } from '../src/server/brain'
import { ProviderService } from '../src/server/providers'
import { AgentService } from '../src/server/agent'
import { TradingService } from '../src/server/trading'
import { PerformanceService } from '../src/server/performance'

const ROOT = process.cwd()

function tempDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `kairoden-${name}-`))
}

function sse(res: http.ServerResponse, chunks: unknown[]): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

describe('agent runtime with a mock OpenAI provider', () => {
  let server: http.Server
  let port = 0
  let store: Store
  let agent: AgentService
  let userId = 0
  let sessionId = ''

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: { role: string; content?: string }[]
          tools?: { function?: { name?: string } }[]
        }
        const messages = body.messages || []
        const joined = messages.map((m) => String(m.content || '')).join('\n')
        const toolResultCount = messages.filter((m) => m.role === 'tool').length
        if (joined.includes('DELETE_ME') && toolResultCount === 0) {
          sse(res, [
            {
              choices: [
                {
                  delta: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_delete',
                        type: 'function',
                        function: { name: 'memory_delete', arguments: '{"path":"insights/delete-me.md","reason":"test"}' }
                      }
                    ]
                  }
                }
              ]
            },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
          ])
          return
        }
        if (joined.includes('PORTFOLIO') && toolResultCount === 0) {
          sse(res, [
            {
              choices: [
                {
                  delta: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_portfolio',
                        type: 'function',
                        function: { name: 'get_portfolio', arguments: '{}' }
                      }
                    ]
                  }
                }
              ]
            },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
          ])
          return
        }
        if (toolResultCount > 0) {
          sse(res, [
            { choices: [{ delta: { role: 'assistant', content: '组合已核对：数据来自本地服务，证据已记录。' } }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
            { choices: [], usage: { prompt_tokens: 30, completion_tokens: 12 } }
          ])
          return
        }
        sse(res, [
          { choices: [{ delta: { role: 'assistant', content: '你好，我是Kairoden。' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] }
        ])
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    port = typeof address === 'object' && address ? address.port : 0

    const dir = tempDir('agent')
    store = new Store(path.join(dir, 'test.db'))
    const user = createUser(store, { username: 'agent', password: 'agent123', role: 'admin' })
    userId = user.id
    createDefaultAccount(store, userId)
    const brain = new BrainService(store, {
      vaultPath: path.join(dir, 'brain'),
      backupsDir: path.join(dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    brain.init()
    brain.write(
      'insights/delete-me.md',
      `---\ntype: insight\ntitle: 待删除\ndate: 2026-12-03\n---\n\n# 待删除\n`,
      userId,
      { mode: 'create', checkDuplicate: false }
    )
    const fakeMarket = {
      getQuotes: async () => [],
      getQuote: async () => null,
      indices: async () => [],
      getKline: async () => ({ code: 'sh000001', period: 'day', adjust: 1, source: 'local', candles: [] })
    } as never
    const trading = new TradingService(store, fakeMarket)
    const performance = new PerformanceService(store)
    const providers = new ProviderService(store, 'test-secret-key-1234567890')
    const p = providers.add({
      name: 'Mock',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-model',
      apiKey: 'test'
    })
    providers.setActive(p.id)
    agent = new AgentService({ store, providers, brain, market: fakeMarket, trading, performance })
    sessionId = agent.createSession(userId, 'test').id
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    store.close()
  })

  it('streams text and executes a tool', async () => {
    const events: string[] = []
    const result = await agent.run({
      userId,
      sessionId,
      input: 'PORTFOLIO 请核对组合',
      emit: (e) => events.push(e.type)
    })
    expect(result.status).toBe('done')
    expect(result.toolCount).toBeGreaterThanOrEqual(1)
    expect(result.text).toContain('组合已核对')
    expect(events).toContain('delta')
    expect(events).toContain('tool_start')
    expect(events).toContain('tool_result')
    const toolRows = store.db.prepare('SELECT * FROM agent_tool_calls WHERE session_id = ?').all(sessionId) as {
      name: string
    }[]
    expect(toolRows.some((r) => r.name === 'get_portfolio')).toBe(true)
  })

  it('lets the autonomous investor delete a memory page without human approval', async () => {
    const autonomousSession = agent.createSession(userId, 'autonomy').id
    const result = await agent.run({ userId, sessionId: autonomousSession, input: 'DELETE_ME' })
    expect(result.status).toBe('done')
    expect(agent.listApprovals(userId, 'pending').length).toBe(0)
    const exists = store.db.prepare('SELECT path FROM brain_docs WHERE path = ?').get('insights/delete-me.md')
    expect(exists).toBeUndefined()
    const audit = store.db
      .prepare("SELECT action FROM brain_audit WHERE action = 'memory.delete' ORDER BY id DESC LIMIT 1")
      .get() as { action: string } | undefined
    expect(audit?.action).toBe('memory.delete')
  })
})
