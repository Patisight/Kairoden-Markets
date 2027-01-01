import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openStore } from '../src/server/db'
import { BrainService } from '../src/server/brain'
import { CognitiveRepository } from '../src/server/cognitiveRepo'
import { MemoryConsolidationService } from '../src/server/memoryConsolidation'
import { MentorService } from '../src/server/mentor'
import { classifyFailure } from '../src/server/rhythm'
import { defaultDataRoot } from '../src/server/config'

const dirs: string[] = []

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairoden-v10-'))
  dirs.push(dir)
  const store = openStore(path.join(dir, 'test.db'))
  const vault = path.join(dir, 'brain')
  const backups = path.join(dir, 'backups')
  const tpl = path.join(dir, 'tpl')
  fs.mkdirSync(vault, { recursive: true })
  fs.mkdirSync(backups, { recursive: true })
  fs.mkdirSync(path.join(tpl, 'root'), { recursive: true })
  fs.writeFileSync(path.join(tpl, 'root', 'VERSION'), '6', 'utf8')
  const brain = new BrainService(store, { vaultPath: vault, backupsDir: backups, templateDir: tpl })
  brain.init()
  const cog = new CognitiveRepository(store)
  const consolidation = new MemoryConsolidationService(store, brain, cog)
  const mentor = new MentorService(store, brain)
  return { dir, store, brain, cog, consolidation, mentor }
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('Windows & Memory Metabolism', () => {
  it('audits oversized living docs and rotates them losslessly into monthly archive', () => {
    const { store, brain, consolidation } = makeEnv()
    try {
      const sections = Array.from({ length: 18 }, (_, i) => {
        const day = String(i + 1).padStart(2, '0')
        return `## 2026-12-${day} · 记录 ${i + 1}\n${'验证信息与基本面事实记录。'.repeat(120)}`
      }).join('\n\n')
      const content = `---\ntype: system\ntitle: 雷达\nupdated: 2026-12-27\n---\n\n# 雷达\n\n${sections}\n`
      brain.write('knowledge/sectors/_radar.md', content, 1, { mode: 'create', checkDuplicate: false })
      brain.reindex()

      const beforeAudit = consolidation.audit()
      expect(beforeAudit.oversizedLivingDocs.some((d) => d.path === 'knowledge/sectors/_radar.md')).toBe(true)

      const rot = consolidation.rotateLivingDoc('knowledge/sectors/_radar.md', 1, { keepBytes: 12 * 1024 })
      expect(rot.rotated).toBe(true)
      expect(rot.archivePath).toBeTruthy()
      expect(rot.afterBytes).toBeLessThan(rot.beforeBytes)

      const activeDoc = brain.read('knowledge/sectors/_radar.md')
      expect(activeDoc.raw).toContain('记录 18')
      expect(activeDoc.raw).toContain('已无损冷档至')
      const archiveDoc = brain.read(rot.archivePath!)
      expect(archiveDoc.raw).toContain('记录 1')

      // Refuse non-allowlisted / root paths
      const denied = consolidation.rotateLivingDoc('root/VERSION', 1)
      expect(denied.rotatable).toBe(false)
      expect(denied.rotated).toBe(false)
    } finally {
      store.close()
    }
  })

  it('merges duplicate reflection drafts while deduplicating evidence references', () => {
    const { store, cog, consolidation } = makeEnv()
    try {
      const a = cog.proposeReflection({
        sourceType: 'trade',
        targetDoc: 'identity/rules.md',
        proposedChange: '减仓必须基于逻辑证伪或硬红线，禁止仅凭单日跌幅机械止损',
        rationale: '案例一',
        evidenceRefs: ['trade:1', 'trade:2']
      })
      const b = cog.proposeReflection({
        sourceType: 'monthly',
        targetDoc: 'identity/rules.md',
        proposedChange: '减仓必须基于逻辑证伪或硬红线，禁止仅凭单日跌幅机械止损卖出',
        rationale: '案例二',
        evidenceRefs: ['trade:2', 'trade:3']
      })
      const report = consolidation.audit()
      expect(report.duplicateReflections.length).toBeGreaterThanOrEqual(1)

      const merged = consolidation.mergeDuplicateReflections(Number(a.id), [Number(b.id)], 1)
      expect(merged.evidenceCount).toBe(3)
      expect(merged.mergedIds).toEqual([Number(b.id)])
      const dupAfter = store.db.prepare('SELECT status FROM reflection_candidates WHERE id = ?').get(b.id) as { status: string }
      expect(dupAfter.status).toBe('superseded')
    } finally {
      store.close()
    }
  })

  it('deduplicates near-identical mentor consensus principles unless superseded', () => {
    const { store, mentor } = makeEnv()
    try {
      const first = mentor.internalizeInsight({
        userInsight: '低位埋伏要耐得住两三年横盘，不要追高主升浪',
        aiStance: 'agree',
        aiResponse: '复盘多例长周期标的确认，主升浪往往出现在长时间底部震荡后。',
        consensusPrinciple: '区分低位埋伏与追高，保留合理耐心'
      })
      expect(first._deduplicated).toBeUndefined()

      const dup = mentor.internalizeInsight({
        userInsight: '低位埋伏要耐得住两三年横盘，不要追高主升浪！',
        aiStance: 'agree',
        aiResponse: '再次提及相同原则。'
      })
      expect(dup._deduplicated).toBe(true)
      expect(dup.id).toBe(first.id)
    } finally {
      store.close()
    }
  })

  it('classifies auth/billing failures distinctly to avoid hourly retry storms', () => {
    const r = classifyFailure('模型请求失败 403: {"error":{"type":"permission_error","message":"Your OpenCode Go subscription ended because its payment method needs to be authorized again."}}')
    expect(r.failureKind).toBe('billing')
    expect((r.retryAfterMs || 0) >= 3600_000).toBe(true)

    expect(classifyFailure('401 Unauthorized: invalid api key').failureKind).toBe('billing')
  })

  it('resolves OS-aware default data root', () => {
    const prevK = process.env.KAIRODEN_MARKETS_HOME
    delete process.env.KAIRODEN_MARKETS_HOME
    try {
      const root = defaultDataRoot('KairodenMarkets')
      if (process.platform === 'win32') {
        expect(root.toLowerCase()).toContain('appdata')
      } else if (process.platform === 'darwin') {
        expect(root).toContain('Application Support')
      } else {
        expect(root.length).toBeGreaterThan(0)
      }
    } finally {
      if (prevK !== undefined) process.env.KAIRODEN_MARKETS_HOME = prevK
    }
  })
})
