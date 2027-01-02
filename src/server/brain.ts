import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { Store } from './db'
import { atomicWrite, ensureDir, isWithin, listFilesRecursive, nowIso, safeJsonParse, safeRelativePath, sha256 } from './util'

export interface BrainDocMeta {
  id: string
  path: string
  title: string
  type: string
  tags: string[]
  mtime: number
  bytes: number
  sha256: string
  excerpt: string
  links: string[]
  frontmatter: Record<string, unknown>
}

export interface BrainDoc extends BrainDocMeta {
  content: string
  raw: string
  frontmatterRaw: string
  body: string
  isRoot: boolean
}

export interface BrainSearchHit extends BrainDocMeta {
  score: number
  snippet: string
}

export interface TreeNode {
  name: string
  id?: string
  path: string
  type: 'dir' | 'file'
  children?: TreeNode[]
  count?: number
}

export interface BrainHealth {
  orphan: { path: string; title: string }[]
  broken: { from: string; target: string }[]
  duplicates: { key: string; paths: string[] }[]
  missingFrontmatter: { path: string; title: string }[]
  oversized: { path: string; bytes: number }[]
  stale: { path: string; title: string; mtime: number }[]
  rootMismatch: string[]
}

const EXCLUDE = ['.trash', '.backups', '.obsidian', '.git', 'node_modules', '.workbuddy', '.zcode', 'sessions']
const AUTHORITY_DIRS = ['identity', 'theses', 'frameworks', 'world', 'facts', 'insights']
const STATE_FILES = ['strategy-state.md', 'portfolio-state.md']
const SYNONYMS: Record<string, string[]> = {
  芯片: ['半导体', '集成电路', 'IC'],
  半导体: ['芯片', '集成电路'],
  算力: ['AI', '人工智能', '服务器', 'GPU'],
  AI: ['人工智能', '算力'],
  人工智能: ['AI', '算力'],
  光模块: ['CPO', '光通信', '800G'],
  机器人: ['人形机器人', '自动化'],
  军工: ['国防', '航空', '航天'],
  黄金: ['贵金属', '金价'],
  新能源: ['锂电', '光伏', '储能'],
  光伏: ['硅料', '组件', '新能源'],
  医药: ['创新药', '医疗', '生物医药'],
  消费: ['白酒', '食品饮料', '零售'],
  地产: ['房地产', '地产链'],
  券商: ['证券', '非银'],
  银行: ['金融', '大金融']
}

export function brainDocId(path: string): string {
  return sha256(String(path)).slice(0, 24)
}

function stripCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ')
}

function parseFrontmatter(raw: string): { fm: Record<string, unknown>; fmRaw: string; body: string } {
  const text = raw.replace(/^\ufeff/, '')
  if (!text.startsWith('---')) return { fm: {}, fmRaw: '', body: text }
  const end = text.indexOf('\n---', 3)
  if (end < 0) return { fm: {}, fmRaw: '', body: text }
  const fmRaw = text.slice(3, end).replace(/^\r?\n/, '')
  const body = text.slice(end + 4).replace(/^\r?\n/, '')
  try {
    const parsed = yaml.load(fmRaw)
    return { fm: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}, fmRaw, body }
  } catch {
    return { fm: {}, fmRaw, body }
  }
}

function extractTitle(fm: Record<string, unknown>, body: string, filePath: string): string {
  const t = fm.title || fm.name
  if (typeof t === 'string' && t.trim()) return t.trim()
  const h = body.match(/^#\s+(.+)$/m)
  if (h) return h[1].trim()
  return path.basename(filePath, '.md')
}

function extractTags(fm: Record<string, unknown>, body: string): string[] {
  const tags = new Set<string>()
  const fmTags = fm.tags
  if (Array.isArray(fmTags)) fmTags.forEach((t) => tags.add(String(t).replace(/^#/, '').trim()))
  else if (typeof fmTags === 'string') fmTags.split(/[,，\s]+/).forEach((t) => tags.add(t.replace(/^#/, '').trim()))
  const clean = stripCodeBlocks(body)
  for (const m of clean.matchAll(/(?:^|[\s(（])#([\p{L}\p{N}_/-]{2,})/gu)) {
    if (!/^[0-9]+$/.test(m[1])) tags.add(m[1])
  }
  tags.delete('')
  return [...tags]
}

function escapeSqlLike(input: string): string {
  return String(input || '').replace(/[\\%_]/g, '\\$&')
}

function normalizeStockLinkCode(raw: string): string | null {
  const s = String(raw || '').trim().toLowerCase()
  if (!s) return null
  const suffix = s.match(/^(\d{4,6})\.(sh|sz|bj|hk)$/)
  if (suffix) return `${suffix[2]}${suffix[1]}`
  if (/^(sh|sz|bj|hk)\d{4,6}$/.test(s)) return s
  return null
}

function extractLinks(body: string): string[] {
  const clean = stripCodeBlocks(body)
  const out = new Set<string>()
  // Negative lookbehind skips Obsidian embeds like ![[image.png]].
  for (const m of clean.matchAll(/(?<!!)\[\[([^\]]+)\]\]/g)) {
    const rawInner = m[1]
    // Skip array/JSON/code-like bracket literals such as [['碳酸锂', ...]].
    if (
      rawInner.startsWith('[') ||
      /['",\[\]\n\r]/.test(rawInner)
    ) {
      continue
    }
    let target = rawInner.split('|')[0].split('#')[0].trim()
    target = target.replace(/\\$/, '')
    if (target) out.add(target)
  }
  return [...out]
}

function excerptOf(body: string): string {
  return body
    .replace(/^#+\s+/gm, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/[*_>#`-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320)
}

function bigrams(s: string): string[] {
  const text = s.replace(/\s+/g, '')
  const out = new Set<string>()
  for (let i = 0; i < text.length - 1; i++) out.add(text.slice(i, i + 2))
  return [...out]
}

export function tokenizeForFts(text: string, maxChars = 9600): string {
  const raw = String(text || '')
  const slice =
    raw.length <= maxChars
      ? raw
      : `${raw.slice(0, 3600)} ${raw.slice(Math.floor(raw.length / 2) - 1200, Math.floor(raw.length / 2) + 1200)} ${raw.slice(-3600)}`
  const src = slice.toLowerCase()
  const tokens = new Set<string>()
  for (const m of src.matchAll(/[a-z0-9_.-]{2,}/g)) tokens.add(m[0])
  for (const m of src.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0]
    if (run.length === 1) {
      tokens.add(run)
      continue
    }
    if (run.length <= 12) tokens.add(run)
    for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2))
  }
  return [...tokens].join(' ')
}

function ftsPayload(rel: string, title: string, tags: string[], body: string, excerpt: string): {
  tokens: string
  bodySnippet: string
} {
  const isArchive = rel.startsWith('journal/archive/')
  const isHeartbeat = rel.startsWith('journal/heartbeat/')
  // Archives must remain searchable via FTS5 (otherwise rotated history disappears!).
  const effectiveBody = isHeartbeat ? (body.length > 6000 ? `${body.slice(0, 3000)}\n${body.slice(-3000)}` : body) : isArchive ? body : body || excerpt
  const tagsText = tags.join(' ')
  return {
    tokens: tokenizeForFts(`${title} ${rel} ${tagsText} ${effectiveBody}`, isArchive ? 16000 : 9600),
    bodySnippet: effectiveBody.slice(0, isArchive ? 12000 : 6000)
  }
}

function ftsMatchQuery(query: string, terms: string[]): string {
  const parts = new Set<string>()
  for (const t of [query, ...terms]) {
    const clean = t.replace(/["'()*^:]/g, ' ').trim()
    if (!clean) continue
    for (const m of clean.toLowerCase().matchAll(/[a-z0-9_.-]{2,}/g)) parts.add(`"${m[0]}"`)
    for (const m of clean.matchAll(/[\u4e00-\u9fff]+/g)) {
      const run = m[0]
      if (run.length === 1) parts.add(`"${run}"`)
      for (let i = 0; i < run.length - 1; i++) parts.add(`"${run.slice(i, i + 2)}"`)
    }
  }
  return [...parts].slice(0, 24).join(' OR ')
}

export class BrainService {
  store: Store
  vaultPath: string
  backupsDir: string
  templateDir: string
  private watcher: { close: () => Promise<void> } | null = null
  private watchTimer: NodeJS.Timeout | null = null
  private writing = 0

  constructor(store: Store, opts: { vaultPath: string; backupsDir: string; templateDir: string }) {
    this.store = store
    this.vaultPath = opts.vaultPath
    this.backupsDir = opts.backupsDir
    this.templateDir = opts.templateDir
  }

  init(): { rootVersion: string; created: boolean; restoredRoot: boolean; documents: number } {
    const existed = fs.existsSync(this.fileOf('root/VERSION').full)
    fs.mkdirSync(this.vaultPath, { recursive: true })
    if (!existed) this.seedFromTemplate()
    const restoredRoot = this.verifyRoot()
    this.ensureSkeleton()
    const documents = this.reindexIncremental()
    return { rootVersion: this.rootVersion(), created: !existed, restoredRoot, documents }
  }

  setVaultPath(vaultPath: string): void {
    this.vaultPath = vaultPath
    fs.mkdirSync(vaultPath, { recursive: true })
    this.ensureSkeleton()
    this.verifyRoot()
    this.reindex()
  }

  rootVersion(): string {
    try {
      return fs.readFileSync(this.fileOf('root/VERSION').full, 'utf8').trim()
    } catch {
      return '0'
    }
  }

  /** Resolve a vault-relative path and enforce canonical containment inside the vault. */
  private fileOf(rel: string): { rel: string; full: string } {
    const safe = safeRelativePath(rel)
    if (!safe) throw new Error('路径为空')
    const base = path.resolve(this.vaultPath)
    const full = path.resolve(base, safe)
    const canonicalPath = (p: string): string => {
      let cur = path.resolve(p)
      const parts: string[] = []
      while (!fs.existsSync(cur)) {
        const parent = path.dirname(cur)
        if (parent === cur) break
        parts.unshift(path.basename(cur))
        cur = parent
      }
      let real = cur
      try {
        real = fs.realpathSync(cur)
      } catch {
        /* keep resolved fallback if inaccessible */
      }
      return parts.length ? path.join(real, ...parts) : real
    }
    const realBase = canonicalPath(base)
    const realTarget = canonicalPath(full)
    if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
      throw new Error('路径越界（检测到符号链接逃逸）')
    }
    return { rel: safe, full }
  }

  private copyDir(src: string, dest: string): void {
    ensureDir(dest)
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, e.name)
      const d = path.join(dest, e.name)
      if (e.isDirectory()) this.copyDir(s, d)
      else if (e.isFile()) fs.copyFileSync(s, d)
    }
  }

  private seedFromTemplate(): void {
    const rootSrc = path.join(this.templateDir, 'root')
    if (fs.existsSync(rootSrc)) {
      this.copyDir(rootSrc, this.fileOf('root').full)
      for (const f of ['START.md', 'SCHEMA.md', 'MEMORY.md', 'INDEX.md']) {
        const src = path.join(this.templateDir, f)
        if (fs.existsSync(src)) fs.copyFileSync(src, this.fileOf(f).full)
      }
    } else {
      ensureDir(this.fileOf('root').full)
      fs.writeFileSync(this.fileOf('root/VERSION').full, '1')
      fs.writeFileSync(
        this.fileOf('root/00-constitution.md').full,
        '# Kairoden Markets · 记忆宪法\n\n1. 历史不可静默覆盖。\n2. 根部层只读。\n3. 软删除优于物理删除。\n'
      )
    }
    this.ensureSkeleton()
  }

  ensureSkeleton(): void {
    const todayStr = new Date().toISOString().slice(0, 10)
    const files: Record<string, string> = {
      'identity/identity.md': `---\ntype: identity\ntitle: 我的投资身份\nupdated: ${todayStr}\n---\n\n# 我的投资身份\n\n## 我是谁\n\n- 体系化个人投资者，A 股为主。\n\n## 我的约束\n\n- 只做模拟盘；真实资金人工执行。\n\n## 我的决策原则\n\n- 先证伪，再下注；每笔交易写清逻辑、证伪条件与仓位计划。\n`,
      'journal/diary/.keep': '',
      'journal/heartbeat/.keep': '',
      'journal/strategy-state.md': `---\ntype: state\ntitle: 策略状态\nupdated: ${todayStr}\n---\n\n# 策略状态\n\n- 当前主线：待观察\n- 仓位上限：待设定\n`,
      'journal/portfolio-state.md': `---\ntype: state\ntitle: 组合状态\nupdated: ${todayStr}\n---\n\n# 组合状态\n\n- 以数据服务的持仓与收益为准，本页只记录判断。\n`,
      'journal/performance-log.md': `---\ntype: log\ntitle: 业绩记录\nupdated: ${todayStr}\n---\n\n# 业绩记录\n\n`,
      'journal/prediction-scoreboard.md': `---\ntype: scorecard\ntitle: 预测记分卡\nupdated: ${todayStr}\n---\n\n# 预测记分卡\n\n| 日期 | 标的 | 判断 | 验证点 | 结果 |\n|---|---|---|---|---|\n`,
      'system/kairoden-agent.md': `---\ntype: system\ntitle: Kairoden 助手人设\nupdated: ${todayStr}\n---\n\n# Kairoden · 投资助手\n\n你是 Kairoden Markets 的内置投资 Agent。围绕投资工作流、证据与记忆工作；不记账、不伪造数据、不越过审批。\n\n- 先查记忆，再作判断。\n- 结论必须给证据、触发条件与证伪条件。\n- 真实资金永不自动交易。\n`
    }
    for (const [rel, content] of Object.entries(files)) {
      const full = this.fileOf(rel).full
      if (!fs.existsSync(full)) {
        ensureDir(path.dirname(full))
        fs.writeFileSync(full, content)
      }
    }
    for (const d of ['theses', 'knowledge', 'world', 'facts', 'insights', 'skills', 'visualizations', 'assets']) {
      ensureDir(this.fileOf(path.join(d, '.keep')).full)
    }
  }

  verifyRoot(): boolean {
    const manifestFile = path.join(this.templateDir, 'root-manifest.json')
    if (!fs.existsSync(manifestFile)) return false
    let manifest: Record<string, string> = {}
    try {
      manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, string>
    } catch {
      return false
    }
    const mismatches: string[] = []
    for (const [rel, hash] of Object.entries(manifest)) {
      try {
        const full = this.fileOf(rel).full
        if (!fs.existsSync(full) || sha256(fs.readFileSync(full)) !== hash) mismatches.push(rel)
      } catch {
        mismatches.push(rel)
      }
    }
    if (!mismatches.length) return false
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backupBase = path.resolve(this.backupsDir)
    const backup = path.resolve(backupBase, 'brain-root', stamp)
    if (!backup.startsWith(backupBase + path.sep)) throw new Error('备份路径越界')
    const currentRoot = this.fileOf('root').full
    if (fs.existsSync(currentRoot)) this.copyDir(currentRoot, backup)
    const templateRoot = path.join(this.templateDir, 'root')
    if (fs.existsSync(templateRoot)) {
      fs.rmSync(currentRoot, { recursive: true, force: true })
      this.copyDir(templateRoot, currentRoot)
    }
    this.store.audit(null, 'brain.root.restore', { mismatches, backup }, 'brain')
    return true
  }

  private isRoot(rel: string): boolean {
    let clean = ''
    try {
      clean = safeRelativePath(rel).toLowerCase()
    } catch {
      clean = rel.replace(/\\/g, '/').replace(/^(\.\/+|\/+)/, '').toLowerCase()
    }
    return clean === 'root' || clean.startsWith('root/')
  }

  private backupFile(rel: string, full: string): string | null {
    if (!fs.existsSync(full)) return null
    const safeRel = this.fileOf(rel).rel
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const base = path.resolve(this.backupsDir)
    const dest = path.resolve(base, 'brain-files', stamp, safeRel)
    if (!dest.startsWith(base + path.sep)) throw new Error('备份路径越界')
    ensureDir(path.dirname(dest))
    fs.copyFileSync(full, dest)
    return dest
  }

  private parseDoc(rel: string, raw: string): BrainDoc {
    const { fm, fmRaw, body } = parseFrontmatter(raw)
    return {
      id: brainDocId(rel),
      path: rel,
      title: extractTitle(fm, body, rel),
      type: String(fm.type || 'note'),
      tags: extractTags(fm, body),
      mtime: 0,
      bytes: Buffer.byteLength(raw),
      sha256: sha256(raw),
      excerpt: excerptOf(body),
      links: extractLinks(body),
      frontmatter: fm,
      content: body,
      raw,
      frontmatterRaw: fmRaw,
      body,
      isRoot: this.isRoot(rel)
    }
  }

  pathById(id: string): string {
    const key = String(id || '').trim()
    if (!/^[a-f0-9]{24}$/.test(key)) throw new Error('文档 ID 无效')
    const row = this.store.db.prepare('SELECT path FROM brain_docs WHERE doc_id = ?').get(key) as
      | { path: string }
      | undefined
    if (!row) throw new Error('文档不存在或索引已过期')
    return row.path
  }

  idOfPath(relInput: string): string | null {
    const { rel } = this.fileOf(relInput)
    const row = this.store.db.prepare('SELECT doc_id FROM brain_docs WHERE path = ?').get(rel) as
      | { doc_id: string | null }
      | undefined
    return row?.doc_id || null
  }

  readById(id: string): BrainDoc {
    return this.read(this.pathById(id))
  }

  read(relInput: string): BrainDoc {
    const { rel, full } = this.fileOf(relInput)
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error('页面不存在')
    const raw = fs.readFileSync(full, 'utf8')
    const doc = this.parseDoc(rel, raw)
    doc.mtime = fs.statSync(full).mtimeMs
    return doc
  }

  listMd(): string[] {
    return listFilesRecursive(this.vaultPath, EXCLUDE)
      .filter((f) => f.endsWith('.md'))
      .map((f) => path.relative(this.vaultPath, f).replace(/\\/g, '/'))
  }

  allFiles(): string[] {
    return listFilesRecursive(this.vaultPath, EXCLUDE).map((f) => path.relative(this.vaultPath, f).replace(/\\/g, '/'))
  }

  reindex(): number {
    const docs: BrainDoc[] = []
    const ftsBodyMap = new Map<string, string>()
    for (const rel of this.listMd()) {
      try {
        const full = this.fileOf(rel).full
        const raw = fs.readFileSync(full, 'utf8')
        const st = fs.statSync(full)
        const doc = this.parseDoc(rel, raw)
        doc.mtime = st.mtimeMs
        docs.push(doc)
        ftsBodyMap.set(rel, doc.body)
      } catch {
        /* skip unreadable */
      }
    }
    const byPath = new Map(docs.map((d) => [d.path.replace(/\.md$/, ''), d]))
    const byBase = new Map<string, BrainDoc[]>()
    const byTitle = new Map<string, BrainDoc[]>()
    const byStockCode = new Map<string, string>()
    for (const d of docs) {
      const base = path.basename(d.path, '.md')
      const baseList = byBase.get(base)
      if (baseList) baseList.push(d)
      else byBase.set(base, [d])
      const titleList = byTitle.get(d.title)
      if (titleList) titleList.push(d)
      else byTitle.set(d.title, [d])
      if (d.path.toLowerCase().startsWith('facts/stocks/')) {
        const fmCode = normalizeStockLinkCode(String(d.frontmatter.code || ''))
        if (fmCode && !byStockCode.has(fmCode)) byStockCode.set(fmCode, d.path)
      }
    }
    const resolve = (target: string): string | null => {
      const t = target.replace(/\\/g, '/').replace(/\.md$/, '')
      const exact = byPath.get(t)
      if (exact) return exact.path
      const normCode = normalizeStockLinkCode(t)
      if (normCode) {
        const matchedStock = byStockCode.get(normCode)
        if (matchedStock) return matchedStock
      }
      const base = path.basename(t)
      const bc = byBase.get(base)
      if (bc?.length === 1) return bc[0].path
      const tc = byTitle.get(target)
      if (tc?.length) return tc[0].path
      if (bc?.length) return bc[0].path
      return null
    }
    this.store.tx(() => {
      this.store.db.prepare('DELETE FROM brain_docs').run()
      this.store.db.prepare('DELETE FROM brain_links').run()
      this.store.db.prepare('DELETE FROM brain_tags').run()
      this.store.db.prepare('DELETE FROM brain_fts').run()
      const insDoc = this.store.db.prepare(
        'INSERT INTO brain_docs (path, doc_id, title, type, tags, mtime, bytes, sha256, excerpt, links, frontmatter, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      const insLink = this.store.db.prepare(
        'INSERT INTO brain_links (source_path, target, target_path, kind) VALUES (?, ?, ?, ?)'
      )
      const insTag = this.store.db.prepare('INSERT OR IGNORE INTO brain_tags (path, tag) VALUES (?, ?)')
      const insFts = this.store.db.prepare(
        'INSERT INTO brain_fts (path, title, tags, tokens, body) VALUES (?, ?, ?, ?, ?)'
      )
      for (const d of docs) {
        insDoc.run(
          d.path,
          d.id,
          d.title,
          d.type,
          JSON.stringify(d.tags),
          Math.floor(d.mtime),
          d.bytes,
          d.sha256,
          d.excerpt,
          JSON.stringify(d.links),
          JSON.stringify(d.frontmatter),
          nowIso()
        )
        const body = ftsBodyMap.get(d.path) || d.excerpt
        const fts = ftsPayload(d.path, d.title, d.tags, body, d.excerpt)
        insFts.run(d.path, d.title, d.tags.join(' '), fts.tokens, fts.bodySnippet)
        for (const l of d.links) insLink.run(d.path, l, resolve(l), 'link')
        for (const t of d.tags) insTag.run(d.path, t)
      }
    })
    this.store.setSetting('brain.fts_version', '1')
    this.store.setSetting('brain.indexed_at', nowIso())
    return docs.length
  }

  /**
   * Startup fast path: skip reading/parsing/FTS-tokenizing unchanged files based on
   * (mtime, size). Falls back to full reindex() when the index is empty, FTS is out
   * of sync, or the tokenizer version changes.
   */
  reindexIncremental(): number {
    const ftsVersion = String(this.store.getSetting('brain.fts_version', '') || '')
    const docCount = (this.store.db.prepare('SELECT COUNT(*) c FROM brain_docs').get() as { c: number }).c
    const ftsCount = (this.store.db.prepare('SELECT COUNT(*) c FROM brain_fts').get() as { c: number }).c
    if (ftsVersion !== '1' || docCount === 0 || docCount !== ftsCount) {
      return this.reindex()
    }

    const existingRows = this.store.db
      .prepare('SELECT path, title, mtime, bytes, frontmatter FROM brain_docs')
      .all() as { path: string; title: string; mtime: number; bytes: number; frontmatter: string }[]
    const existing = new Map(existingRows.map((r) => [r.path, r]))
    const base = path.resolve(this.vaultPath)
    const seen = new Set<string>()
    const changed: { doc: BrainDoc; body: string }[] = []

    for (const rel of this.listMd()) {
      try {
        const safe = safeRelativePath(rel)
        if (!safe) continue
        const candidate = path.resolve(base, safe)
        if (candidate !== base && !candidate.startsWith(base + path.sep)) continue
        const lst = fs.lstatSync(candidate)
        const full = lst.isSymbolicLink() ? this.fileOf(safe).full : candidate
        const st = lst.isSymbolicLink() ? fs.statSync(full) : lst
        if (!st.isFile()) continue
        seen.add(safe)
        const prev = existing.get(safe)
        const mtimeFloor = Math.floor(st.mtimeMs)
        if (prev && prev.mtime === mtimeFloor && prev.bytes === st.size) {
          continue
        }
        const raw = fs.readFileSync(full, 'utf8')
        const doc = this.parseDoc(safe, raw)
        doc.mtime = st.mtimeMs
        changed.push({ doc, body: doc.body })
      } catch {
        /* skip unreadable */
      }
    }

    const deleted: string[] = []
    for (const p of existing.keys()) {
      if (!seen.has(p)) deleted.push(p)
    }

    if (!deleted.length && !changed.length) {
      return seen.size
    }

    const deletedSet = new Set(deleted)
    const changedPaths = changed.map((c) => c.doc.path)
    const changedSet = new Set(changedPaths)

    this.store.tx(() => {
      const delDoc = this.store.db.prepare('DELETE FROM brain_docs WHERE path = ?')
      const delLink = this.store.db.prepare('DELETE FROM brain_links WHERE source_path = ?')
      const delTag = this.store.db.prepare('DELETE FROM brain_tags WHERE path = ?')
      const delFts = this.store.db.prepare('DELETE FROM brain_fts WHERE path = ?')
      for (const p of deleted) {
        delDoc.run(p)
        delLink.run(p)
        delTag.run(p)
        delFts.run(p)
      }
      const insDoc = this.store.db.prepare(
        'INSERT INTO brain_docs (path, doc_id, title, type, tags, mtime, bytes, sha256, excerpt, links, frontmatter, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      const insTag = this.store.db.prepare('INSERT OR IGNORE INTO brain_tags (path, tag) VALUES (?, ?)')
      const insFts = this.store.db.prepare(
        'INSERT INTO brain_fts (path, title, tags, tokens, body) VALUES (?, ?, ?, ?, ?)'
      )
      for (const { doc, body } of changed) {
        delDoc.run(doc.path)
        delLink.run(doc.path)
        delTag.run(doc.path)
        delFts.run(doc.path)
        insDoc.run(
          doc.path,
          doc.id,
          doc.title,
          doc.type,
          JSON.stringify(doc.tags),
          Math.floor(doc.mtime),
          doc.bytes,
          doc.sha256,
          doc.excerpt,
          JSON.stringify(doc.links),
          JSON.stringify(doc.frontmatter),
          nowIso()
        )
        const fts = ftsPayload(doc.path, doc.title, doc.tags, body || doc.excerpt, doc.excerpt)
        insFts.run(doc.path, doc.title, doc.tags.join(' '), fts.tokens, fts.bodySnippet)
        for (const t of doc.tags) insTag.run(doc.path, t)
      }

      // Build lightweight path/base/title/stock maps from updated brain_docs to resolve links
      const metaRows = this.store.db
        .prepare('SELECT path, title, frontmatter FROM brain_docs')
        .all() as { path: string; title: string; frontmatter: string }[]
      const byPath = new Map(metaRows.map((d) => [d.path.replace(/\.md$/, ''), d.path]))
      const byBase = new Map<string, string[]>()
      const byTitle = new Map<string, string[]>()
      const byStockCode = new Map<string, string>()
      for (const d of metaRows) {
        const baseName = path.basename(d.path, '.md')
        const bl = byBase.get(baseName)
        if (bl) bl.push(d.path)
        else byBase.set(baseName, [d.path])
        const tl = byTitle.get(d.title)
        if (tl) tl.push(d.path)
        else byTitle.set(d.title, [d.path])
        if (d.path.toLowerCase().startsWith('facts/stocks/')) {
          const fm = safeJsonParse<Record<string, unknown>>(d.frontmatter, {})
          const fmCode = normalizeStockLinkCode(String(fm.code || ''))
          if (fmCode && !byStockCode.has(fmCode)) byStockCode.set(fmCode, d.path)
        }
      }
      const resolve = (target: string): string | null => {
        const t = target.replace(/\\/g, '/').replace(/\.md$/, '')
        const exact = byPath.get(t)
        if (exact) return exact
        const normCode = normalizeStockLinkCode(t)
        if (normCode) {
          const matchedStock = byStockCode.get(normCode)
          if (matchedStock) return matchedStock
        }
        const baseName = path.basename(t)
        const bc = byBase.get(baseName)
        if (bc?.length === 1) return bc[0]
        const tc = byTitle.get(target)
        if (tc?.length) return tc[0]
        if (bc?.length) return bc[0]
        return null
      }

      const insLink = this.store.db.prepare(
        'INSERT INTO brain_links (source_path, target, target_path, kind) VALUES (?, ?, ?, ?)'
      )
      for (const { doc } of changed) {
        for (const l of doc.links) insLink.run(doc.path, l, resolve(l), 'link')
      }
      // Refresh previously broken links or links pointing at deleted files
      const refreshRows = this.store.db
        .prepare('SELECT id, target, target_path FROM brain_links WHERE target_path IS NULL')
        .all() as { id: number; target: string; target_path: string | null }[]
      const updLink = this.store.db.prepare('UPDATE brain_links SET target_path = ? WHERE id = ?')
      for (const row of refreshRows) {
        const resolved = resolve(row.target)
        if (resolved) updLink.run(resolved, row.id)
      }
      if (deletedSet.size > 0) {
        const allTargeted = this.store.db
          .prepare('SELECT id, source_path, target, target_path FROM brain_links WHERE target_path IS NOT NULL')
          .all() as { id: number; source_path: string; target: string; target_path: string }[]
        for (const row of allTargeted) {
          if (!changedSet.has(row.source_path) && deletedSet.has(row.target_path)) {
            updLink.run(resolve(row.target), row.id)
          }
        }
      }
    })
    this.store.setSetting('brain.fts_version', '1')
    this.store.setSetting('brain.indexed_at', nowIso())
    return seen.size
  }

  stats(): Record<string, unknown> {
    const docs = this.store.db.prepare('SELECT COUNT(*) c, COALESCE(SUM(bytes),0) b FROM brain_docs').get() as {
      c: number
      b: number
    }
    const links = this.store.db.prepare('SELECT COUNT(*) c FROM brain_links').get() as { c: number }
    const broken = this.store.db
      .prepare('SELECT COUNT(*) c FROM brain_links WHERE target_path IS NULL')
      .get() as { c: number }
    const tags = this.store.db.prepare('SELECT COUNT(DISTINCT tag) c FROM brain_tags').get() as { c: number }
    const files = this.allFiles()
    return {
      path: this.vaultPath,
      rootVersion: this.rootVersion(),
      documents: docs.c,
      files: files.length,
      bytes: docs.b,
      links: links.c,
      brokenLinks: broken.c,
      tags: tags.c,
      indexedAt: this.store.getSetting('brain.indexed_at', null),
      exists: fs.existsSync(this.vaultPath)
    }
  }

  tree(): TreeNode {
    const docs = this.store.db.prepare('SELECT path, doc_id FROM brain_docs ORDER BY path').all() as { path: string; doc_id: string }[]
    const root: TreeNode = { name: 'brain', path: '', type: 'dir', children: [] }
    const dirs = new Map<string, TreeNode>()
    dirs.set('', root)
    const ensureDirNode = (p: string): TreeNode => {
      const existing = dirs.get(p)
      if (existing) return existing
      const parentPath = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
      const parent = ensureDirNode(parentPath)
      const node: TreeNode = { name: p.split('/').pop() || p, path: p, type: 'dir', children: [], count: 0 }
      parent.children!.push(node)
      dirs.set(p, node)
      return node
    }
    for (const { path: p, doc_id: id } of docs) {
      const parts = p.split('/')
      const parent = ensureDirNode(parts.slice(0, -1).join('/'))
      parent.children!.push({ name: parts[parts.length - 1], id, path: p, type: 'file' })
    }
    const sortNode = (n: TreeNode): void => {
      n.children?.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
      n.children?.forEach(sortNode)
    }
    sortNode(root)
    return root
  }

  search(query: string, limit = 30): BrainSearchHit[] {
    const q = String(query || '').trim()
    if (!q) return []
    const terms = [q.toLowerCase()]
    for (const [k, vals] of Object.entries(SYNONYMS)) {
      if (q.includes(k)) terms.push(...vals.map((v) => v.toLowerCase()))
    }
    const grams = q.length >= 2 ? bigrams(q) : []

    type SearchRow = {
      doc_id: string | null
      path: string
      title: string
      type: string
      tags: string
      mtime: number
      bytes: number
      sha256: string
      excerpt: string
      links: string
      frontmatter: string
      fts_body?: string
    }

    let candidates: SearchRow[] = []
    const matchExpr = ftsMatchQuery(q, terms)
    if (matchExpr) {
      try {
        candidates = this.store.db
          .prepare(
            `SELECT d.*, f.body AS fts_body
             FROM brain_fts f
             JOIN brain_docs d ON d.path = f.path
             WHERE brain_fts MATCH ?
             ORDER BY bm25(brain_fts) ASC
             LIMIT ?`
          )
          .all(matchExpr, Math.max(limit * 4, 80)) as SearchRow[]
      } catch {
        candidates = []
      }
    }
    if (!candidates.length) {
      const like = `%${escapeSqlLike(q)}%`
      candidates = this.store.db
        .prepare(
          `SELECT d.*, f.body AS fts_body
           FROM brain_docs d
           LEFT JOIN brain_fts f ON f.path = d.path
           WHERE d.title LIKE ? ESCAPE '\\' OR d.path LIKE ? ESCAPE '\\' OR d.tags LIKE ? ESCAPE '\\' OR d.excerpt LIKE ? ESCAPE '\\'
           LIMIT 120`
        )
        .all(like, like, like, like) as SearchRow[]
    }

    const hits: BrainSearchHit[] = []
    for (const r of candidates) {
      const full = (r.fts_body || r.excerpt || '').toLowerCase()
      const title = r.title.toLowerCase()
      const p = r.path.toLowerCase()
      const tags = r.tags.toLowerCase()
      const excerpt = r.excerpt.toLowerCase()
      let score = 0
      for (const t of terms) {
        if (title === t) score += 120
        else if (title.includes(t)) score += 60
        if (p.includes(t)) score += 25
        if (tags.includes(t)) score += 30
        if (excerpt.includes(t)) score += 12
        const occurrences = full.split(t).length - 1
        if (occurrences) score += Math.min(20, occurrences * 2)
      }
      if (grams.length) {
        let gramHits = 0
        for (const g of grams) if (full.includes(g) || title.includes(g)) gramHits++
        score += Math.round((gramHits / grams.length) * 25)
      }
      if (score <= 0) continue
      const idx = full.indexOf(q.toLowerCase())
      let snippet = r.excerpt
      if (idx >= 0) {
        const rawBody = r.fts_body || r.excerpt || ''
        snippet = rawBody.slice(Math.max(0, idx - 60), Math.max(0, idx - 60) + 200).replace(/\s+/g, ' ').trim()
      }
      hits.push({
        id: r.doc_id || brainDocId(r.path),
        path: r.path,
        title: r.title,
        type: r.type,
        tags: safeJsonParse<string[]>(r.tags, []),
        mtime: r.mtime,
        bytes: r.bytes,
        sha256: r.sha256,
        excerpt: r.excerpt,
        links: safeJsonParse<string[]>(r.links, []),
        frontmatter: safeJsonParse<Record<string, unknown>>(r.frontmatter, {}),
        score,
        snippet
      })
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  linksOf(relInput: string): Record<string, unknown> {
    const { rel } = this.fileOf(relInput)
    const out = this.store.db
      .prepare('SELECT target, target_path FROM brain_links WHERE source_path = ?')
      .all(rel) as { target: string; target_path: string | null }[]
    const back = this.store.db
      .prepare('SELECT source_path, target FROM brain_links WHERE target_path = ?')
      .all(rel) as { source_path: string; target: string }[]
    const tags = this.store.db.prepare('SELECT tag FROM brain_tags WHERE path = ?').all(rel) as { tag: string }[]
    const related = new Set<string>()
    for (const t of tags) {
      const rows = this.store.db
        .prepare('SELECT path FROM brain_tags WHERE tag = ? AND path <> ? LIMIT 8')
        .all(t.tag, rel) as { path: string }[]
      for (const r of rows) related.add(r.path)
    }
    for (const b of back) related.add(b.source_path)
    related.delete(rel)
    return {
      path: rel,
      out: out.map((o) => ({ target: o.target, path: o.target_path, exists: !!o.target_path })),
      backlinks: back.map((b) => ({ path: b.source_path, target: b.target })),
      tags: tags.map((t) => t.tag),
      related: [...related].slice(0, 20)
    }
  }

  graph(
    focus?: string,
    depth = 2,
    limit = 600
  ): {
    nodes: {
      id: string
      title: string
      type: string
      root: boolean
      group: string
      degree: number
      inDegree: number
      outDegree: number
      influence: number
      bytes: number
      mtime: number
      tags: string[]
      excerpt: string
      focus: boolean
    }[]
    edges: { source: string; target: string; weight: number }[]
    stats: { totalNodes: number; totalEdges: number; shownNodes: number; shownEdges: number; focus: string | null; groups: { name: string; count: number }[] }
  } {
    const rows = this.store.db
      .prepare('SELECT source_path, target_path FROM brain_links WHERE target_path IS NOT NULL')
      .all() as { source_path: string; target_path: string }[]
    const edgeMap = new Map<string, { source: string; target: string; weight: number }>()
    const outDeg = new Map<string, number>()
    const inDeg = new Map<string, number>()
    const adjacency = new Map<string, Set<string>>()
    const touch = (m: Map<string, number>, key: string): void => {
      m.set(key, (m.get(key) || 0) + 1)
    }
    const link = (a: string, b: string): void => {
      const set = adjacency.get(a) || new Set<string>()
      set.add(b)
      adjacency.set(a, set)
    }
    for (const r of rows) {
      if (!r.target_path) continue
      const key = `${r.source_path}\u0000${r.target_path}`
      const e = edgeMap.get(key) || { source: r.source_path, target: r.target_path, weight: 0 }
      e.weight += 1
      edgeMap.set(key, e)
      touch(outDeg, r.source_path)
      touch(inDeg, r.target_path)
      link(r.source_path, r.target_path)
      link(r.target_path, r.source_path)
    }
    const allEdges = [...edgeMap.values()]
    const docs = this.store.db
      .prepare('SELECT path, title, type, tags, excerpt, bytes, mtime FROM brain_docs')
      .all() as {
      path: string
      title: string
      type: string
      tags: string
      excerpt: string
      bytes: number
      mtime: number
    }[]
    const docMap = new Map(docs.map((d) => [d.path, d]))
    const degreeOf = (p: string): number => (outDeg.get(p) || 0) + (inDeg.get(p) || 0)
    let focusPath = ''
    let selected: Set<string>
    if (focus) {
      focusPath = this.fileOf(focus).rel
      const visited = new Set<string>([focusPath])
      let frontier = [focusPath]
      for (let d = 0; d < Math.max(1, Math.min(3, depth)); d++) {
        const next: string[] = []
        for (const p of frontier) {
          for (const n of adjacency.get(p) || []) {
            if (!visited.has(n)) {
              visited.add(n)
              next.push(n)
            }
          }
        }
        frontier = next
        if (!frontier.length) break
      }
      selected = visited
    } else {
      // Keep the graph readable: rank by link degree, but ensure every top-level
      // directory is represented so the “main memory” clusters are visible.
      const ranked = docs
        .map((d) => ({ path: d.path, degree: degreeOf(d.path) }))
        .sort((a, b) => b.degree - a.degree || a.path.localeCompare(b.path))
      const picked = new Set<string>()
      const perGroup = new Map<string, number>()
      const groupCap = Math.max(40, Math.round(limit / 8))
      for (const r of ranked) {
        const g = r.path.includes('/') ? r.path.split('/')[0] : 'index'
        const count = perGroup.get(g) || 0
        if (count >= groupCap) continue
        picked.add(r.path)
        perGroup.set(g, count + 1)
        if (picked.size >= limit) break
      }
      // Fill remaining slots with the highest-degree nodes.
      for (const r of ranked) {
        if (picked.size >= limit) break
        picked.add(r.path)
      }
      selected = picked
    }
    const nodes = [...selected]
      .filter((p) => docMap.has(p))
      .map((p) => {
        const d = docMap.get(p)!
        let tags: string[] = []
        try {
          tags = JSON.parse(d.tags || '[]') as string[]
        } catch {
          tags = []
        }
        const strategic = (() => {
          if (p === 'journal/strategy-state.md' || p === 'journal/portfolio-state.md') return 130
          if (p === 'journal/prediction-scoreboard.md' || p === 'journal/performance-log.md') return 110
          if (p.startsWith('root/')) return 95
          if (p.startsWith('identity/')) return p.includes('lessons') || p.includes('philosophy') || p.includes('rules') || p.includes('risk') ? 80 : 55
          if (p.startsWith('theses/')) return 45
          if (p.startsWith('knowledge/frameworks')) return 40
          if (p === 'system/kairoden-agent.md' || p === 'system/trading-protocol.md') return 55
          if (p.startsWith('system/')) return 20
          if (p.startsWith('insights/')) return 12
          if (p.startsWith('facts/')) return 7
          if (p.startsWith('journal/')) return 5
          return 10
        })()
        const ageDays = Math.max(0, (Date.now() - Number(d.mtime || 0)) / 86400000)
        const recency = ageDays <= 7 ? 12 : ageDays <= 30 ? 6 : ageDays <= 90 ? 2 : 0
        const influence = Math.round((inDeg.get(p) || 0) * 4 + (outDeg.get(p) || 0) * 1.5 + strategic + recency)
        return {
          id: p,
          docId: brainDocId(p),
          title: d.title,
          type: d.type,
          root: this.isRoot(p),
          group: p.includes('/') ? p.split('/')[0] : 'index',
          degree: degreeOf(p),
          inDegree: inDeg.get(p) || 0,
          outDegree: outDeg.get(p) || 0,
          influence,
          bytes: Number(d.bytes || 0),
          mtime: Number(d.mtime || 0),
          tags: tags.slice(0, 8),
          excerpt: String(d.excerpt || '').slice(0, 200),
          focus: p === focusPath
        }
      })
      .sort((a, b) => Number(b.focus) - Number(a.focus) || b.influence - a.influence || b.degree - a.degree)
    const ids = new Set(nodes.map((n) => n.id))
    const edges = allEdges.filter((e) => ids.has(e.source) && ids.has(e.target)).slice(0, Math.max(1000, limit * 6))
    const groups = new Map<string, number>()
    for (const n of nodes) groups.set(n.group, (groups.get(n.group) || 0) + 1)
    return {
      nodes,
      edges,
      stats: {
        totalNodes: docs.length,
        totalEdges: allEdges.length,
        shownNodes: nodes.length,
        shownEdges: edges.length,
        focus: focusPath || null,
        groups: [...groups.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
      }
    }
  }

  tags(): { tag: string; count: number }[] {
    return this.store.db
      .prepare('SELECT tag, COUNT(*) count FROM brain_tags GROUP BY tag ORDER BY count DESC, tag ASC')
      .all() as { tag: string; count: number }[]
  }

  health(): BrainHealth {
    const docs = this.store.db
      .prepare('SELECT path, title, bytes, mtime, frontmatter, sha256 FROM brain_docs')
      .all() as { path: string; title: string; bytes: number; mtime: number; frontmatter: string; sha256: string }[]
    const links = this.store.db
      .prepare('SELECT source_path, target, target_path FROM brain_links')
      .all() as { source_path: string; target: string; target_path: string | null }[]
    const linked = new Set<string>()
    const broken: { from: string; target: string }[] = []
    for (const l of links) {
      linked.add(l.source_path)
      if (l.target_path) linked.add(l.target_path)
      else broken.push({ from: l.source_path, target: l.target })
    }
    const orphan = docs.filter((d) => !linked.has(d.path)).map((d) => ({ path: d.path, title: d.title }))
    const titleMap = new Map<string, string[]>()
    const hashMap = new Map<string, string[]>()
    for (const d of docs) {
      titleMap.set(d.title, [...(titleMap.get(d.title) || []), d.path])
      hashMap.set(d.sha256, [...(hashMap.get(d.sha256) || []), d.path])
    }
    const duplicates = [
      ...[...titleMap.entries()].filter(([, p]) => p.length > 1).map(([key, p]) => ({ key: `标题：${key}`, paths: p })),
      ...[...hashMap.entries()]
        .filter(([, p]) => p.length > 1)
        .map(([key, p]) => ({ key: `内容：${key.slice(0, 12)}`, paths: p }))
    ]
    const missingFrontmatter = docs
      .filter((d) => d.frontmatter === '{}' && !this.isRoot(d.path))
      .map((d) => ({ path: d.path, title: d.title }))
    const oversized = docs.filter((d) => d.bytes > 40 * 1024).map((d) => ({ path: d.path, bytes: d.bytes }))
    const staleCutoff = Date.now() - 180 * 86400_000
    const stale = docs
      .filter((d) => d.mtime < staleCutoff && !this.isRoot(d.path))
      .map((d) => ({ path: d.path, title: d.title, mtime: d.mtime }))
    const rootMismatch: string[] = []
    const manifestFile = path.join(this.templateDir, 'root-manifest.json')
    if (fs.existsSync(manifestFile)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, string>
        for (const [rel, hash] of Object.entries(manifest)) {
          try {
            const full = this.fileOf(rel).full
            if (!fs.existsSync(full) || sha256(fs.readFileSync(full)) !== hash) rootMismatch.push(rel)
          } catch {
            rootMismatch.push(rel)
          }
        }
      } catch {
        /* ignore */
      }
    }
    return {
      orphan,
      broken: broken.slice(0, 500),
      duplicates: duplicates.slice(0, 100),
      missingFrontmatter,
      oversized,
      stale,
      rootMismatch
    }
  }

  auditReport(): Record<string, unknown> {
    const h = this.health()
    return {
      generatedAt: nowIso(),
      stats: this.stats(),
      ...h,
      counts: {
        orphan: h.orphan.length,
        broken: h.broken.length,
        duplicates: h.duplicates.length,
        missingFrontmatter: h.missingFrontmatter.length,
        oversized: h.oversized.length,
        stale: h.stale.length,
        rootMismatch: h.rootMismatch.length
      }
    }
  }

  write(
    relInput: string,
    content: string,
    userId: number | null,
    opts: { mode?: 'create' | 'replace'; checkDuplicate?: boolean; backup?: boolean } = {}
  ): BrainDoc {
    const { rel, full } = this.fileOf(relInput)
    if (this.isRoot(rel)) throw new Error('root 根部层只读，拒绝写入')
    if (!rel.endsWith('.md')) throw new Error('只允许写入 Markdown（.md）')
    const mode = opts.mode || 'replace'
    const exists = fs.existsSync(full)
    if (mode === 'create' && exists) throw new Error('页面已存在，不允许覆盖')
    const bytes = Buffer.byteLength(content)
    if (bytes > 200 * 1024) throw new Error('单页超过 200KB，拒绝写入')
    const lowerRel = rel.toLowerCase()
    const isState = STATE_FILES.some((f) => lowerRel.endsWith(f)) || lowerRel.startsWith('system/')
    if (isState && bytes > 40 * 1024) throw new Error('状态文件超过 40KB，请先归档旧段落')
    if (!exists && opts.checkDuplicate !== false && AUTHORITY_DIRS.some((d) => lowerRel.startsWith(d + '/'))) {
      const parsed = parseFrontmatter(content)
      const title = extractTitle(parsed.fm, parsed.body, rel)
      const dup = this.store.db
        .prepare('SELECT path FROM brain_docs WHERE title = ? AND path <> ? LIMIT 3')
        .all(title, rel) as { path: string }[]
      if (dup.length) throw new Error(`发现同题页面：${dup.map((d) => d.path).join('、')}。请先 supersede 或换标题`)
      if (!parsed.fm.type || !(parsed.fm.updated || parsed.fm.date)) {
        throw new Error('权威目录新页必须在 frontmatter 中写 type 和 updated/date')
      }
    }
    const backup = opts.backup === false ? null : this.backupFile(rel, full)
    this.writing++
    try {
      atomicWrite(full, content)
      try {
        this.indexOne(rel)
      } catch {
        /* ignore indexing failure */
      }
      this.store.db
        .prepare('INSERT INTO brain_audit (user_id, action, path, detail, backup_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, mode === 'create' ? 'write.create' : 'write.replace', rel, JSON.stringify({ bytes }), backup, nowIso())
      return this.read(rel)
    } finally {
      this.writing--
    }
  }

  private resolveLinkTarget(target: string): string | null {
    const t = target.replace(/\\/g, '/').replace(/\.md$/, '')
    const exact = this.store.db.prepare('SELECT path FROM brain_docs WHERE path = ? OR path = ? LIMIT 1').get(t, `${t}.md`) as
      | { path: string }
      | undefined
    if (exact) return exact.path
    const normCode = normalizeStockLinkCode(t)
    if (normCode) {
      const stockDocs = this.store.db
        .prepare("SELECT path, frontmatter FROM brain_docs WHERE lower(path) LIKE 'facts/stocks/%'")
        .all() as { path: string; frontmatter: string }[]
      for (const sd of stockDocs) {
        const fm = safeJsonParse<Record<string, unknown>>(sd.frontmatter, {})
        if (normalizeStockLinkCode(String(fm.code || '')) === normCode) return sd.path
      }
    }
    const base = path.basename(t)
    const escBase = escapeSqlLike(base)
    const byBaseRows = this.store.db
      .prepare("SELECT path FROM brain_docs WHERE path LIKE ? ESCAPE '\\' OR path = ? LIMIT 2")
      .all(`%/${escBase}.md`, `${base}.md`) as { path: string }[]
    if (byBaseRows.length === 1) return byBaseRows[0].path
    const byTitle = this.store.db.prepare('SELECT path FROM brain_docs WHERE title = ? LIMIT 1').get(target) as
      | { path: string }
      | undefined
    if (byTitle) return byTitle.path
    return byBaseRows[0]?.path || null
  }

  private indexOne(rel: string): void {
    const full = this.fileOf(rel).full
    if (!fs.existsSync(full)) return
    const raw = fs.readFileSync(full, 'utf8')
    const st = fs.statSync(full)
    const d = this.parseDoc(rel, raw)
    this.store.tx(() => {
      this.store.db
        .prepare(
          'INSERT INTO brain_docs (path, doc_id, title, type, tags, mtime, bytes, sha256, excerpt, links, frontmatter, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET doc_id=excluded.doc_id, title=excluded.title, type=excluded.type, tags=excluded.tags, mtime=excluded.mtime, bytes=excluded.bytes, sha256=excluded.sha256, excerpt=excluded.excerpt, links=excluded.links, frontmatter=excluded.frontmatter, updated_at=excluded.updated_at'
        )
        .run(
          rel,
          d.id,
          d.title,
          d.type,
          JSON.stringify(d.tags),
          Math.floor(st.mtimeMs),
          d.bytes,
          d.sha256,
          d.excerpt,
          JSON.stringify(d.links),
          JSON.stringify(d.frontmatter),
          nowIso()
        )
      this.store.db.prepare('DELETE FROM brain_links WHERE source_path = ?').run(rel)
      const insLink = this.store.db.prepare(
        'INSERT INTO brain_links (source_path, target, target_path, kind) VALUES (?, ?, ?, ?)'
      )
      for (const l of d.links) insLink.run(rel, l, this.resolveLinkTarget(l), 'link')
      this.store.db.prepare('DELETE FROM brain_tags WHERE path = ?').run(rel)
      const insTag = this.store.db.prepare('INSERT OR IGNORE INTO brain_tags (path, tag) VALUES (?, ?)')
      for (const t of d.tags) insTag.run(rel, t)
      this.store.db.prepare('DELETE FROM brain_fts WHERE path = ?').run(rel)
      const fts = ftsPayload(rel, d.title, d.tags, d.body, d.excerpt)
      this.store.db
        .prepare('INSERT INTO brain_fts (path, title, tags, tokens, body) VALUES (?, ?, ?, ?, ?)')
        .run(rel, d.title, d.tags.join(' '), fts.tokens, fts.bodySnippet)
    })
  }

  append(relInput: string, content: string, userId: number | null): BrainDoc {
    const doc = this.read(relInput)
    return this.write(doc.path, doc.raw.replace(/\s*$/, '') + '\n\n' + content.trim() + '\n', userId)
  }

  replaceExact(relInput: string, search: string, replacement: string, userId: number | null): BrainDoc {
    if (!search) throw new Error('查找内容不能为空')
    const doc = this.read(relInput)
    if (!doc.raw.includes(search)) throw new Error('未找到精确匹配内容')
    return this.write(doc.path, doc.raw.replace(search, replacement), userId)
  }

  move(oldInput: string, newInput: string, userId: number | null): { moved: string; rewritten: number } {
    const from = this.fileOf(oldInput)
    const to = this.fileOf(newInput)
    if (this.isRoot(from.rel) || this.isRoot(to.rel)) throw new Error('root 根部层不可移动')
    if (!fs.existsSync(from.full)) throw new Error('源页面不存在')
    if (fs.existsSync(to.full)) throw new Error('目标路径已存在')
    const backup = this.backupFile(from.rel, from.full)
    this.writing++
    try {
      ensureDir(path.dirname(to.full))
      fs.renameSync(from.full, to.full)
      let rewritten = 0
      const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const oldBase = path.basename(from.rel, '.md')
      const newBase = path.basename(to.rel, '.md')
      const oldRelNoExt = from.rel.replace(/\.md$/i, '')
      const newRelNoExt = to.rel.replace(/\.md$/i, '')
      const relLinkRe = new RegExp(`\\[\\[${escRe(oldRelNoExt)}(\\.md)?(\\||#|\\]\\])`, 'g')
      const baseLinkRe = new RegExp(`\\[\\[${escRe(oldBase)}(\\.md)?(\\||#|\\]\\])`, 'g')
      for (const rel of this.listMd()) {
        if (rel === to.rel) continue
        const full = this.fileOf(rel).full
        const raw = fs.readFileSync(full, 'utf8')
        let next = raw.replace(relLinkRe, `[[${newRelNoExt}$2`)
        next = next.replace(baseLinkRe, `[[${newBase}$2`)
        if (next !== raw) {
          this.backupFile(rel, full)
          atomicWrite(full, next)
          rewritten++
        }
      }
      this.reindex()
      this.store.db
        .prepare('INSERT INTO brain_audit (user_id, action, path, detail, backup_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'memory.move', `${from.rel} -> ${to.rel}`, JSON.stringify({ rewritten }), backup, nowIso())
      return { moved: to.rel, rewritten }
    } finally {
      this.writing--
    }
  }

  softDelete(relInput: string, userId: number | null, reason = ''): { trashPath: string } {
    const { rel, full } = this.fileOf(relInput)
    if (this.isRoot(rel)) throw new Error('root 根部层不可删除')
    if (!fs.existsSync(full)) throw new Error('页面不存在')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const trash = this.fileOf(`.trash/${stamp}/${rel}`)
    this.writing++
    try {
      ensureDir(path.dirname(trash.full))
      fs.renameSync(full, trash.full)
      this.store.db.prepare('DELETE FROM brain_docs WHERE path = ?').run(rel)
      this.store.db.prepare('DELETE FROM brain_links WHERE source_path = ?').run(rel)
      this.store.db.prepare('UPDATE brain_links SET target_path = NULL WHERE target_path = ?').run(rel)
      this.store.db.prepare('DELETE FROM brain_tags WHERE path = ?').run(rel)
      this.store.db.prepare('DELETE FROM brain_fts WHERE path = ?').run(rel)
      this.store.db
        .prepare('INSERT INTO brain_audit (user_id, action, path, detail, backup_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'memory.delete', rel, reason, trash.rel, nowIso())
      return { trashPath: trash.rel }
    } finally {
      this.writing--
    }
  }

  supersede(
    relInput: string,
    userId: number | null,
    opts: { newPath?: string; note?: string } = {}
  ): { oldPath: string; newPath: string } {
    const { rel, full } = this.fileOf(relInput)
    if (this.isRoot(rel)) throw new Error('root 根部层不可 supersede')
    const doc = this.read(rel)
    const newPath = opts.newPath ? safeRelativePath(opts.newPath) : rel.replace(/\.md$/, `-v${Date.now()}.md`)
    const target = this.fileOf(newPath)
    if (fs.existsSync(target.full)) throw new Error('新路径已存在')
    this.writing++
    try {
      atomicWrite(target.full, doc.raw)
      const fm = {
        ...doc.frontmatter,
        status: 'superseded',
        superseded_at: nowIso(),
        superseded_by: newPath,
        note: opts.note || ''
      }
      const updated = `---\n${yaml.dump(fm, { lineWidth: 200 }).trim()}\n---\n\n${doc.body}\n\n> 本页已被 [[${newPath.replace(/\.md$/, '')}]] 取代，保留原文作为历史。\n`
      const backup = this.backupFile(rel, full)
      atomicWrite(full, updated)
      this.reindex()
      this.store.db
        .prepare('INSERT INTO brain_audit (user_id, action, path, detail, backup_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'memory.supersede', rel, JSON.stringify({ newPath, note: opts.note }), backup, nowIso())
      return { oldPath: rel, newPath }
    } finally {
      this.writing--
    }
  }

  archiveSection(relInput: string, heading: string, userId: number | null): { archivePath: string; removedChars: number } {
    const { rel, full } = this.fileOf(relInput)
    if (this.isRoot(rel)) throw new Error('root 根部层不可归档')
    const doc = this.read(rel)
    const esc = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(^|\\n)(#{1,6}\\s*${esc}[^\\n]*\\n)([\\s\\S]*?)(?=\\n#{1,6}\\s|$)`)
    const m = doc.body.match(re)
    if (!m) throw new Error('未找到指定章节')
    const section = m[2] + m[3]
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const archive = this.fileOf(`journal/archive/${path.basename(rel, '.md')}-${stamp}.md`)
    this.writing++
    try {
      atomicWrite(
        archive.full,
        `---\ntype: archive\ntitle: ${doc.title} · ${heading} 归档\narchived_from: ${rel}\narchived_at: ${nowIso()}\n---\n\n${section}\n`
      )
      const backup = this.backupFile(rel, full)
      const anchor = `\n> 本段已归档至 [[${archive.rel.replace(/\.md$/, '')}]]（${stamp}）。\n`
      const updated = doc.body.replace(re, (_all, pre, h) => `${pre}${h}${anchor}`)
      atomicWrite(full, doc.frontmatterRaw ? `---\n${doc.frontmatterRaw}\n---\n\n${updated}` : updated)
      this.reindex()
      this.store.db
        .prepare('INSERT INTO brain_audit (user_id, action, path, detail, backup_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'memory.archive_section', rel, JSON.stringify({ heading, archive: archive.rel }), backup, nowIso())
      return { archivePath: archive.rel, removedChars: section.length }
    } finally {
      this.writing--
    }
  }

  fixFrontmatter(relInput: string, userId: number | null): BrainDoc {
    const doc = this.read(relInput)
    if (doc.frontmatterRaw) return doc
    const fm = { type: 'note', title: doc.title, updated: new Date().toISOString().slice(0, 10) }
    return this.write(doc.path, `---\n${yaml.dump(fm).trim()}\n---\n\n${doc.raw}`, userId)
  }

  transactions(limit = 100): Record<string, unknown>[] {
    return this.store.db
      .prepare('SELECT * FROM brain_audit ORDER BY id DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[]
  }

  backups(): Record<string, unknown>[] {
    return this.store.db
      .prepare('SELECT * FROM brain_backups ORDER BY id DESC LIMIT 100')
      .all() as Record<string, unknown>[]
  }

  async startWatcher(onChange?: () => void): Promise<void> {
    const { watch } = await import('chokidar')
    if (this.watcher) return
    const w = watch(this.vaultPath, {
      ignoreInitial: true,
      ignored: (p: string) => {
        const norm = p.replace(/\\/g, '/')
        return EXCLUDE.some((e) => norm.includes(`/${e}/`) || norm.endsWith(`/${e}`))
      },
      awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 }
    })
    w.on('all', () => {
      if (this.writing > 0) return
      if (this.watchTimer) clearTimeout(this.watchTimer)
      this.watchTimer = setTimeout(() => {
        try {
          this.reindex()
          onChange?.()
        } catch {
          /* ignore */
        }
      }, 900)
    })
    this.watcher = w as unknown as { close: () => Promise<void> }
  }

  async stopWatcher(): Promise<void> {
    if (this.watchTimer) clearTimeout(this.watchTimer)
    if (this.watcher) await this.watcher.close()
    this.watcher = null
  }

  exportVaultSnapshot(destDir: string): string {
    const base = path.resolve(this.backupsDir)
    const dest = path.resolve(destDir)
    if (!dest.startsWith(base + path.sep)) throw new Error('快照目录必须在备份目录内')
    this.writing++
    try {
      this.copyDir(this.vaultPath, dest)
      return dest
    } finally {
      this.writing--
    }
  }

  importVaultSnapshot(srcDir: string): void {
    const base = path.resolve(this.backupsDir)
    const src = path.resolve(srcDir)
    if (!src.startsWith(base + path.sep) || !isWithin(base, src)) throw new Error('快照目录必须在备份目录内')
    this.writing++
    try {
      fs.rmSync(this.vaultPath, { recursive: true, force: true })
      this.copyDir(src, this.vaultPath)
      this.verifyRoot()
      this.reindex()
    } finally {
      this.writing--
    }
  }
}
