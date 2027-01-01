import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import yazl from 'yazl'
import iconv from 'iconv-lite'
import { Store } from './db'
import { BrainService } from './brain'
import { cleanseAndMigrateBrain, CleanseReport } from './cleanse'
import { ensureDir, listFilesRecursive, nowIso, safeRelativePath, sha256 } from './util'

const FORMAT = 'kairoden-markets-brain-package'
const FORMAT_VERSION = '1.0'
const EXCLUDE_NAMES = [
  '.backups',
  '.trash',
  '.workbuddy',
  '.zcode',
  'sessions',
  'node_modules',
  '__pycache__',
  'config.json',
  'heartbeat.json'
]
const BLOCKED_EXT = new Set([
  '.exe',
  '.dll',
  '.dylib',
  '.so',
  '.sh',
  '.command',
  '.bat',
  '.cmd',
  '.ps1',
  '.js',
  '.mjs',
  '.cjs',
  '.app',
  '.pkg',
  '.dmg',
  '.zip'
])
const MAGIC = Buffer.from('KDMKT-BRAIN-ENC-1\n', 'utf8')

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.csv',
  '.tsv',
  '.json',
  '.log',
  '.xml',
  '.html',
  '.htm',
  '.yml',
  '.yaml',
  '.ini',
  '.conf',
  '.gitignore'
])

function normalizeRelPath(input: string): string {
  let value = String(input || '').replace(/\ufeff/g, '').replace(/\\/g, '/')
  value = value.replace(/^[a-zA-Z]:\/?/, '').replace(/^\/+/, '')
  return value
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/')
}

function stripBom(value: string): string {
  return value.replace(/^\ufeff/, '')
}

function normalizeText(value: string): string {
  return stripBom(value).replace(/\r\n?/g, '\n')
}

function isTextPath(rel: string): boolean {
  const ext = path.extname(rel).toLowerCase()
  if (TEXT_EXTENSIONS.has(ext)) return true
  return rel.startsWith('.obsidian/') && ext === '.json'
}

function normalizeTextBuffer(buf: Buffer): Buffer {
  const text = buf.toString('utf8')
  if (text.includes('\ufffd')) return buf
  return Buffer.from(normalizeText(text), 'utf8')
}

function buffersEqual(current: Buffer, incoming: Buffer, rel: string): boolean {
  if (current.equals(incoming)) return true
  if (!isTextPath(rel)) return false
  return normalizeTextBuffer(current).equals(normalizeTextBuffer(incoming))
}

function hashMatches(buf: Buffer, expected: string, rel: string): boolean {
  if (sha256(buf) === expected) return true
  if (!isTextPath(rel)) return false
  return sha256(normalizeTextBuffer(buf)) === expected
}

export interface ExportOptions {
  exportType?: 'full' | 'user' | 'selected'
  selectedDirs?: string[]
  includeObsidian?: boolean
  encryptPassword?: string
  destination: string
}

export interface ExportResult {
  ok: boolean
  path: string
  encrypted: boolean
  files: number
  markdown: number
  bytes: number
  manifestSha256: string
  excluded: string[]
  warnings: string[]
}

export interface PackageFile {
  path: string
  bytes: number
  sha256: string
  mtime: string
  content?: Buffer
}

export interface ImportPreview {
  source: string
  packageName: string
  formatVersion: string
  rootVersion: string | null
  counts: { files: number; markdown: number; bytes: number }
  manifestValid: boolean | null
  hashErrors: string[]
  items: {
    path: string
    change: 'added' | 'modified' | 'same' | 'deleted' | 'ignored-root'
    currentBytes?: number
    incomingBytes?: number
    currentSha?: string
    incomingSha?: string
  }[]
  summary: { added: number; modified: number; same: number; deleted: number; ignoredRoot: number; conflicts: number }
  warnings: string[]
  tempDir: string
}

export interface ImportOptions {
  mode: 'replace' | 'merge' | 'fill-missing'
  resolutions?: Record<string, 'current' | 'incoming' | 'both'>
  sourceLabel?: string
  cleanseAfterImport?: boolean
}

export class BrainPackageService {
  store: Store
  brain: BrainService
  backupsDir: string

  constructor(store: Store, brain: BrainService, backupsDir: string) {
    this.store = store
    this.brain = brain
    this.backupsDir = backupsDir
  }

  private stamp(): string {
    return new Date().toISOString().replace(/[:.]/g, '-')
  }

  private packageId(): string {
    return this.store.getSetting('brain.package_id', 'kairoden-markets-local-brain')
  }

  private relativeFiles(exportType: 'full' | 'user' | 'selected', selectedDirs?: string[], includeObsidian = true): string[] {
    const root = path.resolve(this.brain.vaultPath)
    const walkExclude = ['.trash', '.backups', '.git', 'node_modules', '.workbuddy', '.zcode', 'sessions']
    const all = listFilesRecursive(root, walkExclude).map((f) => path.relative(root, f).replace(/\\/g, '/'))
    const dirs = (selectedDirs || []).map((d) => safeRelativePath(d)).filter(Boolean)
    return all.filter((rel) => {
      const parts = rel.split('/')
      if (parts.some((p) => EXCLUDE_NAMES.includes(p))) return false
      if (!includeObsidian && parts[0] === '.obsidian') return false
      if (rel === 'config.json' || rel === 'heartbeat.json') return false
      if (!includeObsidian && rel.startsWith('.obsidian/')) return false
      if (exportType === 'full') return true
      if (exportType === 'user') return !rel.startsWith('root/')
      if (exportType === 'selected') return dirs.some((d) => rel.startsWith(d + '/')) || dirs.length === 0
      return true
    })
  }

  async exportPackage(opts: ExportOptions): Promise<ExportResult> {
    const exportType = opts.exportType || 'full'
    const files = this.relativeFiles(exportType, opts.selectedDirs, opts.includeObsidian !== false)
    const warnings: string[] = []
    const entries: PackageFile[] = []
    const rootAbs = path.resolve(this.brain.vaultPath)
    for (const rel of files) {
      const full = path.resolve(rootAbs, rel)
      if (!full.startsWith(rootAbs + path.sep)) {
        warnings.push(`跳过越界路径 ${rel}`)
        continue
      }
      try {
        const buf = fs.readFileSync(full)
        const st = fs.statSync(full)
        entries.push({
          path: rel,
          bytes: buf.length,
          sha256: sha256(buf),
          mtime: new Date(st.mtimeMs).toISOString(),
          content: buf
        })
      } catch {
        warnings.push(`读取失败：${rel}`)
      }
    }
    const markdown = entries.filter((e) => e.path.endsWith('.md')).length
    const totalBytes = entries.reduce((s, e) => s + e.bytes, 0)
    const manifest = {
      format: FORMAT,
      format_version: FORMAT_VERSION,
      package_id: this.packageId(),
      package_name: `Kairoden_Markets_Brain_v${this.brain.rootVersion()}_${new Date().toISOString().slice(0, 10)}`,
      export_type: exportType,
      exported_at: nowIso(),
      source: {
        app: 'Kairoden Markets',
        app_version: this.store.getSetting('app.version', '2.0.0'),
        source_path: '<local vault>',
        root_version: this.brain.rootVersion()
      },
      counts: { files: entries.length, markdown, total_bytes: totalBytes },
      compatibility: { obsidian: '>=1.5', encoding: 'UTF-8', frontmatter: 'YAML', links: '[[wikilink]]' },
      excluded: [
        ...EXCLUDE_NAMES.map((e) => `${e}/`),
        'API Key',
        '登录密码',
        'Token',
        '会话记录',
        '服务器配置'
      ],
      privacy: {
        contains_personal_investment_records: true,
        contains_credentials: false,
        note: '仅含记忆与研究资料；不含 API Key、登录密码、会话与服务器配置。'
      },
      files: entries.map((e) => ({ path: e.path, bytes: e.bytes, sha256: e.sha256, mtime: e.mtime }))
    }
    const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')
    const zip = new yazl.ZipFile()
    for (const e of entries) {
      zip.addBuffer(e.content!, e.path, { mtime: new Date(e.mtime) })
    }
    zip.addBuffer(manifestBuf, 'manifest.json')
    zip.addBuffer(
      Buffer.from(
        `# Kairoden Markets AI Brain 导出包\n\n- 导出时间：${nowIso()}\n- root 版本：v${this.brain.rootVersion()}\n- 文件数：${entries.length}\n- Markdown：${markdown}\n- 总字节：${totalBytes}\n\n本目录可直接用 Obsidian 打开。导入包不含任何凭据、会话与服务器配置。\n`,
        'utf8'
      ),
      'README_EXPORT.md'
    )
    zip.end()
    const dest = path.resolve(opts.destination)
    ensureDir(path.dirname(dest))
    const tmpZip = path.join(path.dirname(dest), `.kairoden-export-${Date.now()}.zip`)
    let finalPath = dest
    let encrypted = false
    try {
      await pipeline(zip.outputStream as Readable, fs.createWriteStream(tmpZip))
      if (opts.encryptPassword) {
        if (opts.encryptPassword.length < 8) throw new Error('加密密码至少 8 位')
        const baseDest = dest.replace(/\.zip$/i, '')
        finalPath = /\.(enc|km-brain\.enc)$/i.test(baseDest) ? baseDest : `${baseDest}.km-brain.enc`
        this.encryptFile(tmpZip, finalPath, opts.encryptPassword)
        encrypted = true
      } else {
        if (fs.existsSync(finalPath)) fs.rmSync(finalPath, { force: true })
        fs.renameSync(tmpZip, finalPath)
      }
    } finally {
      if (fs.existsSync(tmpZip)) fs.rmSync(tmpZip, { force: true })
    }
    this.store.audit(
      null,
      'brain.export',
      { path: finalPath, files: entries.length, encrypted, exportType },
      'brain',
      finalPath
    )
    this.store.setSetting('brain.last_export', { path: finalPath, at: nowIso(), files: entries.length, encrypted })
    return {
      ok: true,
      path: finalPath,
      encrypted,
      files: entries.length,
      markdown,
      bytes: totalBytes,
      manifestSha256: sha256(manifestBuf),
      excluded: manifest.excluded,
      warnings
    }
  }

  private encryptFile(src: string, dest: string, password: string): void {
    const plain = fs.readFileSync(src)
    const salt = crypto.randomBytes(16)
    const iv = crypto.randomBytes(12)
    const key = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 })
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
    const tag = cipher.getAuthTag()
    const header = Buffer.alloc(4)
    header.writeUInt32BE(salt.length)
    ensureDir(path.dirname(dest))
    fs.writeFileSync(dest, Buffer.concat([MAGIC, header, salt, iv, tag, ciphertext]))
  }

  private decryptFile(src: string, password: string): Buffer {
    const data = fs.readFileSync(src)
    const magicLen = MAGIC.length
    if (data.length < magicLen + 4) throw new Error('不是有效的加密 Brain 包')
    if (!data.subarray(0, magicLen).equals(MAGIC)) throw new Error('不是有效的加密 Brain 包')
    const saltLen = data.readUInt32BE(magicLen)
    if (saltLen < 1 || saltLen > 128) throw new Error('加密包头部损坏')
    const saltStart = magicLen + 4
    const ivStart = saltStart + saltLen
    const tagStart = ivStart + 12
    const bodyStart = tagStart + 16
    if (data.length < bodyStart + 1) throw new Error('加密包内容不完整')
    const key = crypto.scryptSync(password, data.subarray(saltStart, ivStart), 32, { N: 16384, r: 8, p: 1 })
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(ivStart, tagStart))
    decipher.setAuthTag(data.subarray(tagStart, bodyStart))
    return Buffer.concat([decipher.update(data.subarray(bodyStart)), decipher.final()])
  }

  private decodeName(entry: yauzl.Entry): string {
    const raw = (entry as unknown as { fileName: Buffer | string }).fileName
    if (typeof raw === 'string') return raw
    if (entry.generalPurposeBitFlag & 0x800) return raw.toString('utf8')
    const cp437 = raw.toString('latin1')
    try {
      return iconv.decode(raw, 'gbk')
    } catch {
      return cp437
    }
  }

  private async readZip(
    filePath: string,
    password?: string
  ): Promise<{ files: Map<string, Buffer>; manifest: Record<string, unknown> | null; manifestPath: string | null }> {
    let buf: Buffer
    if (password) {
      buf = this.decryptFile(filePath, password)
    } else {
      buf = fs.readFileSync(filePath)
      if (buf.subarray(0, Math.min(64, buf.length)).toString('utf8').includes('KDMKT-BRAIN-ENC')) {
        throw new Error('该包已加密，请输入密码')
      }
    }
    const MAX_ENTRIES = 10_000
    const MAX_FILE_BYTES = 50 * 1024 * 1024
    const MAX_TOTAL_BYTES = 500 * 1024 * 1024
    const files = new Map<string, Buffer>()
    return await new Promise((resolve, reject) => {
      yauzl.fromBuffer(buf, { lazyEntries: true, decodeStrings: false }, (err, zipfile) => {
        if (err || !zipfile) return reject(err || new Error('无法读取 zip'))
        let settled = false
        let entryCount = 0
        let totalBytes = 0
        let manifest: Record<string, unknown> | null = null
        let manifestPath: string | null = null
        const finishErr = (e: Error): void => {
          if (settled) return
          settled = true
          try {
            zipfile.close()
          } catch {
            /* ignore close failure */
          }
          reject(e)
        }
        const finishOk = (): void => {
          if (settled) return
          settled = true
          try {
            zipfile.close()
          } catch {
            /* ignore close failure */
          }
          resolve({ files, manifest, manifestPath })
        }
        zipfile.on('entry', (entry: yauzl.Entry) => {
          entryCount += 1
          if (entryCount > MAX_ENTRIES) return finishErr(new Error('压缩包条目数超出上限'))
          const name = normalizeRelPath(this.decodeName(entry))
          if (!name || /\/$/.test(name)) {
            zipfile.readEntry()
            return
          }
          zipfile.openReadStream(entry, (e, stream) => {
            if (e || !stream) return finishErr(e || new Error('读取 zip 条目失败'))
            const chunks: Buffer[] = []
            let entryBytes = 0
            stream.on('data', (c: Buffer) => {
              entryBytes += c.length
              totalBytes += c.length
              if (entryBytes > MAX_FILE_BYTES || totalBytes > MAX_TOTAL_BYTES) {
                stream.destroy(new Error('压缩包解压体积超出上限'))
                return
              }
              chunks.push(c)
            })
            stream.on('end', () => {
              if (settled) return
              const content = Buffer.concat(chunks)
              const depth = name.split('/').filter(Boolean).length
              const base = path.basename(name)
              if (base === 'manifest.json' && depth <= 2) {
                manifestPath = name
                try {
                  manifest = JSON.parse(stripBom(content.toString('utf8'))) as Record<string, unknown>
                } catch {
                  manifest = null
                }
              } else if (base === 'README_EXPORT.md' && depth <= 2) {
                // Package documentation, not memory content.
              } else {
                files.set(name, content)
              }
              zipfile.readEntry()
            })
            stream.on('error', (streamErr: Error) => finishErr(streamErr))
          })
        })
        zipfile.on('end', finishOk)
        zipfile.on('error', (zipErr: Error) => finishErr(zipErr))
        zipfile.readEntry()
      })
    })
  }

  private normalizePackageRoot(files: Map<string, Buffer>, manifestPath: string | null = null): Map<string, Buffer> {
    const names = [...files.keys()]
    if (!names.length) return files
    const firstParts = new Set(names.map((n) => n.split('/')[0]))
    if (firstParts.size !== 1) return files
    const top = [...firstParts][0]
    const knownTop = new Set(['theses', 'insights', 'journal', 'facts', 'identity', 'system', 'skills', 'visualizations', 'root', '.obsidian'])
    if (knownTop.has(top.toLowerCase())) return files
    const hasTopLevelManifest = files.has('manifest.json') || (manifestPath != null && !manifestPath.includes('/'))
    if (hasTopLevelManifest) return files
    if (names.every((n) => n === top || n.startsWith(top + '/'))) {
      const out = new Map<string, Buffer>()
      for (const [k, v] of files) {
        const nk = k === top ? top : k.slice(top.length + 1)
        if (nk) out.set(nk, v)
      }
      return out
    }
    return files
  }

  private folderFiles(folder: string): Map<string, Buffer> {
    const out = new Map<string, Buffer>()
    for (const full of listFilesRecursive(folder, EXCLUDE_NAMES)) {
      const rel = normalizeRelPath(path.relative(folder, full))
      out.set(rel, fs.readFileSync(full))
    }
    return out
  }

  private isAllowed(rel: string): boolean {
    const ext = path.extname(rel).toLowerCase()
    if (BLOCKED_EXT.has(ext)) return false
    if (rel.startsWith('.obsidian/')) return true
    return true
  }

  private extractToTemp(files: Map<string, Buffer>): string {
    const tempDir = path.join(this.backupsDir, 'import-tmp', this.stamp())
    const base = path.resolve(tempDir)
    ensureDir(base)
    for (const [name, content] of files) {
      let rel: string
      try {
        rel = safeRelativePath(normalizeRelPath(name))
      } catch {
        continue
      }
      if (!rel || !this.isAllowed(rel)) continue
      const full = path.resolve(base, rel)
      if (!full.startsWith(base + path.sep)) continue
      ensureDir(path.dirname(full))
      fs.writeFileSync(full, isTextPath(rel) ? normalizeTextBuffer(content) : content)
    }
    return base
  }

  async preview(sourcePath: string, password?: string): Promise<ImportPreview> {
    const src = path.resolve(sourcePath)
    if (!fs.existsSync(src)) throw new Error('导入源不存在')
    const warnings: string[] = []
    const stat = fs.statSync(src)
    let files: Map<string, Buffer>
    let manifest: Record<string, unknown> | null = null
    if (stat.isDirectory()) {
      files = this.folderFiles(src)
    } else {
      const r = await this.readZip(src, password)
      files = this.normalizePackageRoot(r.files, r.manifestPath)
      manifest = r.manifest
    }
    const manifestValid = manifest ? manifest.format === FORMAT : null
    if (manifest && !manifestValid) warnings.push('manifest.format 不匹配，仍按文件夹内容预览')
    const hashErrors: string[] = []
    if (manifest && Array.isArray(manifest.files)) {
      const declared = manifest.files as { path: string; sha256: string }[]
      for (const d of declared) {
        const rel = normalizeRelPath(String(d.path || ''))
        const buf = files.get(rel)
        if (!buf) {
          hashErrors.push(`缺少文件：${rel || d.path}`)
          continue
        }
        if (!hashMatches(buf, String(d.sha256 || ''), rel)) hashErrors.push(`哈希不一致：${rel}`)
      }
      if (hashErrors.length) warnings.push(`manifest 校验有 ${hashErrors.length} 项异常，请谨慎导入`)
    }
    const tempDir = this.extractToTemp(files)
    const currentFiles = new Set(this.brain.allFiles())
    const currentRoot = path.resolve(this.brain.vaultPath)
    const items: ImportPreview['items'] = []
    const summary = { added: 0, modified: 0, same: 0, deleted: 0, ignoredRoot: 0, conflicts: 0 }
    for (const [relRaw, buf] of files) {
      let rel: string
      try {
        rel = safeRelativePath(normalizeRelPath(relRaw))
      } catch {
        continue
      }
      if (!rel || !this.isAllowed(rel)) continue
      if (rel.toLowerCase().startsWith('root/')) {
        summary.ignoredRoot++
        items.push({ path: rel, change: 'ignored-root', incomingBytes: buf.length })
        continue
      }
      if (!rel.endsWith('.md') && !currentFiles.has(rel) && BLOCKED_EXT.has(path.extname(rel))) continue
      const full = path.resolve(currentRoot, rel)
      if (!full.startsWith(currentRoot + path.sep)) continue
      const incomingSha = sha256(buf)
      if (!fs.existsSync(full)) {
        summary.added++
        items.push({ path: rel, change: 'added', incomingBytes: buf.length, incomingSha })
      } else {
        const cur = fs.readFileSync(full)
        const curSha = sha256(cur)
        if (buffersEqual(cur, buf, rel)) {
          summary.same++
          items.push({ path: rel, change: 'same', currentBytes: cur.length, incomingBytes: buf.length, currentSha: curSha, incomingSha })
        } else {
          summary.modified++
          summary.conflicts++
          items.push({
            path: rel,
            change: 'modified',
            currentBytes: cur.length,
            incomingBytes: buf.length,
            currentSha: curSha,
            incomingSha
          })
        }
      }
    }
    const incomingSet = new Set(items.filter((i) => i.change !== 'ignored-root').map((i) => i.path))
    for (const rel of currentFiles) {
      if (rel.startsWith('.trash/') || rel.startsWith('.backups/') || rel.toLowerCase().startsWith('root/')) continue
      if (!incomingSet.has(rel)) {
        summary.deleted++
        items.push({ path: rel, change: 'deleted' })
      }
    }
    const manifestCounts = manifest?.counts as { files?: number; markdown?: number } | undefined
    return {
      source: src,
      packageName: String(manifest?.package_name || path.basename(src)),
      formatVersion: String(manifest?.format_version || 'unknown'),
      rootVersion: (manifest?.source as { root_version?: string } | undefined)?.root_version || null,
      counts: {
        files: files.size,
        markdown: [...files.keys()].filter((n) => n.endsWith('.md')).length,
        bytes: [...files.values()].reduce((s, b) => s + b.length, 0)
      },
      manifestValid,
      hashErrors: hashErrors.slice(0, 100),
      items,
      summary,
      warnings,
      tempDir
    }
  }

  private backupVault(label: string): { id: number; path: string } {
    const dest = path.join(this.backupsDir, 'brain-import', this.stamp())
    this.brain.exportVaultSnapshot(dest)
    const rel = path.relative(this.backupsDir, dest)
    const res = this.store.db
      .prepare('INSERT INTO brain_backups (kind, path, label, meta, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('import-pre', dest, label, JSON.stringify({ rel }), nowIso())
    return { id: Number(res.lastInsertRowid), path: dest }
  }

  apply(preview: ImportPreview, opts: ImportOptions): Record<string, unknown> {
    const mode = opts.mode
    if (!['replace', 'merge', 'fill-missing'].includes(mode)) throw new Error('导入模式无效')
    const root = path.resolve(this.brain.vaultPath)
    const backupsBase = path.resolve(this.backupsDir)
    const importTmpBase = path.resolve(backupsBase, 'import-tmp')
    const temp = path.resolve(preview.tempDir)
    if (!temp.startsWith(backupsBase + path.sep)) throw new Error('临时目录越界')
    if (!fs.existsSync(temp) || !fs.statSync(temp).isDirectory()) throw new Error('导入临时目录不存在')
    if (preview.manifestValid === false && mode === 'replace') {
      throw new Error('manifest 格式无效，已拒绝整库覆盖导入')
    }
    const validIncoming = preview.items.filter((i) => i.change !== 'ignored-root' && i.change !== 'deleted')
    if (mode === 'replace' && !validIncoming.length) {
      throw new Error('导入包中没有有效文件，已拒绝整库覆盖')
    }
    const backup = this.backupVault(opts.sourceLabel || `导入前备份 ${path.basename(preview.source)}`)
    let applied = 0
    let skipped = 0
    let both = 0
    const now = this.stamp()
    try {
      if (mode === 'replace') {
        for (const rel of this.brain.allFiles()) {
          if (rel.toLowerCase().startsWith('root/') || rel.startsWith('.trash/') || rel.startsWith('.backups/')) continue
          const full = path.resolve(root, rel)
          if (!full.startsWith(root + path.sep)) continue
          fs.rmSync(full, { force: true })
        }
      }
      for (const item of preview.items) {
        if (item.change === 'ignored-root' || item.change === 'deleted') continue
        const src = path.resolve(temp, item.path)
        if (!src.startsWith(temp + path.sep)) throw new Error('导入路径越界')
        const dest = path.resolve(root, item.path)
        if (!dest.startsWith(root + path.sep)) throw new Error('目标路径越界')
        if (!fs.existsSync(src)) continue
        if (mode === 'fill-missing' && fs.existsSync(dest)) {
          skipped++
          continue
        }
        if (mode === 'merge' && item.change === 'modified') {
          const decision = opts.resolutions?.[item.path] || 'current'
          if (decision === 'current') {
            skipped++
            continue
          }
          if (decision === 'both') {
            const ext = path.extname(item.path)
            const alt = item.path.slice(0, item.path.length - ext.length) + `-imported-${now}` + ext
            const altDest = path.resolve(root, alt)
            if (!altDest.startsWith(root + path.sep)) throw new Error('目标路径越界')
            ensureDir(path.dirname(altDest))
            fs.copyFileSync(src, altDest)
            both++
            applied++
            continue
          }
        }
        ensureDir(path.dirname(dest))
        fs.copyFileSync(src, dest)
        applied++
      }
    } finally {
      if (temp.startsWith(importTmpBase + path.sep)) {
        try {
          fs.rmSync(temp, { recursive: true, force: true })
        } catch {
          /* ignore cleanup failure */
        }
      }
    }
    this.brain.verifyRoot()
    let documents = this.brain.reindex()
    const warnings: string[] = []
    const hasUserDirs = preview.items.some(
      (item) =>
        item.change !== 'ignored-root' &&
        item.change !== 'deleted' &&
        /^(theses|insights|journal)\//i.test(normalizeRelPath(item.path))
    )
    const explicitCleanse = opts.cleanseAfterImport
    const shouldCleanse = explicitCleanse ?? hasUserDirs
    let cleansed: CleanseReport | null = null
    if (shouldCleanse) {
      try {
        cleansed = cleanseAndMigrateBrain(this.store, this.brain, {
          destructive: explicitCleanse === true ? true : preview.summary.ignoredRoot === 0
        })
        if (cleansed.warnings.length) warnings.push(...cleansed.warnings)
        documents = this.brain.reindex()
      } catch (e) {
        warnings.push(`导入后清洗跳过：${(e as Error).message}`)
      }
    }
    const health = this.brain.auditReport()
    const report = {
      mode,
      source: preview.source,
      packageName: preview.packageName,
      applied,
      skipped,
      both,
      documents,
      backupPath: backup.path,
      backupId: backup.id,
      health,
      warnings,
      cleansed,
      at: nowIso()
    }
    this.store.db
      .prepare('UPDATE brain_backups SET meta = ? WHERE id = ?')
      .run(JSON.stringify({ ...JSON.parse(JSON.stringify({})), report }), backup.id)
    this.store.setSetting('brain.last_import', report)
    this.store.audit(null, 'brain.import', report, 'brain', preview.source)
    return report
  }

  rollback(backupId: number): Record<string, unknown> {
    const row = this.store.db.prepare('SELECT * FROM brain_backups WHERE id = ?').get(backupId) as
      | { id: number; path: string; kind: string; label: string }
      | undefined
    if (!row) throw new Error('备份不存在')
    const base = path.resolve(this.backupsDir)
    const src = path.resolve(row.path)
    if (!src.startsWith(base + path.sep)) throw new Error('备份路径越界')
    if (!fs.existsSync(src)) throw new Error('备份目录已不存在')
    const safety = this.backupVault(`回滚前自动备份 ${nowIso()}`)
    this.brain.importVaultSnapshot(src)
    const report = {
      ok: true,
      backupId,
      restoredFrom: row.path,
      safetyBackup: safety.path,
      documents: this.brain.stats().documents,
      at: nowIso()
    }
    this.store.audit(null, 'brain.rollback', report, 'brain', String(backupId))
    return report
  }

  listBackups(): Record<string, unknown>[] {
    return this.store.db
      .prepare('SELECT id, kind, path, label, meta, created_at FROM brain_backups ORDER BY id DESC LIMIT 100')
      .all() as Record<string, unknown>[]
  }

  updateTemplates(): { copied: string[]; skipped: number } {
    const template = this.brain.templateDir
    if (!fs.existsSync(template)) throw new Error('模板目录不存在')
    const copied: string[] = []
    let skipped = 0
    for (const rel of ['system', 'skills', 'visualizations']) {
      const dir = path.join(template, rel)
      if (!fs.existsSync(dir)) continue
      for (const full of listFilesRecursive(dir)) {
        const relPath = path.relative(template, full).replace(/\\/g, '/')
        const dest = this.brain.read.bind(this.brain) as unknown
        void dest
        let exists = false
        try {
          this.brain.read(relPath)
          exists = true
        } catch {
          exists = false
        }
        if (exists) {
          skipped++
          continue
        }
        const content = fs.readFileSync(full, 'utf8')
        this.brain.write(relPath, content, null, { mode: 'create', checkDuplicate: false })
        copied.push(relPath)
      }
    }
    return { copied, skipped }
  }
}
