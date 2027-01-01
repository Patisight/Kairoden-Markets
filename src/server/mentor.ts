import { BrainService } from './brain'
import { CognitiveRepository } from './cognitiveRepo'
import { Store } from './db'
import { titleSimilarity } from './intelRadar'
import { today } from './util'

export class MentorService {
  store: Store
  brain: BrainService
  cog: CognitiveRepository

  constructor(store: Store, brain: BrainService) {
    this.store = store
    this.brain = brain
    this.cog = new CognitiveRepository(store)
  }

  recordExchange(input: {
    sessionId?: string
    userInsight: string
    aiStance: 'agree' | 'challenge' | 'partial'
    aiResponse: string
    evidenceUsed?: string[]
    adoptAsPrinciple?: boolean
    userId?: number | null
  }): Record<string, unknown> {
    let principlePath: string | undefined
    let status: 'staged' | 'adopted' = 'staged'
    if (input.adoptAsPrinciple) {
      principlePath = 'system/mentor-principles.md'
      status = 'adopted'
      this.appendAdoptedPrinciple(input.userInsight, input.aiResponse, input.userId ?? null)
    }
    return this.cog.recordMentorDialogue({
      sessionId: input.sessionId,
      userInsight: input.userInsight,
      aiStance: input.aiStance,
      aiResponse: input.aiResponse,
      evidenceUsed: input.evidenceUsed,
      status,
      principlePath
    })
  }

  adoptDialogue(id: number, userId: number | null): Record<string, unknown> {
    const row = this.store.db.prepare('SELECT * FROM mentor_dialogues WHERE id = ?').get(id) as
      | { id: number; status: string; user_insight: string; ai_response: string }
      | undefined
    if (!row) {
      const err = new Error('思想记录不存在') as Error & { status?: number }
      err.status = 404
      throw err
    }
    if (row.status === 'adopted') return row as unknown as Record<string, unknown>
    const principlePath = 'system/mentor-principles.md'
    this.appendAdoptedPrinciple(row.user_insight, row.ai_response, userId)
    this.store.db
      .prepare("UPDATE mentor_dialogues SET status = 'adopted', principle_path = ? WHERE id = ?")
      .run(principlePath, id)
    return this.store.db.prepare('SELECT * FROM mentor_dialogues WHERE id = ?').get(id) as Record<string, unknown>
  }

  rejectDialogue(id: number): Record<string, unknown> {
    const res = this.store.db.prepare("UPDATE mentor_dialogues SET status = 'rejected' WHERE id = ?").run(id)
    if (!res.changes) {
      const err = new Error('思想记录不存在') as Error & { status?: number }
      err.status = 404
      throw err
    }
    return this.store.db.prepare('SELECT * FROM mentor_dialogues WHERE id = ?').get(id) as Record<string, unknown>
  }

  /**
   * AI-initiated internalization of a dialectical exchange. Works in any chat
   * session mode and writes directly to system/mentor-principles.md without
   * waiting for a manual UI adoption click, while preserving revision history.
   */
  internalizeInsight(input: {
    sessionId?: string
    userInsight: string
    aiStance: 'agree' | 'challenge' | 'partial'
    aiResponse: string
    consensusPrinciple?: string
    evidenceUsed?: string[]
    supersedeDialogueId?: number
    userId?: number | null
  }): Record<string, unknown> {
    const userInsight = String(input.userInsight || '').trim()
    const aiResponse = String(input.aiResponse || '').trim()
    if (!userInsight) throw new Error('user_insight 不能为空')
    if (!aiResponse) throw new Error('ai_response 不能为空')
    const stance = input.aiStance
    if (!['agree', 'challenge', 'partial'].includes(stance)) throw new Error('ai_stance 无效（须为 agree/challenge/partial）')
    const principlePath = 'system/mentor-principles.md'
    const consensus = String(input.consensusPrinciple || '').trim()
    const evidence = (Array.isArray(input.evidenceUsed) ? input.evidenceUsed : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean)
    const userId = input.userId ?? null

    if (input.supersedeDialogueId != null) {
      const id = Number(input.supersedeDialogueId)
      if (!Number.isFinite(id)) throw new Error('supersede_dialogue_id 无效')
      const original = this.store.db.prepare('SELECT * FROM mentor_dialogues WHERE id = ?').get(id) as
        | {
            id: number
            user_insight: string
            ai_stance: string
            ai_response: string
            evidence_used: string | null
            status: string
          }
        | undefined
      if (!original) throw new Error('要修订的思想交锋记录不存在')
      let originalEvidence: string[] = []
      try {
        const parsed = JSON.parse(original.evidence_used || '[]')
        if (Array.isArray(parsed)) originalEvidence = parsed.map((item) => String(item)).filter(Boolean)
      } catch {
        originalEvidence = []
      }
      const mergedEvidence = [...new Set([...originalEvidence, ...evidence])]
      const lines = [
        `- **修订对象**：原思想交锋记录 #${original.id}（原状态 ${original.status}）`,
        `- **原记录（保留）**：导师「${original.user_insight}」→ AI(${original.ai_stance})「${String(original.ai_response).slice(0, 500)}」`,
        `- **修订后导师启发**：${userInsight}`,
        `- **修订后独立裁决（${stance}）**：${aiResponse.slice(0, 900)}`,
        consensus
          ? `- **共识原则**：${consensus}`
          : '- **共识原则**：由独立辩证裁决归纳，不机械复述导师原话',
        `- **证据依据**：${mergedEvidence.length ? mergedEvidence.join('；') : '（本轮以逻辑与历史病例核验为主）'}`,
        '- **修订说明**：保留原始记录并追加修订，旧版本仍可在历史与备份中追溯'
      ]
      this.appendInternalizedPrinciple(`共识原则修订（原记录 #${original.id}）`, lines, userId)
      // Preserve the original mentor_dialogues row verbatim as superseded instead of overwriting it.
      this.store.db.prepare("UPDATE mentor_dialogues SET status = 'superseded' WHERE id = ?").run(id)
      return this.cog.recordMentorDialogue({
        sessionId: input.sessionId,
        userInsight,
        aiStance: stance,
        aiResponse,
        evidenceUsed: mergedEvidence,
        status: 'adopted',
        principlePath
      })
    }

    const existingConsensus = this.cog
      .listMentorDialogues(40)
      .find(
        (d) =>
          String(d.status || '') === 'adopted' &&
          titleSimilarity(String(d.user_insight || ''), userInsight) >= 0.72
      )
    if (existingConsensus && input.supersedeDialogueId == null) {
      return {
        ...existingConsensus,
        _deduplicated: true,
        _note: `与已内化共识 #${existingConsensus.id} 高度相似，如需更新请传 supersede_dialogue_id`
      }
    }

    const lines = [
      `- **导师启发**：${userInsight}`,
      `- **独立裁决（${stance}）**：${aiResponse.slice(0, 900)}`,
      consensus
        ? `- **共识原则**：${consensus}`
        : '- **共识原则**：由独立核验后的裁决归纳，不机械复述导师原话',
      `- **证据依据**：${evidence.length ? evidence.join('；') : '（本轮以逻辑与历史病例核验为主）'}`
    ]
    this.appendInternalizedPrinciple('共识原则（自主内化）', lines, userId)
    return this.cog.recordMentorDialogue({
      sessionId: input.sessionId,
      userInsight,
      aiStance: stance,
      aiResponse,
      evidenceUsed: evidence,
      status: 'adopted',
      principlePath
    })
  }

  private appendPrincipleEntry(entry: string, userId: number | null): void {
    const rel = 'system/mentor-principles.md'
    const header = `---\ntype: system\ntitle: 导师共同原则（经独立辩证采纳）\nupdated: ${today()}\n---\n\n# 导师共同原则\n\n> 本页只收录经「导师启发 → AI 独立检索验证」确认长期有效的原则；未经验证的观点仅留在思想交锋暂存区。`
    let doc: ReturnType<BrainService['read']> | null = null
    try {
      doc = this.brain.read(rel)
    } catch {
      this.brain.write(rel, `${header}${entry}`, userId, { mode: 'create', checkDuplicate: false })
      return
    }
    const maxBytes = 36 * 1024
    if (Buffer.byteLength(doc.raw) + Buffer.byteLength(entry) > maxBytes) {
      let sections = doc.body.split(/\n(?=##\s+)/)
      const intro = sections[0]?.startsWith('## ') ? '' : sections.shift() || ''
      if (sections.length <= 1) {
        // Fallback: split oversized single-section doc by paragraphs so it never hits the 40KB hard block.
        sections = doc.body.split(/\n{2,}/).filter((s) => s.trim())
      }
      if (sections.length > 1) {
        const keep: string[] = []
        const archive: string[] = []
        let keptBytes = Buffer.byteLength(header) + Buffer.byteLength(entry) + 512
        for (let i = sections.length - 1; i >= 0; i -= 1) {
          const sec = sections[i]
          const secBytes = Buffer.byteLength(sec) + 2
          if (keptBytes + secBytes <= 28 * 1024 && archive.length === 0) {
            keep.unshift(sec)
            keptBytes += secBytes
          } else {
            archive.unshift(sec)
          }
        }
        if (archive.length) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          const archiveRel = `journal/archive/mentor-principles-${stamp}.md`
          this.brain.write(
            archiveRel,
            `---\ntype: archive\ntitle: 导师共同原则归档 ${today()}\narchived_from: ${rel}\nupdated: ${today()}\n---\n\n${archive.join('\n\n')}\n`,
            userId,
            { mode: 'create', checkDuplicate: false }
          )
          const slim = `${header}\n\n> 早期共同原则已无损归档至 [[${archiveRel.replace(/\.md$/, '')}]]（${today()}）。${intro ? `\n\n${intro.trim()}` : ''}${keep.length ? `\n\n${keep.join('\n\n')}` : ''}${entry}`
          this.brain.write(rel, slim, userId, { mode: 'replace', checkDuplicate: false })
          return
        }
      }
    }
    this.brain.append(rel, entry, userId)
  }

  private appendInternalizedPrinciple(heading: string, lines: string[], userId: number | null): void {
    const entry = `\n\n## ${today()} · ${heading}\n${lines.join('\n')}\n`
    this.appendPrincipleEntry(entry, userId)
  }

  private appendAdoptedPrinciple(insight: string, response: string, userId: number | null): void {
    const entry = `\n\n## ${today()} · 共识原则\n- **导师启发**：${insight.trim()}\n- **独立核验与落地口径**：${response.trim().slice(0, 600)}\n`
    this.appendPrincipleEntry(entry, userId)
  }
}
