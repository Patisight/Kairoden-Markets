import { Router } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { AppContext } from '../context'
import { AuthedRequest, makeAuthMiddleware, requireAdmin } from '../auth'
import { cleanseAndMigrateBrain } from '../cleanse'
import { ensureDir, safeRelativePath } from '../util'

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024

function ok(res: import('express').Response, data: unknown): void {
  res.json({ ok: true, data })
}

function decodeUploadBase64(value: unknown): Buffer {
  let raw = String(value || '').trim()
  const dataUri = raw.match(/^data:[^;,]*;base64,(.*)$/s)
  if (dataUri) raw = dataUri[1]
  if (!raw) return Buffer.alloc(0)
  return Buffer.from(raw, 'base64')
}

function sanitizeUploadName(value: unknown): string {
  const base = String(value || 'upload.zip')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || 'upload.zip'
  const cleaned = base
    .replace(/[^\w.\-\u4e00-\u9fff]+/g, '_')
    .replace(/^\.+/, '')
    .slice(-160)
  return cleaned || 'upload.zip'
}

function docId(value: unknown): string {
  const id = String(value || '').trim()
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('文档 ID 无效')
  return id
}

/** Build a path from a validated directory and file name; never from a raw path. */
function composeDocPath(dirValue: unknown, nameValue: unknown): string {
  const dir = String(dirValue || 'insights').replace(/^\/+|\/+$/g, '')
  if (!/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/i.test(dir)) throw new Error('目录不合法')
  const raw = String(nameValue || '').trim().replace(/\.md$/i, '')
  if (!raw || raw.length > 80 || raw.includes('/') || raw.includes('\\') || raw.includes('..') || raw.includes('\0')) {
    throw new Error('文件名不合法')
  }
  const lowerDir = dir.toLowerCase()
  if (lowerDir === 'root' || lowerDir.startsWith('root/')) throw new Error('root 根部层只读')
  return `${dir}/${raw}.md`
}

export function createBrainRouter(ctx: AppContext): Router {
  const r = Router()
  const auth = makeAuthMiddleware(ctx.store, ctx.secret)
  r.use(auth)

  r.get('/brain/stats', (_req, res) => ok(res, ctx.brain.stats()))

  r.get('/brain/tree', (_req, res) => ok(res, ctx.brain.tree()))

  r.get('/brain/search', (req, res) => {
    const q = String(req.query.q || '')
    const limit = Math.min(100, Number(req.query.limit || 30))
    ok(res, ctx.brain.search(q, limit))
  })

  r.get('/brain/tags', (_req, res) => ok(res, ctx.brain.tags()))

  r.get('/brain/health', (_req, res) => ok(res, ctx.brain.health()))

  r.get('/brain/audit', (_req, res) => ok(res, ctx.brain.auditReport()))

  r.get('/brain/graph', (req, res) => {
    const focus = req.query.focusId ? ctx.brain.pathById(docId(req.query.focusId)) : undefined
    const depth = Math.max(1, Math.min(3, Number(req.query.depth || 2)))
    ok(res, ctx.brain.graph(focus, depth, Math.min(1200, Number(req.query.limit || 600))))
  })

  r.get('/brain/resolve', (req, res) => {
    const path = String(req.query.path || '')
    const id = ctx.brain.idOfPath(path)
    if (!id) throw new Error('文档不存在')
    ok(res, { id, path: ctx.brain.pathById(id) })
  })

  r.get('/brain/doc', (req, res) => {
    const resolvedId = req.query.id
      ? docId(req.query.id)
      : req.query.path
        ? ctx.brain.idOfPath(String(req.query.path))
        : ''
    if (!resolvedId) throw new Error('文档不存在')
    ok(res, ctx.brain.readById(resolvedId))
  })

  r.get('/brain/links', (req, res) => {
    ok(res, ctx.brain.linksOf(ctx.brain.pathById(docId(req.query.id))))
  })

  r.get('/brain/transactions', (req, res) => {
    ok(res, ctx.brain.transactions(Math.min(500, Number(req.query.limit || 100))))
  })

  r.get('/brain/backups', (_req, res) => ok(res, ctx.brainPackages.listBackups()))

  r.post('/brain/reindex', (_req, res) => {
    const n = ctx.brain.reindex()
    ok(res, { documents: n })
  })

  r.post('/brain/verify-root', (_req, res) => {
    const restored = ctx.brain.verifyRoot()
    const documents = ctx.brain.reindex()
    ok(res, { restored, documents, rootVersion: ctx.brain.rootVersion() })
  })

  r.post('/brain/doc', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; dir?: string; name?: string; content?: string; mode?: 'create' | 'replace' }
    const content = String(b.content || '')
    const mode = b.mode === 'create' ? 'create' : 'replace'
    const path = mode === 'create' || !b.id ? composeDocPath(b.dir, b.name) : ctx.brain.pathById(docId(b.id))
    const doc = ctx.brain.write(path, content, req.user!.id, { mode })
    ok(res, doc)
  })

  r.post('/brain/append', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; content?: string }
    ok(res, ctx.brain.append(ctx.brain.pathById(docId(b.id)), String(b.content || ''), req.user!.id))
  })

  r.post('/brain/replace', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; search?: string; replace?: string }
    ok(
      res,
      ctx.brain.replaceExact(
        ctx.brain.pathById(docId(b.id)),
        String(b.search || ''),
        String(b.replace || ''),
        req.user!.id
      )
    )
  })

  r.post('/brain/move', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; dir?: string; name?: string }
    const r = ctx.brain.move(ctx.brain.pathById(docId(b.id)), composeDocPath(b.dir, b.name), req.user!.id)
    ok(res, { ...r, id: ctx.brain.idOfPath(r.moved) })
  })

  r.post('/brain/delete', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; reason?: string }
    ok(res, ctx.brain.softDelete(ctx.brain.pathById(docId(b.id)), req.user!.id, String(b.reason || '')))
  })

  r.post('/brain/supersede', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; note?: string }
    const r = ctx.brain.supersede(ctx.brain.pathById(docId(b.id)), req.user!.id, {
      note: b.note ? String(b.note) : undefined
    })
    ok(res, { ...r, id: ctx.brain.idOfPath(r.newPath) })
  })

  r.post('/brain/archive-section', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; heading?: string }
    ok(res, ctx.brain.archiveSection(ctx.brain.pathById(docId(b.id)), String(b.heading || ''), req.user!.id))
  })

  r.post('/brain/fix-frontmatter', (req: AuthedRequest, res) => {
    ok(res, ctx.brain.fixFrontmatter(ctx.brain.pathById(docId(req.body?.id)), req.user!.id))
  })

  r.get('/brain/export/estimate', (req, res) => {
    const type = String(req.query.type || 'full')
    const dirs = String(req.query.dirs || '')
      .split(',')
      .filter(Boolean)
    const stats = ctx.brain.stats()
    ok(res, { type, stats, dirs })
  })

  r.post('/brain/export', requireAdmin, async (req: AuthedRequest, res) => {
    const b = req.body as {
      destination?: string
      exportType?: 'full' | 'user' | 'selected'
      selectedDirs?: string[]
      includeObsidian?: boolean
      password?: string
    }
    let destination = String(b.destination || '').trim()
    if (!destination) {
      const name = `Kairoden_Markets_Brain_${new Date().toISOString().slice(0, 10)}.zip`
      destination = path.join(ctx.paths.dataRoot, 'exports', name)
    } else if (!path.isAbsolute(destination)) {
      destination = path.join(ctx.paths.dataRoot, 'exports', safeRelativePath(destination))
    }
    if (!destination.endsWith('.zip') && !destination.endsWith('.enc')) destination += '.zip'
    const result = await ctx.brainPackages.exportPackage({
      destination,
      exportType: b.exportType || 'full',
      selectedDirs: b.selectedDirs,
      includeObsidian: b.includeObsidian !== false,
      encryptPassword: b.password ? String(b.password) : undefined
    })
    ok(res, result)
  })

  r.post('/brain/import/upload', requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as { name?: string; contentBase64?: string }
    const safeName = sanitizeUploadName(b.name)
    const lower = safeName.toLowerCase()
    if (!lower.endsWith('.zip') && !lower.endsWith('.enc') && !lower.endsWith('.km-brain')) {
      throw new Error('仅支持 .zip / .enc / .km-brain 格式')
    }
    const buf = decodeUploadBase64(b.contentBase64)
    if (!buf.length) throw new Error('上传文件为空')
    if (buf.length > MAX_UPLOAD_BYTES) throw new Error('上传文件超过 100MB')
    const dir = ensureDir(path.join(ctx.paths.backupsDir, 'uploads'))
    const sourcePath = path.join(dir, `${Date.now()}-${safeName}`)
    fs.writeFileSync(sourcePath, buf)
    ctx.store.audit(req.user!.id, 'brain.upload', { name: safeName, bytes: buf.length }, 'brain', sourcePath)
    ok(res, { sourcePath, name: safeName, bytes: buf.length })
  })

  r.post('/brain/cleanse', requireAdmin, (_req, res) => {
    const summary = cleanseAndMigrateBrain(ctx.store, ctx.brain)
    const docs = ctx.brain.reindex()
    ok(res, { ...summary, summary, docs })
  })

  r.post('/brain/import/preview', requireAdmin, async (req: AuthedRequest, res) => {
    const b = req.body as { sourcePath?: string; password?: string }
    const src = String(b.sourcePath || '').trim()
    if (!src) throw new Error('请选择 Brain 包或文件夹')
    if (!fs.existsSync(src)) throw new Error('导入源不存在')
    const preview = await ctx.brainPackages.preview(src, b.password ? String(b.password) : undefined)
    const items = preview.items.slice(0, 2000)
    ok(res, {
      ...preview,
      items,
      tempDir: undefined,
      truncated: preview.items.length > items.length
    })
  })

  r.post('/brain/import/apply', requireAdmin, async (req: AuthedRequest, res) => {
    const b = req.body as {
      sourcePath?: string
      password?: string
      mode?: 'replace' | 'merge' | 'fill-missing'
      resolutions?: Record<string, 'current' | 'incoming' | 'both'>
      cleanseAfterImport?: boolean
    }
    const src = String(b.sourcePath || '').trim()
    if (!src) throw new Error('请选择 Brain 包或文件夹')
    const uploadsBase = path.resolve(ctx.paths.backupsDir, 'uploads')
    const resolvedSrc = path.resolve(src)
    try {
      const preview = await ctx.brainPackages.preview(src, b.password ? String(b.password) : undefined)
      const mode = b.mode === 'replace' || b.mode === 'fill-missing' ? b.mode : 'merge'
      const report = ctx.brainPackages.apply(preview, {
        mode,
        resolutions: b.resolutions || {},
        sourceLabel: `导入 ${path.basename(src)}`,
        cleanseAfterImport: b.cleanseAfterImport === undefined ? undefined : !!b.cleanseAfterImport
      })
      ok(res, report)
    } finally {
      if (resolvedSrc.startsWith(uploadsBase + path.sep) && fs.existsSync(resolvedSrc)) {
        try {
          fs.rmSync(resolvedSrc, { force: true })
        } catch {
          /* ignore temp upload cleanup error */
        }
      }
    }
  })

  r.post('/brain/rollback', requireAdmin, (req: AuthedRequest, res) => {
    ok(res, ctx.brainPackages.rollback(Number(req.body?.backupId || 0)))
  })

  r.post('/brain/templates/update', requireAdmin, (req: AuthedRequest, res) => {
    ok(res, ctx.brainPackages.updateTemplates())
  })

  r.get('/mentor-guidance', (_req, res) => {
    try {
      const doc = ctx.brain.read('system/mentor-guidance.md')
      ok(res, { content: doc.body, updatedAt: doc.mtime })
    } catch {
      ok(res, { content: '', updatedAt: null })
    }
  })

  r.put('/mentor-guidance', (req: AuthedRequest, res) => {
    // The human can only influence the agent's thinking through this page and
    // conversation; this endpoint never creates a trade or an approval.
    const content = String((req.body as { content?: string })?.content || '').slice(0, 30000)
    const doc = ctx.brain.write(
      'system/mentor-guidance.md',
      `---\ntype: system\ntitle: 用户长期指引\nupdated: ${new Date().toISOString().slice(0, 10)}\n---\n\n${content.trim()}\n`,
      req.user!.id,
      { mode: 'replace' }
    )
    ok(res, { path: doc.path, bytes: doc.bytes })
  })

  r.get('/brain/path', (_req, res) => {
    ok(res, { path: ctx.brain.vaultPath, dataRoot: ctx.paths.dataRoot })
  })

  r.post('/brain/reveal', (req, res) => {
    ok(res, { path: ctx.brain.vaultPath })
  })

  r.post('/brain/export-dir', (req, res) => {
    const dir = ensureDir(path.join(ctx.paths.dataRoot, 'exports'))
    ok(res, { path: dir })
  })

  r.delete('/brain/backups/:id', requireAdmin, (req: AuthedRequest, res) => {
    const row = ctx.store.db.prepare('SELECT * FROM brain_backups WHERE id = ?').get(Number(req.params.id)) as
      | { path: string }
      | undefined
    if (!row) throw new Error('备份不存在')
    const base = path.resolve(ctx.paths.backupsDir)
    const full = path.resolve(row.path)
    if (!full.startsWith(base + path.sep)) throw new Error('备份路径越界')
    fs.rmSync(full, { recursive: true, force: true })
    ctx.store.db.prepare('DELETE FROM brain_backups WHERE id = ?').run(Number(req.params.id))
    ctx.store.audit(req.user!.id, 'brain.backup.delete', { id: req.params.id })
    ok(res, { deleted: true })
  })

  r.get('/brain/root-manifest', (_req, res) => {
    const manifestFile = path.join(ctx.paths.brainTemplateDir, 'root-manifest.json')
    const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : {}
    ok(res, { version: ctx.brain.rootVersion(), manifest })
  })

  r.get('/brain/exported-files', requireAdmin, (req, res) => {
    const dir = path.join(ctx.paths.dataRoot, 'exports')
    if (!fs.existsSync(dir)) {
      ok(res, [])
      return
    }
    const items = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.zip') || f.endsWith('.enc'))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f))
        return { name: f, bytes: st.size, mtime: st.mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    ok(res, items)
  })

  return r
}
