import { normalizeCode } from '../market'
import { AgendaService, cleanTaskType } from '../agenda'
import { PortfolioPlan, readPortfolioPlan } from '../memoryContext'
import { nowIso, round, safeRelativePath, today } from '../util'
import {
  beijingNow,
  cognitiveOf,
  enforceSovereignGuard,
  evolutionOf,
  firstSimAccount,
  isValidYmd,
  mentorOf,
  optStr,
  str,
  ToolDef
} from './types'

function agendaOf(ctx: import('./types').ToolContext): AgendaService {
  return ctx.agenda || new AgendaService(ctx.store)
}

const PHILOSOPHY_DOCS = [
  'identity/mindset.md',
  'identity/philosophy.md',
  'identity/thinking.md',
  'identity/identity.md'
] as const

function evolutionSnapshotName(targetDoc: string): string {
  const base = targetDoc.split('/').pop()!.replace(/\.md$/i, '') || 'doc'
  return base.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '-').slice(0, 40) || 'doc'
}

function readBrainRaw(brain: import('./types').ToolContext['brain'], rel: string): string | null {
  try {
    return brain.read(rel).raw
  } catch {
    return null
  }
}

function defaultIdentitySkeleton(targetDoc: string, title: string): string {
  const base = targetDoc.split('/').pop()!.replace(/\.md$/i, '') || 'identity'
  const label = title.trim() || base
  return `---\ntype: identity\ntitle: ${label}\nupdated: ${today()}\n---\n\n# ${label}\n`
}

/**
 * Save a full pre-change snapshot of target_doc under identity/evolution-history/
 * so every philosophy/personality/rule evolution is reversible with one click.
 */
function saveEvolutionSnapshot(
  ctx: import('./types').ToolContext,
  targetDoc: string,
  currentRaw: string
): string {
  const safeName = evolutionSnapshotName(targetDoc)
  let stamp = Date.now()
  for (let attempt = 0; attempt < 20; attempt++) {
    const archivePath = `identity/evolution-history/${today()}-${stamp}-${safeName}.md`
    try {
      ctx.brain.write(archivePath, currentRaw, ctx.userId, { mode: 'create', checkDuplicate: false })
      return archivePath
    } catch (e) {
      if (!/已存在|不允许覆盖/.test((e as Error).message || '')) throw e
      stamp += 1
    }
  }
  throw new Error('无法生成唯一的历史快照路径')
}

interface UpcomingPlanSlot {
  at: string
  label: string
  phase?: string
  focus?: string
}

function normalizeUpcomingPlan(raw: unknown): UpcomingPlanSlot[] {
  const arr = Array.isArray(raw) ? raw : []
  const cutoff = Date.now() - 5 * 60_000
  const out: UpcomingPlanSlot[] = []
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const t = Date.parse(String(rec.at || ''))
    if (!Number.isFinite(t) || t <= cutoff) continue
    const slot: UpcomingPlanSlot = {
      at: new Date(t).toISOString(),
      label: String(rec.label || '计划唤醒').slice(0, 200)
    }
    if (rec.phase) slot.phase = String(rec.phase).slice(0, 40)
    if (rec.focus) slot.focus = String(rec.focus).slice(0, 4000)
    out.push(slot)
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, 12)
}

export const cognitiveTools: ToolDef[] = [
  {
    name: 'todo_write',
    description: '为当前会话建立/更新任务清单（3–8 项为宜），状态实时显示给用户。',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }
            },
            required: ['content', 'status']
          }
        }
      },
      required: ['items']
    },
    write: true,
    handler: (ctx, args) => {
      const items = (args.items as { content: string; status: string }[]) || []
      if (!items.length || items.length > 12) throw new Error('任务清单需 1–12 项')
      ctx.store.tx(() => {
        ctx.store.db.prepare('DELETE FROM todos WHERE session_id = ? AND user_id = ?').run(ctx.sessionId, ctx.userId)
        const ins = ctx.store.db.prepare(
          'INSERT INTO todos (session_id, user_id, content, status, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        const now = nowIso()
        items.forEach((it, i) => ins.run(ctx.sessionId, ctx.userId, String(it.content).slice(0, 500), it.status || 'pending', i, now, now))
      })
      return { text: `任务清单已更新：${items.length} 项`, data: items }
    }
  },
  {
    name: 'schedule_heartbeat',
    description:
      '安排下一次自主心跳的时间、原因与计划，并可一次性登记未来多段自主节律（upcoming_plan）。协查模式禁止。',
    parameters: {
      type: 'object',
      properties: {
        at: { type: 'string', description: 'ISO 时间，如 2026-12-03T09:10:00+08:00' },
        after_minutes: { type: 'number', description: '相对当前的分分钟数，可替代 at' },
        reason: { type: 'string' },
        plan: { type: 'string' },
        upcoming_plan: {
          type: 'array',
          description: '未来多段节律计划（最多保留 12 条未来计划）',
          items: {
            type: 'object',
            properties: {
              at: { type: 'string', description: 'ISO 时间' },
              label: { type: 'string' },
              focus: { type: 'string' },
              phase: { type: 'string' }
            },
            required: ['at', 'label']
          }
        }
      },
      required: []
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '修改唤醒调度')
      const rawPlan = Array.isArray(args.upcoming_plan) ? (args.upcoming_plan as Record<string, unknown>[]) : []
      const firstPlannedAt = rawPlan.length ? Date.parse(String(rawPlan[0]?.at || '')) : NaN
      let t: number
      if (args.at != null && String(args.at).trim()) t = Date.parse(String(args.at))
      else if (args.after_minutes != null && Number.isFinite(Number(args.after_minutes))) {
        t = Date.now() + Math.max(0, Number(args.after_minutes)) * 60_000
      } else if (Number.isFinite(firstPlannedAt)) t = firstPlannedAt
      else throw new Error('时间无效：需要提供 at、after_minutes 或 upcoming_plan')
      if (!Number.isFinite(t)) throw new Error('时间无效')
      if (t < Date.now() - 60000) throw new Error('下一次唤醒时间不能在过去')
      const firstFocus = rawPlan.length ? optStr(rawPlan[0].focus, 4000).trim() : ''
      const reason = optStr(args.reason, 500).trim() || optStr(rawPlan[0]?.label, 500).trim() || '自主计划唤醒'
      const plan = optStr(args.plan, 4000).trim() || firstFocus || null
      const nextWakeAt = new Date(t).toISOString()
      ctx.store.db
        .prepare(
          'INSERT INTO heartbeat_state (user_id, next_wake_at, next_reason, next_plan) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET next_wake_at = excluded.next_wake_at, next_reason = excluded.next_reason, next_plan = excluded.next_plan'
        )
        .run(ctx.userId, nextWakeAt, reason, plan)
      // If the autonomous agent itself is healthy enough to schedule a wake,
      // clear any stale billing/rate_limit cooldown so the planned wake fires.
      try {
        ctx.store.db.prepare('DELETE FROM app_meta WHERE key = ?').run(`heartbeat_backoff_${ctx.userId}`)
      } catch {
        /* best-effort backoff clear */
      }
      const planKey = `heartbeat.plan.${ctx.userId}`
      const existing = ctx.store.getSetting<unknown>(planKey, [])
      const slots = normalizeUpcomingPlan([...(Array.isArray(existing) ? existing : []), ...rawPlan])
      if (slots.length || (Array.isArray(existing) && existing.length)) {
        ctx.store.setSetting(planKey, slots)
      }
      return {
        text: `下一次唤醒：${new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}｜${reason}${plan ? `｜计划：${plan}` : ''}${slots.length ? `｜未来计划 ${slots.length} 段` : ''}`,
        data: { nextWakeAt, nextReason: reason, nextPlan: plan, at: new Date(t).toISOString(), plan, upcomingPlan: slots }
      }
    }
  },
  {
    name: 'delegate_subagent',
    description:
      '派一个只读专家子代理执行专项调研（行业贝塔/公司阿尔法/公告催化剂/红队证伪/核验/记忆检索）。最多运行 12 步，返回带出处素材。',
    parameters: {
      type: 'object',
      properties: {
        role: {
          type: 'string',
          enum: ['industry_beta', 'company_alpha', 'catalyst_notice', 'redteam', 'verify', 'memory', 'research']
        },
        task: { type: 'string' },
        extra: { type: 'string' }
      },
      required: ['role', 'task']
    },
    handler: async (ctx, args) => {
      if (!ctx.subagent) throw new Error('子代理不可用（未配置模型）')
      const text = await ctx.subagent(String(args.role), str(args.task, 'task', 8000), optStr(args.extra, 8000))
      return { text, data: { role: args.role } }
    }
  },
  {
    name: 'delegate_parallel_research',
    description:
      '【并发多视角投研】一次可派出 2–6 个专业只读子代理（如 industry_beta + company_alpha + catalyst_notice + redteam），按最多 2 路受控并发执行并在结束后按序汇总返回。做深度个股/赛道调研首选它。',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              role: {
                type: 'string',
                enum: ['industry_beta', 'company_alpha', 'catalyst_notice', 'redteam', 'verify', 'memory', 'research']
              },
              task: { type: 'string' },
              extra: { type: 'string' }
            },
            required: ['role', 'task']
          }
        }
      },
      required: ['tasks']
    },
    handler: async (ctx, args) => {
      const rawTasks = (args.tasks as { role: string; task: string; extra?: string }[]) || []
      if (!rawTasks.length || rawTasks.length > 6) throw new Error('并行子代理数量需 1–6 个')
      if (ctx.subagentsParallel) {
        const res = await ctx.subagentsParallel(rawTasks)
        const formatted = res
          .map(
            (r, i) =>
              `### [${i + 1}] ${r.role} (${r.ok ? '完成' : '失败'} · ${(r.durationMs / 1000).toFixed(1)}s)\n${r.ok ? r.output : r.error || r.output}`
          )
          .join('\n\n---\n\n')
        const anyOk = res.some((r) => r.ok)
        return { text: formatted, data: res, ...(anyOk ? {} : { success: false }) }
      }
      if (!ctx.subagent) throw new Error('子代理不可用（未配置模型）')
      const settled = await Promise.allSettled(
        rawTasks.map(async (t) => {
          const started = Date.now()
          const out = await ctx.subagent!(t.role, t.task, t.extra)
          const isErr = out.startsWith('（子代理执行异常：')
          return {
            role: t.role,
            task: t.task,
            ok: !isErr,
            output: out,
            durationMs: Date.now() - started
          }
        })
      )
      const mapped = settled.map((s, i) =>
        s.status === 'fulfilled'
          ? s.value
          : { role: rawTasks[i].role, task: rawTasks[i].task, ok: false, output: String(s.reason), durationMs: 0 }
      )
      const anyOk = mapped.some((r) => r.ok)
      return {
        text: mapped.map((r, i) => `### [${i + 1}] ${r.role}\n${r.output}`).join('\n\n---\n\n'),
        data: mapped,
        ...(anyOk ? {} : { success: false })
      }
    }
  },
  {
    name: 'update_thesis',
    description:
      '【L2 核心台账更新】创建或修订个股投资逻辑（写入 theses_meta + 自动记录 thesis_revisions 变更原因与证据路径）。target_pct 是可选的观察上限（默认 0），请勿用于机械再平衡；仓位思路请优先用评级（核心/持有/观察）+ update_position_plan 表达。协查模式下禁止调用。',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        name: { type: 'string' },
        track_beta: { type: 'string', description: '行业贝塔：空间、增速、生命周期阶段' },
        moat_alpha: { type: 'string', description: '公司阿尔法：商业模式、竞争力与主业纯度' },
        valuation_ruler: { type: 'string', description: '估值标尺：PE/PB/现金流区间及安全边际' },
        rating: { type: 'string', enum: ['核心', '持有', '观察', '警惕', '回避'] },
        status: { type: 'string', enum: ['active', 'watchlist', 'archived'] },
        key_catalysts: { type: 'string' },
        falsifiers: { type: 'string', description: '具体可证伪的否定条件（禁止空话）' },
        target_pct: {
          type: 'number',
          description:
            '可选观察上限（默认 0），仅作参考，不用于机械再平衡（不要超一点就减、低一点就加）；仓位思路优先用评级 + update_position_plan。'
        },
        change_type: { type: 'string', enum: ['init', 'fact', 'earnings', 'peer', 'omission', 'mentor'] },
        reason: { type: 'string', description: '为什么修改或初始化？引用具体数据/公告' },
        evidence_paths: { type: 'array', items: { type: 'string' } },
        brain_path: { type: 'string' }
      },
      required: ['code', 'change_type', 'reason']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '修改核心标认知台账')
      const code = normalizeCode(str(args.code, 'code'))
      const cog = cognitiveOf(ctx)
      const prev = cog.getThesis(code)
      const fallbackPath = `theses/${optStr(args.name, 40) || code}.md`
      const rawBrainPath = optStr(args.brain_path, 200).trim()
      let brainPath: string
      if (rawBrainPath) {
        let norm: string
        try {
          norm = safeRelativePath(rawBrainPath)
        } catch (e) {
          throw new Error(`brain_path 非法：${(e as Error).message}`)
        }
        if (!norm.startsWith('theses/')) throw new Error('brain_path 必须位于 theses/ 目录下，禁止越界或目录穿越')
        if (!norm.endsWith('.md')) throw new Error('brain_path 必须指向 .md 文件')
        brainPath = norm
      } else if (prev?.brain_path) {
        try {
          const norm = safeRelativePath(prev.brain_path)
          brainPath = norm.startsWith('theses/') && norm.endsWith('.md') ? norm : fallbackPath
        } catch {
          brainPath = fallbackPath
        }
      } else {
        brainPath = fallbackPath
      }
      const falsifiers = args.falsifiers != null ? String(args.falsifiers).trim() : undefined
      const effectiveFalsifiers = falsifiers !== undefined ? falsifiers : prev?.falsifiers || ''
      if (!effectiveFalsifiers.trim()) throw new Error('投资逻辑必须写明非空的可证伪条件（falsifiers）')
      if (falsifiers !== undefined && falsifiers.length < 4) throw new Error('falsifiers 过短，必须具体可证伪')
      const { thesis, revised } = cog.upsertThesis({
        code,
        name: args.name ? String(args.name) : undefined,
        trackBeta: args.track_beta != null ? String(args.track_beta) : undefined,
        moatAlpha: args.moat_alpha != null ? String(args.moat_alpha) : undefined,
        valuationRuler: args.valuation_ruler != null ? String(args.valuation_ruler) : undefined,
        rating: args.rating ? String(args.rating) : undefined,
        status: args.status ? String(args.status) : undefined,
        keyCatalysts: args.key_catalysts != null ? String(args.key_catalysts) : undefined,
        falsifiers,
        targetPct: args.target_pct != null ? Number(args.target_pct) : undefined,
        brainPath,
        changeType: String(args.change_type) as 'init' | 'fact' | 'earnings' | 'peer' | 'omission' | 'mentor',
        reason: str(args.reason, 'reason', 1000),
        evidencePaths: (args.evidence_paths as string[]) || [],
        sessionId: ctx.sessionId
      })
      const md = `---\ntype: thesis\ncode: ${thesis.code}\nname: ${thesis.name}\nrating: ${thesis.rating}\nversion: ${thesis.version}\nupdated: ${today()}\ntags: [标的台账, ${thesis.name}, ${thesis.rating}]\n---\n\n# ${thesis.name}（${thesis.code}）｜评级：${thesis.rating}（v${thesis.version}）\n\n- **行业贝塔**：${thesis.track_beta || '待补'}\n- **公司阿尔法**：${thesis.moat_alpha || '待补'}\n- **估值标尺**：${thesis.valuation_ruler || '待补'}\n- **关键催化**：${thesis.key_catalysts || '待补'}\n- **核心证伪线**：${thesis.falsifiers || '待补'}\n- **目标仓位上限**：${thesis.target_pct || 0}%\n- **最近变更（${args.change_type}）**：${String(args.reason)}\n`
      try {
        ctx.brain.write(thesis.brain_path, md, ctx.userId, { mode: 'replace', checkDuplicate: false })
      } catch (e) {
        throw new Error(`投资逻辑已入库，但 Brain 写入失败（${thesis.brain_path}）：${(e as Error).message}`)
      }
      ctx.store.audit(ctx.userId, 'thesis.upsert', { code, rating: thesis.rating, version: thesis.version, revised })
      return { text: JSON.stringify({ revised, thesis }, null, 2), data: { revised, thesis } }
    }
  },
  {
    name: 'get_position_plan',
    description:
      '读取当前「组合仓位计划」（定性：立场/现金节奏/板块聚焦/仓位哲学/备注）以及事实层面的组合暴露（股票仓位%、现金%、持仓自然权重与评级档位）。仅陈述事实，不做任何偏离度警告。',
    parameters: {
      type: 'object',
      properties: { account_id: { type: 'number' } },
      required: []
    },
    handler: async (ctx, args) => {
      const plan = readPortfolioPlan(ctx.store, ctx.userId)
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      let exposure: Record<string, unknown> | null = null
      try {
        const r = await ctx.trading.enrichPositions(ctx.userId, accountId)
        const a = r.account
        const total = Number(a.totalAssets || 0)
        const equityPct = total > 0 ? round((Number(a.marketValue || 0) / total) * 100, 2) : 0
        const cashPct = total > 0 ? round((Number(a.cash || 0) / total) * 100, 2) : 0
        const cog = cognitiveOf(ctx)
        const positions = a.positions.map((p) => {
          const thesis = cog.getThesis(p.code)
          return {
            code: p.code,
            name: p.name || p.code,
            quantity: p.quantity,
            avgCost: p.avg_cost,
            price: p.price,
            marketValue: p.market_value,
            weight: total > 0 ? round((Number(p.market_value || 0) / total) * 100, 2) : 0,
            equityWeight:
              Number(a.marketValue || 0) > 0
                ? round((Number(p.market_value || 0) / Number(a.marketValue)) * 100, 2)
                : 0,
            unrealizedPnl: p.unrealized_pnl,
            unrealizedPnlPct: p.unrealized_pnl_pct,
            tier: thesis?.rating || '未评级'
          }
        })
        exposure = {
          accountId,
          accountName: a.name,
          totalAssets: total,
          cash: a.cash,
          cashPct,
          equityPct,
          positionCount: positions.length,
          positions
        }
      } catch {
        exposure = null
      }
      const out = { plan, exposure }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'update_position_plan',
    description:
      '记录/更新 AI 对组合的定性仓位计划：立场(stance)、现金节奏(cash_guidance)、板块聚焦(sector_focus)、仓位哲学(sizing_philosophy)、备注(notes)。这是组合层面的柔性思路，不锁定任何个股固定百分比；协查模式禁止。',
    parameters: {
      type: 'object',
      properties: {
        stance: { type: 'string', description: '整体立场，如进攻/防守/均衡/等待' },
        cash_guidance: { type: 'string', description: '现金比例与加仓节奏的定性想法' },
        sector_focus: { type: 'string', description: '当前聚焦或回避的板块/主线' },
        sizing_philosophy: { type: 'string', description: '仓位分配哲学（动态、机会驱动）' },
        notes: { type: 'string', description: '其他补充说明' }
      },
      required: []
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '更新组合仓位计划')
      const prev = readPortfolioPlan(ctx.store, ctx.userId)
      const pick = (snake: string, camel: string, fallback: string): string => {
        const raw = args[snake] !== undefined ? args[snake] : args[camel]
        return raw !== undefined ? optStr(raw, 4000).trim() : fallback
      }
      const plan: PortfolioPlan = {
        stance: pick('stance', 'stance', prev?.stance || ''),
        cashGuidance: pick('cash_guidance', 'cashGuidance', prev?.cashGuidance || ''),
        sectorFocus: pick('sector_focus', 'sectorFocus', prev?.sectorFocus || ''),
        sizingPhilosophy: pick('sizing_philosophy', 'sizingPhilosophy', prev?.sizingPhilosophy || ''),
        notes: pick('notes', 'notes', prev?.notes || ''),
        updatedAt: nowIso(),
        updatedBy: 'agent'
      }
      if (
        !plan.stance &&
        !plan.cashGuidance &&
        !plan.sectorFocus &&
        !plan.sizingPhilosophy &&
        !plan.notes
      ) {
        throw new Error('至少填写一项仓位计划内容')
      }
      ctx.store.setSetting(`portfolio.plan.${ctx.userId}`, plan)
      ctx.store.audit(ctx.userId, 'portfolio.plan.update', { source: 'agent' })
      return { text: `组合仓位计划已更新：${plan.stance || plan.sizingPhilosophy || plan.notes || '已记录'}`, data: plan }
    }
  },
  {
    name: 'propose_reflection',
    description:
      '【L1 证据门控反思】当从交易/复盘中发现需要调整规则（identity/rules.md 或投资方法）时，先登记候选修改；系统需累积 ≥3 条独立实证后方能晋升，防止被单次波动带偏。',
    parameters: {
      type: 'object',
      properties: {
        source_type: { type: 'string', enum: ['trade', 'prediction', 'weekly', 'monthly', 'mentor'] },
        target_doc: { type: 'string', description: '默认 identity/rules.md' },
        proposed_change: { type: 'string', description: '拟新增或修订的具体规则内容' },
        rationale: { type: 'string', description: '提出理由与触发场景' },
        evidence_refs: { type: 'array', items: { type: 'string' }, description: '支持的病例/交割单/记忆路径' }
      },
      required: ['source_type', 'proposed_change', 'rationale']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '提交规则演进候选')
      const targetDoc = args.target_doc ? String(args.target_doc) : 'identity/rules.md'
      const proposedChange = str(args.proposed_change, 'proposed_change', 4000)
      const duplicate = ctx.store.db
        .prepare(
          "SELECT * FROM reflection_candidates WHERE target_doc = ? AND proposed_change = ? AND status IN ('draft', 'validated', 'pending') ORDER BY id DESC LIMIT 1"
        )
        .get(targetDoc, proposedChange) as Record<string, unknown> | undefined
      if (duplicate) {
        return {
          text: `已有相同的待处理反思候选 #${duplicate.id}（状态：${duplicate.status}），本次不重复登记`,
          data: duplicate
        }
      }
      const created = cognitiveOf(ctx).proposeReflection({
        sourceType: str(args.source_type, 'source_type'),
        targetDoc,
        proposedChange,
        rationale: str(args.rationale, 'rationale', 4000),
        evidenceRefs: (args.evidence_refs as string[]) || [],
        sessionId: ctx.sessionId
      })
      return { text: `反思候选已登记 #${created.id}（状态：draft，需 ≥3 条独立实证或导师确认后方可晋升 L1 规则）`, data: created }
    }
  },
  {
    name: 'update_reflection',
    description:
      '【L1 反思修订与补证】修订一条反思候选的拟议规则/依据，或追加独立实证引用（自动去重并重算 evidence_count）；也可将过时候选标记为 superseded/rejected。用于修正过度纠偏的草案或为晋升收集 ≥3 条独立证据。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '反思候选 ID' },
        proposed_change: { type: 'string', description: '修订后的拟议规则内容' },
        rationale: { type: 'string', description: '修订后的提出理由' },
        add_evidence_refs: {
          type: 'array',
          items: { type: 'string' },
          description: '新增的独立实证引用（病例/交割单/记忆路径），重复项自动去重'
        },
        status: {
          type: 'string',
          enum: ['draft', 'validated', 'superseded', 'rejected'],
          description: '可选：更新候选状态'
        }
      },
      required: ['id']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '修订规则演进候选')
      const id = Number(args.id)
      if (!Number.isFinite(id) || id <= 0) throw new Error('参数 id 无效')
      const patch: {
        proposedChange?: string
        rationale?: string
        addEvidenceRefs?: string[]
        status?: 'draft' | 'validated' | 'superseded' | 'rejected'
      } = {}
      if (args.proposed_change !== undefined) patch.proposedChange = str(args.proposed_change, 'proposed_change', 4000)
      if (args.rationale !== undefined) patch.rationale = str(args.rationale, 'rationale', 4000)
      if (args.add_evidence_refs !== undefined) {
        if (!Array.isArray(args.add_evidence_refs)) throw new Error('add_evidence_refs 必须是字符串数组')
        patch.addEvidenceRefs = (args.add_evidence_refs as unknown[]).map((x) => String(x ?? '').trim()).filter(Boolean)
      }
      if (args.status !== undefined) {
        patch.status = String(args.status) as 'draft' | 'validated' | 'superseded' | 'rejected'
      }
      const updated = cognitiveOf(ctx).updateReflection(id, patch)
      ctx.store.audit(ctx.userId, 'reflection.update', {
        id,
        status: updated.status,
        evidenceCount: updated.evidence_count
      })
      return {
        text: `反思候选 #${updated.id} 已更新（状态：${updated.status}，累计实证 ${updated.evidence_count} 条${Number(updated.evidence_count) >= 3 ? '，已达标可调用 promote_reflection' : ''}）`,
        data: updated
      }
    }
  },
  {
    name: 'promote_reflection',
    description:
      '【L1 自主晋升】当反思候选已累积 ≥3 条独立实证且经由你复盘确认后，直接晋升写入 identity/ 下的方法论/纪律文档（如 identity/rules.md）；写入前自动保存 identity/evolution-history 完整快照，可一键回滚。禁止写入 root/* 或 identity/mindset.md（心法演化请用 evolve_philosophy）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '反思候选 ID' },
        audit_note: { type: 'string', description: '本次自主晋升的审计说明（必填：为何证据已足够、边界条件是什么）' }
      },
      required: ['id', 'audit_note']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '自主晋升 L1 规则')
      const id = Number(args.id)
      if (!Number.isFinite(id) || id <= 0) throw new Error('参数 id 无效')
      const auditNote = str(args.audit_note, 'audit_note', 2000)
      const row = ctx.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as
        | {
            id: number
            target_doc: string | null
            proposed_change: string
            rationale: string
            evidence_count: number
            evidence_refs: string | null
            status: string
          }
        | undefined
      if (!row) throw new Error('反思候选不存在')
      if (row.status === 'promoted') {
        throw new Error(`反思候选 #${id} 已处于 promoted 状态；如需重新演进请先回滚`)
      }
      const targetDocRaw = String(row.target_doc || 'identity/rules.md').replace(/\\/g, '/').replace(/^\/+/, '')
      const targetLower = targetDocRaw.toLowerCase()
      if (targetLower === 'root' || targetLower.startsWith('root/')) {
        throw new Error('root 根部层为平台宪法，严格只读，禁止晋升写入')
      }
      let targetDoc: string
      try {
        targetDoc = safeRelativePath(targetDocRaw)
      } catch (e) {
        throw new Error(`target_doc 非法：${(e as Error).message}`)
      }
      const normLower = targetDoc.toLowerCase()
      if (
        !normLower.startsWith('identity/') ||
        !normLower.endsWith('.md') ||
        (PHILOSOPHY_DOCS as readonly string[]).includes(normLower) ||
        normLower.startsWith('identity/evolution-history/')
      ) {
        throw new Error(
          'promote_reflection 仅可晋升到 identity/ 下的 L1 方法论/纪律文档（如 identity/rules.md）；mindset/philosophy/thinking/identity 等深层演进请用 evolve_philosophy，evolution-history 与 root/* 永远只读'
        )
      }
      let evidenceRefs: string[] = []
      try {
        const parsed = JSON.parse(row.evidence_refs || '[]')
        if (Array.isArray(parsed)) {
          evidenceRefs = [...new Set(parsed.map((item) => String(item || '').trim()).filter(Boolean))]
        }
      } catch {
        evidenceRefs = []
      }
      const count = evidenceRefs.length
      if (count < 3) {
        throw new Error(
          `规则晋升闸门拦截：反思候选 #${id} 去重后仅有 ${count} 条独立实证（需 ≥3 条独立交易/记分卡/病例证据）。请先调用 update_reflection 补充独立 evidence_refs，再重试 promote_reflection。`
        )
      }
      const existingRaw = readBrainRaw(ctx.brain, targetDoc)
      const baseRaw = existingRaw !== null ? existingRaw : defaultIdentitySkeleton(targetDoc, '')
      const archivePath = saveEvolutionSnapshot(ctx, targetDoc, baseRaw)
      const entry = `## ${today()} · 经实证晋升规则 (#${row.id})\n- **规则内容**：${row.proposed_change}\n- **依据与来源**：${row.rationale}（累计实证 ${count} 条）\n- **证据索引**：${evidenceRefs.length ? evidenceRefs.join('；') : '—'}\n- **审计备注**：${auditNote}\n- **晋升前快照**：${archivePath}（可一键回滚）\n`
      const nextRaw = `${baseRaw.replace(/\s*$/, '')}\n\n${entry}`.replace(/\s*$/, '') + '\n'
      ctx.brain.write(targetDoc, nextRaw, ctx.userId, { mode: 'replace', checkDuplicate: false })
      const promoted = cognitiveOf(ctx).promoteReflectionAutonomous(id, {
        archivePath,
        auditNote,
        allowBelowThreshold: false
      })
      ctx.store.audit(ctx.userId, 'reflection.promote', {
        id,
        targetDoc,
        archivePath,
        evidenceCount: count,
        auditNote
      })
      return {
        text: `反思候选 #${id} 已通过实证门槛（${count} 条）晋升并写入 ${targetDoc}；已保存晋升前快照 ${archivePath}（可一键回滚）`,
        data: promoted
      }
    }
  },
  {
    name: 'evolve_philosophy',
    description:
      '【心法/哲学/人格自主演进】经充分人机辩论、跨案例实证综合或自省审计并完成反方红队质询后，演进 identity/mindset.md、identity/philosophy.md、identity/thinking.md 或 identity/identity.md。必须写清 before/after 信念、辩证推演与独立反方质询；系统自动保存演进前完整快照到 identity/evolution-history 并可一键回滚。root/* 永远只读，严禁因单日 K 线噪声调用。',
    parameters: {
      type: 'object',
      properties: {
        target_doc: {
          type: 'string',
          enum: ['identity/mindset.md', 'identity/philosophy.md', 'identity/thinking.md', 'identity/identity.md']
        },
        trigger_type: { type: 'string', enum: ['mentor_debate', 'empirical_synthesis', 'self_audit'] },
        title: { type: 'string', description: '本次思想演进的标题' },
        before_belief: { type: 'string', description: '演进前的信念/偏好/人格取向' },
        after_belief: { type: 'string', description: '演进后的信念/偏好/人格取向' },
        dialectical_reasoning: { type: 'string', description: '辩证推演过程（至少 20 字，写清证据、正反交锋与为何更新）' },
        counterargument: { type: 'string', description: '独立反方/红队质询及你的回应（至少 15 字，不允许走过场）' },
        personality_shift: { type: 'string', description: '可选：投资人格、风险偏好、决策气质的变化' },
        evidence_refs: { type: 'array', items: { type: 'string' }, description: '支撑本次演进的病例/研究/辩论/记忆路径' },
        append_section: { type: 'string', description: '追加到目标文档的 Markdown 正文（清晰表达新的信念/方法论，不会删除原文）' }
      },
      required: [
        'target_doc',
        'trigger_type',
        'title',
        'before_belief',
        'after_belief',
        'dialectical_reasoning',
        'counterargument'
      ]
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '演进投资哲学与人格')
      const rawTarget = str(args.target_doc, 'target_doc', 200)
      const rawLower = rawTarget.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
      if (rawLower === 'root' || rawLower.startsWith('root/')) {
        throw new Error('root 根部层为平台宪法，严格只读，禁止演进')
      }
      let targetDoc: string
      try {
        targetDoc = safeRelativePath(rawTarget)
      } catch (e) {
        throw new Error(`target_doc 非法：${(e as Error).message}`)
      }
      if (!(PHILOSOPHY_DOCS as readonly string[]).includes(targetDoc.toLowerCase())) {
        throw new Error(
          `evolve_philosophy 仅支持演进以下文档：${PHILOSOPHY_DOCS.join('、')}（root/* 永远只读；L1 规则晋升请用 promote_reflection）`
        )
      }
      const triggerType = str(args.trigger_type, 'trigger_type', 60)
      if (!['mentor_debate', 'empirical_synthesis', 'self_audit'].includes(triggerType)) {
        throw new Error('trigger_type 无效：须为 mentor_debate / empirical_synthesis / self_audit')
      }
      const title = str(args.title, 'title', 160)
      const beforeBelief = str(args.before_belief, 'before_belief', 4000)
      const afterBelief = str(args.after_belief, 'after_belief', 4000)
      const dialecticalReasoning = str(args.dialectical_reasoning, 'dialectical_reasoning', 8000)
      if (dialecticalReasoning.length < 20) {
        throw new Error('dialectical_reasoning 至少需要 20 字，请写清完整的辩证推演过程')
      }
      const counterargument = str(args.counterargument, 'counterargument', 6000)
      if (counterargument.length < 15) {
        throw new Error('counterargument 至少需要 15 字，请写出独立反方/红队对本次演进的最强质疑及回应')
      }
      const personalityShift = optStr(args.personality_shift, 2000).trim()
      const evidenceRefs = Array.isArray(args.evidence_refs)
        ? (args.evidence_refs as unknown[]).map((x) => String(x ?? '').trim()).filter(Boolean)
        : []
      const appendSection = optStr(args.append_section, 12000).trim() || afterBelief
      const existingRaw = readBrainRaw(ctx.brain, targetDoc)
      const baseRaw = existingRaw !== null ? existingRaw : defaultIdentitySkeleton(targetDoc, title)
      const archivePath = saveEvolutionSnapshot(ctx, targetDoc, baseRaw)
      const section = `## ${today()} · 思想演进：${title}\n\n- **目标文档**：${targetDoc}\n- **触发方式**：${triggerType}\n- **演进前信念**：${beforeBelief}\n- **演进后信念**：${afterBelief}\n- **辩证推演**：${dialecticalReasoning}\n- **独立反方/红队质询**：${counterargument}${personalityShift ? `\n- **人格与偏好演进**：${personalityShift}` : ''}\n- **证据索引**：${evidenceRefs.length ? evidenceRefs.join('；') : '—'}\n- **演进前快照**：${archivePath}（可在系统一键回滚）\n\n${appendSection.trim()}\n`
      const nextRaw = `${baseRaw.replace(/\s*$/, '')}\n\n${section}`.replace(/\s*$/, '') + '\n'
      ctx.brain.write(targetDoc, nextRaw, ctx.userId, { mode: 'replace', checkDuplicate: false })
      const evolution = cognitiveOf(ctx).recordPhilosophyEvolution({
        targetDoc,
        triggerType,
        title,
        beforeBelief,
        afterBelief,
        dialecticalReasoning,
        counterargument,
        personalityShift: personalityShift || null,
        evidenceRefs,
        archivePath,
        sessionId: ctx.sessionId
      })
      ctx.store.audit(ctx.userId, 'philosophy.evolve', {
        id: evolution.id,
        targetDoc,
        triggerType,
        title,
        archivePath
      })
      return {
        text: `思想演进已记录 #${evolution.id}：${targetDoc} · ${title}（触发：${triggerType}；已保存演进前快照 ${archivePath}，可一键回滚）`,
        data: evolution
      }
    }
  },
  {
    name: 'list_philosophy_evolutions',
    description: '查看历史思想/哲学/人格演进记录（包含 before/after 信念、辩证推演、反方质询、快照路径与回滚状态）。',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'active/rolled_back/superseded，可省略' },
        limit: { type: 'number', description: '默认 20，最多 100' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const status = optStr(args.status, 40).trim()
      const limit = Math.max(1, Math.min(100, Number(args.limit || 20)))
      const rows = cognitiveOf(ctx).listPhilosophyEvolutions(status, limit)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'add_prediction',
    description: '登记一条可证伪的前瞻预判（含验证日期 verify_by 与证伪条件），到期将自动提醒结算。',
    parameters: {
      type: 'object',
      properties: {
        target_code: { type: 'string' },
        target_name: { type: 'string' },
        claim: { type: 'string' },
        verify_metric: { type: 'string' },
        falsify_condition: { type: 'string' },
        verify_by: { type: 'string', description: 'YYYY-MM-DD' }
      },
      required: ['claim', 'verify_by', 'falsify_condition']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '登记预测记分卡')
      const verifyBy = str(args.verify_by, 'verify_by', 20)
      if (!isValidYmd(verifyBy)) throw new Error('verify_by 必须是有效的 YYYY-MM-DD 日期')
      const item = cognitiveOf(ctx).addPrediction({
        createdDate: ctx.asOf || today(),
        targetCode: args.target_code ? String(args.target_code) : undefined,
        targetName: args.target_name ? String(args.target_name) : undefined,
        claim: str(args.claim, 'claim', 1000),
        verifyMetric: args.verify_metric ? String(args.verify_metric) : undefined,
        falsifyCondition: str(args.falsify_condition, 'falsify_condition', 1000),
        verifyBy
      })
      return { text: `前瞻预判已登记 #${item.id}（验收日 ${item.verify_by}）`, data: item }
    }
  },
  {
    name: 'resolve_prediction',
    description: '对到期或已触发证伪的前瞻预判结算核销（命中/落空/过期/作废），计入认知准确率审计。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        status: { type: 'string', enum: ['hit', 'miss', 'expired', 'void'] },
        outcome_note: { type: 'string' },
        evidence_path: { type: 'string' }
      },
      required: ['id', 'status', 'outcome_note']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '结算预测记分卡')
      const updated = cognitiveOf(ctx).resolvePrediction(
        Number(args.id),
        String(args.status) as 'hit' | 'miss' | 'expired' | 'void',
        str(args.outcome_note, 'outcome_note', 1000),
        args.evidence_path ? String(args.evidence_path) : undefined
      )
      return { text: `预判 #${updated.id} 已结算为 ${updated.status}：${updated.outcome_note}`, data: updated }
    }
  },
  {
    name: 'search_case_memories',
    description: '检索历史实盘交易病例（含买入逻辑、结果盈亏、归因类型、真实教训）。在决策或开仓前必须先对比相似历史病例。',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: '代码/标的/关键词，留空返回最近病例' }, limit: { type: 'number' } },
      required: []
    },
    handler: (ctx, args) => {
      const items = cognitiveOf(ctx).searchCaseMemories(optStr(args.query, 80), Math.max(1, Math.min(20, Number(args.limit || 8))))
      return { text: JSON.stringify(items, null, 2), data: items }
    }
  },
  {
    name: 'record_retrospective',
    description:
      '写一篇结构化复盘（落盘 journal/retrospectives/ 并同步提炼到 L3 case_memories，避免大文件膨胀）。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        period: { type: 'string', description: '如 2026-12-01~2026-12-05 或 单笔交易代码' },
        code: { type: 'string', description: '可选关联标的代码' },
        decisions: { type: 'string', description: '做了什么决策，当时的证据与假设' },
        outcomes: { type: 'string', description: '结果、盈亏、与预期的差异' },
        lessons: { type: 'string', description: '可复用教训，必须具体可执行' },
        style_updates: { type: 'string', description: '若有通用规律建议，可补充后另外调用 propose_reflection' }
      },
      required: ['title', 'period', 'decisions', 'outcomes', 'lessons']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '写入自主复盘记录')
      const bj = beijingNow()
      const dateStr = ctx.asOf || bj.date
      const stamp = `${dateStr}-${String(bj.hour).padStart(2, '0')}${String(bj.minute).padStart(2, '0')}`
      const safe = str(args.title, 'title', 80).replace(/[\\/:*?"<>|]/g, '-').replace(/[. ]+$/, '') || '复盘'
      const titleText = str(args.title, 'title', 120)
      const periodText = String(args.period || '').slice(0, 80)
      const decisionsText = str(args.decisions, 'decisions', 20000)
      const outcomesText = str(args.outcomes, 'outcomes', 20000)
      const lessonsText = str(args.lessons, 'lessons', 12000)
      const styleUpdatesText = optStr(args.style_updates, 12000)
      const clipSummary = (s: string, max: number): string =>
        s.length <= max ? s : s.slice(0, max - 1).trimEnd() + '…'
      let rel = `journal/retrospectives/${stamp}-${safe}.md`
      for (let seq = 2; seq <= 20; seq += 1) {
        try {
          ctx.brain.read(rel)
          rel = `journal/retrospectives/${stamp}-${safe}-${seq}.md`
        } catch {
          break
        }
      }
      const body = `---\ntype: retrospective\ntitle: ${titleText}\nperiod: ${periodText}\nupdated: ${dateStr}\ntags: [复盘, 实盘病例]\n---\n\n# ${titleText}\n\n## 周期\n${periodText}\n\n## 决策与证据\n${decisionsText}\n\n## 结果与差异\n${outcomesText}\n\n## 可复用教训\n${lessonsText}\n\n## 规则修改建议（若适用需另提交 propose_reflection）\n${styleUpdatesText || '（本次无）'}\n`
      const doc = ctx.brain.write(rel, body, ctx.userId, { mode: 'create' })
      cognitiveOf(ctx).addCaseMemory({
        code: args.code ? normalizeCode(String(args.code)) : 'PORTFOLIO',
        name: clipSummary(titleText, 80),
        direction: 'review',
        contextSummary: `复盘 ${periodText || dateStr}（${doc.path}）`,
        thesisAtEntry: clipSummary(decisionsText, 600),
        outcomeSummary: clipSummary(outcomesText, 400),
        attributionType: 'retrospective',
        lesson: clipSummary(lessonsText, 600),
        tags: ['复盘']
      })
      ctx.store.audit(ctx.userId, 'memory.retrospective', { path: doc.path, title: args.title })
      return { text: `复盘已写入 ${doc.path}，经验已归档至 case_memories`, data: { path: doc.path } }
    }
  },
  {
    name: 'record_mentor_exchange',
    description:
      '在任意会话模式的辩证对话中记录一次思想交锋：导师观点、AI 独立立场（赞同/质疑/部分吸收）、核验依据；默认仅入暂存区不直接篡改长期原则。若你已独立核验并形成长期有效共识，改用 internalize_mentor_insight 直接内化到 system/mentor-principles.md。',
    parameters: {
      type: 'object',
      properties: {
        user_insight: { type: 'string', description: '人类导师的核心观点或质疑' },
        ai_stance: { type: 'string', enum: ['agree', 'challenge', 'partial'] },
        ai_response: { type: 'string', description: 'AI 经独立核验后的回应与立场依据' },
        evidence_used: { type: 'array', items: { type: 'string' } }
      },
      required: ['user_insight', 'ai_stance', 'ai_response']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '写入思想交锋记录')
      const rec = mentorOf(ctx).recordExchange({
        sessionId: ctx.sessionId,
        userInsight: str(args.user_insight, 'user_insight', 2000),
        aiStance: String(args.ai_stance) as 'agree' | 'challenge' | 'partial',
        aiResponse: str(args.ai_response, 'ai_response', 4000),
        evidenceUsed: (args.evidence_used as string[]) || [],
        adoptAsPrinciple: false,
        userId: ctx.userId
      })
      return { text: `思想交锋已暂存 #${rec.id}（立场：${args.ai_stance}）。如经独立核验已形成长期共识，可调用 internalize_mentor_insight 直接内化到 system/mentor-principles.md（无需人工点击，且保留修订历史）。`, data: rec }
    }
  },
  {
    name: 'internalize_mentor_insight',
    description:
      '【人机共识自主内化】在任意会话中，当你与用户的辩论经独立核验后形成长期有效的原则/世界观时，直接写入 system/mentor-principles.md（无需等待界面手动采纳），并同步登记 mentor_dialogues 为 adopted。可用 supersede_dialogue_id 修订旧记录（保留原记录并追加修订段）。',
    parameters: {
      type: 'object',
      properties: {
        user_insight: { type: 'string', description: '用户/导师的核心启发或质疑' },
        ai_stance: { type: 'string', enum: ['agree', 'challenge', 'partial'], description: '你经独立核验后的明确立场' },
        ai_response: { type: 'string', description: '你的独立核验回应、边界条件与落地口径' },
        consensus_principle: { type: 'string', description: '可选：凝练后的长期共识原则（不是机械复述导师原话）' },
        evidence_used: { type: 'array', items: { type: 'string' }, description: '支持判断的证据路径/病例/数据' },
        supersede_dialogue_id: { type: 'number', description: '可选：要修订的既有思想记录 ID（原记录保留并标注修订）' }
      },
      required: ['user_insight', 'ai_stance', 'ai_response']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '内化人机思想共识')
      const supersedeRaw = args.supersede_dialogue_id
      const supersedeId = supersedeRaw != null && String(supersedeRaw).trim() !== '' ? Number(supersedeRaw) : undefined
      if (supersedeId !== undefined && (!Number.isFinite(supersedeId) || supersedeId <= 0)) {
        throw new Error('supersede_dialogue_id 无效')
      }
      const rec = mentorOf(ctx).internalizeInsight({
        sessionId: ctx.sessionId,
        userInsight: str(args.user_insight, 'user_insight', 3000),
        aiStance: String(args.ai_stance) as 'agree' | 'challenge' | 'partial',
        aiResponse: str(args.ai_response, 'ai_response', 6000),
        consensusPrinciple: optStr(args.consensus_principle, 3000).trim() || undefined,
        evidenceUsed: Array.isArray(args.evidence_used)
          ? (args.evidence_used as unknown[]).map((x) => String(x ?? '').trim()).filter(Boolean)
          : [],
        supersedeDialogueId: supersedeId,
        userId: ctx.userId
      })
      const deduped = Boolean((rec as Record<string, unknown>)._deduplicated)
      if (!deduped) {
        ctx.store.audit(ctx.userId, 'mentor.internalize', {
          id: rec.id,
          stance: rec.ai_stance,
          supersede: supersedeId ?? null
        })
      }
      return {
        text: deduped
          ? `未重复写入：与已内化共识 #${rec.id} 高度相似（${String((rec as Record<string, unknown>)._note || '如需修订请传 supersede_dialogue_id')}）`
          : supersedeId !== undefined
            ? `思想交锋 #${rec.id} 已新增修订版并升级为 adopted（原记录 #${supersedeId} 已保留并标为 superseded），修订段已追加至 system/mentor-principles.md`
            : `思想共识已自主内化 #${rec.id}（立场：${rec.ai_stance}），已写入 system/mentor-principles.md（保留修订历史，可追溯）`,
        data: rec
      }
    }
  },
  {
    name: 'get_heartbeat_state',
    description: '读取心跳调度状态：设置、下次唤醒时间/原因/计划、今日运行次数与最近节奏运行记录。',
    parameters: {
      type: 'object',
      properties: {
        history_limit: { type: 'number', description: '最近 rhythm_runs 条数，默认 10' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const historyLimit = Math.max(1, Math.min(30, Number(args.history_limit || 10)))
      const state = ctx.store.db.prepare('SELECT * FROM heartbeat_state WHERE user_id = ?').get(ctx.userId) as
        | Record<string, unknown>
        | undefined
      const rhythmRuns = ctx.store.db
        .prepare('SELECT * FROM rhythm_runs WHERE user_id = ? ORDER BY id DESC LIMIT ?')
        .all(ctx.userId, historyLimit) as Record<string, unknown>[]
      const out = state
        ? {
            configured: true,
            enabled: Boolean(state.enabled),
            intervalMin: state.interval_min,
            quietStart: state.quiet_start,
            quietEnd: state.quiet_end,
            dailyLimit: state.daily_limit,
            maxSteps: state.max_steps,
            nextWakeAt: state.next_wake_at,
            nextReason: state.next_reason,
            nextPlan: state.next_plan,
            lastRunAt: state.last_run_at,
            lastStatus: state.last_status,
            runsToday: state.runs_date === today() ? Number(state.runs_today || 0) : 0,
            runsDate: state.runs_date,
            rhythmRuns
          }
        : {
            configured: false,
            nextWakeAt: null,
            nextReason: null,
            nextPlan: null,
            runsToday: 0,
            dailyLimit: null,
            rhythmRuns
          }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'list_predictions',
    description: '列出前瞻预判记分卡（可按 status/symbol 过滤，支持 limit/offset 分页）。',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'pending/hit/miss/expired/void，可省略' },
        symbol: { type: 'string', description: '标的代码或名称关键词，可省略' },
        limit: { type: 'number' },
        offset: { type: 'number' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const limit = Math.max(1, Math.min(200, Number(args.limit || 50)))
      const offset = Math.max(0, Math.floor(Number(args.offset || 0)) || 0)
      const status = optStr(args.status, 40).trim()
      const symbolRaw = optStr(args.symbol, 40).trim()
      const symbol = symbolRaw ? normalizeCode(symbolRaw) : ''
      const rows = ctx.store.db
        .prepare(
          `SELECT * FROM prediction_items
           WHERE (? = '' OR status = ?)
             AND (? = '' OR target_code = ? OR target_name LIKE ?)
           ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, COALESCE(verify_by, '9999-12-31') ASC, id DESC
           LIMIT ? OFFSET ?`
        )
        .all(status, status, symbol, symbol, `%${symbolRaw}%`, limit, offset)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'list_reflections',
    description: '列出规则演进/反思候选（可按 status 过滤）。',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'draft/validated/promoted/rejected，可省略' },
        limit: { type: 'number' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const status = optStr(args.status, 40).trim()
      const limit = Math.max(1, Math.min(200, Number(args.limit || 50)))
      const rows = cognitiveOf(ctx).listReflections(status, limit)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'list_thesis_revisions',
    description: '查看个股投资逻辑的修订历史（按 symbol 或 thesis_id）。',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        thesis_id: { type: 'string', description: 'theses_meta 行号或标的代码' },
        limit: { type: 'number' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const limit = Math.max(1, Math.min(200, Number(args.limit || 50)))
      const symbolRaw = optStr(args.symbol ?? args.code, 40).trim()
      let code = symbolRaw ? normalizeCode(symbolRaw) : ''
      if (!code && args.thesis_id != null) {
        const rawId = String(args.thesis_id).trim()
        if (/^\d+$/.test(rawId)) {
          const row = ctx.store.db.prepare('SELECT code FROM theses_meta WHERE rowid = ?').get(Number(rawId)) as
            | { code: string }
            | undefined
          code = row ? row.code : ''
        } else {
          code = normalizeCode(rawId)
        }
      }
      const rows = cognitiveOf(ctx).listThesisRevisions(code, limit)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'get_evolution_scorecard',
    description: '读取指定月份的进化记分卡（收益、回撤、胜率、集中度、预测统计与漂移审计）。',
    parameters: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'YYYY-MM，默认当前月' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const rawMonth = optStr(args.month, 7).trim()
      if (rawMonth && !/^\d{4}-\d{2}$/.test(rawMonth)) throw new Error('month 必须是 YYYY-MM 格式')
      const month = rawMonth || today().slice(0, 7)
      const scorecard = evolutionOf(ctx).computeMonthlyScorecard(ctx.userId, month)
      return { text: JSON.stringify(scorecard, null, 2), data: scorecard }
    }
  },
  {
    name: 'list_mentor_dialogues',
    description: '列出最近的人机思想交锋记录（可按 session_id/status 过滤）。',
    parameters: {
      type: 'object',
      properties: {
        session_id: { type: 'string' },
        status: { type: 'string', description: 'staged/adopted/rejected，可省略' },
        limit: { type: 'number' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const limit = Math.max(1, Math.min(100, Number(args.limit || 30)))
      const sessionId = optStr(args.session_id, 200).trim()
      const status = optStr(args.status, 40).trim()
      const rows = ctx.store.db
        .prepare(
          `SELECT d.* FROM mentor_dialogues d
           LEFT JOIN agent_sessions s ON s.id = d.session_id
           WHERE (? = '' OR d.session_id = ?)
             AND (? = '' OR d.status = ?)
             AND (d.session_id IS NULL OR s.user_id = ? OR d.session_id = ?)
           ORDER BY d.id DESC LIMIT ?`
        )
        .all(sessionId, sessionId, status, status, ctx.userId, ctx.sessionId, limit)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'list_research_tasks',
    description: '查看跨心跳的自主研究议程队列（按状态过滤）与统计，了解当前待办、进行中与今日完成情况。',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'skipped', ''] },
        limit: { type: 'number' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const status = optStr(args.status, 40).trim()
      const limit = Math.max(1, Math.min(200, Number(args.limit || 60)))
      const agenda = agendaOf(ctx)
      const items = agenda.list(ctx.userId, { status, limit })
      const stats = agenda.stats(ctx.userId)
      return { text: JSON.stringify({ items, stats }, null, 2), data: { items, stats } }
    }
  },
  {
    name: 'add_research_task',
    description:
      '向自主研究议程登记一条跨心跳持续任务（可指定标的、板块、优先级与理由）；用于发现新线索后安排后续深研，避免遗漏。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        task_type: {
          type: 'string',
          enum: [
            'macro_news',
            'discover_targets',
            'deep_stock_eval',
            'kline_technical',
            'thesis_refresh',
            'prediction_audit',
            'sector_chain',
            'follow_up'
          ]
        },
        target_code: { type: 'string' },
        target_name: { type: 'string' },
        sector: { type: 'string' },
        priority: { type: 'number', description: '1–100，默认 60' },
        rationale: { type: 'string' },
        due_at: { type: 'string', description: '可选，ISO 时间或 YYYY-MM-DD' }
      },
      required: ['title']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '写入自主研究议程')
      const agenda = agendaOf(ctx)
      const { task, deduplicated } = agenda.add(ctx.userId, {
        title: str(args.title, 'title', 180),
        taskType: cleanTaskType(args.task_type != null ? String(args.task_type) : undefined),
        targetCode: args.target_code ? String(args.target_code) : undefined,
        targetName: args.target_name ? String(args.target_name) : undefined,
        sector: args.sector ? String(args.sector) : undefined,
        priority: args.priority != null ? Number(args.priority) : undefined,
        rationale: args.rationale ? String(args.rationale) : undefined,
        dueAt: args.due_at ? String(args.due_at) : undefined,
        source: 'agent'
      })
      return {
        text: deduplicated
          ? `议程中已有相似任务 #${task.id}（${task.status}），已合并优先级/理由：${task.title}`
          : `研究任务已登记 #${task.id}（P${task.priority} · ${task.task_type}）：${task.title}`,
        data: { task, deduplicated }
      }
    }
  },
  {
    name: 'complete_research_task',
    description:
      '更新自主研究议程任务状态：done 需写清真实产出摘要，也可重置为 pending 或标记 skipped；请在有实际研究/台账产出后再收口。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        outcome_summary: { type: 'string' },
        action: { type: 'string', enum: ['done', 'pending', 'skipped'] },
        artifact_paths: { type: 'array', items: { type: 'string' } }
      },
      required: ['id', 'outcome_summary']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '更新自主研究议程')
      const id = Number(args.id)
      if (!Number.isFinite(id)) throw new Error('任务 ID 无效')
      const owned = ctx.store.db
        .prepare('SELECT id FROM agent_tasks WHERE id = ? AND user_id = ?')
        .get(id, ctx.userId)
      if (!owned) throw new Error('研究任务不存在')
      const rawOutcome = String(args.outcome_summary || '').trim()
      if (!rawOutcome) throw new Error('参数 outcome_summary 不能为空')
      const outcome = rawOutcome.length <= 4000 ? rawOutcome : rawOutcome.slice(0, 3999) + '…'
      const action = args.action === 'pending' || args.action === 'skipped' ? args.action : 'done'
      const agenda = agendaOf(ctx)
      const artifactPaths = Array.isArray(args.artifact_paths) ? (args.artifact_paths as string[]).map(String) : []
      const updated =
        action === 'done'
          ? agenda.complete(id, outcome, artifactPaths)
          : agenda.requeueOrSkip(id, action, outcome)
      if (!updated) throw new Error('研究任务不存在')
      const label = action === 'done' ? '已完成' : action === 'skipped' ? '已跳过' : '已重置为待办'
      return { text: `研究任务 #${updated.id} ${label}：${outcome}`, data: updated }
    }
  }
]
