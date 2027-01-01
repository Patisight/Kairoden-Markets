import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { Store } from './db'
import { bjDate, nowIso } from './util'

export interface StorageMaintenanceOptions {
  store: Store
  dataRoot: string
  backupsDir: string
  brainPath: string | (() => string)
}

export interface SessionStorageStats {
  total: number
  human: number
  heartbeat: number
  backfill: number
  emptyFailedHeartbeat: number
  oldHeartbeatCount: number
  messagesBytes: number
  toolCallsBytes: number
}

export interface StorageStats {
  dbBytes: number
  walBytes: number
  shmBytes: number
  brainBytes: number
  backupsBytes: number
  rawBackupCount: number
  compressedBackupCount: number
  autoBackupCount: number
  upgradeBackupBytes: number
  archivesBytes: number
  totalBytes: number
  sessions: SessionStorageStats
  lastMaintenanceAt: string | null
}

export interface CheckpointResult {
  beforeWalBytes: number
  afterWalBytes: number
  freedBytes: number
}

export interface BackupCompressionOptions {
  keepRawAuto?: number
  keepRawUpgrade?: number
  maxAutoBackups?: number
}

export interface BackupCompressionResult {
  compressedFiles: number
  prunedDirs: number
  beforeBytes: number
  afterBytes: number
  freedBytes: number
}

export interface SessionArchiveOptions {
  olderThanDays?: number
  archiveEmptyFailed?: boolean
}

export interface SessionArchiveResult {
  archivedEmptyCount: number
  compactedSessionsCount: number
  compactedToolRows: number
  archiveFiles: string[]
  freedApproxBytes: number
}

export interface OptimizeResult {
  checkpoint: CheckpointResult
  ftsOptimized: boolean
  optimized: boolean
  vacuumed: boolean
  lastMaintenanceAt: string
}

export interface DailyMaintenanceResult {
  checkpoint: CheckpointResult | null
  backups: BackupCompressionResult | null
  sessions: SessionArchiveResult | null
  errors: string[]
  lastMaintenanceAt: string
}

const MAINTENANCE_META_KEY = 'storage_last_maintenance'
const EMPTY_HEARTBEAT_GRACE_MS = 2 * 3600_000
const COMPACT_TOOL_RESULT_THRESHOLD = 1000
const COMPACT_TOOL_MESSAGE_THRESHOLD = 1500
const COMPACT_PREVIEW_CHARS = 240

interface ArchivedSessionPayload {
  session: Record<string, unknown>
  messages: Record<string, unknown>[]
  toolCalls: Record<string, unknown>[]
}

interface TimedFile {
  name: string
  full: string
  mtime: number
}

function textBytes(value: unknown): number {
  if (value == null) return 0
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8')
  if (Buffer.isBuffer(value)) return value.length
  return Buffer.byteLength(String(value), 'utf8')
}

function rowBytes(row: Record<string, unknown>): number {
  let total = 0
  for (const key of Object.keys(row)) {
    const value = row[key]
    if (typeof value === 'string') total += Buffer.byteLength(value, 'utf8')
    else if (Buffer.isBuffer(value)) total += value.length
  }
  return total
}

/**
 * Local storage governance: WAL checkpointing, gzip archiving of old backups
 * and bloated agent history, FTS optimization and scheduled maintenance.
 *
 * Historical data is never thrown away blindly: old backups and old
 * heartbeat/backfill session transcripts are preserved as gzip-compressed
 * archives on disk while live SQLite stays compact and fast.
 */
export class StorageMaintenanceService {
  private readonly store: Store
  private readonly dataRoot: string
  private readonly backupsDir: string
  private brainPathGetter: () => string
  private bootTimer: NodeJS.Timeout | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(opts: StorageMaintenanceOptions) {
    this.store = opts.store
    this.dataRoot = opts.dataRoot
    this.backupsDir = opts.backupsDir
    const bp = opts.brainPath
    this.brainPathGetter = typeof bp === 'function' ? bp : () => bp
  }

  setBrainPath(brainPath: string): void {
    this.brainPathGetter = () => brainPath
  }

  private currentBrainPath(): string {
    return this.brainPathGetter()
  }

  private isContainedReal(baseDir: string, targetPath: string): boolean {
    try {
      const lstat = fs.lstatSync(targetPath)
      if (lstat.isSymbolicLink()) return false
      const realBase = fs.realpathSync(baseDir)
      const realTarget = fs.realpathSync(targetPath)
      return realTarget.startsWith(realBase + path.sep)
    } catch {
      return false
    }
  }

  /** Recursively total file bytes under `p`; missing paths yield 0. */
  dirSize(p: string): number {
    let total = 0
    const walk = (dir: string): void => {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
        } else if (entry.isFile()) {
          try {
            total += fs.statSync(full).size
          } catch {
            /* ignore vanished or unreadable file */
          }
        }
      }
    }
    try {
      const stat = fs.statSync(p)
      if (stat.isFile()) return stat.size
      if (stat.isDirectory()) walk(p)
    } catch {
      return 0
    }
    return total
  }

  /** Size of a single file in bytes, or 0 when missing/unreadable. */
  fileSize(p: string): number {
    try {
      const stat = fs.statSync(p)
      return stat.isFile() ? stat.size : 0
    } catch {
      return 0
    }
  }

  getStats(): StorageStats {
    const dbPath = this.store.path
    const dbBytes = this.fileSize(dbPath)
    const walBytes = this.fileSize(`${dbPath}-wal`)
    const shmBytes = this.fileSize(`${dbPath}-shm`)
    const brainBytes = this.dirSize(this.currentBrainPath())
    const backupsBytes = this.dirSize(this.backupsDir)
    const counts = this.backupCounts()
    const archivesBytes = this.dirSize(path.join(this.dataRoot, 'archives'))
    const sessions = this.sessionStats()
    const lastMaintenanceAt = this.readMeta(MAINTENANCE_META_KEY)
    const totalBytes = dbBytes + walBytes + shmBytes + brainBytes + backupsBytes + archivesBytes
    return {
      dbBytes,
      walBytes,
      shmBytes,
      brainBytes,
      backupsBytes,
      rawBackupCount: counts.rawBackupCount,
      compressedBackupCount: counts.compressedBackupCount,
      autoBackupCount: counts.autoBackupCount,
      upgradeBackupBytes: counts.upgradeBackupBytes,
      archivesBytes,
      totalBytes,
      sessions,
      lastMaintenanceAt
    }
  }

  checkpointWal(): CheckpointResult {
    const walPath = `${this.store.path}-wal`
    const beforeWalBytes = this.fileSize(walPath)
    try {
      if (this.store.db.open) this.store.db.pragma('wal_checkpoint(TRUNCATE)')
    } catch {
      /* checkpoint is best-effort; never fail callers */
    }
    const afterWalBytes = this.fileSize(walPath)
    return {
      beforeWalBytes,
      afterWalBytes,
      freedBytes: Math.max(0, beforeWalBytes - afterWalBytes)
    }
  }

  compressOldBackups(opts: BackupCompressionOptions = {}): BackupCompressionResult {
    const keepRawAuto = this.intOpt(opts.keepRawAuto, 2, 0)
    const keepRawUpgrade = this.intOpt(opts.keepRawUpgrade, 1, 0)
    const maxAutoBackups = this.intOpt(opts.maxAutoBackups, 14, 0)
    const beforeBytes = this.dirSize(this.backupsDir)
    let compressedFiles = 0
    let prunedDirs = 0

    // 1) Daily auto backups under backups/auto/<stamp>/
    const autoDir = path.join(this.backupsDir, 'auto')
    const autoDirs = this.listDirs(autoDir)
    for (let i = 0; i < autoDirs.length; i++) {
      const entry = autoDirs[i]
      if (i >= maxAutoBackups) {
        const resolved = path.resolve(entry.full)
        const base = path.resolve(autoDir)
        if (!resolved.startsWith(base + path.sep)) continue
        if (!this.isContainedReal(autoDir, resolved)) continue
        try {
          fs.rmSync(fs.realpathSync(resolved), { recursive: true, force: true })
          prunedDirs++
          try {
            this.store.db.prepare("DELETE FROM backups WHERE kind = 'auto' AND path = ?").run(entry.full)
          } catch {
            /* backup registry row is optional */
          }
        } catch {
          /* leave directory for the next maintenance pass */
        }
      } else if (i >= keepRawAuto) {
        compressedFiles += this.compressDirDatabases(entry.full)
      }
    }

    // 2) Top-level pre-upgrade snapshots: backups/pre-*-upgrade.db
    const upgradeFiles: TimedFile[] = []
    try {
      for (const entry of fs.readdirSync(this.backupsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !/^pre-.+-upgrade\.db$/i.test(entry.name)) continue
        const full = path.join(this.backupsDir, entry.name)
        let mtime = 0
        try {
          mtime = fs.statSync(full).mtimeMs
        } catch {
          /* ignore */
        }
        upgradeFiles.push({ name: entry.name, full, mtime })
      }
    } catch {
      /* backups dir missing is fine */
    }
    upgradeFiles.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))
    for (let i = 0; i < upgradeFiles.length; i++) {
      if (i < keepRawUpgrade) continue
      const src = upgradeFiles[i].full
      if (!this.isContainedReal(this.backupsDir, src)) continue
      const dest = `${src}.gz`
      if (this.gzipFileAtomic(src, dest)) {
        try {
          fs.unlinkSync(src)
          compressedFiles++
        } catch {
          /* raw file remains; retried on next pass */
        }
      }
    }

    // 3) Clean up orphaned backups/import-tmp subdirectories older than 24h
    const importTmpDir = path.join(this.backupsDir, 'import-tmp')
    const staleImportCutoff = Date.now() - 24 * 3600_000
    const importDirs = this.listDirs(importTmpDir)
    for (const entry of importDirs) {
      if (entry.mtime >= staleImportCutoff) continue
      if (!this.isContainedReal(importTmpDir, entry.full)) continue
      try {
        fs.rmSync(fs.realpathSync(entry.full), { recursive: true, force: true })
        prunedDirs++
      } catch {
        /* leave directory for the next maintenance pass */
      }
    }

    const afterBytes = this.dirSize(this.backupsDir)
    return {
      compressedFiles,
      prunedDirs,
      beforeBytes,
      afterBytes,
      freedBytes: Math.max(0, beforeBytes - afterBytes)
    }
  }

  archiveSessions(opts: SessionArchiveOptions = {}): SessionArchiveResult {
    const olderThanDays = this.intOpt(opts.olderThanDays, 14, 0)
    const archiveEmptyFailed = opts.archiveEmptyFailed !== false
    const result: SessionArchiveResult = {
      archivedEmptyCount: 0,
      compactedSessionsCount: 0,
      compactedToolRows: 0,
      archiveFiles: [],
      freedApproxBytes: 0
    }
    const archiveDir = path.join(this.dataRoot, 'archives', 'sessions')
    try {
      fs.mkdirSync(archiveDir, { recursive: true })
    } catch {
      return result
    }
    const db = this.store.db
    if (!db.open) return result

    // A) Empty failed heartbeat shells: keep a compact archive, then drop the
    // redundant message rows (run summaries stay in rhythm_runs/heartbeat_runs).
    if (archiveEmptyFailed) {
      const cutoff = new Date(Date.now() - EMPTY_HEARTBEAT_GRACE_MS).toISOString()
      let candidates: Record<string, unknown>[] = []
      try {
        candidates = db
          .prepare(
            `SELECT s.* FROM agent_sessions s
             WHERE s.mode = 'heartbeat' AND s.status = 'active'
               AND (SELECT COUNT(*) FROM agent_messages m WHERE m.session_id = s.id) <= 2
               AND datetime(s.updated_at) < datetime(?)
               AND (
                 EXISTS (
                   SELECT 1 FROM rhythm_runs rr
                   WHERE rr.session_id = s.id AND rr.status IN ('error', 'stopped')
                 )
                 OR EXISTS (
                   SELECT 1 FROM heartbeat_runs hr
                   WHERE hr.user_id = s.user_id AND hr.status IN ('error', 'stopped')
                     AND hr.actions LIKE '%' || s.id || '%'
                 )
                 OR (
                   NOT EXISTS (
                     SELECT 1 FROM agent_messages m
                     WHERE m.session_id = s.id AND m.role = 'assistant'
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM rhythm_runs rr
                     WHERE rr.session_id = s.id AND rr.status = 'done'
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM heartbeat_runs hr
                     WHERE hr.user_id = s.user_id AND hr.status = 'done'
                       AND hr.actions LIKE '%' || s.id || '%'
                   )
                 )
               )
             ORDER BY s.updated_at ASC`
          )
          .all(cutoff) as Record<string, unknown>[]
      } catch {
        candidates = []
      }
      if (candidates.length) {
        const groups = new Map<string, ArchivedSessionPayload[]>()
        for (const session of candidates) {
          const month = this.monthOf(session.updated_at)
          const payload = this.collectSessionPayload(session)
          const list = groups.get(month) || []
          list.push(payload)
          groups.set(month, list)
        }
        const mark = db.prepare("UPDATE agent_sessions SET status = 'archived_empty' WHERE id = ? AND status = 'active'")
        const delMessages = db.prepare('DELETE FROM agent_messages WHERE session_id = ?')
        const delToolCalls = db.prepare('DELETE FROM agent_tool_calls WHERE session_id = ?')
        let fileIndex = 0
        for (const [month, group] of groups) {
          const file = this.uniqueArchivePath(
            archiveDir,
            `empty-heartbeats-${month}-${this.stamp()}`,
            '.jsonl.gz',
            fileIndex++
          )
          const lines = group
            .map((p) => JSON.stringify({ type: 'session', archivedAt: nowIso(), ...p }))
            .join('\n')
          if (!this.writeGzipAtomic(file, `${lines}\n`)) continue
          let freed = 0
          for (const p of group) {
            for (const m of p.messages) freed += rowBytes(m)
            for (const t of p.toolCalls) freed += rowBytes(t)
          }
          try {
            db.transaction(() => {
              for (const p of group) {
                const id = String(p.session.id)
                mark.run(id)
                delMessages.run(id)
                delToolCalls.run(id)
              }
            })()
          } catch {
            continue
          }
          result.archiveFiles.push(file)
          result.archivedEmptyCount += group.length
          result.freedApproxBytes += freed
        }
      }
    }

    // B) Old completed heartbeat / backfill sessions with oversized tool output.
    // Human conversations are never eligible (predicate requires heartbeat mode
    // or the 补录 backfill title prefix).
    const cutoff = new Date(Date.now() - olderThanDays * 86400_000).toISOString()
    let oldCandidates: Record<string, unknown>[] = []
    try {
      oldCandidates = db
        .prepare(
          `SELECT s.* FROM agent_sessions s
           WHERE s.status = 'active'
             AND (s.mode = 'heartbeat' OR s.title LIKE '补录%')
             AND datetime(s.updated_at) < datetime(?)
             AND (
               EXISTS (
                 SELECT 1 FROM agent_tool_calls t
                 WHERE t.session_id = s.id AND LENGTH(COALESCE(t.result, '')) > ?
               )
               OR EXISTS (
                 SELECT 1 FROM agent_messages m
                 WHERE m.session_id = s.id AND m.role = 'tool' AND LENGTH(COALESCE(m.content, '')) > ?
               )
             )
           ORDER BY s.updated_at ASC`
        )
        .all(cutoff, COMPACT_TOOL_RESULT_THRESHOLD, COMPACT_TOOL_MESSAGE_THRESHOLD) as Record<string, unknown>[]
    } catch {
      oldCandidates = []
    }
    if (oldCandidates.length) {
      const groups = new Map<string, ArchivedSessionPayload[]>()
      for (const session of oldCandidates) {
        const month = this.monthOf(session.updated_at)
        const payload = this.collectSessionPayload(session)
        const list = groups.get(month) || []
        list.push(payload)
        groups.set(month, list)
      }
      const updateTool = db.prepare('UPDATE agent_tool_calls SET result = ? WHERE id = ?')
      const updateMessage = db.prepare('UPDATE agent_messages SET content = ? WHERE id = ?')
      let fileIndex = 0
      for (const [month, group] of groups) {
        const file = this.uniqueArchivePath(
          archiveDir,
          `heartbeat-${month}-${this.stamp()}`,
          '.jsonl.gz',
          fileIndex++
        )
        const relPath = `archives/sessions/${path.basename(file)}`
        const marker = `[已压缩归档至 ${relPath}] `
        const lines = group
          .map((p) => JSON.stringify({ type: 'session', archivedAt: nowIso(), ...p }))
          .join('\n')
        if (!this.writeGzipAtomic(file, `${lines}\n`)) continue
        let toolRows = 0
        let compactedSessions = 0
        let freed = 0
        try {
          db.transaction(() => {
            for (const p of group) {
              let changed = false
              for (const tc of p.toolCalls) {
                const original = tc.result == null ? '' : String(tc.result)
                if (original.length <= COMPACT_TOOL_RESULT_THRESHOLD) continue
                const next = `${marker}${original.slice(0, COMPACT_PREVIEW_CHARS)}`
                updateTool.run(next, tc.id)
                toolRows++
                freed += Math.max(0, textBytes(original) - textBytes(next))
                changed = true
              }
              for (const m of p.messages) {
                if (m.role !== 'tool' || m.content == null) continue
                const original = String(m.content)
                if (original.length <= COMPACT_TOOL_MESSAGE_THRESHOLD) continue
                const next = `${marker}${original.slice(0, COMPACT_PREVIEW_CHARS)}`
                updateMessage.run(next, m.id)
                freed += Math.max(0, textBytes(original) - textBytes(next))
                changed = true
              }
              if (changed) compactedSessions++
            }
          })()
        } catch {
          continue
        }
        result.archiveFiles.push(file)
        result.compactedSessionsCount += compactedSessions
        result.compactedToolRows += toolRows
        result.freedApproxBytes += freed
      }
    }

    return result
  }

  optimizeDatabase(runVacuum = false): OptimizeResult {
    const checkpoint = this.checkpointWal()
    let ftsOptimized = false
    try {
      this.store.db.prepare("INSERT INTO brain_fts(brain_fts) VALUES('optimize')").run()
      ftsOptimized = true
    } catch {
      /* FTS table may not exist yet on very old databases */
    }
    let optimized = false
    try {
      this.store.db.pragma('optimize')
      optimized = true
    } catch {
      /* best effort */
    }
    let vacuumed = false
    if (runVacuum) {
      try {
        if (this.store.db.open) {
          this.store.db.exec('VACUUM')
          vacuumed = true
        }
      } catch {
        /* VACUUM can fail when another connection holds a lock; skip safely */
      }
    }
    const lastMaintenanceAt = nowIso()
    this.writeMeta(MAINTENANCE_META_KEY, lastMaintenanceAt)
    return { checkpoint, ftsOptimized, optimized, vacuumed, lastMaintenanceAt }
  }

  runDailyMaintenance(): DailyMaintenanceResult {
    const errors: string[] = []
    let checkpoint: CheckpointResult | null = null
    let backups: BackupCompressionResult | null = null
    let sessions: SessionArchiveResult | null = null
    try {
      checkpoint = this.checkpointWal()
    } catch (e) {
      errors.push(`checkpoint: ${(e as Error).message}`)
    }
    try {
      backups = this.compressOldBackups()
    } catch (e) {
      errors.push(`backups: ${(e as Error).message}`)
    }
    try {
      sessions = this.archiveSessions({ olderThanDays: 14, archiveEmptyFailed: true })
    } catch (e) {
      errors.push(`sessions: ${(e as Error).message}`)
    }
    const lastMaintenanceAt = nowIso()
    this.writeMeta(MAINTENANCE_META_KEY, lastMaintenanceAt)
    return { checkpoint, backups, sessions, errors, lastMaintenanceAt }
  }

  startScheduler(): void {
    if (this.timer) return
    this.bootTimer = setTimeout(() => {
      this.bootTimer = null
      try {
        this.checkpointWal()
      } catch {
        /* best effort */
      }
      // Run overdue maintenance on startup so users who restart daily still get cleanup.
      try {
        const last = this.store.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(MAINTENANCE_META_KEY) as
          | { value?: string }
          | undefined
        const lastMs = last?.value ? Date.parse(last.value) : 0
        if (!Number.isFinite(lastMs) || Date.now() - lastMs >= 20 * 3600_000) {
          this.runDailyMaintenance()
        }
      } catch {
        /* best effort */
      }
      // Prune brain-files snapshots older than 14 days so disk cannot grow unboundedly.
      try {
        const bfRoot = path.join(this.backupsDir, 'brain-files')
        if (fs.existsSync(bfRoot)) {
          const cutoff = Date.now() - 14 * 86400_000
          for (const name of fs.readdirSync(bfRoot)) {
            const p = path.join(bfRoot, name)
            try {
              const st = fs.statSync(p)
              if (st.mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true })
            } catch {
              /* skip locked entry */
            }
          }
        }
      } catch {
        /* best effort */
      }
      // Run database optimize weekly.
      try {
        const lastOpt = this.store.db.prepare('SELECT value FROM app_meta WHERE key = ?').get('storage_last_optimize') as
          | { value?: string }
          | undefined
        const optMs = lastOpt?.value ? Date.parse(lastOpt.value) : 0
        if (!Number.isFinite(optMs) || Date.now() - optMs >= 7 * 86400_000) {
          this.optimizeDatabase()
          this.writeMeta('storage_last_optimize', nowIso())
        }
      } catch {
        /* best effort */
      }
    }, 30_000)
    this.bootTimer.unref?.()
    this.timer = setInterval(() => {
      try {
        this.runDailyMaintenance()
      } catch {
        /* runDailyMaintenance already guards each step */
      }
    }, 24 * 3600_000)
    this.timer.unref?.()
  }

  stopScheduler(): void {
    if (this.bootTimer) clearTimeout(this.bootTimer)
    this.bootTimer = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  // ---------- internals ----------

  private intOpt(value: unknown, fallback: number, min: number): number {
    const n = Number(value)
    if (value == null || !Number.isFinite(n)) return fallback
    return Math.max(min, Math.floor(n))
  }

  private stamp(): string {
    const t = new Date(Date.now() + 8 * 3600_000).toISOString()
    return `${t.slice(0, 10).replace(/-/g, '')}-${t.slice(11, 19).replace(/:/g, '')}`
  }

  private monthOf(value: unknown): string {
    try {
      const d = new Date(String(value || ''))
      if (!Number.isNaN(d.getTime())) return bjDate(d).slice(0, 7)
    } catch {
      /* ignore invalid timestamps */
    }
    return bjDate(new Date()).slice(0, 7)
  }

  private uniqueArchivePath(dir: string, base: string, ext: string, salt = 0): string {
    let attempt = salt
    let file = path.join(dir, `${base}${ext}`)
    while (fs.existsSync(file)) {
      attempt++
      file = path.join(dir, `${base}-${attempt}${ext}`)
    }
    return file
  }

  private collectSessionPayload(session: Record<string, unknown>): ArchivedSessionPayload {
    const id = String(session.id || '')
    let messages: Record<string, unknown>[] = []
    let toolCalls: Record<string, unknown>[] = []
    try {
      messages = this.store.db
        .prepare('SELECT * FROM agent_messages WHERE session_id = ? ORDER BY id ASC')
        .all(id) as Record<string, unknown>[]
    } catch {
      messages = []
    }
    try {
      toolCalls = this.store.db
        .prepare('SELECT * FROM agent_tool_calls WHERE session_id = ? ORDER BY id ASC')
        .all(id) as Record<string, unknown>[]
    } catch {
      toolCalls = []
    }
    return { session, messages, toolCalls }
  }

  private listDirs(dir: string): TimedFile[] {
    const out: TimedFile[] = []
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const full = path.join(dir, entry.name)
        let mtime = 0
        try {
          mtime = fs.statSync(full).mtimeMs
        } catch {
          /* ignore */
        }
        out.push({ name: entry.name, full, mtime })
      }
    } catch {
      return []
    }
    out.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))
    return out
  }

  private compressDirDatabases(dir: string): number {
    let count = 0
    const walk = (current: string): void => {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(current, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        if (!entry.isFile() || !entry.name.endsWith('.db')) continue
        if (!this.isContainedReal(this.backupsDir, full)) continue
        const dest = `${full}.gz`
        if (!this.gzipFileAtomic(full, dest)) continue
        try {
          fs.unlinkSync(full)
          count++
        } catch {
          /* keep both; next pass retries */
        }
      }
    }
    walk(dir)
    return count
  }

  private gzipFileAtomic(src: string, dest: string): boolean {
    let tmp = ''
    try {
      const data = fs.readFileSync(src)
      const gz = zlib.gzipSync(data)
      if (!gz.length) return false
      tmp = `${dest}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      fs.writeFileSync(tmp, gz)
      let size = 0
      try {
        size = fs.statSync(tmp).size
      } catch {
        size = 0
      }
      if (size <= 0) {
        try {
          fs.rmSync(tmp, { force: true })
        } catch {
          /* ignore */
        }
        return false
      }
      fs.renameSync(tmp, dest)
      tmp = ''
      return this.fileSize(dest) > 0
    } catch {
      if (tmp) {
        try {
          fs.rmSync(tmp, { force: true })
        } catch {
          /* ignore */
        }
      }
      return false
    }
  }

  private writeGzipAtomic(file: string, text: string): boolean {
    let tmp = ''
    try {
      const gz = zlib.gzipSync(Buffer.from(text, 'utf8'))
      if (!gz.length) return false
      tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      fs.writeFileSync(tmp, gz)
      let size = 0
      try {
        size = fs.statSync(tmp).size
      } catch {
        size = 0
      }
      if (size <= 0) {
        try {
          fs.rmSync(tmp, { force: true })
        } catch {
          /* ignore */
        }
        return false
      }
      fs.renameSync(tmp, file)
      tmp = ''
      return this.fileSize(file) > 0
    } catch {
      if (tmp) {
        try {
          fs.rmSync(tmp, { force: true })
        } catch {
          /* ignore */
        }
      }
      return false
    }
  }

  private backupCounts(): {
    rawBackupCount: number
    compressedBackupCount: number
    autoBackupCount: number
    upgradeBackupBytes: number
  } {
    let rawBackupCount = 0
    let compressedBackupCount = 0
    let autoBackupCount = 0
    let upgradeBackupBytes = 0
    const walk = (dir: string): void => {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
        } else if (entry.isFile()) {
          if (entry.name.endsWith('.db.gz')) compressedBackupCount++
          else if (entry.name.endsWith('.db')) rawBackupCount++
        }
      }
    }
    walk(this.backupsDir)
    try {
      autoBackupCount = fs
        .readdirSync(path.join(this.backupsDir, 'auto'), { withFileTypes: true })
        .filter((e) => e.isDirectory()).length
    } catch {
      autoBackupCount = 0
    }
    try {
      for (const entry of fs.readdirSync(this.backupsDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        if (!/^pre-.+-upgrade\.db(\.gz)?$/i.test(entry.name)) continue
        upgradeBackupBytes += this.fileSize(path.join(this.backupsDir, entry.name))
      }
    } catch {
      upgradeBackupBytes = 0
    }
    return { rawBackupCount, compressedBackupCount, autoBackupCount, upgradeBackupBytes }
  }

  private sessionStats(): SessionStorageStats {
    const empty: SessionStorageStats = {
      total: 0,
      human: 0,
      heartbeat: 0,
      backfill: 0,
      emptyFailedHeartbeat: 0,
      oldHeartbeatCount: 0,
      messagesBytes: 0,
      toolCallsBytes: 0
    }
    try {
      if (!this.store.db.open) return empty
      const db = this.store.db
      const num = (row: unknown): number => Number((row as { n?: number } | undefined)?.n || 0)
      const total = num(
        db.prepare("SELECT COUNT(*) AS n FROM agent_sessions WHERE status <> 'deleted'").get()
      )
      const human = num(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM agent_sessions
             WHERE status <> 'deleted' AND COALESCE(mode, '') <> 'heartbeat' AND title NOT LIKE '补录%'`
          )
          .get()
      )
      const heartbeat = num(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM agent_sessions
             WHERE status <> 'deleted' AND COALESCE(mode, '') = 'heartbeat'`
          )
          .get()
      )
      const backfill = num(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM agent_sessions
             WHERE status <> 'deleted' AND COALESCE(mode, '') <> 'heartbeat' AND title LIKE '补录%'`
          )
          .get()
      )
      const cutoff2h = new Date(Date.now() - EMPTY_HEARTBEAT_GRACE_MS).toISOString()
      const emptyFailedHeartbeat = num(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM agent_sessions s
             WHERE s.mode = 'heartbeat' AND s.status = 'active'
               AND (SELECT COUNT(*) FROM agent_messages m WHERE m.session_id = s.id) <= 2
               AND datetime(s.updated_at) < datetime(?)
               AND (
                 EXISTS (
                   SELECT 1 FROM rhythm_runs rr
                   WHERE rr.session_id = s.id AND rr.status IN ('error', 'stopped')
                 )
                 OR EXISTS (
                   SELECT 1 FROM heartbeat_runs hr
                   WHERE hr.user_id = s.user_id AND hr.status IN ('error', 'stopped')
                     AND hr.actions LIKE '%' || s.id || '%'
                 )
                 OR (
                   NOT EXISTS (
                     SELECT 1 FROM agent_messages m
                     WHERE m.session_id = s.id AND m.role = 'assistant'
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM rhythm_runs rr
                     WHERE rr.session_id = s.id AND rr.status = 'done'
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM heartbeat_runs hr
                     WHERE hr.user_id = s.user_id AND hr.status = 'done'
                       AND hr.actions LIKE '%' || s.id || '%'
                   )
                 )
               )`
          )
          .get(cutoff2h)
      )
      const cutoff14d = new Date(Date.now() - 14 * 86400_000).toISOString()
      const oldHeartbeatCount = num(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM agent_sessions s
             WHERE s.status = 'active'
               AND (s.mode = 'heartbeat' OR s.title LIKE '补录%')
               AND datetime(s.updated_at) < datetime(?)`
          )
          .get(cutoff14d)
      )
      const messagesBytes = num(
        db
          .prepare(
            `SELECT COALESCE(SUM(
               LENGTH(CAST(COALESCE(content, '') AS BLOB)) +
               LENGTH(CAST(COALESCE(reasoning, '') AS BLOB)) +
               LENGTH(CAST(COALESCE(tool_calls, '') AS BLOB))
             ), 0) AS n FROM agent_messages`
          )
          .get()
      )
      const toolCallsBytes = num(
        db
          .prepare(
            `SELECT COALESCE(SUM(
               LENGTH(CAST(COALESCE(args, '') AS BLOB)) +
               LENGTH(CAST(COALESCE(result, '') AS BLOB))
             ), 0) AS n FROM agent_tool_calls`
          )
          .get()
      )
      return {
        total,
        human,
        heartbeat,
        backfill,
        emptyFailedHeartbeat,
        oldHeartbeatCount,
        messagesBytes,
        toolCallsBytes
      }
    } catch {
      return empty
    }
  }

  private readMeta(key: string): string | null {
    try {
      if (!this.store.db.open) return null
      const row = this.store.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
        | { value: string }
        | undefined
      return row?.value ?? null
    } catch {
      return null
    }
  }

  private writeMeta(key: string, value: string): void {
    try {
      if (!this.store.db.open) return
      this.store.db
        .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
        .run(key, value)
    } catch {
      /* metadata persistence is best effort */
    }
  }
}
