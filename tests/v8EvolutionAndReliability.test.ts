import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createServer, RunningServer } from '../src/server/server'
import { parseRateLimitResetMs, RateLimitError } from '../src/server/llm'
import { classifyFailure } from '../src/server/rhythm'
import { buildMemoryContext } from '../src/server/memoryContext'
import { executeTool } from '../src/server/tools'
import { nowIso, today } from '../src/server/util'

describe('v8 heartbeat reliability, dialectical philosophy evolution, living memory & gzip storage archiver', () => {
  const tempDirs: string[] = []
  let running: RunningServer
  let base = ''
  let token = ''
  let userId = 0

  beforeAll(async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairoden-v8-'))
    tempDirs.push(dataDir)
    const resourcesDir = path.resolve(process.cwd(), 'resources')
    running = await createServer(
      {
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
        appVersion: '3.2.0-test',
        isDev: false
      },
      { port: 0 }
    )
    base = running.url
    const setup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        password: 'v8-test-password-1234',
        displayName: '测试官',
        dataMode: 'fresh',
        loadBrain: true
      })
    }).then((r) => r.json())
    expect(setup.ok).toBe(true)
    token = setup.data.token
    userId = setup.data.user.id
  }, 60000)

  afterAll(async () => {
    await running.close()
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
  })

  it('parses 429 rate-limit reset durations, classifies failures, respects suspend, and never marks failed phases done', async () => {
    const parsed = parseRateLimitResetMs(
      new Headers(),
      '{"type":"error","error":{"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached (5-hour, resets in 21m)."}}'
    )
    expect(parsed.retryAfterMs).toBe(21 * 60_000)
    expect(parsed.resetLabel).toContain('21')

    const err = new RateLimitError('429 limit', 21 * 60_000, '21 分钟')
    const cls = classifyFailure(err.message, err)
    expect(cls.failureKind).toBe('rate_limit')
    expect(cls.retryAfterMs).toBe(21 * 60_000)
    expect(classifyFailure('运行超时（已超过执行时间上限）').failureKind).toBe('timeout')
    expect(classifyFailure('fetch failed ECONNRESET').failureKind).toBe('network')

    // PowerMonitor suspend/resume state
    running.ctx.heartbeat.setSuspended(true)
    expect(running.ctx.heartbeat.isSuspended()).toBe(true)
    expect((running.ctx.heartbeat.state(userId) as any).suspended).toBe(true)
    running.ctx.heartbeat.setSuspended(false)
    expect(running.ctx.heartbeat.isSuspended()).toBe(false)

    // Verify failed phase does NOT mark phase done in heartbeat_state.last_phase_dates
    const origRun = running.ctx.agent.run.bind(running.ctx.agent)
    const origScan = running.ctx.intelRadar.scanUniverse.bind(running.ctx.intelRadar)
    running.ctx.intelRadar.scanUniverse = async () => ({
      scannedCodes: [],
      macroWires: [],
      ingestedA: 0,
      filteredNoise: 0,
      duplicates: 0,
      errors: []
    })
    running.ctx.agent.run = async (opts) => ({
      text: '（运行超时中止）',
      toolCount: 0,
      artifacts: [],
      usage: { input: 0, output: 0 },
      sessionId: opts.sessionId,
      status: 'error',
      error: '运行超时（已超过执行时间上限）'
    })
    try {
      const res = await running.ctx.heartbeat.rhythm.executePhase({
        userId,
        phase: 'pre_market',
        trigger: 'schedule'
      })
      expect(res.status).toBe('error')
      expect(res.failureKind).toBe('timeout')
      const stateRow = running.ctx.store.db
        .prepare('SELECT last_phase_dates FROM heartbeat_state WHERE user_id = ?')
        .get(userId) as { last_phase_dates?: string } | undefined
      const doneMap = JSON.parse(stateRow?.last_phase_dates || '{}')
      expect(doneMap.pre_market).not.toBe(today())

      // Empty failed heartbeat session must be archived_empty so it doesn't clutter human sessions
      const sessRow = running.ctx.store.db
        .prepare('SELECT status FROM agent_sessions WHERE id = ?')
        .get(res.sessionId) as { status: string }
      expect(sessRow.status).toBe('archived_empty')

      // Health diagnostics reflect timeout failure
      const health = running.ctx.heartbeat.healthDiagnostics(userId)
      expect(health.error7d).toBeGreaterThanOrEqual(1)
      expect(health.byReason.timeout).toBeGreaterThanOrEqual(1)
    } finally {
      running.ctx.agent.run = origRun
      running.ctx.intelRadar.scanUniverse = origScan
    }
  })

  it('supports dialectical philosophy evolution on mindset.md with snapshots, cross-mode living memory injection, rollback, and aide guard', async () => {
    const sess = running.ctx.agent.createSession(userId, '思想辩论测试', 'autonomous')
    const toolCtx = running.ctx.agent.toolContext(userId, sess.id, false, undefined, 'autonomous')

    const seedMindset =
      '---\ntype: identity\ntitle: 投资心法\nupdated: 2026-12-01\n---\n\n# 投资心法\n\n必须精确设定每只持仓的固定百分比目标，超配即机械减仓。保持纪律，定期复盘验证。'
    running.ctx.brain.write('identity/mindset.md', seedMindset, userId, { mode: 'replace' })
    const originalMindset = running.ctx.brain.read('identity/mindset.md').body

    // 1. Evolve identity/mindset.md after mentor debate + counterargument
    const evoRes = await executeTool(
      'evolve_philosophy',
      {
        target_doc: 'identity/mindset.md',
        trigger_type: 'mentor_debate',
        title: '低位埋伏与参照比例的朦胧美学',
        before_belief: '必须精确设定每只持仓的固定百分比目标，超配即机械减仓',
        after_belief: '低位埋伏耐得住两三年过山车，仓位以大致比例作参照系，永不作机械扳机，涨起后如藤壶跟随趋势离场',
        dialectical_reasoning:
          '与导师 近期两轮深度交锋，结合示例特材、示例车企、示例材料、示例电子四例月线复盘，确认精确小数点规则反复漂移而朦胧参照从未出错。',
        counterargument:
          '若完全不做风险边界约束可能陷入价值陷阱，因此仍须保留单只≤30%、持仓≤7只、现金≥10%三条硬线与基本面证伪线。',
        personality_shift: '从机械精细化偏执转向更具耐心的低位长线潜伏人格',
        evidence_refs: ['journal/diary/2026/12/2026-12-16.md'],
        append_section: '在低位潜伏周期中，接受 ±20–30% 正常震荡；以参照比例表达分量而不作机械扳机，待主升浪确立后再跟随趋势分批离场。'
      },
      toolCtx
    )
    expect(evoRes.success).not.toBe(false)
    const evoId = Number((evoRes.data as any)?.id)
    expect(evoId).toBeGreaterThan(0)
    const archivePath = String((evoRes.data as any)?.archive_path || '')
    expect(archivePath).toContain('identity/evolution-history/')

    // Verify mindset.md actually evolved AND snapshot preserves original
    const evolvedMindset = running.ctx.brain.read('identity/mindset.md').body
    expect(evolvedMindset).toContain('低位埋伏与参照比例的朦胧美学')
    expect(running.ctx.brain.read(archivePath).body).toContain(originalMindset.slice(0, 80))

    // 2. Internalize mentor insight from autonomous mode (not limited to mentor mode!)
    const mentorRes = await executeTool(
      'internalize_mentor_insight',
      {
        user_insight: '低位埋伏耐得住两三年过山车，仓位给大致比例作参照而不是机械扳机',
        ai_stance: 'partial',
        ai_response: '完全吸收低位埋伏与参照比例原则；同时独立补充 EPS 驱动与价格周期股的区分及失败样本 1:1 配对防幸存者偏差。',
        consensus_principle: '低位埋伏 + 大致比例仅作参照不做扳机 + 藤壶式趋势离场 + 历史类比必配失败样本',
        evidence_used: ['journal/diary/2026/12/2026-12-16.md']
      },
      toolCtx
    )
    expect(mentorRes.success).not.toBe(false)
    expect(running.ctx.brain.read('system/mentor-principles.md').body).toContain('低位埋伏')

    // 3. Autonomous L1 reflection update + evidence-gated promotion + rollback
    const propRes = await executeTool(
      'propose_reflection',
      {
        source_type: 'mentor',
        target_doc: 'identity/rules.md',
        proposed_change: '仓位条款三分法：证伪线/硬红线/参照比例（禁止占比触发机械减仓）',
        rationale: '纠正前期过矫，保留参照比例判断分量',
        evidence_refs: ['ev-1']
      },
      toolCtx
    )
    const refId = Number((propRes.data as any)?.id)
    expect(refId).toBeGreaterThan(0)

    // Promote must fail when evidence_count < 3
    const earlyPromote = await executeTool('promote_reflection', { id: refId, audit_note: '测试不足3条' }, toolCtx)
    expect(earlyPromote.success).toBe(false)

    // Add 2 more independent evidences -> evidence_count = 3
    const updRes = await executeTool(
      'update_reflection',
      { id: refId, add_evidence_refs: ['ev-2', 'ev-3'], status: 'validated' },
      toolCtx
    )
    expect(updRes.success).not.toBe(false)
    expect(Number((updRes.data as any)?.evidence_count)).toBeGreaterThanOrEqual(3)

    // Verify living memory injects evolved philosophy, mentor principles, AND reflection content in HEARTBEAT mode!
    const memHeartbeat = buildMemoryContext(running.ctx.brain, running.ctx.store, {
      mode: 'heartbeat',
      userId
    })
    expect(memHeartbeat.text).toContain('低位埋伏与参照比例的朦胧美学')
    expect(memHeartbeat.text).toContain('仓位条款三分法')
    expect(memHeartbeat.text).toContain('低位埋伏 + 大致比例仅作参照')

    // Promote reflection autonomously now that evidence >= 3
    running.ctx.brain.write('identity/rules.md', '---\ntype: identity\ntitle: 投资纪律\nupdated: 2026-12-01\n---\n\n# 投资纪律\n\n- 保持纪律\n', userId, { mode: 'replace' })
    const rulesBefore = running.ctx.brain.read('identity/rules.md').body
    const promRes = await executeTool('promote_reflection', { id: refId, audit_note: '实证满3条自主晋升' }, toolCtx)
    expect(promRes.success).not.toBe(false)
    expect(running.ctx.brain.read('identity/rules.md').body).toContain('仓位条款三分法')

    // Rollback both philosophy evolution and promoted reflection via HTTP API!
    const rbPhil = await fetch(`${base}/api/cognitive/philosophy-evolutions/${evoId}/rollback`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(rbPhil.ok).toBe(true)
    expect(rbPhil.data.status).toBe('rolled_back')
    expect(running.ctx.brain.read('identity/mindset.md').body).not.toContain('低位埋伏与参照比例的朦胧美学')

    const rbRef = await fetch(`${base}/api/cognitive/reflections/${refId}/rollback`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(rbRef.ok).toBe(true)
    expect(running.ctx.brain.read('identity/rules.md').body.trim()).toBe(rulesBefore.trim())

    // 4. Aide sandbox must strictly block all new evolution tools!
    const aideCtx = running.ctx.agent.toolContext(userId, sess.id, false, undefined, 'aide')
    for (const toolName of ['evolve_philosophy', 'promote_reflection', 'update_reflection', 'internalize_mentor_insight']) {
      const blocked = await executeTool(toolName, {}, aideCtx)
      expect(blocked.success).toBe(false)
    }
  })

  it('separates human vs heartbeat sessions and gzip-archives old backups & heartbeat tool payloads without losing data', async () => {
    const humanSess = running.ctx.agent.createSession(userId, '和导师聊选股心法', 'autonomous')
    const hbOld = running.ctx.agent.createSession(userId, '深度投研脉冲 · 2026-11-01 10:00', 'heartbeat')
    const hbEmpty = running.ctx.agent.createSession(userId, '深度投研脉冲 · 2026-11-02 10:00', 'heartbeat')
    const backfillSess = running.ctx.agent.createSession(userId, '补录 · 2026-11-24 收盘', 'autonomous')

    const oldIso = '2026-11-01T10:00:00+08:00'
    running.ctx.store.db.prepare('UPDATE agent_sessions SET created_at = ?, updated_at = ? WHERE id IN (?, ?)').run(oldIso, oldIso, hbOld.id, hbEmpty.id)

    // Populate big tool payload on old heartbeat AND on human session (human must NEVER be compacted!)
    const bigPayload = 'A'.repeat(4000)
    running.ctx.store.db
      .prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)')
      .run(hbOld.id, 'user', 'heartbeat prompt', oldIso)
    running.ctx.store.db
      .prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)')
      .run(hbOld.id, 'tool', bigPayload, oldIso)
    running.ctx.store.db
      .prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)')
      .run(hbOld.id, 'assistant', '核心结论保留', oldIso)
    running.ctx.store.db
      .prepare('INSERT INTO agent_tool_calls (session_id, name, args, result, status, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(hbOld.id, 'inspect_stock', '{}', bigPayload, 'ok', 120, oldIso)

    running.ctx.store.db
      .prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)')
      .run(hbEmpty.id, 'user', 'empty failed heartbeat', oldIso)

    running.ctx.store.db
      .prepare('INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)')
      .run(humanSess.id, 'user', '我的投资心法原文', oldIso)
    running.ctx.store.db
      .prepare('INSERT INTO agent_tool_calls (session_id, name, args, result, status, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(humanSess.id, 'inspect_stock', '{}', bigPayload, 'ok', 100, oldIso)

    // Verify /api/agent/sessions?scope=human hides heartbeat and backfill sessions!
    const humanRes = await fetch(`${base}/api/agent/sessions?scope=human`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(humanRes.ok).toBe(true)
    const humanIds = humanRes.data.map((s: any) => s.id)
    expect(humanIds).toContain(humanSess.id)
    expect(humanIds).not.toContain(hbOld.id)
    expect(humanIds).not.toContain(backfillSess.id)

    const countsRes = await fetch(`${base}/api/agent/sessions/counts`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json())
    expect(countsRes.ok).toBe(true)
    expect(countsRes.data.human).toBeGreaterThanOrEqual(1)
    expect(countsRes.data.heartbeat).toBeGreaterThanOrEqual(2)
    expect(countsRes.data.backfill).toBeGreaterThanOrEqual(1)

    // Create 3 synthetic upgrade backups with explicit distinct mtimes so compressOldBackups keeps newest 1 raw and gzips older 2
    const bDir = running.ctx.config.paths.backupsDir
    fs.mkdirSync(bDir, { recursive: true })
    const dummyContent = Buffer.from('SQLite backup test payload '.repeat(2000))
    const old1 = path.join(bDir, 'pre-v0.1.0-alpha.1-upgrade.db')
    const old2 = path.join(bDir, 'pre-v0.1.0-beta.1-upgrade.db')
    const newest = path.join(bDir, 'pre-v0.1.0-beta.2-upgrade.db')
    const nowSec = Math.floor(Date.now() / 1000)
    fs.writeFileSync(old1, dummyContent)
    fs.utimesSync(old1, nowSec - 300, nowSec - 300)
    fs.writeFileSync(old2, dummyContent)
    fs.utimesSync(old2, nowSec - 200, nowSec - 200)
    fs.writeFileSync(newest, dummyContent)
    fs.utimesSync(newest, nowSec - 10, nowSec - 10)

    const maintRes = await fetch(`${base}/api/storage/maintenance`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ vacuum: false })
    }).then((r) => r.json())
    expect(maintRes.ok).toBe(true)

    // Verify older upgrade backups are gzipped & readable while newest remains raw
    expect(fs.existsSync(newest)).toBe(true)
    expect(fs.existsSync(`${old1}.gz`)).toBe(true)
    expect(fs.existsSync(old1)).toBe(false)
    expect(fs.existsSync(`${old2}.gz`)).toBe(true)
    expect(fs.existsSync(old2)).toBe(false)
    const unzipped = zlib.gunzipSync(fs.readFileSync(`${old1}.gz`))
    expect(unzipped.equals(dummyContent)).toBe(true)

    // Verify old heartbeat tool payload was compacted in DB AND gzip-archived on disk, while human session stayed intact!
    const compactedTool = running.ctx.store.db
      .prepare('SELECT result FROM agent_tool_calls WHERE session_id = ?')
      .get(hbOld.id) as { result: string }
    expect(compactedTool.result.length).toBeLessThan(500)
    expect(compactedTool.result).toContain('已压缩归档')

    const humanTool = running.ctx.store.db
      .prepare('SELECT result FROM agent_tool_calls WHERE session_id = ?')
      .get(humanSess.id) as { result: string }
    expect(humanTool.result.length).toBe(4000)

    // Verify empty failed heartbeat was archived_empty
    const emptyRow = running.ctx.store.db
      .prepare('SELECT status FROM agent_sessions WHERE id = ?')
      .get(hbEmpty.id) as { status: string }
    expect(emptyRow.status).toBe('archived_empty')

    // Verify gzip archive files exist under archives/sessions/
    const archiveDir = path.join(running.ctx.config.paths.dataRoot, 'archives', 'sessions')
    const gzFiles = fs.readdirSync(archiveDir).filter((f) => f.endsWith('.jsonl.gz'))
    expect(gzFiles.length).toBeGreaterThanOrEqual(1)
  }, 20000)
})
