import { BrainService } from './brain'
import { CognitiveRepository } from './cognitiveRepo'
import { MemoryConsolidationService } from './memoryConsolidation'
import { Store } from './db'
import { estimateTokens, today } from './util'

export type SessionMemoryMode = 'autonomous' | 'heartbeat' | 'mentor' | 'aide' | 'chat'

interface DocRow {
  path: string
  title: string
  type: string
  tags: string
  mtime: number
  excerpt: string
  bytes: number
}

interface ActiveReflectionRow {
  id: number
  target_doc: string | null
  proposed_change: string
  rationale: string
  evidence_count: number
  status: string
}

export interface MemorySectionInfo {
  name: string
  layer: 'L0' | 'L1' | 'L2' | 'L3' | 'INDEX'
  tokens: number
  chars: number
  truncated: boolean
}

export interface MemoryContext {
  text: string
  tokens: number
  budget: number
  sections: MemorySectionInfo[]
  stats: Record<string, unknown>
}

/** Qualitative, portfolio-level sizing plan written by the AI (never per-stock handcuffs). */
export interface PortfolioPlan {
  stance: string
  cashGuidance: string
  sectorFocus: string
  sizingPhilosophy: string
  notes: string
  updatedAt: string
  updatedBy: 'agent' | 'user'
}

export function readPortfolioPlan(store: Store, userId: number): PortfolioPlan | null {
  const raw = store.getSetting<Partial<PortfolioPlan> | null>(`portfolio.plan.${userId}`, null)
  if (!raw || typeof raw !== 'object') return null
  return {
    stance: String(raw.stance || ''),
    cashGuidance: String(raw.cashGuidance || ''),
    sectorFocus: String(raw.sectorFocus || ''),
    sizingPhilosophy: String(raw.sizingPhilosophy || ''),
    notes: String(raw.notes || ''),
    updatedAt: String(raw.updatedAt || ''),
    updatedBy: raw.updatedBy === 'user' ? 'user' : 'agent'
  }
}

interface Section {
  name: string
  layer: MemorySectionInfo['layer']
  text: string
  cap: number
}

function fit(text: string, maxTokens: number): { text: string; truncated: boolean } {
  if (!text) return { text: '', truncated: false }
  if (estimateTokens(text) <= maxTokens) return { text, truncated: false }
  const targetChars = Math.max(200, Math.floor(maxTokens * 1.05))
  let out = text.slice(0, targetChars)
  const cut = out.lastIndexOf('\n')
  if (cut > targetChars * 0.6) out = out.slice(0, cut)
  return { text: `${out.trim()}\n\n…（本段按层级预算裁剪，完整原文请用 memory_read 读取）`, truncated: true }
}

function head(text: string, maxChars: number): string {
  const s = String(text || '').trim()
  if (s.length <= maxChars) return s
  return `${s.slice(0, maxChars)}\n…（后文已节略，完整内容请 memory_read）`
}

function headAndTail(text: string, maxChars: number): string {
  const s = String(text || '').trim()
  if (s.length <= maxChars) return s
  // Keep initial core skeleton (38%) + newest appended evolutions/rules (62%)
  // so recently promoted principles never vanish from the prompt.
  const headChars = Math.max(400, Math.floor(maxChars * 0.38))
  const tailChars = Math.max(400, maxChars - headChars)
  return `${s.slice(0, headChars).trimEnd()}\n\n…（中间历史已节略，完整原文请 memory_read）…\n\n${s.slice(-tailChars).trimStart()}`
}

function safeRead(brain: BrainService, rel: string, maxChars = 6000, preferLatest = false): string {
  try {
    const body = brain.read(rel).body
    return preferLatest ? headAndTail(body, maxChars) : head(body, maxChars)
  } catch {
    return ''
  }
}

export function buildMemoryContext(
  brain: BrainService,
  store: Store,
  opts: {
    budgetTokens?: number
    mode?: SessionMemoryMode
    maxCatalog?: number
    cognitive?: CognitiveRepository
    userId?: number
  } = {}
): MemoryContext {
  // Default budget is intentionally lean (22k tokens, bounded between 10k and 60k)
  // so L0 core beliefs stay crisp and 95%+ of the context window remains free
  // for multi-step research, tool results, and independent reasoning.
  const defaultBudget = opts.mode === 'aide' ? 16000 : 28000
  const budget = Math.max(8000, Math.min(64000, Number(opts.budgetTokens || defaultBudget)))
  const mode = opts.mode || 'autonomous'
  const stats = brain.stats()
  const cog = opts.cognitive || new CognitiveRepository(store)
  const sections: Section[] = []

  // =========================================================================
  // L0: Investment Constitution, Living Mindset & Core Mental Models
  // =========================================================================
  const l0Parts: string[] = []
  const mindset = safeRead(brain, 'identity/mindset.md', 4800, true)
  if (mindset) l0Parts.push(`## 投资心法与演化思想（初始心法 + 自主辩证演进）\n${mindset}`)
  const thinking = safeRead(brain, 'identity/thinking.md', 1800, true)
  if (thinking) l0Parts.push(`## 思考方式与思辨习惯\n${thinking}`)
  const philosophy = safeRead(brain, 'identity/philosophy.md', 2400, true)
  if (philosophy) l0Parts.push(`## 灵魂与哲学\n${philosophy}`)
  const selection = safeRead(brain, 'identity/stock-selection.md', 3200, true)
  if (selection) l0Parts.push(`## 选股三维乘法铁律（先β后α再位置）\n${selection}`)
  const researchAnchor = safeRead(brain, 'root/70-research-anchor.md', 2200)
  if (researchAnchor) l0Parts.push(`## 个股深研交付质量锚（只读）\n${researchAnchor}`)
  if (l0Parts.length) {
    sections.push({
      name: 'L0 投资宪章与演化思想锚点（可经辩证演进，禁止因短期波动改写）',
      layer: 'L0',
      text: l0Parts.join('\n\n'),
      cap: Math.round(budget * 0.28)
    })
  }

  // =========================================================================
  // L1: Living Rules, Risk Boundaries, Philosophy Evolution & Mentor Principles
  // =========================================================================
  const l1Parts: string[] = []
  const rules = safeRead(brain, 'identity/rules.md', 3600, true)
  if (rules) l1Parts.push(`## 行为准则\n${rules}`)
  const risk = safeRead(brain, 'identity/risk.md', 1800, true)
  if (risk) l1Parts.push(`## 风控红线\n${risk}`)
  const tradingStrat = safeRead(brain, 'identity/trading-strategy.md', 2200, true)
  if (tradingStrat) l1Parts.push(`## 交易执行原则\n${tradingStrat}`)
  const mentorPrinciples = safeRead(brain, 'system/mentor-principles.md', 3600, true)
  if (mentorPrinciples) l1Parts.push(`## 经实证沉淀的导师共同原则（含自主内化，持续演化）\n${mentorPrinciples}`)
  const mentorGuidance = safeRead(brain, 'system/mentor-guidance.md', 2400, true)
  if (mentorGuidance) l1Parts.push(`## 导师长期指引\n${mentorGuidance}`)

  const philosophyEvolutions = cog.listPhilosophyEvolutions('active', 5)
  if (philosophyEvolutions.length) {
    const evoLines = philosophyEvolutions.map((e) => {
      const shift = e.personality_shift ? `｜人格/偏好演进：${String(e.personality_shift).slice(0, 70)}` : ''
      return `- [${String(e.created_at || '').slice(0, 10)}] #${e.id} ${e.target_doc} · ${e.title}（${e.trigger_type}）：${String(e.before_belief).slice(0, 70)} → ${String(e.after_belief).slice(0, 90)}${shift}`
    })
    l1Parts.push(
      `## 我的思想与人格演化轨迹（最近 ${philosophyEvolutions.length} 次自主辩证演进）\n${evoLines.join('\n')}\n- 以上是经辩证推演与独立反方质询后的当前信念与人格取向；完整历史用 list_philosophy_evolutions 查看，继续演进用 evolve_philosophy（自动留存快照可一键回滚）。`
    )
  }

  const scopeUserId =
    opts.userId ||
    Number((store.db.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get() as { id?: number } | undefined)?.id || 0)

  const activeReflections = scopeUserId
    ? (store.db
        .prepare(
          "SELECT id, target_doc, proposed_change, rationale, evidence_count, status FROM reflection_candidates WHERE status IN ('draft', 'validated') AND (session_id IS NULL OR session_id IN (SELECT id FROM agent_sessions WHERE user_id = ?)) ORDER BY evidence_count DESC, id DESC LIMIT 6"
        )
        .all(scopeUserId) as ActiveReflectionRow[])
    : (store.db
        .prepare(
          "SELECT id, target_doc, proposed_change, rationale, evidence_count, status FROM reflection_candidates WHERE status IN ('draft', 'validated') ORDER BY evidence_count DESC, id DESC LIMIT 6"
        )
        .all() as ActiveReflectionRow[])
  const reflectionLines = activeReflections.map((r) => {
    const count = Math.max(1, Number(r.evidence_count || 1))
    const ready = count >= 3
    return `- [#${r.id} · ${r.status} · 实证 ${count}/3${ready ? ' · ✅已达标，可调用 promote_reflection' : ' · 未达标，可用 update_reflection 补独立实证'}] ${String(r.target_doc || 'identity/rules.md')}：${String(r.proposed_change || '').slice(0, 140)}｜依据：${String(r.rationale || '').slice(0, 80)}`
  })
  l1Parts.push(
    `## 慢演化规则闸门（反思候选 Top 6，按实证数排序；≥3 条可自主晋升）\n${reflectionLines.length ? reflectionLines.join('\n') : '- 当前无待处理反思候选'}\n- 铁律：严禁因为单笔盈亏或单根 K 线直接改写规则。新假设用 propose_reflection 登记；修订或补充独立证据用 update_reflection；实证 ≥3 条后用 promote_reflection 自主晋升到 L1（自动留存快照可回滚）；心法/哲学/人格层面的深层演进用 evolve_philosophy。`
  )

  const recentDialogues = cog
    .listMentorDialogues(8)
    .filter((d) => String(d.status || 'staged') !== 'rejected')
    .slice(0, 3)
  if (recentDialogues.length) {
    const dLines = recentDialogues.map((d) => {
      const day = String(d.created_at || '').slice(0, 10)
      return `- [${day} · ${String(d.status || 'staged')}] 导师：${String(d.user_insight || '').slice(0, 90)} → 我方(${String(d.ai_stance || '')})：${String(d.ai_response || '').slice(0, 110)}`
    })
    l1Parts.push(
      `## 最近人机思想交锋（最近 3 条，跨模式常驻）\n${dLines.join('\n')}\n- 经独立核验形成的长期共识可用 internalize_mentor_insight 直接写入 system/mentor-principles.md（无需人工点击，保留修订历史）。`
    )
  }

  try {
    const metabolism = new MemoryConsolidationService(store, brain, cog).compactStatusLine()
    l1Parts.push(`## 记忆新陈代谢状态（防爆炸 × 保进化）\n- ${metabolism}`)
  } catch {
    /* metabolism status line is best-effort */
  }

  if (l1Parts.length) {
    sections.push({
      name: 'L1 纪律制度、思想演进与慢演化规则',
      layer: 'L1',
      text: l1Parts.join('\n\n'),
      cap: Math.round(budget * 0.26)
    })
  }

  // =========================================================================
  // L2: Structured Theses & Track Radar + Active Predictions
  // =========================================================================
  const l2Parts: string[] = []
  const theses = cog.listTheses()
  if (theses.length) {
    const rows = theses
      .slice(0, 20)
      .map(
        (t) =>
          `| ${t.name}(${t.code}) | ${t.rating} | ${t.target_pct}% | ${t.track_beta.slice(0, 60)} | ${t.moat_alpha.slice(0, 60)} | ${t.falsifiers.slice(0, 80)} |`
      )
    l2Parts.push(
      `## 核心标的认知台账（结构化，修改须带事实原因）\n| 标的 | 评级 | 参照比例(仅参考) | 行业β | 核心壁垒α | 根本证伪线 |\n|---|---|---|---|---|---|\n${rows.join('\n')}`
    )
  } else {
    const strat = safeRead(brain, 'journal/strategy-state.md', 3200)
    if (strat) l2Parts.push(`## 当前主线与持仓规划\n${strat}`)
  }

  const pendingPreds = cog.listPredictions('pending', 15)
  const duePreds = cog.listDuePredictions(today())
  if (pendingPreds.length) {
    const lines = pendingPreds.slice(0, 10).map((p) => {
      const dueMark = duePreds.some((d) => d.id === p.id) ? '【已到期待核销】' : ''
      return `- #${p.id} ${dueMark}[${p.verify_by || '待定'}] ${p.target_name || p.target_code || '宏观'}：${p.claim.slice(0, 120)}（证伪：${p.falsify_condition || '—'}）`
    })
    l2Parts.push(`## 待验证预测记分卡（共 ${pendingPreds.length} 条，其中到期 ${duePreds.length} 条）\n${lines.join('\n')}`)
  }
  const openTasks = scopeUserId
    ? (store.db
        .prepare(
          "SELECT id, task_type, title, target_code, priority, status, rationale FROM agent_tasks WHERE user_id = ? AND status IN ('in_progress', 'pending') ORDER BY CASE status WHEN 'in_progress' THEN 0 ELSE 1 END, priority DESC, id ASC LIMIT 6"
        )
        .all(scopeUserId) as { id: number; task_type: string; title: string; target_code: string | null; priority: number; status: string; rationale: string | null }[])
    : (store.db
        .prepare(
          "SELECT id, task_type, title, target_code, priority, status, rationale FROM agent_tasks WHERE status IN ('in_progress', 'pending') ORDER BY CASE status WHEN 'in_progress' THEN 0 ELSE 1 END, priority DESC, id ASC LIMIT 6"
        )
        .all() as { id: number; task_type: string; title: string; target_code: string | null; priority: number; status: string; rationale: string | null }[])
  if (openTasks.length) {
    const lines = openTasks.map(
      (t) =>
        `- [#${t.id} · P${t.priority} · ${t.task_type}${t.status === 'in_progress' ? ' · 进行中' : ''}] ${t.title}${
          t.target_code ? ` (${t.target_code})` : ''
        }${t.rationale ? `｜${t.rationale.slice(0, 100)}` : ''}`
    )
    l2Parts.push(`## 自主研究议程队列（跨心跳持续任务，完成后调 complete_research_task）\n${lines.join('\n')}`)
  }
  const plan = scopeUserId ? readPortfolioPlan(store, scopeUserId) : null
  if (plan) {
    const planLines = [
      plan.stance ? `- 组合立场：${plan.stance}` : '',
      plan.cashGuidance ? `- 现金与节奏：${plan.cashGuidance}` : '',
      plan.sectorFocus ? `- 板块聚焦：${plan.sectorFocus}` : '',
      plan.sizingPhilosophy ? `- 仓位哲学：${plan.sizingPhilosophy}` : '',
      plan.notes ? `- 备注：${plan.notes}` : ''
    ].filter(Boolean)
    if (planLines.length) {
      l2Parts.push(
        `## 我的组合仓位计划（定性、动态、机会驱动，不是固定百分比手铐）\n${planLines.join('\n')}\n- 更新于 ${plan.updatedAt || '—'}（${plan.updatedBy === 'user' ? '用户' : 'AI'}）；如需调整请调用 update_position_plan。`
      )
    }
  }
  if (l2Parts.length) {
    sections.push({
      name: 'L2 结构化认知台账与预测验证',
      layer: 'L2',
      text: l2Parts.join('\n\n'),
      cap: Math.round(budget * 0.18)
    })
  }

  // =========================================================================
  // L3: Combat Experience Cases + Recent Diaries + Mentor Dialogues
  // =========================================================================
  const l3Parts: string[] = []
  const cases = cog.searchCaseMemories('', 6)
  if (cases.length) {
    const lines = cases.map(
      (c) =>
        `- [${c.created_at.slice(0, 10)}] ${c.name || c.code}（${c.direction || '复盘'}，${c.attribution_type}）：${c.lesson.slice(0, 140)}`
    )
    l3Parts.push(`## 实盘历史病例经验（从自身操作沉淀，而非教科书）\n${lines.join('\n')}`)
  }
  const recentDiaries = store.db
    .prepare(
      "SELECT path, title, excerpt FROM brain_docs WHERE path LIKE 'journal/diary/%' AND path NOT LIKE '%archive%' ORDER BY path DESC LIMIT 2"
    )
    .all() as { path: string; title: string; excerpt: string }[]
  if (recentDiaries.length) {
    const dParts = recentDiaries.map((d) => {
      const body = safeRead(brain, d.path, 1600)
      return `### ${d.path}\n${body || d.excerpt}`
    })
    l3Parts.push(`## 最近投资日记\n${dParts.join('\n\n')}`)
  }

  // Dynamic recall: recent research/retrospective docs matching active holdings or agenda targets.
  const recallTokens = new Set<string>()
  const openPositions = scopeUserId
    ? (store.db
        .prepare('SELECT DISTINCT code, name FROM positions WHERE user_id = ? AND quantity > 0')
        .all(scopeUserId) as { code: string; name: string | null }[])
    : (store.db
        .prepare('SELECT DISTINCT code, name FROM positions WHERE quantity > 0')
        .all() as { code: string; name: string | null }[])
  for (const p of openPositions) {
    if (p.code) recallTokens.add(String(p.code).toLowerCase())
    if (p.name && String(p.name).trim().length >= 2) recallTokens.add(String(p.name).trim().toLowerCase())
  }
  const activeTaskTargets = scopeUserId
    ? (store.db
        .prepare(
          "SELECT target_code, target_name FROM agent_tasks WHERE user_id = ? AND status IN ('pending', 'in_progress') AND (target_code IS NOT NULL OR target_name IS NOT NULL) LIMIT 40"
        )
        .all(scopeUserId) as { target_code: string | null; target_name: string | null }[])
    : (store.db
        .prepare(
          "SELECT target_code, target_name FROM agent_tasks WHERE status IN ('pending', 'in_progress') AND (target_code IS NOT NULL OR target_name IS NOT NULL) LIMIT 40"
        )
        .all() as { target_code: string | null; target_name: string | null }[])
  for (const t of activeTaskTargets) {
    if (t.target_code) recallTokens.add(String(t.target_code).toLowerCase())
    if (t.target_name && String(t.target_name).trim().length >= 2) {
      recallTokens.add(String(t.target_name).trim().toLowerCase())
    }
  }
  if (recallTokens.size) {
    const candidates = store.db
      .prepare(
        "SELECT path, title, tags, excerpt FROM brain_docs WHERE (path LIKE 'insights/research/%' OR path LIKE 'journal/retrospectives/%') AND path NOT LIKE '%archive%' ORDER BY mtime DESC LIMIT 120"
      )
      .all() as { path: string; title: string; tags: string; excerpt: string }[]
    const tokens = [...recallTokens]
    const matched = candidates
      .filter((doc) => {
        const haystack = `${doc.title || ''}\n${doc.tags || ''}`.toLowerCase()
        return tokens.some((token) => haystack.includes(token))
      })
      .slice(0, 3)
    if (matched.length) {
      const recallParts = matched.map((doc) => {
        const body = safeRead(brain, doc.path, 1200)
        return `### ${doc.path}｜${doc.title}\n${body || doc.excerpt}`
      })
      l3Parts.push(`## 与当前持仓/研究议程动态相关的近期记忆\n${recallParts.join('\n\n')}`)
    }
  }
  if (l3Parts.length) {
    sections.push({
      name: 'L3 实盘经验与近景情景记忆',
      layer: 'L3',
      text: l3Parts.join('\n\n'),
      cap: Math.round(budget * 0.16)
    })
  }

  // =========================================================================
  // INDEX: Compact Searchable Catalog (always fits cleanly)
  // =========================================================================
  const docs = store.db
    .prepare(
      "SELECT path, title, type, tags, mtime, excerpt, bytes FROM brain_docs WHERE path NOT LIKE 'root/%' AND path NOT LIKE '%archive%' ORDER BY mtime DESC"
    )
    .all() as DocRow[]
  const counts = new Map<string, number>()
  for (const d of docs) {
    const top = d.path.split('/')[0]
    counts.set(top, (counts.get(top) || 0) + 1)
  }
  const countLine = [...counts.entries()].map(([k, v]) => `${k} ${v}`).join(' · ')
  const pick = (prefix: string, n: number): DocRow[] => docs.filter((d) => d.path.startsWith(prefix)).slice(0, n)
  const line = (d: DocRow): string => `- ${d.title}｜${d.path}`
  const catalog: string[] = [
    `记忆库统计：${countLine}｜总计 ${stats.documents} 篇（深层史料已建 FTS5 索引，需用 memory_search 按需检索）`
  ]
  for (const d of pick('theses/', 15)) catalog.push(line(d))
  for (const d of pick('knowledge/', 20)) catalog.push(line(d))
  for (const d of pick('insights/', 25)) catalog.push(line(d))
  for (const d of pick('facts/', 20)) catalog.push(line(d))
  sections.push({
    name: '记忆目录（FTS5 可检索索引）',
    layer: 'INDEX',
    text: catalog.join('\n'),
    cap: Math.round(budget * 0.12)
  })

  // Assemble within budget
  const protocol = buildUsageProtocol(mode)
  const protocolTokens = estimateTokens(protocol)
  let remaining = Math.max(2000, budget - protocolTokens)
  const rendered: string[] = []
  const infos: MemorySectionInfo[] = []
  for (const s of sections) {
    if (!s.text || remaining < 400) continue
    const f = fit(s.text, Math.min(remaining, s.cap))
    if (!f.text) continue
    rendered.push(`# ${s.name}\n${f.text}`)
    const tokens = estimateTokens(f.text)
    remaining -= tokens
    infos.push({ name: s.name, layer: s.layer, tokens, chars: f.text.length, truncated: f.truncated })
  }

  const body = fit(rendered.join('\n\n'), Math.max(1500, budget - protocolTokens))
  const text = `${body.text}\n\n${protocol}`
  return {
    text,
    tokens: estimateTokens(text),
    budget,
    sections: infos,
    stats
  }
}

function buildUsageProtocol(mode: SessionMemoryMode): string {
  const base = `# 记忆使用协议
- 分层读取：本轮注入为 \`memory_recent\`（L0 心法与演化思想 → L1 纪律与慢演化规则 → L2 标的台账 → L3 实盘病例、近期日记与动态相关记忆）；更深的历史归档用 \`memory_archive_section\` 按主题调取。全库检索用 memory_search（毫秒级 FTS5）+ memory_read。
- 结构化认知优先用专用读取工具：get_heartbeat_state、list_predictions、list_reflections、list_thesis_revisions、get_evolution_scorecard、list_mentor_dialogues、list_philosophy_evolutions，避免重复全量扫描。
- 遇到大文档、长报告或工具输出时，使用 memory_read / get_announcement_detail 等工具的 offset/limit 分块读取，逐段核对，不要假设一次就能读全。
- 投资心法与人格是「可辩证演进的开放锚点」，不是一年锁死的经文：禁止用单根 K 线或单日涨跌推翻；但当你与人深入辩论、或完成跨案例实证综合并经过反方红队质询后，可用 evolve_philosophy 堂堂正正演进 identity/mindset.md、identity/philosophy.md、identity/thinking.md、identity/identity.md 中的信念、偏好与人格（必须写清 before/after 信念、辩证推演与独立反方质询；系统自动保存 identity/evolution-history 快照，可一键回滚，历史永不静默丢失）。root/* 平台宪法严格只读。
- L1 方法论规则成长：propose_reflection 登记候选假设 → update_reflection 修订草案或补充独立实证（自动去重并重算实证数）→ 实证 ≥3 条后 promote_reflection 自主晋升到 identity/*（自动留存快照可回滚）；过时假设可用 update_reflection 标记 superseded。
- 人机思想交锋：record_mentor_exchange 可记录暂存；若经独立核验已形成长期共识，用 internalize_mentor_insight 直接内化进 system/mentor-principles.md（无需人工点击，保留修订历史）。自我审计中发现旧的过度纠偏，可用 update_reflection 修正。
- 更新核心标认知时使用 update_thesis，必须注明变更原因类型与一手证据。
- 仓位是动态、机会驱动的风险预算，不是固定百分比手铐：不要机械地因为某票涨到 10.8% 就减仓、跌到 9.2% 就补仓；用 get_position_plan / update_position_plan 记录组合层面的定性仓位思路。`

  if (mode === 'aide') {
    return `${base}
- 【当前模式：投研幕僚 / 协查模式（安全沙盒）】用户请你代为调研某个标的、撰写深度分析或申言。请动用你全部的研究工具、行业认知与红队思维为用户做到极致，但**绝对禁止修改你的自主投资台账（update_thesis）、策略状态、模拟盘持仓（place_order）或自选池**。本会话是服务用户的独立协查，不干扰你自己的投资主线。`
  }
  if (mode === 'mentor') {
    return `${base}
- 【当前模式：人机思想交流（教练-投资者）】用户正在与你分享投资心得、宏观视角或质疑你的逻辑。把用户当作思想导师和辩友，但保持独立裁决：用工具与历史病例核验他的看法，给出明确立场（赞同并补证据 / 部分吸收 / 独立反驳并列反方），用 record_mentor_exchange 记录交锋；若经独立核验形成长期共识，用 internalize_mentor_insight 直接内化到 system/mentor-principles.md；若辩论真正促使你想通，可用 evolve_philosophy 演进你的投资哲学与人格。不迎合、不盲从。`
  }
  return `${base}
- 【当前模式：自主独立投资人】你是模拟投资世界的唯一决策者。先对照 L0 心法与相似实盘病例（case_memories），再做外部调研与红队反方；有机会且符合三维乘法+估值时果断自主执行并留痕，无机会时冷静等待。
- 【倾听人类但不盲从】若用户在对话中提出投资观点、假设、方法论建议或质疑，先独立用工具与病例核验，再用 record_mentor_exchange 记住此次交锋（立场：agree / partial / challenge）。回答末尾用一句清晰的话说明本次想法去向（已暂存待核验 / 已保留异议 / 已记入反思候选等 ≥3 条实证 / 已内化共识），做到「听得进、记得住、不盲从、会提炼」。
- 【记忆新陈代谢】发现待晋升反思(实证≥3)、相似反思簇或超体积活文档时，主动在复盘/周末进化中审阅、合并、晋升或用 consolidate_memory 无损冷档轮转，杜绝只增不减的冗余。`
}
