import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createServer, RunningServer } from '../src/server/server'
import { AppConfig } from '../src/server/config'
import { Store, openStore } from '../src/server/db'
import { BrainService } from '../src/server/brain'
import { setLlmFetch, streamChat } from '../src/server/llm'
import { isT0Instrument, priceRound } from '../src/server/trading'
import { executeTool } from '../src/server/tools'
import { enforceSovereignGuard } from '../src/server/tools/types'
import { bjDate, money, nowIso, round, today } from '../src/server/util'

const ROOT = process.cwd()

function makeConfig(dataDir: string): AppConfig {
  const resourcesDir = path.join(ROOT, 'resources')
  return {
    paths: {
      dataRoot: dataDir,
      dbPath: path.join(dataDir, 'kairoden-markets.db'),
      brainPath: path.join(dataDir, 'brain'),
      backupsDir: path.join(dataDir, 'backups'),
      logsDir: path.join(dataDir, 'logs'),
      secretPath: path.join(dataDir, 'secret.key'),
      resourcesDir,
      staticDir: path.join(dataDir, 'static-empty'),
      seedDir: path.join(resourcesDir, 'seed'),
      brainTemplateDir: path.join(resourcesDir, 'brain_template')
    },
    appVersion: '3.3.0-test',
    isDev: false
  }
}

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  })
}

function openAiTextSse(text: string): Response {
  return makeSseResponse([
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
    `data: ${JSON.stringify({ usage: { prompt_tokens: 120, completion_tokens: 24 } })}\n\n`,
    'data: [DONE]\n\n'
  ])
}

function openAiToolCallsSse(calls: { id: string; name: string; args: Record<string, unknown> }[]): Response {
  const deltas = calls.map((c, index) => ({
    index,
    id: c.id,
    type: 'function',
    function: { name: c.name, arguments: JSON.stringify(c.args) }
  }))
  return makeSseResponse([
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: deltas } }] })}\n\n`,
    `data: ${JSON.stringify({ usage: { prompt_tokens: 80, completion_tokens: 40 } })}\n\n`,
    'data: [DONE]\n\n'
  ])
}

function previousWeekday(fromDateStr: string): string {
  let cursor = Date.parse(`${fromDateStr}T00:00:00+08:00`) - 86400_000
  for (let i = 0; i < 7; i++) {
    const dow = new Date(cursor + 8 * 3600_000).getUTCDay()
    if (dow >= 1 && dow <= 5) return bjDate(cursor)
    cursor -= 86400_000
  }
  throw new Error('Could not resolve previous weekday')
}

function daysAgoBj(days: number): string {
  return bjDate(Date.now() - days * 86400_000)
}

describe('v9 release audit (v0.1.0 P0/P1 backend fixes)', () => {
  const tempDirs: string[] = []
  let running: RunningServer
  let base = ''
  let token = ''
  let userId = 0
  let simAccountId = 0

  const trackTempDir = (prefix: string): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(d)
    return d
  }

  beforeAll(async () => {
    const dataDir = trackTempDir('kairoden-v9-')
    running = await createServer(makeConfig(dataDir), { port: 0 })
    base = running.url

    const setup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'v9admin',
        password: 'v9-test-password-1234',
        displayName: 'QA Release Auditor',
        dataMode: 'empty',
        loadBrain: false
      })
    }).then((r) => r.json())
    expect(setup.ok).toBe(true)
    token = setup.data.token
    userId = setup.data.user.id

    const accounts = await fetch(`${base}/api/accounts`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    simAccountId = accounts.data.find((a: any) => a.type === 'simulated').id

    // Seed a keyless local provider so heartbeat tick / health tests have a ready provider offline.
    const added = await fetch(`${base}/api/providers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Local Ollama',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen3:8b',
        contextWindow: 32000,
        maxTokens: 4000,
        enabled: true
      })
    }).then((r) => r.json())
    expect(added.ok).toBe(true)
    await fetch(`${base}/api/providers/${added.data.id}/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    })
  }, 60000)

  afterAll(async () => {
    setLlmFetch(null)
    await running?.close()
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
  })

  // ---------------------------------------------------------------------------
  // 1. Heartbeat Cooldown & Backoff Enforcement + Concurrency Isolation
  // ---------------------------------------------------------------------------
  describe('1. Heartbeat cooldown, backoff, notification dedupe & timeline dedupe', () => {
    it('strictly respects backoff.cooldownUntil in tick() even when determineDuePhase returns a due phase, and enforces concurrency isolation', async () => {
      const hb = running.ctx.heartbeat
      const origDetermine = hb.rhythm.determineDuePhase.bind(hb.rhythm)
      const origExecutePhase = hb.rhythm.executePhase.bind(hb.rhythm)
      let executeCalls = 0
      let releaseRun: (() => void) | null = null
      let gate: Promise<void> | null = null

      // Ensure heartbeat_state row exists before updating config.
      hb.state(userId)
      // Disable quiet hours so only cooldownUntil governs whether tick() executes.
      hb.repo.updateConfig(userId, true, 30, 0, 12, '00:00', '00:00')
      hb.repo.setNext(userId, new Date(Date.now() - 60_000).toISOString(), 'overdue test', null)
      expect(hb.repo.dueStates().some((r) => Number(r.user_id) === userId)).toBe(true)
      hb.rhythm.determineDuePhase = () => 'pre_market'
      hb.rhythm.executePhase = async (opts) => {
        executeCalls += 1
        if (gate) await gate
        return {
          runId: 1,
          phase: opts.phase || 'pre_market',
          sessionId: 'sess-mock',
          toolCount: 3,
          artifacts: [],
          finalText: 'mocked phase completed cleanly with detailed analysis text for quality check.',
          status: 'done',
          quietOk: true
        }
      }

      try {
        // Active cooldown must block tick() completely despite determineDuePhase returning 'pre_market'.
        hb.repo.setBackoff(userId, {
          consecutiveErrors: 2,
          lastFailureKind: 'network',
          lastError: 'ECONNRESET',
          cooldownUntil: new Date(Date.now() + 30 * 60_000).toISOString()
        })
        await hb.tick()
        expect(executeCalls).toBe(0)

        // Control check: clearing cooldownUntil allows tick() to run and isolates concurrent runs.
        hb.repo.setBackoff(userId, { consecutiveErrors: 0, cooldownUntil: null })
        running.ctx.store.db
          .prepare('UPDATE heartbeat_state SET last_status = ? WHERE user_id = ?')
          .run('done', userId)
        gate = new Promise<void>((resolve) => {
          releaseRun = resolve
        })
        const firstTick = hb.tick()
        await new Promise((r) => setTimeout(r, 20))
        expect(executeCalls).toBe(1)

        // Concurrent tick() must skip and concurrent runNow() must throw.
        await hb.tick()
        expect(executeCalls).toBe(1)
        await expect(hb.runNow(userId, 'manual', 'pre_market')).rejects.toThrow(/运行/)

        releaseRun!()
        await firstTick
      } finally {
        hb.rhythm.determineDuePhase = origDetermine
        hb.rhythm.executePhase = origExecutePhase
        hb.repo.setBackoff(userId, { consecutiveErrors: 0, cooldownUntil: null })
        hb.repo.updateConfig(userId, false, 30, 0, 24, '23:30', '07:30')
      }
    })

    it('does not increment runs_today when a heartbeat run fails with status=error', async () => {
      const hb = running.ctx.heartbeat
      const origExecutePhase = hb.rhythm.executePhase.bind(hb.rhythm)
      running.ctx.store.db
        .prepare('UPDATE heartbeat_state SET runs_today = 0, runs_date = ? WHERE user_id = ?')
        .run(today(), userId)
      hb.repo.setBackoff(userId, { consecutiveErrors: 0, cooldownUntil: null })
      hb.rhythm.executePhase = async (opts) => ({
        runId: 2,
        phase: opts.phase || 'pre_market',
        sessionId: 'sess-err',
        toolCount: 0,
        artifacts: [],
        finalText: '',
        status: 'error',
        error: 'fetch failed [ECONNRESET: socket hang up]',
        failureKind: 'network'
      })

      try {
        const res = await hb.runNow(userId, 'manual', 'pre_market')
        expect(res.status).toBe('error')
        const stateRow = hb.repo.state(userId)
        expect(stateRow?.runs_today).toBe(0)
        const backoff = hb.repo.getBackoff(userId)
        expect(backoff.consecutiveErrors).toBe(1)
        expect(backoff.cooldownUntil).toBeTruthy()
        expect(Date.parse(backoff.cooldownUntil!)).toBeGreaterThan(Date.now())
      } finally {
        hb.rhythm.executePhase = origExecutePhase
        hb.repo.setBackoff(userId, { consecutiveErrors: 0, cooldownUntil: null })
      }
    })

    it('deduplicates identical consecutive unread notifications within 60 minutes', () => {
      const repo = running.ctx.heartbeat.repo
      running.ctx.store.db.prepare('DELETE FROM notifications WHERE user_id = ? AND kind = ?').run(userId, 'hb_dedupe_test')

      repo.notify(userId, 'hb_dedupe_test', '节律异常', '网络波动超时')
      repo.notify(userId, 'hb_dedupe_test', '节律异常', '网络波动超时')
      repo.notify(userId, 'hb_dedupe_test', '节律异常', '网络波动超时')
      const countSame = (
        running.ctx.store.db
          .prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND kind = ?')
          .get(userId, 'hb_dedupe_test') as { c: number }
      ).c
      expect(countSame).toBe(1)

      // Different body inserts a new row.
      repo.notify(userId, 'hb_dedupe_test', '节律异常', '限流 429 退避')
      const countDiff = (
        running.ctx.store.db
          .prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND kind = ?')
          .get(userId, 'hb_dedupe_test') as { c: number }
      ).c
      expect(countDiff).toBe(2)

      // Unread row older than 60 minutes is NOT deduplicated.
      const oldTs = new Date(Date.now() - 65 * 60_000 + 8 * 3600_000).toISOString().replace('Z', '+08:00')
      running.ctx.store.db
        .prepare('UPDATE notifications SET created_at = ? WHERE user_id = ? AND kind = ? AND body = ?')
        .run(oldTs, userId, 'hb_dedupe_test', '限流 429 退避')
      repo.notify(userId, 'hb_dedupe_test', '节律异常', '限流 429 退避')
      const countAfterWindow = (
        running.ctx.store.db
          .prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND kind = ?')
          .get(userId, 'hb_dedupe_test') as { c: number }
      ).c
      expect(countAfterWindow).toBe(3)
    })

    it('deduplicates heartbeat_runs rows that match a rhythm_runs row within 30s in buildScheduleTimeline()', () => {
      const db = running.ctx.store.db
      const bjToday = today()
      const baseMs = Date.parse(`${bjToday}T10:00:00+08:00`)
      const toBjIso = (ms: number): string => new Date(ms + 8 * 3600_000).toISOString().replace('Z', '+08:00')

      db.prepare('DELETE FROM rhythm_runs WHERE user_id = ?').run(userId)
      db.prepare('DELETE FROM heartbeat_runs WHERE user_id = ?').run(userId)

      db.prepare(
        'INSERT INTO rhythm_runs (user_id, phase, run_date, started_at, status, summary) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(userId, 'pre_market', bjToday, toBjIso(baseMs), 'done', '盘前节奏运行')

      // Within 30s (+10s) -> must be deduplicated away.
      db.prepare(
        'INSERT INTO heartbeat_runs (user_id, started_at, status, quality_notes) VALUES (?, ?, ?, ?)'
      ).run(userId, toBjIso(baseMs + 10_000), 'done', 'duplicate hb run')

      // Outside 30s (+120s) -> must be preserved.
      db.prepare(
        'INSERT INTO heartbeat_runs (user_id, started_at, status, quality_notes) VALUES (?, ?, ?, ?)'
      ).run(userId, toBjIso(baseMs + 120_000), 'done', 'distinct hb run')

      const timeline = running.ctx.rhythm.buildScheduleTimeline(userId, {
        enabled: 1,
        interval_min: 30,
        quiet_start: '23:30',
        quiet_end: '07:30',
        daily_limit: 0,
        next_wake_at: null,
        next_reason: null,
        next_plan: null
      })
      expect(timeline.pastRuns).toHaveLength(2)
      expect(timeline.pastRuns.map((r) => r.summary)).toContain('盘前节奏运行')
      expect(timeline.pastRuns.map((r) => r.summary)).toContain('distinct hb run')
      expect(timeline.pastRuns.map((r) => r.summary)).not.toContain('duplicate hb run')
    })
  })

  // ---------------------------------------------------------------------------
  // 2. LLM Proxy Hook, Root-Cause Error Formatting & Anthropic Base
  // ---------------------------------------------------------------------------
  describe('2. LLM fetch hook, nested cause formatting & Anthropic URL normalization', () => {
    it('intercepts requests via setLlmFetch and formats nested err.cause into the thrown error', async () => {
      let intercepted = 0
      setLlmFetch(async () => {
        intercepted += 1
        const err = new TypeError('fetch failed') as TypeError & { cause?: unknown }
        err.cause = { code: 'ECONNRESET', message: 'socket hang up' }
        throw err
      })
      try {
        await expect(
          streamChat(
            {
              id: 'p-test',
              name: 'Test',
              preset: 'custom',
              protocol: 'openai',
              baseUrl: 'https://api.example.com/v1',
              model: 'gpt-test',
              subModel: 'gpt-test',
              temperature: 0,
              maxTokens: 1024,
              contextWindow: 32000,
              apiKeyEnc: '',
              apiKey: 'sk-test',
              enabled: true,
              sessionId: 's-1'
            },
            [{ role: 'user', content: 'ping' }],
            [],
            { maxAttempts: 1 }
          )
        ).rejects.toThrow(/fetch failed.*ECONNRESET.*socket hang up/)
        expect(intercepted).toBe(1)
      } finally {
        setLlmFetch(null)
      }
    })

    it('posts OpenAI-compatible requests to /v1/chat/completions without double path segments', async () => {
      let capturedUrl = ''
      setLlmFetch(async (input) => {
        capturedUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`,
          'data: [DONE]\n\n'
        ])
      })
      try {
        const res = await streamChat(
          {
            id: 'p-openai',
            name: 'OpenAI Compat Test',
            preset: 'custom',
            protocol: 'openai',
            baseUrl: 'https://api.example.com/v1',
            model: 'test-model',
            subModel: 'test-model',
            temperature: 0,
            maxTokens: 1024,
            contextWindow: 32000,
            apiKeyEnc: '',
            apiKey: 'sk-test-demo',
            enabled: true,
            sessionId: 's-2'
          },
          [{ role: 'user', content: 'hello' }],
          [],
          { maxAttempts: 1 }
        )
        expect(capturedUrl).toBe('https://api.example.com/v1/chat/completions')
        expect(res.content).toBe('ok')
      } finally {
        setLlmFetch(null)
      }
    })
  })

  // ---------------------------------------------------------------------------
  // 3. Agent Compaction System-Prompt Preservation & Mid-Loop Abort Recovery
  // ---------------------------------------------------------------------------
  describe('3. Agent compaction & mid-loop abort recovery', () => {
    it('preserves messages[0] system prompt (rules/sandbox/L0) while summarizing early turns during compaction', async () => {
      const store = running.ctx.store
      const prevMaxCtx = store.getSetting<number>('agent.maxContextTokens', 300000)
      const prevThreshold = store.getSetting<number>('agent.compactThreshold', 0.78)
      const prevAutoCompact = store.getSetting<boolean>('agent.autoCompact', true)
      store.setSetting('agent.autoCompact', true)
      store.setSetting('agent.maxContextTokens', 32000)
      store.setSetting('agent.compactThreshold', 0.35)

      const session = running.ctx.agent.createSession(userId, '压缩保留系统提示词测试', 'aide')
      const ins = store.db.prepare(
        'INSERT INTO agent_messages (session_id, role, content, status, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      // 24 non-tool turns exceeding 35% of usable context (28000 * 0.35 = 9800 tokens).
      for (let i = 0; i < 24; i++) {
        const role = i % 2 === 0 ? 'user' : 'assistant'
        const body = `第${i}轮投研讨论：` + '基本面分析与估值赔率推演'.repeat(65)
        ins.run(session.id, role, body, 'done', nowIso())
      }

      const calls: { url: string; body: any }[] = []
      setLlmFetch(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const body = JSON.parse(String(init?.body || '{}'))
        calls.push({ url, body })
        if (calls.length === 1) {
          return openAiTextSse('摘要结果：此前已充分讨论估值与赔率框架，待完成最终结论。')
        }
        return openAiTextSse('收到，基于摘要与规则继续回答。')
      })

      try {
        const res = await running.ctx.agent.run({
          userId,
          sessionId: session.id,
          mode: 'aide',
          systemExtra: 'SENTINEL_RULES_SANDBOX_L0_MARKER',
          input: '请继续给出简短总结',
          maxSteps: 3
        })
        expect(res.status).toBe('done')
        expect(calls.length).toBeGreaterThanOrEqual(2)

        const mainMessages = calls[1].body.messages as { role: string; content: string }[]
        expect(mainMessages[0].role).toBe('system')
        expect(mainMessages[0].content).toContain('SENTINEL_RULES_SANDBOX_L0_MARKER')
        expect(mainMessages[0].content).toContain('root/*')
        expect(mainMessages[0].content).toContain('幕僚')
        expect(mainMessages[0].content).toContain('早期对话摘要（自动压缩）')
        expect(mainMessages[0].content).toContain('此前已充分讨论估值与赔率框架')
        // Early turns must have been compacted rather than sent verbatim.
        expect(mainMessages.length).toBeLessThan(25)
      } finally {
        setLlmFetch(null)
        store.setSetting('agent.maxContextTokens', prevMaxCtx)
        store.setSetting('agent.compactThreshold', prevThreshold)
        store.setSetting('agent.autoCompact', prevAutoCompact)
      }
    })

    it('writes synthetic cancelled tool result rows for every unexecuted tool_call_id on mid-loop abort', async () => {
      const session = running.ctx.agent.createSession(userId, '中断工具恢复测试', 'autonomous')
      const abortCtrl = new AbortController()
      let llmCalls = 0

      setLlmFetch(async () => {
        llmCalls += 1
        return openAiToolCallsSse([
          { id: 'call_abort_1', name: 'get_brain_stats', args: {} },
          { id: 'call_abort_2', name: 'get_brain_stats', args: {} },
          { id: 'call_abort_3', name: 'get_brain_stats', args: {} }
        ])
      })

      try {
        const res = await running.ctx.agent.run({
          userId,
          sessionId: session.id,
          input: '执行多工具查询',
          maxSteps: 4,
          signal: abortCtrl.signal,
          emit: (evt) => {
            if (evt.type === 'tool_start') abortCtrl.abort()
          }
        })
        expect(res.status).toBe('stopped')
        expect(llmCalls).toBe(1)

        const rows = running.ctx.store.db
          .prepare('SELECT role, tool_calls, tool_call_id, content, status FROM agent_messages WHERE session_id = ? ORDER BY id ASC')
          .all(session.id) as {
          role: string
          tool_calls: string | null
          tool_call_id: string | null
          content: string | null
          status: string | null
        }[]
        const assistantIdx = rows.findIndex((r) => r.role === 'assistant' && r.tool_calls)
        expect(assistantIdx).toBeGreaterThanOrEqual(0)
        const parsedCalls = JSON.parse(rows[assistantIdx].tool_calls || '[]') as { id: string }[]
        expect(parsedCalls.map((c) => c.id)).toEqual(['call_abort_1', 'call_abort_2', 'call_abort_3'])

        const toolRows = rows.slice(assistantIdx + 1).filter((r) => r.role === 'tool')
        expect(toolRows.map((r) => r.tool_call_id)).toEqual(['call_abort_1', 'call_abort_2', 'call_abort_3'])

        const synthetic2 = JSON.parse(toolRows[1].content || '{}')
        const synthetic3 = JSON.parse(toolRows[2].content || '{}')
        expect(synthetic2.ok).toBe(false)
        expect(synthetic2.error).toContain('中止')
        expect(synthetic3.ok).toBe(false)
        expect(synthetic3.error).toContain('中止')
        expect(toolRows[1].status).toBe('error')
        expect(toolRows[2].status).toBe('error')
      } finally {
        setLlmFetch(null)
      }
    })
  })

  // ---------------------------------------------------------------------------
  // 4. Storage Maintenance & .db.gz Restore Validation
  // ---------------------------------------------------------------------------
  describe('4. Storage maintenance archiving & compressed restore validation', () => {
    it('archives failed/empty heartbeat shells while preserving valid short succeeded heartbeat sessions', () => {
      const db = running.ctx.store.db
      const oldIso = new Date(Date.now() - 5 * 3600_000 + 8 * 3600_000).toISOString().replace('Z', '+08:00')
      const bjOldDate = oldIso.slice(0, 10)

      const failedShell = running.ctx.agent.createSession(userId, '失败心跳空壳', 'heartbeat')
      const doneShortShell = running.ctx.agent.createSession(userId, '短小成功心跳', 'heartbeat')
      const orphanEmptyShell = running.ctx.agent.createSession(userId, '无助手空心跳', 'heartbeat')

      db.prepare('UPDATE agent_sessions SET created_at = ?, updated_at = ? WHERE id IN (?, ?, ?)').run(
        oldIso,
        oldIso,
        failedShell.id,
        doneShortShell.id,
        orphanEmptyShell.id
      )

      db.prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)').run(
        failedShell.id,
        'user',
        'failed prompt',
        oldIso
      )
      db.prepare(
        'INSERT INTO rhythm_runs (user_id, phase, run_date, started_at, status, session_id, summary) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(userId, 'midday', bjOldDate, oldIso, 'error', failedShell.id, 'timeout')

      db.prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)').run(
        doneShortShell.id,
        'user',
        'quiet check prompt',
        oldIso
      )
      db.prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)').run(
        doneShortShell.id,
        'assistant',
        '冷静巡检通过，无新重大催化。',
        oldIso
      )
      db.prepare(
        'INSERT INTO rhythm_runs (user_id, phase, run_date, started_at, status, session_id, summary) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(userId, 'midday', bjOldDate, oldIso, 'done', doneShortShell.id, 'quiet ok')

      db.prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)').run(
        orphanEmptyShell.id,
        'user',
        'no assistant reply',
        oldIso
      )

      const res = running.ctx.storageMaintenance.archiveSessions({ olderThanDays: 365, archiveEmptyFailed: true })
      expect(res.archivedEmptyCount).toBeGreaterThanOrEqual(2)

      const statusOf = (id: string): string =>
        (db.prepare('SELECT status FROM agent_sessions WHERE id = ?').get(id) as { status: string }).status
      const msgCountOf = (id: string): number =>
        (db.prepare('SELECT COUNT(*) c FROM agent_messages WHERE session_id = ?').get(id) as { c: number }).c

      expect(statusOf(failedShell.id)).toBe('archived_empty')
      expect(statusOf(orphanEmptyShell.id)).toBe('archived_empty')
      expect(statusOf(doneShortShell.id)).toBe('active')
      expect(msgCountOf(doneShortShell.id)).toBe(2)
    })

    it('accepts a backup directory containing only kairoden-markets.db.gz in POST /api/settings/restore-db and writes pending-restore.json with compressed:true', async () => {
      const gzDir = path.join(running.ctx.paths.backupsDir, 'manual', 'gz-only-test')
      fs.mkdirSync(gzDir, { recursive: true })
      const gzPath = path.join(gzDir, 'kairoden-markets.db.gz')
      const compressedPayload = zlib.gzipSync(Buffer.from('SQLite format 3\0test-backup-data'))
      fs.writeFileSync(gzPath, compressedPayload)

      const insertRes = running.ctx.store.db
        .prepare('INSERT INTO backups (kind, path, label, size, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('manual', gzDir, 'gz-only backup', compressedPayload.length, '{}', nowIso())
      const backupId = Number(insertRes.lastInsertRowid)

      const restoreRes = await fetch(`${base}/api/settings/restore-db`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupId })
      }).then((r) => r.json())
      const realGzPath = fs.realpathSync(gzPath)
      expect(restoreRes.ok).toBe(true)
      expect(restoreRes.data.restartRequired).toBe(true)
      expect(restoreRes.data.compressed).toBe(true)
      expect(restoreRes.data.dbFile).toBe(realGzPath)

      const pointerPath = path.join(running.ctx.paths.dataRoot, 'pending-restore.json')
      expect(fs.existsSync(pointerPath)).toBe(true)
      const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8'))
      expect(pointer.backupId).toBe(backupId)
      expect(pointer.compressed).toBe(true)
      expect(pointer.dbFile).toBe(realGzPath)
    })
  })

  // ---------------------------------------------------------------------------
  // 5. Trading ETF/CB Precision, T+0, ±20% Limits, Cash-Only Real Positions & Missed Snapshot Backfill
  // ---------------------------------------------------------------------------
  describe('5. Trading ETF/CB precision, T+0, price limits, cash-only real positions & snapshot backfill', () => {
    it('enforces 3-decimal ETF/CB rounding, T+0 detection, ±20% CB limits, HK no-limit, and same-day T+0 selling', async () => {
      expect(priceRound(1.2346, 'sh510300')).toBe(1.235)
      expect(isT0Instrument('sh113050')).toBe(true)
      expect(isT0Instrument('sh513100')).toBe(true)
      expect(isT0Instrument('sh600399')).toBe(false)

      const cbLimits = (running.ctx.trading as any).priceLimits('sh113050', '南银转债', 100)
      expect(cbLimits).toEqual({ limitDown: 80, limitUp: 120 })
      const hkLimits = (running.ctx.trading as any).priceLimits('hk00700', '腾讯控股', 400)
      expect(hkLimits).toBeNull()

      const origGetQuote = running.ctx.market.getQuote.bind(running.ctx.market)
      const origGetQuotes = running.ctx.market.getQuotes.bind(running.ctx.market)
      const quotes: Record<string, any> = {
        sh113050: {
          code: 'sh113050',
          name: '南银转债',
          price: 120.0,
          prevClose: 119.5,
          open: 119.8,
          high: 121.0,
          low: 119.0,
          change: 0.5,
          changePct: 0.42,
          volume: 50000,
          amount: 6000000,
          turnover: 1.0,
          pe: null,
          pb: null,
          marketCap: null,
          time: `${today()} 10:30:00`,
          source: 'tencent',
          stale: false
        },
        sh513100: {
          code: 'sh513100',
          name: '纳指ETF',
          price: 1.5,
          prevClose: 1.49,
          open: 1.495,
          high: 1.51,
          low: 1.49,
          change: 0.01,
          changePct: 0.67,
          volume: 1000000,
          amount: 1500000,
          turnover: 2.0,
          pe: null,
          pb: null,
          marketCap: null,
          time: `${today()} 10:30:00`,
          source: 'tencent',
          stale: false
        }
      }
      running.ctx.market.getQuote = async (code: string) => quotes[code] || null
      running.ctx.market.getQuotes = async (codes: string[]) => codes.map((c) => quotes[c]).filter(Boolean)

      try {
        await running.ctx.trading.placeOrder(userId, simAccountId, {
          code: 'sh113050',
          direction: 'buy',
          orderType: 'market',
          quantity: 100,
          reason: '可转债 T+0 买入即时可卖测试',
          falsification: '跌破 110',
          positionPlan: 'T+0 机动仓'
        })
        await running.ctx.trading.placeOrder(userId, simAccountId, {
          code: 'sh513100',
          direction: 'buy',
          orderType: 'market',
          quantity: 1000,
          reason: '跨境 ETF T+0 买入即时可卖测试',
          falsification: '纳指破位',
          positionPlan: 'T+0 跨境配置'
        })

        // Schema column is `available_qty`.
        const posRows = running.ctx.trading.positions(userId, simAccountId)
        const cbPos = posRows.find((p) => p.code === 'sh113050')!
        const etfPos = posRows.find((p) => p.code === 'sh513100')!
        expect(cbPos.available_qty).toBe(cbPos.quantity)
        expect(etfPos.available_qty).toBe(etfPos.quantity)

        // Same-day sell must succeed immediately for both T+0 instruments.
        await expect(
          running.ctx.trading.placeOrder(userId, simAccountId, {
            code: 'sh113050',
            direction: 'sell',
            orderType: 'market',
            quantity: 100,
            reason: '可转债 T+0 当日卖出验证通过',
            falsification: '跌破面值止损',
            positionPlan: '平仓验证'
          })
        ).resolves.toBeTruthy()
        await expect(
          running.ctx.trading.placeOrder(userId, simAccountId, {
            code: 'sh513100',
            direction: 'sell',
            orderType: 'market',
            quantity: 1000,
            reason: '跨境 ETF T+0 当日卖出验证通过',
            falsification: '指数破位止损',
            positionPlan: '平仓验证'
          })
        ).resolves.toBeTruthy()
      } finally {
        running.ctx.market.getQuote = origGetQuote
        running.ctx.market.getQuotes = origGetQuotes
      }
    })

    it('accepts cash-only real positions (holdings: [], cash: 50000) with current_capital === 50000', async () => {
      const realCreated = await fetch(`${base}/api/accounts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '现金实盘测试', type: 'real_record', initialCapital: 50000 })
      }).then((r) => r.json())
      expect(realCreated.ok).toBe(true)
      const realAccountId = realCreated.data.id

      const summary = running.ctx.trading.setRealPositions(userId, realAccountId, [], { cash: 50000 })
      expect(summary.positions).toHaveLength(0)
      expect(summary.cash).toBe(50000)
      expect(summary.totalAssets).toBe(50000)

      const accRow = running.ctx.store.db
        .prepare('SELECT current_capital, manual_cash FROM accounts WHERE id = ?')
        .get(realAccountId) as { current_capital: number; manual_cash: number }
      expect(accRow.current_capital).toBe(50000)
      expect(accRow.manual_cash).toBe(50000)

      // Also confirm HTTP endpoint accepts empty holdings + cash.
      const httpRes = await fetch(`${base}/api/accounts/${realAccountId}/real-positions`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ holdings: [], cash: 50000 })
      }).then((r) => r.json())
      expect(httpRes.ok).toBe(true)
      expect(httpRes.data.updated).toBe(true)
      expect(httpRes.data.account.cash).toBe(50000)
      expect(httpRes.data.account.totalAssets).toBe(50000)
    })

    it('synthesizes a missed weekday closing snapshot from klines daily close bars', async () => {
      const missedDay = previousWeekday(today())
      const earlierDay = bjDate(Date.parse(`${missedDay}T00:00:00+08:00`) - 10 * 86400_000)
      const acc = running.ctx.store.db
        .prepare(
          'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(userId, '补录快照测试账户', 'simulated', 100000, 100000, nowIso(), nowIso())
      const accId = Number(acc.lastInsertRowid)

      // Earlier snapshot + a buy trade so cash/qty exist on missedDay.
      running.ctx.store.db
        .prepare(
          `INSERT INTO account_snapshots
            (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at)
           VALUES (?, ?, ?, 100000, 90000, 10000, 0, 0, 0, 0, 0, 1, ?)`
        )
        .run(accId, userId, earlierDay, nowIso())
      running.ctx.store.db
        .prepare(
          `INSERT INTO trades
            (account_id, user_id, order_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, strategy, reason, falsification, position_plan, traded_at, trade_date)
           VALUES (?, ?, NULL, 'sh600519', '测试股', 'buy', 1000, 10, 10000, 0, 0, 0, 10000, -10000, 0, 0, 0, 'test', 'seed', 'n/a', 'n/a', ?, ?)`
        )
        .run(accId, userId, `${earlierDay}T10:00:00+08:00`, earlierDay)
      running.ctx.store.db
        .prepare(
          `INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source)
           VALUES (?, ?, 'sh600519', '测试股', 1000, 1000, 10, 10000, 0, 0, ?, 'trades')`
        )
        .run(accId, userId, nowIso())

      const missedTs = Date.parse(`${missedDay}T00:00:00+08:00`)
      const kStmt = running.ctx.store.db.prepare(
        'INSERT OR REPLACE INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      kStmt.run('sh600519', 'day', missedTs, 12.0, 12.5, 11.9, 12.34, 100000, 1234000)
      kStmt.run('sh000300', 'day', missedTs, 3900, 3950, 3880, 3925.5, 5000000, 10000000000)

      const origGetKline = running.ctx.market.getKline.bind(running.ctx.market)
      running.ctx.market.getKline = async () => []
      try {
        const created = await (running.ctx.trading as any).backfillMissedSnapshots(userId, accId, false)
        expect(created).toBeGreaterThanOrEqual(1)

        const snap = running.ctx.store.db
          .prepare('SELECT cash, market_value, total_capital, benchmark_close FROM account_snapshots WHERE account_id = ? AND date = ?')
          .get(accId, missedDay) as
          | { cash: number; market_value: number; total_capital: number; benchmark_close: number }
          | undefined
        expect(snap).toBeTruthy()
        expect(snap!.cash).toBe(90000)
        expect(snap!.market_value).toBe(12340)
        expect(snap!.total_capital).toBe(102340)
        expect(snap!.benchmark_close).toBe(3925.5)
      } finally {
        running.ctx.market.getKline = origGetKline
      }
    })
  })

  // ---------------------------------------------------------------------------
  // 6. Performance Math (Range-Filtered Trades, Cash-Heavy HHI & Min-Sample Sharpe)
  // ---------------------------------------------------------------------------
  describe('6. Performance math accuracy', () => {
    it('returns volatility:null and sharpe:null when fewer than 5 return observations exist', () => {
      const accId = Number(
        running.ctx.store.db
          .prepare(
            'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(userId, '小样本波动率测试', 'simulated', 100000, 102000, nowIso(), nowIso()).lastInsertRowid
      )
      const ins = running.ctx.store.db.prepare(
        `INSERT INTO account_snapshots
          (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?)`
      )
      // 4 snapshots => 3 daily return observations (< 5)
      const vals = [100000, 101000, 100500, 102000]
      vals.forEach((v, i) => ins.run(accId, userId, daysAgoBj(4 - i), v, v, nowIso()))

      const perf = running.ctx.performance.summary(userId, accId, 'sh000300', 'ALL')
      expect(perf.volatility).toBeNull()
      expect(perf.sharpe).toBeNull()
    })

    it('filters tradeCount, sellCount, realizedPnl and winRate to the requested 7D range', () => {
      const accId = Number(
        running.ctx.store.db
          .prepare(
            'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(userId, '7D范围过滤测试', 'simulated', 100000, 99800, nowIso(), nowIso()).lastInsertRowid
      )
      const snapStmt = running.ctx.store.db.prepare(
        `INSERT INTO account_snapshots
          (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?)`
      )
      for (let i = 25; i >= 0; i--) {
        const val = i > 10 ? 90000 : 99800
        snapStmt.run(accId, userId, daysAgoBj(i), val, val, nowIso())
      }

      const tradeStmt = running.ctx.store.db.prepare(
        `INSERT INTO trades
          (account_id, user_id, order_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, strategy, reason, falsification, position_plan, traded_at, trade_date)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, 'test', 'r', 'f', 'p', ?, ?)`
      )
      const oldDate = daysAgoBj(20)
      const recentDate = daysAgoBj(2)
      // Old losing round-trip (-500)
      tradeStmt.run(accId, userId, 'sh600000', '浦发银行', 'buy', 1000, 10, 10000, 10000, -10000, 0, 0, 0, `${oldDate}T10:00:00+08:00`, oldDate)
      tradeStmt.run(accId, userId, 'sh600000', '浦发银行', 'sell', 1000, 9.5, 9500, 9500, 9500, -500, -5, 10000, `${oldDate}T14:00:00+08:00`, oldDate)
      // Recent winning round-trip (+300)
      tradeStmt.run(accId, userId, 'sz000001', '平安银行', 'buy', 1000, 10, 10000, 10000, -10000, 0, 0, 0, `${recentDate}T10:00:00+08:00`, recentDate)
      tradeStmt.run(accId, userId, 'sz000001', '平安银行', 'sell', 1000, 10.3, 10300, 10300, 10300, 300, 3, 10000, `${recentDate}T14:00:00+08:00`, recentDate)

      const allSummary = running.ctx.performance.summary(userId, accId, 'sh000300', 'ALL')
      expect(allSummary.tradeCount).toBe(4)
      expect(allSummary.sellCount).toBe(2)
      expect(allSummary.realizedPnl).toBe(-200)
      expect(allSummary.winRate).toBe(50)

      const weekSummary = running.ctx.performance.summary(userId, accId, 'sh000300', '7D')
      expect(weekSummary.tradeCount).toBe(2)
      expect(weekSummary.sellCount).toBe(1)
      expect(weekSummary.realizedPnl).toBe(300)
      expect(weekSummary.winRate).toBe(100)
    })

    it('computes maxConcentration ~1% (not 100%) for a 99% cash + 1% single equity portfolio', () => {
      const accId = Number(
        running.ctx.store.db
          .prepare(
            'INSERT INTO accounts (user_id, name, type, initial_capital, current_capital, manual_cash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(userId, '高现金集中度测试', 'real_record', 100000, 100000, 99000, nowIso(), nowIso()).lastInsertRowid
      )
      running.ctx.store.db
        .prepare(
          `INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source)
           VALUES (?, ?, 'sh600399', '示例特材', 200, 200, 5, 1000, 0, 0, ?, 'manual')`
        )
        .run(accId, userId, nowIso())

      const perf = running.ctx.performance.summary(userId, accId, 'sh000300', 'ALL')
      expect(perf.maxConcentration).toBeCloseTo(1, 1)
    })
  })

  // ---------------------------------------------------------------------------
  // 7. Brain Wikilink Extraction, Resolution, Case-Insensitive Sovereign Guards & Evidence Gate
  // ---------------------------------------------------------------------------
  describe('7. Brain wikilinks, case-insensitive Root/ guards & reflection evidence gate', () => {
    it('ignores embeds and literal arrays, resolves bare stems & stock codes, and clears target_path on softDelete()', () => {
      const vaultDir = trackTempDir('kairoden-v9-brain-')
      const dbPath = path.join(vaultDir, 'vault.db')
      const store = openStore(dbPath)
      const brain = new BrainService(store, {
        vaultPath: path.join(vaultDir, 'vault'),
        backupsDir: path.join(vaultDir, 'backups'),
        templateDir: path.join(vaultDir, 'empty-template')
      })

      try {
        brain.init()
        brain.write('identity/mindset.md', '---\ntitle: 投资心法\n---\n\n# 投资心法\n\n长期主义。\n', userId, {
          checkDuplicate: false
        })
        brain.write('facts/stocks/示例特材.md', '---\ntitle: 示例特材\ncode: sh600399\n---\n\n# 示例特材\n\n特钢龙头。\n', userId, {
          checkDuplicate: false
        })
        brain.write('insights/temp-target.md', '---\ntitle: 临时节点\n---\n\n# 临时节点\n\n即将删除。\n', userId, {
          checkDuplicate: false
        })
        brain.write(
          'insights/link-test.md',
          [
            '---',
            'title: 链接测试页',
            '---',
            '',
            '![[chart.png]]',
            "[['碳酸锂', '锂链']]",
            '参考 [[mindset]] 与 [[sh600399]] 以及 [[temp-target]]。'
          ].join('\n'),
          userId,
          { checkDuplicate: false }
        )

        brain.reindex()
        const stats = brain.stats()
        expect(stats.brokenLinks).toBe(0)

        const links = store.db
          .prepare('SELECT target, target_path FROM brain_links WHERE source_path = ? ORDER BY target ASC')
          .all('insights/link-test.md') as { target: string; target_path: string | null }[]
        const byTarget = new Map(links.map((l) => [l.target, l.target_path]))
        expect(byTarget.has('chart.png')).toBe(false)
        expect(byTarget.size).toBe(3)
        expect(byTarget.get('mindset')).toBe('identity/mindset.md')
        expect(byTarget.get('sh600399')).toBe('facts/stocks/示例特材.md')
        expect(byTarget.get('temp-target')).toBe('insights/temp-target.md')

        // Soft-deleting temp-target must immediately null out target_path in brain_links.
        brain.softDelete('insights/temp-target.md', userId, 'cleanup test')
        const afterRow = store.db
          .prepare('SELECT target_path FROM brain_links WHERE source_path = ? AND target = ?')
          .get('insights/link-test.md', 'temp-target') as { target_path: string | null }
        expect(afterRow.target_path).toBeNull()
      } finally {
        store.close()
      }
    })

    it('rejects uppercase Root/00-constitution.md across brain, sovereign guard, and evolution tools (APFS case-insensitivity protection)', async () => {
      expect(() => running.ctx.brain.write('Root/00-constitution.md', '# hijack', userId)).toThrow(/root/i)
      expect(() => running.ctx.brain.softDelete('Root/00-constitution.md', userId, 'hijack')).toThrow(/root/i)

      const sess = running.ctx.agent.createSession(userId, '越权测试', 'autonomous')
      const aideCtx = running.ctx.agent.toolContext(userId, sess.id, false, undefined, 'aide')
      expect(() => enforceSovereignGuard(aideCtx, '写入记忆', 'Root/00-constitution.md')).toThrow(/沙盒/)

      const autoCtx = running.ctx.agent.toolContext(userId, sess.id, false, undefined, 'autonomous')
      const evoBlocked = await executeTool(
        'evolve_philosophy',
        {
          target_doc: 'Root/00-constitution.md',
          trigger_type: 'self_audit',
          title: '越权测试',
          before_belief: 'a',
          after_belief: 'b',
          dialectical_reasoning: 'c',
          counterargument: 'd'
        },
        autoCtx
      )
      expect(evoBlocked.success).toBe(false)

      const cand = running.ctx.cognitive.proposeReflection({
        sourceType: 'self_audit',
        targetDoc: 'Root/00-constitution.md',
        proposedChange: '尝试越权晋升',
        rationale: '测试大小写绕过',
        evidenceRefs: ['ev-1', 'ev-2', 'ev-3']
      })
      const promBlocked = await executeTool(
        'promote_reflection',
        { id: Number(cand.id), audit_note: '测试拦截' },
        autoCtx
      )
      expect(promBlocked.success).toBe(false)
    })

    it('prevents cognitiveRepo.reviewReflection() from inflating evidence_count on duplicate refs or empty validate', () => {
      const repo = running.ctx.cognitive
      const cand1 = repo.proposeReflection({
        sourceType: 'trade',
        proposedChange: '禁止追高',
        rationale: '复盘证据验证',
        evidenceRefs: ['ev-dup-1']
      })
      const id1 = Number(cand1.id)
      expect(cand1.evidence_count).toBe(1)

      const emptyVal = repo.reviewReflection(id1, 'validate')
      expect(emptyVal.evidence_count).toBe(1)

      const blankRef = repo.reviewReflection(id1, 'validate', { addEvidenceRef: '   ' })
      expect(blankRef.evidence_count).toBe(1)

      const dupRef = repo.reviewReflection(id1, 'validate', { addEvidenceRef: 'ev-dup-1' })
      expect(dupRef.evidence_count).toBe(1)

      expect(() => repo.reviewReflection(id1, 'promote')).toThrow(/晋升闸门拦截/)

      const candEmpty = repo.proposeReflection({
        sourceType: 'trade',
        proposedChange: '空证据候选',
        rationale: '测试空 validate 不虚增',
        evidenceRefs: []
      })
      const emptyAfterValidate = repo.reviewReflection(Number(candEmpty.id), 'validate')
      expect(emptyAfterValidate.evidence_count).toBe(0)
    })
  })

  // ---------------------------------------------------------------------------
  // 8. Server API & Lifecycle Checks
  // ---------------------------------------------------------------------------
  describe('8. Server API & EADDRINUSE cleanup lifecycle checks', () => {
    it('returns { started: true } from POST /api/heartbeat/run-async', async () => {
      const hb = running.ctx.heartbeat
      const origRunNow = hb.runNow.bind(hb)
      hb.runNow = async () => ({ status: 'done' })
      try {
        const res = await fetch(`${base}/api/heartbeat/run-async`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        }).then((r) => r.json())
        expect(res.ok).toBe(true)
        expect(res.data).toEqual({ started: true })
      } finally {
        hb.runNow = origRunNow
      }
    })

    it('returns accurate pendingFeedbackCount from GET /api/cockpit for open stock_feedback rows', async () => {
      const db = running.ctx.store.db
      const baseline = await fetch(`${base}/api/cockpit`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json())
      expect(baseline.ok).toBe(true)
      const baseCount = Number(baseline.data.pendingFeedbackCount)

      const ins = db.prepare(
        'INSERT INTO stock_feedback (stock_code, stock_name, kind, content, source, status, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      ins.run('sh600399', '示例特材', 'comment', 'open 1', 'user', 'open', userId, nowIso(), nowIso())
      ins.run('sh600399', '示例特材', 'comment', 'open 2', 'user', 'open', userId, nowIso(), nowIso())
      ins.run('sh600399', '示例特材', 'comment', 'answered 1', 'user', 'answered', userId, nowIso(), nowIso())

      const after = await fetch(`${base}/api/cockpit`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json())
      expect(after.ok).toBe(true)
      expect(after.data.pendingFeedbackCount).toBe(baseCount + 2)
    })

    it('persists preventSleepWhileAutonomous via PUT /api/settings/app and returns it from GET /api/settings', async () => {
      const putRes = await fetch(`${base}/api/settings/app`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ preventSleepWhileAutonomous: true })
      }).then((r) => r.json())
      expect(putRes.ok).toBe(true)
      expect(putRes.data.preventSleepWhileAutonomous).toBe(true)

      const getRes = await fetch(`${base}/api/settings`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json())
      expect(getRes.ok).toBe(true)
      expect(getRes.data.app.preventSleepWhileAutonomous).toBe(true)
    })

    it('reports ready: true in GET /api/settings/health for a keyless http://127.0.0.1:11434/v1 local provider', async () => {
      const res = await fetch(`${base}/api/settings/health`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json())
      expect(res.ok).toBe(true)
      expect(res.data.provider).toBeTruthy()
      expect(res.data.provider.ready).toBe(true)
    })

    it('cleans up open SQLite handles when createServer encounters EADDRINUSE', async () => {
      const blocker = net.createServer()
      await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
      const occupiedPort = (blocker.address() as net.AddressInfo).port
      const collideDir = trackTempDir('kairoden-v9-eaddr-')
      const closeSpy = vi.spyOn(Store.prototype, 'close')

      try {
        await expect(createServer(makeConfig(collideDir), { port: occupiedPort })).rejects.toMatchObject({
          code: 'EADDRINUSE'
        })
        expect(closeSpy).toHaveBeenCalledTimes(1)

        // Confirm the SQLite file is cleanly unlocked and reopenable immediately.
        const reopened = openStore(path.join(collideDir, 'kairoden-markets.db'))
        expect(reopened.db.open).toBe(true)
        reopened.close()
      } finally {
        closeSpy.mockRestore()
        await new Promise<void>((resolve) => blocker.close(() => resolve()))
      }
    })
  })
})
