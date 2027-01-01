import { Router } from 'express'
import iconv from 'iconv-lite'
import { extractText } from 'unpdf'
import { AppContext } from '../context'
import { AuthedRequest, makeAuthMiddleware } from '../auth'
import { AgentEvent } from '../agent'
import { SessionMemoryMode } from '../memoryContext'
import { htmlToText } from '../tools/net'

const MAX_ATTACHMENTS = 5
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENT_TEXT = 45000
const MAX_PROMPT_ATTACHMENT_CHARS = 90000
const DEFAULT_ATTACHMENT_PROMPT = '请分析并处理我上传的附件'

function ok(res: import('express').Response, data: unknown): void {
  res.json({ ok: true, data })
}

function sessionParam(req: AuthedRequest): string {
  return String(req.params.id)
}

function decodeBase64(value: unknown): Buffer {
  let raw = String(value || '').trim()
  const dataUri = raw.match(/^data:[^;,]*;base64,(.*)$/s)
  if (dataUri) raw = dataUri[1]
  if (!raw) return Buffer.alloc(0)
  return Buffer.from(raw, 'base64')
}

function normalizeText(value: string): string {
  return value.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '')
}

function replacementCount(value: string): number {
  let count = 0
  let index = value.indexOf('\ufffd')
  while (index !== -1) {
    count++
    index = value.indexOf('\ufffd', index + 1)
  }
  return count
}

function decodeText(buf: Buffer): { text: string; encoding: string } {
  let bytes = buf
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3)
  const utf8 = bytes.toString('utf8')
  const utf8Bad = replacementCount(utf8)
  if (utf8Bad > 0) {
    const gb = iconv.decode(bytes, 'gb18030')
    const gbBad = replacementCount(gb)
    if (gbBad < utf8Bad) return { text: normalizeText(gb), encoding: 'gb18030' }
  }
  return { text: normalizeText(utf8), encoding: 'utf-8' }
}

function attachmentKind(name: string, mimeType?: string): 'pdf' | 'csv' | 'json' | 'markdown' | 'text' {
  const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || ''
  if (ext === 'pdf' || mimeType === 'application/pdf') return 'pdf'
  if (ext === 'csv' || ext === 'tsv') return 'csv'
  if (ext === 'json') return 'json'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  return 'text'
}

function truncateAttachmentText(text: string, max = MAX_ATTACHMENT_TEXT): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  let end = max
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  return { text: text.slice(0, end), truncated: true }
}

function safeAttachmentName(value: unknown): string {
  const name = String(value || '未命名附件')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || '未命名附件'
  return name.replace(/[`\r\n]/g, ' ').slice(0, 120) || '未命名附件'
}

function formatAttachments(
  attachments: { name: string; kind?: string; text: string; chars?: number; bytes?: number }[]
): string {
  let budget = MAX_PROMPT_ATTACHMENT_CHARS
  const blocks: string[] = []
  for (const attachment of attachments) {
    if (budget <= 0) break
    const text = String(attachment.text || '').trim()
    if (!text) continue
    const trimmed = text.slice(0, budget)
    budget -= trimmed.length
    const name = safeAttachmentName(attachment.name)
    const metaParts: string[] = []
    if (attachment.kind) metaParts.push(String(attachment.kind))
    if (attachment.chars != null) metaParts.push(`${Number(attachment.chars)} 字`)
    if (attachment.bytes != null) metaParts.push(`${Number(attachment.bytes)} 字节`)
    const meta = metaParts.length ? `（${metaParts.join(' · ')}）` : ''
    blocks.push(`\n\n[附件：${name}${meta}]\n\`\`\`\n${trimmed}\n\`\`\``)
  }
  return blocks.join('')
}

export function createAgentRouter(ctx: AppContext): Router {
  const r = Router()
  const auth = makeAuthMiddleware(ctx.store, ctx.secret)
  r.use(auth)

  r.post('/agent/attachments/parse', async (req: AuthedRequest, res) => {
    const body = req.body as {
      files?: Array<{ name?: string; mimeType?: string; size?: number; contentBase64?: string }>
    }
    const input = Array.isArray(body.files) ? body.files : []
    if (!input.length) throw new Error('请选择要解析的附件')
    if (input.length > MAX_ATTACHMENTS) throw new Error(`一次最多解析 ${MAX_ATTACHMENTS} 个附件`)
    const files = []
    for (const item of input) {
      const name = String(item.name || '未命名附件').trim() || '未命名附件'
      const buf = decodeBase64(item.contentBase64)
      if (!buf.length) throw new Error(`附件为空：${name}`)
      if (buf.length > MAX_ATTACHMENT_BYTES) throw new Error(`附件超过 10MB：${name}`)
      const kind = attachmentKind(name, item.mimeType)
      const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || ''
      let text = ''
      let encoding = 'utf-8'
      let pages: number | undefined
      if (kind === 'pdf') {
        const parsed = await extractText(new Uint8Array(buf), { mergePages: true })
        const rawText = Array.isArray(parsed.text) ? parsed.text.join('\n') : String(parsed.text || '')
        text = normalizeText(rawText)
        pages = parsed.totalPages
        encoding = 'pdf'
      } else if (ext === 'html' || ext === 'htm') {
        const decoded = decodeText(buf)
        text = normalizeText(htmlToText(decoded.text))
        encoding = decoded.encoding
      } else {
        const decoded = decodeText(buf)
        text = decoded.text
        encoding = decoded.encoding
      }
      const clipped = truncateAttachmentText(text)
      files.push({
        name,
        kind,
        bytes: buf.length,
        chars: clipped.text.length,
        encoding,
        preview: clipped.text.slice(0, 260),
        text: clipped.text,
        truncated: clipped.truncated,
        ...(pages != null ? { pages } : {})
      })
    }
    ok(res, { files, attachments: files, count: files.length })
  })

  r.get('/agent/sessions', (req: AuthedRequest, res) => {
    const rawScope = String(req.query.scope || 'all')
    const scope = ['human', 'heartbeat', 'backfill', 'all'].includes(rawScope) ? rawScope : 'all'
    const listSessions = ctx.agent.sessions as (userId: number, scope?: string) => Record<string, unknown>[]
    ok(res, listSessions(req.user!.id, scope))
  })

  r.get('/agent/sessions/counts', (req: AuthedRequest, res) => {
    const db = ctx.store.db
    const count = (sql: string): number => {
      const row = db.prepare(sql).get(req.user!.id) as { n?: number } | undefined
      return Number(row?.n || 0)
    }
    const human = count(
      "SELECT COUNT(*) AS n FROM agent_sessions WHERE user_id = ? AND status <> 'deleted' AND COALESCE(mode, '') <> 'heartbeat' AND title NOT LIKE '补录%'"
    )
    const heartbeat = count(
      "SELECT COUNT(*) AS n FROM agent_sessions WHERE user_id = ? AND status <> 'deleted' AND COALESCE(mode, '') = 'heartbeat'"
    )
    const backfill = count(
      "SELECT COUNT(*) AS n FROM agent_sessions WHERE user_id = ? AND status <> 'deleted' AND COALESCE(mode, '') <> 'heartbeat' AND title LIKE '补录%'"
    )
    ok(res, { human, heartbeat, backfill, total: human + heartbeat + backfill })
  })

  r.post('/agent/sessions', (req: AuthedRequest, res) => {
    const mode = req.body?.mode as SessionMemoryMode | undefined
    ok(res, ctx.agent.createSession(req.user!.id, String(req.body?.title || '新会话'), mode || 'autonomous'))
  })

  r.patch('/agent/sessions/:id', (req: AuthedRequest, res) => {
    const id = sessionParam(req)
    if (req.body?.title) ctx.agent.renameSession(req.user!.id, id, String(req.body.title))
    if (req.body?.mode) ctx.agent.setSessionMode(req.user!.id, id, req.body.mode as SessionMemoryMode)
    ok(res, ctx.agent.session(req.user!.id, id))
  })

  r.delete('/agent/sessions/:id', (req: AuthedRequest, res) => {
    ctx.agent.deleteSession(req.user!.id, sessionParam(req))
    ok(res, { deleted: true })
  })

  r.get('/agent/sessions/:id/messages', (req: AuthedRequest, res) => {
    const id = sessionParam(req)
    const session = ctx.agent.session(req.user!.id, id)
    ok(res, {
      session,
      messages: ctx.agent.messages(req.user!.id, id),
      todos: ctx.agent.todos(req.user!.id, id),
      running: ctx.agent.isRunning(id),
      liveState: ctx.agent.getLiveSnapshot(id)
    })
  })

  r.post('/agent/sessions/:id/stop', (req: AuthedRequest, res) => {
    const stopped = ctx.agent.stop(req.user!.id, sessionParam(req))
    ok(res, { stopped })
  })

  r.post('/agent/sessions/:id/compact', async (req: AuthedRequest, res) => {
    ok(res, await ctx.agent.compact(req.user!.id, sessionParam(req)))
  })

  r.post('/agent/sessions/:id/stream', async (req: AuthedRequest, res) => {
    const id = sessionParam(req)
    const body = req.body as {
      content?: string
      mode?: SessionMemoryMode
      attachments?: Array<{ name: string; kind?: string; text: string; chars?: number; bytes?: number }>
    }
    const attachments = Array.isArray(body.attachments)
      ? body.attachments.filter((a) => a && typeof a.text === 'string' && a.text.trim())
      : []
    if (attachments.length > MAX_ATTACHMENTS) throw new Error(`一次最多附加 ${MAX_ATTACHMENTS} 个附件`)
    let totalAttachmentBytes = 0
    for (const a of attachments) {
      const approxBytes = Math.max(Number(a.bytes) || 0, Buffer.byteLength(a.text, 'utf8'))
      if (approxBytes > MAX_ATTACHMENT_BYTES) throw new Error(`附件超过 10MB：${safeAttachmentName(a.name)}`)
      totalAttachmentBytes += approxBytes
    }
    if (totalAttachmentBytes > MAX_ATTACHMENTS * MAX_ATTACHMENT_BYTES) {
      throw new Error('附件总大小超过限制')
    }
    let content = String(body.content || '').trim()
    if (!content && attachments.length) content = DEFAULT_ATTACHMENT_PROMPT
    if (!content) throw new Error('消息为空')
    const input = attachments.length ? `${content}${formatAttachments(attachments)}` : content
    ctx.agent.session(req.user!.id, id)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    let clientClosed = false
    let terminalSent = false
    const send = (e: AgentEvent): void => {
      if (e.type === 'done' || e.type === 'error') {
        if (terminalSent) return
        terminalSent = true
      }
      if (clientClosed || res.writableEnded) return
      try {
        res.write(`data: ${JSON.stringify(e)}\n\n`)
      } catch {
        clientClosed = true
      }
    }
    const heartbeat = setInterval(() => {
      if (clientClosed || res.writableEnded) return
      try {
        res.write(': ping\n\n')
      } catch {
        clientClosed = true
      }
    }, 15000)
    // Closing the SSE connection (e.g. route change) must NOT abort the backend run;
    // explicit cancellation happens only via POST /agent/sessions/:id/stop.
    res.on('close', () => {
      clientClosed = true
    })
    try {
      const result = await ctx.agent.run({
        userId: req.user!.id,
        sessionId: id,
        input,
        mode: body.mode,
        emit: send
      })
      send({
        type: 'done',
        sessionId: id,
        status: result.status,
        text: result.text,
        usage: result.usage,
        meta: { toolCount: result.toolCount, artifacts: result.artifacts, persisted: true }
      })
    } catch (e) {
      send({ type: 'error', sessionId: id, error: (e as Error).message })
    } finally {
      clearInterval(heartbeat)
      if (!res.writableEnded) res.end()
    }
  })

  r.get('/agent/sessions/:id/stream', (req: AuthedRequest, res) => {
    const id = sessionParam(req)
    ctx.agent.session(req.user!.id, id)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    let closed = false
    const send = (e: AgentEvent): void => {
      if (closed || res.writableEnded) return
      try {
        res.write(`data: ${JSON.stringify(e)}\n\n`)
      } catch {
        closed = true
      }
    }
    const running = ctx.agent.isRunning(id)
    const liveState = ctx.agent.getLiveSnapshot(id)
    send({
      type: 'status',
      sessionId: id,
      status: running ? 'running' : 'idle',
      meta: {
        running,
        reasoningText: liveState?.reasoningText || '',
        streamText: liveState?.streamText || '',
        liveState
      }
    })
    if (!running) {
      send({ type: 'done', sessionId: id, meta: { alreadyFinished: true } })
      res.end()
      return
    }
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return
      try {
        res.write(': ping\n\n')
      } catch {
        closed = true
      }
    }, 15000)
    const cleanup = (): void => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      unsubscribe()
      if (!res.writableEnded) res.end()
    }
    const unsubscribe = ctx.agent.subscribe(id, (ev) => {
      send(ev)
      if (ev.type === 'done' || ev.type === 'error') cleanup()
    })
    res.on('close', cleanup)
  })

  r.get('/agent/sessions/:id/events', (req: AuthedRequest, res) => {
    const id = sessionParam(req)
    ctx.agent.session(req.user!.id, id)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    let closed = false
    const send = (e: AgentEvent): void => {
      if (closed || res.writableEnded) return
      try {
        res.write(`data: ${JSON.stringify(e)}\n\n`)
      } catch {
        closed = true
      }
    }
    const running = ctx.agent.isRunning(id)
    const liveState = ctx.agent.getLiveSnapshot(id)
    const liveMeta = {
      running,
      liveState,
      reasoningText: liveState?.reasoningText || '',
      streamText: liveState?.streamText || ''
    }
    send({ type: 'snapshot', sessionId: id, meta: liveMeta })
    send({
      type: 'status',
      sessionId: id,
      status: running ? 'running' : 'idle',
      meta: liveMeta
    })
    if (!running) {
      send({ type: 'done', sessionId: id, meta: { alreadyFinished: true } })
      res.end()
      return
    }
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return
      try {
        res.write(': ping\n\n')
      } catch {
        closed = true
      }
    }, 15000)
    const cleanup = (): void => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      unsubscribe()
      if (!res.writableEnded) res.end()
    }
    const unsubscribe = ctx.agent.subscribe(id, (ev) => {
      send(ev)
      if (ev.type === 'done' || ev.type === 'error') {
        cleanup()
      }
    })
    res.on('close', cleanup)
  })

  r.post('/agent/sessions/:id/messages', async (req: AuthedRequest, res) => {
    const body = req.body as { content?: string }
    const content = String(body.content || '').trim()
    if (!content) throw new Error('消息为空')
    const result = await ctx.agent.run({
      userId: req.user!.id,
      sessionId: sessionParam(req),
      input: content
    })
    ok(res, result)
  })

  r.get('/agent/sessions/:id/tool-calls', (req: AuthedRequest, res) => {
    const id = sessionParam(req)
    ctx.agent.session(req.user!.id, id)
    ok(
      res,
      ctx.store.db.prepare('SELECT * FROM agent_tool_calls WHERE session_id = ? ORDER BY id DESC LIMIT 200').all(id)
    )
  })

  r.get('/agent/approvals', (req: AuthedRequest, res) => {
    ok(res, ctx.agent.listApprovals(req.user!.id, String(req.query.status || 'pending')))
  })

  r.post('/agent/approvals/:id', async (req: AuthedRequest, res) => {
    const id = Number(req.params.id)
    const approve = req.body?.approve !== false && req.body?.status !== 'rejected'
    ok(res, await ctx.agent.decideApproval(req.user!.id, id, approve, String(req.body?.comment || '')))
  })

  r.get('/agent/todos', (req: AuthedRequest, res) => {
    const sessionId = String(req.query.sessionId || '')
    if (!sessionId) {
      ok(res, [])
      return
    }
    ok(res, ctx.agent.todos(req.user!.id, sessionId))
  })

  return r
}
