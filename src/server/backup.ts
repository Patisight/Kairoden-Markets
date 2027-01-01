import fs from 'node:fs'
import path from 'node:path'
import { AppContext } from './context'
import { bjDate, ensureDir, nowIso } from './util'

export class BackupService {
  ctx: AppContext
  private timer: NodeJS.Timeout | null = null
  private bootTimer: NodeJS.Timeout | null = null
  private running = false

  constructor(ctx: AppContext) {
    this.ctx = ctx
  }

  private stamp(): string {
    const bj = new Date(Date.now() + 8 * 3600_000).toISOString().replace('T', '-').replace(/:/g, '').slice(0, 15)
    return bj
  }

  private lastAutoDate(): string | null {
    const row = this.ctx.store.db
      .prepare("SELECT created_at FROM backups WHERE kind = 'auto' ORDER BY id DESC LIMIT 1")
      .get() as { created_at: string } | undefined
    return row ? bjDate(new Date(row.created_at)) : null
  }

  async run(force = false): Promise<Record<string, unknown> | null> {
    if (this.running || !this.ctx.store.db.open) return null
    if (!force && this.ctx.store.getSetting<boolean>('app.autoBackup', true) === false) return null
    if (!force) {
      const hours = Math.max(1, Number(this.ctx.store.getSetting<number>('app.backupIntervalHours', 24)) || 24)
      const last = this.ctx.store.getSetting<{ at?: string } | null>('backup.last', null)
      const lastAt = last?.at ? Date.parse(last.at) : 0
      if (lastAt && Date.now() - lastAt < hours * 3600_000) return null
    }
    if (!force && this.ctx.store.getSetting<number>('app.backupIntervalHours', 24) === 24 && this.lastAutoDate() === bjDate(new Date())) return null
    this.running = true
    try {
      const stamp = this.stamp()
      const base = path.join(this.ctx.paths.backupsDir, 'auto', stamp)
      ensureDir(base)
      const dbPath = path.join(base, 'kairoden-markets.db')
      this.ctx.store.backupTo(dbPath)
      const brainDir = path.join(base, 'brain')
      this.ctx.brain.exportVaultSnapshot(brainDir)
      const size = fs.statSync(dbPath).size
      this.ctx.store.db
        .prepare('INSERT INTO backups (kind, path, label, size, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          'auto',
          base,
          `每日自动备份 ${bjDate(new Date())}`,
          size,
          JSON.stringify({ dbPath, brainDir }),
          nowIso()
        )
      this.ctx.store.setSetting('backup.last', { at: nowIso(), path: base, kind: 'auto' })
      this.ctx.store.audit(null, 'backup.auto', { path: base, size })
      this.prune()
      return { ok: true, path: base, size }
    } catch (e) {
      const admin = this.ctx.store.db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() as
        | { id: number }
        | undefined
      if (admin) this.ctx.store.notify(admin.id, 'backup', '自动备份失败', (e as Error).message)
      return { ok: false, error: (e as Error).message }
    } finally {
      this.running = false
    }
  }

  private prune(): void {
    const keep = Math.max(1, Number(this.ctx.store.getSetting('backup.retention', 7)))
    const rows = this.ctx.store.db
      .prepare("SELECT id, path FROM backups WHERE kind = 'auto' ORDER BY id DESC")
      .all() as { id: number; path: string }[]
    const base = path.resolve(this.ctx.paths.backupsDir, 'auto')
    for (const r of rows.slice(keep)) {
      const target = path.resolve(r.path)
      if (target.startsWith(base + path.sep)) {
        try {
          fs.rmSync(target, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
      this.ctx.store.db.prepare('DELETE FROM backups WHERE id = ?').run(r.id)
    }
  }

  start(): void {
    if (this.timer) return
    this.bootTimer = setTimeout(() => {
      this.bootTimer = null
      void this.run()
    }, 12_000)
    this.bootTimer.unref?.()
    this.timer = setInterval(() => {
      void this.run()
    }, 3600_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.bootTimer) clearTimeout(this.bootTimer)
    this.bootTimer = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
