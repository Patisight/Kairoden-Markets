import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BrainService } from '../src/server/brain'
import { CognitiveRepository } from '../src/server/cognitiveRepo'
import { Store } from '../src/server/db'
import { MemoryConsolidationService } from '../src/server/memoryConsolidation'
import { buildMemoryContext } from '../src/server/memoryContext'
import { MentorService } from '../src/server/mentor'
import { PerformanceService } from '../src/server/performance'
import { classifyFailure } from '../src/server/rhythm'
import { executeTool, toolSpecs } from '../src/server/tools'
import { enforceSovereignGuard, ToolContext } from '../src/server/tools/types'
import { safeRelativePath } from '../src/server/util'

const tempDirs: string[] = []

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairoden-v11-'))
  tempDirs.push(dir)
  const store = new Store(path.join(dir, 'test.db'))
  const brain = new BrainService(store, {
    vaultPath: path.join(dir, 'brain'),
    backupsDir: path.join(dir, 'backups'),
    templateDir: path.join(dir, 'tpl')
  })
  try {
    brain.init()
  } catch (e) {
    store.close()
    throw e
  }
  const now = new Date().toISOString()
  store.db
    .prepare(
      "INSERT INTO users (username, password_hash, role, status, display_name, created_at) VALUES ('tester', 'hash', 'admin', 'active', 'Tester', ?)"
    )
    .run(now)
  const userId = 1
  const cognitive = new CognitiveRepository(store)
  const mentor = new MentorService(store, brain)
  const performance = new PerformanceService(store)
  const memoryConsolidation = new MemoryConsolidationService(store, brain, cognitive)
  return { dir, store, brain, userId, cognitive, mentor, performance, memoryConsolidation }
}

function makeCtx(env: ReturnType<typeof makeEnv>, extra: Partial<ToolContext> = {}): ToolContext {
  return {
    store: env.store,
    market: {} as ToolContext['market'],
    trading: {} as ToolContext['trading'],
    performance: env.performance,
    brain: env.brain,
    userId: env.userId,
    sessionId: 'sess-v11',
    cognitive: env.cognitive,
    mentor: env.mentor,
    memoryConsolidation: env.memoryConsolidation,
    ...extra
  }
}

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!
    try {
      fs.rmSync(d, { recursive: true, force: true })
    } catch {
      /* ignore Windows handle race during cleanup */
    }
  }
})

describe('v11 autonomous longevity regression suite', () => {
  it('classifies rate_limit safely (no stock code false positive, 24h cap) and detects ERR_INTERNET_DISCONNECTED', () => {
    expect(classifyFailure('正在研究 600429 三元股份 基本面').failureKind).toBe('other')
    const capped = classifyFailure('HTTP 429 rate limit resets in 99 days')
    expect(capped.failureKind).toBe('rate_limit')
    expect(capped.retryAfterMs).toBe(24 * 3600_000)
    expect(classifyFailure('net::ERR_INTERNET_DISCONNECTED').failureKind).toBe('network')
  })

  it('normalizes ./ prefixes, rejects Windows illegal chars, and closes aide sandbox bypasses', () => {
    expect(safeRelativePath('./root/00-constitution.md')).toBe('root/00-constitution.md')
    expect(() => safeRelativePath('insights/bad:name.md')).toThrow(/非法字符/)
    expect(() => safeRelativePath('insights/trailing.')).toThrow(/点或空格/)

    const env = makeEnv()
    try {
      const aideCtx = makeCtx(env, { sessionMode: 'aide' })
      expect(() => enforceSovereignGuard(aideCtx, '写入', './root/00-constitution.md')).toThrow(/沙盒/)
      expect(() => enforceSovereignGuard(aideCtx, '写入', './identity/rules.md')).toThrow(/沙盒/)
      expect(() => enforceSovereignGuard(aideCtx, '写入', 'knowledge/sectors/_radar.md')).toThrow(/沙盒/)
      expect(() => enforceSovereignGuard(aideCtx, '写入', 'insights/aide/report.md')).not.toThrow()

      const specs = toolSpecs(aideCtx).map((t) => t.name)
      expect(specs).not.toContain('memory_archive_section')
      expect(specs).not.toContain('consolidate_memory')
      const roSpecs = toolSpecs(makeCtx(env, { readOnly: true })).map((t) => t.name)
      expect(roSpecs).not.toContain('todo_write')
      expect(() => env.brain.write('./root/00-constitution.md', 'hack', env.userId)).toThrow(/root/)
    } finally {
      env.store.close()
    }
  })

  it('handles oversized record_retrospective cleanly without leaving orphan files', async () => {
    const env = makeEnv()
    try {
      const ctx = makeCtx(env)
      const longText = '复盘内容'.repeat(400)
      const res1 = await executeTool(
        'record_retrospective',
        {
          title: '超长复盘回归测试',
          period: '2026-12-27',
          decisions: longText,
          outcomes: longText,
          lessons: longText
        },
        ctx
      )
      expect(res1.success).not.toBe(false)
      const res2 = await executeTool(
        'record_retrospective',
        {
          title: '超长复盘回归测试',
          period: '2026-12-27',
          decisions: longText,
          outcomes: longText,
          lessons: longText
        },
        ctx
      )
      expect(res2.success).not.toBe(false)
      const rows = env.store.db.prepare("SELECT * FROM case_memories WHERE attribution_type = 'retrospective'").all()
      expect(rows).toHaveLength(2)
    } finally {
      env.store.close()
    }
  })

  it('subtracts positive withdraw cash_flows when computing TWR series', () => {
    const env = makeEnv()
    try {
      const now = new Date().toISOString()
      const acc = Number(
        env.store.db
          .prepare(
            "INSERT INTO accounts (user_id, name, type, initial_capital, status, created_at, updated_at) VALUES (1, 'Sim', 'simulated', 100000, 'active', ?, ?)"
          )
          .run(now, now).lastInsertRowid
      )
      env.store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at) VALUES (?, 1, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?)'
        )
        .run(acc, '2026-12-01', 100000, 100000, now)
      env.store.db
        .prepare(
          'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, created_at) VALUES (?, 1, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?)'
        )
        .run(acc, '2026-12-02', 80000, 80000, now)
      env.store.db
        .prepare("INSERT INTO cash_flows (account_id, user_id, date, amount, kind, created_at) VALUES (?, 1, '2026-12-02', 20000, 'withdraw', ?)")
        .run(acc, now)
      const pts = env.performance.series(1, acc)
      expect(pts).toHaveLength(2)
      expect(pts[1].netFlow).toBe(-20000)
      expect(Math.abs(pts[1].twr)).toBeLessThan(0.05)
      expect(Math.abs(pts[1].dailyRet)).toBeLessThan(0.05)
    } finally {
      env.store.close()
    }
  })

  it('indexes archive bodies in FTS5 and injects newest living rules from the tail', () => {
    const env = makeEnv()
    try {
      env.brain.write(
        'journal/archive/test-2026-12.md',
        '---\ntype: archive\ntitle: 归档测试\nupdated: 2026-12-27\n---\n\n' + '模板头内容。'.repeat(60) + '\n独特归档关键词：Kairoden长河量子回测',
        env.userId,
        { mode: 'create', checkDuplicate: false }
      )
      const hits = env.brain.search('Kairoden长河量子回测', 5)
      expect(hits.some((h) => h.path === 'journal/archive/test-2026-12.md')).toBe(true)

      env.brain.write(
        'identity/rules.md',
        '---\ntype: identity\ntitle: 行为准则\nupdated: 2026-12-27\n---\n\n# 规则\n\n' + '旧条目占位。'.repeat(900) + '\n\n## 2026-12-27 最新晋升铁律：必须核对扣非增速',
        env.userId,
        { mode: 'replace', checkDuplicate: false }
      )
      const mem = buildMemoryContext(env.brain, env.store, { budgetTokens: 32000, mode: 'autonomous', cognitive: env.cognitive, userId: env.userId })
      expect(mem.text).toContain('必须核对扣非增速')
    } finally {
      env.store.close()
    }
  })

  it('deduplicates reflection evidence refs and blocks philosophy docs in promote_reflection', async () => {
    const env = makeEnv()
    try {
      const ref = env.cognitive.proposeReflection({
        sourceType: 'manual',
        targetDoc: 'identity/rules.md',
        proposedChange: '测试去重证据门槛',
        rationale: '避免重复证据绕过',
        evidenceRefs: ['ev-1', 'ev-1', 'ev-1']
      })
      expect(Number(ref.evidence_count)).toBe(1)
      const ctx = makeCtx(env)
      const blocked = await executeTool('promote_reflection', { id: ref.id, audit_note: '测试拦截' }, ctx)
      expect(blocked.success).toBe(false)

      const refPhil = env.cognitive.proposeReflection({
        sourceType: 'manual',
        targetDoc: 'identity/philosophy.md',
        proposedChange: '试图越权修改哲学文档',
        rationale: '测试拦截',
        evidenceRefs: ['ev-1', 'ev-2', 'ev-3']
      })
      const blockedPhil = await executeTool('promote_reflection', { id: refPhil.id, audit_note: '测试哲学拦截' }, ctx)
      expect(blockedPhil.success).toBe(false)
      expect(blockedPhil.text).toContain('evolve_philosophy')
    } finally {
      env.store.close()
    }
  })

  it('preserves original mentor_dialogues row as superseded instead of overwriting', () => {
    const env = makeEnv()
    try {
      const first = env.mentor.recordExchange({
        sessionId: 'sess-m',
        userInsight: '原始导师观点',
        aiStance: 'partial',
        aiResponse: '原始AI回应',
        evidenceUsed: ['ev-a'],
        adoptAsPrinciple: false,
        userId: env.userId
      })
      const revised = env.mentor.internalizeInsight({
        sessionId: 'sess-m',
        userInsight: '修订后导师观点',
        aiStance: 'agree',
        aiResponse: '修订后独立核验回应',
        evidenceUsed: ['ev-b'],
        supersedeDialogueId: Number(first.id),
        userId: env.userId
      })
      expect(Number(revised.id)).not.toBe(Number(first.id))
      const oldRow = env.store.db.prepare('SELECT status, user_insight FROM mentor_dialogues WHERE id = ?').get(first.id) as {
        status: string
        user_insight: string
      }
      expect(oldRow.status).toBe('superseded')
      expect(oldRow.user_insight).toBe('原始导师观点')
    } finally {
      env.store.close()
    }
  })
})
