import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../src/server/db'
import { BrainService } from '../src/server/brain'

const tempDirs: string[] = []

function makeTempBrain() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-brain-inc-'))
  tempDirs.push(dir)
  const dbPath = path.join(dir, 'test.db')
  const vaultPath = path.join(dir, 'vault')
  const backupsDir = path.join(dir, 'backups')
  const templateDir = path.join(dir, 'template')
  fs.mkdirSync(vaultPath, { recursive: true })
  fs.mkdirSync(backupsDir, { recursive: true })
  fs.mkdirSync(templateDir, { recursive: true })
  const store = openStore(dbPath)
  const brain = new BrainService(store, { vaultPath, backupsDir, templateDir })
  return { dir, vaultPath, store, brain }
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore cleanup */
    }
  }
})

describe('BrainService.reindexIncremental', () => {
  it('reuses unchanged docs and updates added, modified, and deleted docs with FTS and wikilinks', async () => {
    const { vaultPath, store, brain } = makeTempBrain()
    try {
      brain.init()
      const alphaPath = path.join(vaultPath, 'notes', 'alpha.md')
      fs.mkdirSync(path.dirname(alphaPath), { recursive: true })
      fs.writeFileSync(alphaPath, '---\ntitle: Alpha\ntags: [chip]\n---\n\nSee [[beta]] for details.\n', 'utf8')

      const count1 = brain.reindex()
      expect(count1).toBeGreaterThan(0)
      expect(store.getSetting('brain.fts_version', '')).toBe('1')
      const beforeRow = store.db.prepare('SELECT updated_at FROM brain_docs WHERE path = ?').get('notes/alpha.md') as {
        updated_at: string
      }
      const brokenBefore = store.db
        .prepare("SELECT target_path FROM brain_links WHERE source_path = 'notes/alpha.md' AND target = 'beta'")
        .get() as { target_path: string | null }
      expect(brokenBefore.target_path).toBeNull()

      // No changes: incremental reindex must keep row updated_at untouched
      const countUnchanged = brain.reindexIncremental()
      expect(countUnchanged).toBe(count1)
      const afterUnchanged = store.db.prepare('SELECT updated_at FROM brain_docs WHERE path = ?').get('notes/alpha.md') as {
        updated_at: string
      }
      expect(afterUnchanged.updated_at).toBe(beforeRow.updated_at)

      // Add beta.md -> previously broken link in alpha.md should resolve
      const betaPath = path.join(vaultPath, 'notes', 'beta.md')
      fs.writeFileSync(betaPath, '---\ntitle: Beta\ntags: [semiconductor]\n---\n\nUniqueKeywordLambda\n', 'utf8')
      const countAdded = brain.reindexIncremental()
      expect(countAdded).toBe(count1 + 1)
      const resolvedAfter = store.db
        .prepare("SELECT target_path FROM brain_links WHERE source_path = 'notes/alpha.md' AND target = 'beta'")
        .get() as { target_path: string | null }
      expect(resolvedAfter.target_path).toBe('notes/beta.md')
      const ftsHit = store.db.prepare("SELECT path FROM brain_fts WHERE brain_fts MATCH 'uniquekeywordlambda'").all() as {
        path: string
      }[]
      expect(ftsHit.some((r) => r.path === 'notes/beta.md')).toBe(true)

      // Modify alpha.md with newer mtime and new content
      await new Promise((r) => setTimeout(r, 20))
      fs.writeFileSync(alphaPath, '---\ntitle: Alpha Updated\ntags: [chip]\n---\n\nModifiedTokenOmega [[beta]]\n', 'utf8')
      const countMod = brain.reindexIncremental()
      expect(countMod).toBe(count1 + 1)
      const modHit = store.db.prepare("SELECT path FROM brain_fts WHERE brain_fts MATCH 'modifiedtokenomega'").all() as {
        path: string
      }[]
      expect(modHit.some((r) => r.path === 'notes/alpha.md')).toBe(true)

      // Delete beta.md -> link back to beta becomes null and FTS row disappears
      fs.rmSync(betaPath)
      const countDel = brain.reindexIncremental()
      expect(countDel).toBe(count1)
      const clearedLink = store.db
        .prepare("SELECT target_path FROM brain_links WHERE source_path = 'notes/alpha.md' AND target = 'beta'")
        .get() as { target_path: string | null }
      expect(clearedLink.target_path).toBeNull()
      const betaGone = store.db.prepare("SELECT path FROM brain_fts WHERE path = 'notes/beta.md'").all()
      expect(betaGone).toHaveLength(0)
    } finally {
      store.close()
    }
  })

  it('falls back to full reindex when fts_version is unset or counts mismatch', () => {
    const { vaultPath, store, brain } = makeTempBrain()
    try {
      brain.init()
      const gammaPath = path.join(vaultPath, 'notes', 'gamma.md')
      fs.mkdirSync(path.dirname(gammaPath), { recursive: true })
      fs.writeFileSync(gammaPath, '---\ntitle: Gamma\n---\n\nGammaFullRebuildToken\n', 'utf8')
      brain.reindex()

      // Simulate legacy DB before fts_version existed and drop FTS row
      store.setSetting('brain.fts_version', '')
      store.db.prepare("DELETE FROM brain_fts WHERE path = 'notes/gamma.md'").run()

      brain.reindexIncremental()
      expect(store.getSetting('brain.fts_version', '')).toBe('1')
      const hit = store.db.prepare("SELECT path FROM brain_fts WHERE brain_fts MATCH 'gammafullrebuildtoken'").all() as {
        path: string
      }[]
      expect(hit.some((r) => r.path === 'notes/gamma.md')).toBe(true)
    } finally {
      store.close()
    }
  })
})
