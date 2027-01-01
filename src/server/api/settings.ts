import { Router } from 'express'
import { AppContext } from '../context'
import { AuthedRequest, makeAuthMiddleware, requireAdmin } from '../auth'
import { HeartbeatConfig } from '../heartbeat'
import { RhythmPhase } from '../rhythm'
import { providerPresets } from '../providers'
import { clearDataRootPointer, DB_FILE_NAME, findBackupDbFile, writeDataRootPointer } from '../config'
import { applyGitUpdate, checkForUpdates, DEFAULT_UPDATE_REPO, getLocalGitInfo, normalizeChannel, UpdatePlan } from '../updater'
import { ensureDir, nowIso } from '../util'
import fs from 'node:fs'
import path from 'node:path'

function ok(res: import('express').Response, data: unknown): void {
  res.json({ ok: true, data })
}

function providerParam(req: AuthedRequest): string {
  return String(req.params.id)
}

function finiteNum(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
}

function optionalFiniteNum(value: unknown): number | undefined {
  if (value == null || value === '') return undefined
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error('数值参数无效')
  return n
}

function isProviderReady(p: { apiKey?: string; baseUrl?: string } | null | undefined): boolean {
  if (!p) return false
  if (p.apiKey) return true
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(String(p.baseUrl || ''))
}

export function createHeartbeatRouter(ctx: AppContext): Router {
  const r = Router()
  const auth = makeAuthMiddleware(ctx.store, ctx.secret)
  r.use(auth)

  r.get('/heartbeat/state', (req: AuthedRequest, res) => ok(res, ctx.heartbeat.state(req.user!.id)))
  r.get('/heartbeat/preview', (req: AuthedRequest, res) => ok(res, ctx.heartbeat.preview(req.user!.id)))
  r.get('/heartbeat/history', (req: AuthedRequest, res) =>
    ok(res, ctx.heartbeat.history(req.user!.id, finiteNum(req.query.limit, 30, 1, 100)))
  )

  r.put('/heartbeat/config', (req: AuthedRequest, res) => {
    const b = req.body as Partial<HeartbeatConfig>
    ok(res, ctx.heartbeat.updateConfig(req.user!.id, b))
  })

  r.post('/heartbeat/run', async (req: AuthedRequest, res) => {
    const result = await ctx.heartbeat.runNow(req.user!.id, 'manual', req.body?.phase as RhythmPhase | undefined)
    ok(res, result)
  })

  r.post('/heartbeat/stop', (req: AuthedRequest, res) => {
    ok(res, { stopped: ctx.heartbeat.stop(req.user!.id) })
  })

  r.post('/heartbeat/run-async', (req: AuthedRequest, res) => {
    const state = ctx.heartbeat.state(req.user!.id)
    if (state.running) throw new Error('心跳正在运行')
    const userId = req.user!.id
    const phase = req.body?.phase as RhythmPhase | undefined
    void ctx.heartbeat.runNow(userId, 'manual', phase).catch((e: Error) => {
      try {
        ctx.store.notify(userId, 'heartbeat', '手动心跳失败', e.message)
      } catch {
        /* ignore */
      }
    })
    ok(res, { started: true })
  })

  r.post('/heartbeat/schedule', (req: AuthedRequest, res) => {
    const b = req.body as { at?: string; reason?: string }
    const at = String(b.at || '')
    const t = Date.parse(at)
    if (!Number.isFinite(t)) throw new Error('时间无效')
    if (t <= Date.now()) throw new Error('唤醒时间必须是未来时间；如需立刻执行请点击「立即运行」')
    ctx.heartbeat.scheduleNext(req.user!.id, t, String(b.reason || '手动安排'), null, { clearBackoff: true })
    ok(res, ctx.heartbeat.state(req.user!.id))
  })

  r.post('/heartbeat/cancel-next', (req: AuthedRequest, res) => {
    ok(res, ctx.heartbeat.cancelNext(req.user!.id))
  })

  // ---------- historical backfill ----------
  r.get('/backfill/plan', (req: AuthedRequest, res) => ok(res, ctx.backfill.plan(req.user!.id)))
  r.get('/backfill/status', (req: AuthedRequest, res) => ok(res, ctx.backfill.status(req.user!.id)))

  r.post('/backfill/start', (req: AuthedRequest, res) => {
    const b = req.body as { dates?: unknown; research?: string }
    const dates = Array.isArray(b.dates) ? b.dates.map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : undefined
    ok(res, ctx.backfill.start(req.user!.id, { dates, research: b.research }))
  })

  r.post('/backfill/pause', (req: AuthedRequest, res) => ok(res, ctx.backfill.pause(req.user!.id)))
  r.post('/backfill/resume', (req: AuthedRequest, res) => ok(res, ctx.backfill.resume(req.user!.id)))
  r.post('/backfill/cancel', (req: AuthedRequest, res) => ok(res, ctx.backfill.cancel(req.user!.id)))

  return r
}

export function createSettingsRouter(ctx: AppContext): Router {
  const r = Router()
  const auth = makeAuthMiddleware(ctx.store, ctx.secret)
  r.use(auth)

  r.get('/settings', (req: AuthedRequest, res) => {
    const providers = ctx.providers.publicList()
    ok(res, {
      app: {
        version: ctx.config.appVersion,
        dataRoot: ctx.paths.dataRoot,
        dataMode: ctx.config.dataMode || 'os-default',
        defaultDataRoot: ctx.config.defaultDataRoot || ctx.paths.dataRoot,
        appDir: ctx.config.appDir || process.cwd(),
        brainPath: ctx.brain.vaultPath,
        dbPath: ctx.paths.dbPath,
        backupsDir: ctx.paths.backupsDir,
        updateChannel: normalizeChannel(ctx.store.getSetting('app.updateChannel', ctx.config.appVersion.includes('-') ? 'beta' : 'stable')),
        updateRepo: String(ctx.store.getSetting('app.updateRepo', '') || process.env.KAIRODEN_MARKETS_UPDATE_REPO || DEFAULT_UPDATE_REPO),
        platform: process.platform,
        electron: process.versions.electron || null,
        node: process.versions.node,
        autoLaunch: ctx.store.getSetting('app.autoLaunch', false),
        closeToTray: ctx.store.getSetting('app.closeToTray', true),
        startMinimized: ctx.store.getSetting('app.startMinimized', false),
        notifications: ctx.store.getSetting('app.notifications', true),
        autoBackup: ctx.store.getSetting('app.autoBackup', true),
        backupIntervalHours: ctx.store.getSetting('app.backupIntervalHours', 24),
        quoteRefreshSec: ctx.store.getSetting('app.quoteRefreshSec', 10),
        klineFullHistory: ctx.store.getSetting('app.klineFullHistory', true),
        preventSleepWhileAutonomous: ctx.store.getSetting('app.preventSleepWhileAutonomous', false)
      },
      providers,
      activeProviderId: ctx.providers.activeId(),
      providerPresets: providerPresets(),
      agent: {
        maxSteps: ctx.store.getSetting('agent.maxSteps', 24),
        autoCompact: ctx.store.getSetting('agent.autoCompact', true),
        compactThreshold: ctx.store.getSetting('agent.compactThreshold', 0.78),
        memoryBudgetTokens: ctx.store.getSetting('agent.memoryBudgetTokens', 60000),
        maxContextTokens: ctx.store.getSetting('agent.maxContextTokens', 300000),
        // This world is intentionally autonomous: the agent trades without a human
        // approval gate. Kept in the payload so older clients don't break.
        tradeApproval: false
      },
      trading: ctx.trading.fees(),
      ui: ctx.store.getUserSetting(req.user!.id, 'ui', {}),
      backup: {
        retention: ctx.store.getSetting('backup.retention', 7),
        last: ctx.store.getSetting('backup.last', null)
      },
      brain: ctx.brain.stats()
    })
  })

  r.put('/settings/agent', requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const maxSteps = optionalFiniteNum(b.maxSteps)
    if (maxSteps != null) ctx.store.setSetting('agent.maxSteps', Math.max(1, Math.min(50, Math.round(maxSteps))))
    if (b.autoCompact != null) ctx.store.setSetting('agent.autoCompact', !!b.autoCompact)
    const compactThreshold = optionalFiniteNum(b.compactThreshold)
    if (compactThreshold != null)
      ctx.store.setSetting('agent.compactThreshold', Math.max(0.3, Math.min(0.95, compactThreshold)))
    const memoryBudgetTokens = optionalFiniteNum(b.memoryBudgetTokens)
    if (memoryBudgetTokens != null) {
      if (memoryBudgetTokens < 8000 || memoryBudgetTokens > 64000) {
        throw new Error('记忆预算需在 8000–64000 tokens 之间')
      }
      ctx.store.setSetting('agent.memoryBudgetTokens', Math.round(memoryBudgetTokens))
    }
    const maxContextTokens = optionalFiniteNum(b.maxContextTokens)
    if (maxContextTokens != null)
      ctx.store.setSetting('agent.maxContextTokens', Math.max(32000, Math.min(300000, Math.round(maxContextTokens))))
    // Trading approval is intentionally not configurable: the agent is the sole
    // investor in this simulated world.
    ctx.store.audit(req.user!.id, 'settings.agent', b)
    ok(res, { saved: true })
  })

  r.put('/settings/trading', requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const reqNum = (v: unknown, label: string, min: number, max: number): number => {
      if (v == null || String(v).trim() === '') throw new Error(`请填写${label}（若为零费率请明确输入 0）`)
      const n = Number(v)
      if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label}需在 ${min}–${max} 之间`)
      return n
    }
    const cur = ctx.trading.fees()
    const fees = {
      commissionRate: b.commissionRate !== undefined ? reqNum(b.commissionRate, '佣金率', 0, 0.01) : cur.commissionRate,
      minCommission: b.minCommission !== undefined ? reqNum(b.minCommission, '最低佣金', 0, 100) : cur.minCommission,
      stampTaxRate: b.stampTaxRate !== undefined ? reqNum(b.stampTaxRate, '印花税率', 0, 0.01) : cur.stampTaxRate,
      transferFeeRate: b.transferFeeRate !== undefined ? reqNum(b.transferFeeRate, '过户费率', 0, 0.01) : cur.transferFeeRate,
      lotSize: b.lotSize !== undefined ? Math.round(reqNum(b.lotSize, '每手股数', 1, 1000)) : cur.lotSize,
      slippageBps: b.slippageBps !== undefined ? reqNum(b.slippageBps, '滑点（bps）', 0, 100) : (cur.slippageBps ?? 2)
    }
    ctx.store.setSetting('trading.fees', fees)
    ctx.store.audit(req.user!.id, 'settings.trading', fees)
    ok(res, fees)
  })

  r.put('/settings/app', requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const bools = [
      'autoLaunch',
      'closeToTray',
      'startMinimized',
      'notifications',
      'autoBackup',
      'klineFullHistory',
      'preventSleepWhileAutonomous'
    ]
    for (const k of bools) if (b[k] != null) ctx.store.setSetting(`app.${k}`, !!b[k])
    const backupIntervalHours = optionalFiniteNum(b.backupIntervalHours)
    if (backupIntervalHours != null)
      ctx.store.setSetting('app.backupIntervalHours', Math.max(1, Math.min(168, backupIntervalHours)))
    const quoteRefreshSec = optionalFiniteNum(b.quoteRefreshSec)
    if (quoteRefreshSec != null)
      ctx.store.setSetting('app.quoteRefreshSec', Math.max(3, Math.min(120, quoteRefreshSec)))
    ctx.store.audit(req.user!.id, 'settings.app', b)
    ok(res, {
      autoLaunch: ctx.store.getSetting('app.autoLaunch', false),
      closeToTray: ctx.store.getSetting('app.closeToTray', true),
      startMinimized: ctx.store.getSetting('app.startMinimized', false),
      notifications: ctx.store.getSetting('app.notifications', true),
      autoBackup: ctx.store.getSetting('app.autoBackup', true),
      backupIntervalHours: ctx.store.getSetting('app.backupIntervalHours', 24),
      quoteRefreshSec: ctx.store.getSetting('app.quoteRefreshSec', 10),
      klineFullHistory: ctx.store.getSetting('app.klineFullHistory', true),
      preventSleepWhileAutonomous: ctx.store.getSetting('app.preventSleepWhileAutonomous', false)
    })
  })

  r.get('/settings/ui', (req: AuthedRequest, res) => {
    ok(res, ctx.store.getUserSetting(req.user!.id, 'ui', {}))
  })

  r.put('/settings/ui', (req: AuthedRequest, res) => {
    const cur = ctx.store.getUserSetting<Record<string, unknown>>(req.user!.id, 'ui', {})
    const next = { ...cur, ...(req.body as Record<string, unknown>) }
    ctx.store.setUserSetting(req.user!.id, 'ui', next)
    ok(res, next)
  })

  r.get('/providers', (_req, res) => {
    ok(res, {
      providers: ctx.providers.publicList(),
      activeId: ctx.providers.activeId(),
      presets: providerPresets()
    })
  })

  r.get('/providers/presets', (_req, res) => {
    ok(res, providerPresets())
  })

  r.post('/providers', requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const p = ctx.providers.add({
      name: String(b.name || ''),
      preset: b.preset ? String(b.preset) : undefined,
      protocol: 'openai',
      baseUrl: b.baseUrl ? String(b.baseUrl) : undefined,
      model: String(b.model || ''),
      subModel: b.subModel ? String(b.subModel) : undefined,
      temperature: optionalFiniteNum(b.temperature),
      maxTokens: optionalFiniteNum(b.maxTokens),
      contextWindow: optionalFiniteNum(b.contextWindow),
      apiKey: b.apiKey ? String(b.apiKey) : undefined,
      enabled: b.enabled !== false
    })
    ctx.store.audit(req.user!.id, 'provider.add', { id: p.id, name: p.name, preset: p.preset })
    ok(res, p)
  })

  r.put('/providers/:id', requireAdmin, (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const p = ctx.providers.update(providerParam(req), {
      name: b.name ? String(b.name) : undefined,
      preset: b.preset != null ? String(b.preset) : undefined,
      protocol: b.protocol != null ? 'openai' : undefined,
      baseUrl: b.baseUrl != null ? String(b.baseUrl) : undefined,
      model: b.model ? String(b.model) : undefined,
      subModel: b.subModel != null ? String(b.subModel) : undefined,
      temperature: optionalFiniteNum(b.temperature),
      maxTokens: optionalFiniteNum(b.maxTokens),
      contextWindow: optionalFiniteNum(b.contextWindow),
      apiKey: b.apiKey ? String(b.apiKey) : undefined,
      enabled: b.enabled != null ? !!b.enabled : undefined
    })
    ctx.heartbeat.clearAllBackoffs()
    ctx.store.audit(req.user!.id, 'provider.update', { id: p.id, preset: p.preset })
    ok(res, p)
  })

  r.delete('/providers/:id', requireAdmin, (req: AuthedRequest, res) => {
    ctx.providers.remove(providerParam(req))
    ctx.store.audit(req.user!.id, 'provider.remove', { id: providerParam(req) })
    ok(res, { deleted: true })
  })

  r.post('/providers/:id/activate', requireAdmin, (req: AuthedRequest, res) => {
    ctx.providers.setActive(providerParam(req))
    ctx.heartbeat.clearAllBackoffs()
    ok(res, { activeId: providerParam(req) })
  })

  r.post('/providers/:id/test', requireAdmin, async (req: AuthedRequest, res) => {
    ok(res, await ctx.agent.testProvider(providerParam(req)))
  })

  r.post('/providers/:id/models/refresh', requireAdmin, async (req: AuthedRequest, res) => {
    ok(res, { models: await ctx.providers.refreshModels(providerParam(req)) })
  })

  r.post('/settings/brain-path', requireAdmin, async (req: AuthedRequest, res) => {
    const b = req.body as { path?: string; migrate?: boolean }
    const target = String(b.path || '').trim()
    if (!target || !path.isAbsolute(target)) throw new Error('请输入绝对路径')
    if (path.resolve(target) === path.resolve(ctx.brain.vaultPath)) {
      ok(res, { path: ctx.brain.vaultPath, changed: false })
      return
    }
    if (fs.existsSync(target) && fs.readdirSync(target).length > 0) throw new Error('目标目录非空，请选择空目录')
    ensureDir(target)
    if (b.migrate !== false) {
      const backup = path.join(ctx.paths.backupsDir, 'brain-path', new Date().toISOString().replace(/[:.]/g, '-'))
      ctx.brain.exportVaultSnapshot(backup)
      fs.cpSync(ctx.brain.vaultPath, target, { recursive: true })
      ctx.store.audit(req.user!.id, 'brain.path.migrate', { from: ctx.brain.vaultPath, to: target, backup })
    }
    ctx.store.setSetting('brain.path', target)
    await ctx.brain.stopWatcher()
    ctx.brain.setVaultPath(target)
    ctx.storageMaintenance.setBrainPath(target)
    await ctx.brain.startWatcher()
    ok(res, { path: target, changed: true })
  })

  r.post('/settings/backup', requireAdmin, (req: AuthedRequest, res) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const base = path.join(ctx.paths.backupsDir, 'manual', stamp)
    ensureDir(base)
    const dbPath = path.join(base, DB_FILE_NAME)
    ctx.store.backupTo(dbPath)
    const brainDir = path.join(base, 'brain')
    ctx.brain.exportVaultSnapshot(brainDir)
    const size = fs.statSync(dbPath).size
    ctx.store.db
      .prepare('INSERT INTO backups (kind, path, label, size, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('manual', base, `手动备份 ${stamp}`, size, JSON.stringify({ dbPath, brainDir }), nowIso())
    ctx.store.setSetting('backup.last', { at: nowIso(), path: base })
    ctx.store.audit(req.user!.id, 'backup.create', { path: base })
    ok(res, { path: base, size })
  })

  r.get('/settings/backups', requireAdmin, (req: AuthedRequest, res) => {
    ok(res, ctx.store.db.prepare('SELECT * FROM backups ORDER BY id DESC LIMIT 100').all())
  })

  r.post('/settings/restore-db', requireAdmin, (req: AuthedRequest, res) => {
    const id = Number(req.body?.backupId)
    if (!Number.isFinite(id) || id <= 0) throw new Error('备份 ID 无效')
    const row = ctx.store.db.prepare('SELECT * FROM backups WHERE id = ?').get(Math.floor(id)) as
      | { id: number; path: string; kind: string }
      | undefined
    if (!row) throw new Error('备份不存在')
    const base = fs.realpathSync(path.resolve(ctx.paths.backupsDir))
    const backupDir = fs.realpathSync(path.resolve(row.path))
    if (!backupDir.startsWith(base + path.sep)) throw new Error('备份路径越界')
    const dbFile = findBackupDbFile(backupDir)
    if (!dbFile) throw new Error('该备份中没有数据库文件')
    const compressed = dbFile.endsWith('.gz')
    const pointer = path.join(ctx.paths.dataRoot, 'pending-restore.json')
    fs.writeFileSync(
      pointer,
      JSON.stringify(
        {
          backupId: row.id,
          backupDir,
          dbFile,
          compressed,
          requestedBy: req.user!.id,
          requestedAt: nowIso()
        },
        null,
        2
      )
    )
    ctx.store.audit(req.user!.id, 'backup.restore.request', { backupId: row.id, backupDir, compressed })
    ok(res, { restartRequired: true, backupDir, dbFile, compressed })
  })

  r.get('/settings/health', async (req: AuthedRequest, res) => {
    const provider = ctx.providers.get()
    ok(res, {
      server: { ok: true, time: nowIso(), pid: process.pid },
      brain: ctx.brain.stats(),
      provider: provider ? { name: provider.name, model: provider.model, ready: isProviderReady(provider) } : null,
      db: { path: ctx.paths.dbPath, size: fs.existsSync(ctx.paths.dbPath) ? fs.statSync(ctx.paths.dbPath).size : 0 },
      heartbeat: ctx.heartbeat.state(req.user!.id)
    })
  })

  // ---------- storage governance ----------
  r.get('/storage/stats', (_req: AuthedRequest, res) => {
    ok(res, ctx.storageMaintenance.getStats())
  })

  r.post('/storage/checkpoint', requireAdmin, (req: AuthedRequest, res) => {
    const result = ctx.storageMaintenance.checkpointWal()
    ctx.store.audit(req.user!.id, 'storage.checkpoint', result)
    ok(res, result)
  })

  r.post('/storage/archive-backups', requireAdmin, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as {
      keepRawAuto?: number
      keepRawUpgrade?: number
      maxAutoBackups?: number
    }
    const result = ctx.storageMaintenance.compressOldBackups(body)
    ctx.store.audit(req.user!.id, 'storage.archive_backups', result)
    ok(res, result)
  })

  r.post('/storage/archive-sessions', requireAdmin, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as { olderThanDays?: number; archiveEmptyFailed?: boolean }
    const result = ctx.storageMaintenance.archiveSessions(body)
    ctx.store.audit(req.user!.id, 'storage.archive_sessions', result)
    ok(res, result)
  })

  r.post('/storage/maintenance', requireAdmin, (req: AuthedRequest, res) => {
    const runVacuum = !!req.body?.vacuum
    const result = ctx.storageMaintenance.runDailyMaintenance()
    ctx.storageMaintenance.optimizeDatabase(runVacuum)
    const stats = ctx.storageMaintenance.getStats()
    ctx.store.audit(req.user!.id, 'storage.maintenance', { result, vacuum: runVacuum })
    ok(res, { result, stats })
  })

  // ---------- data root & zero-server remote updater ----------
  r.post('/settings/data-root', requireAdmin, (req: AuthedRequest, res) => {
    const b = (req.body || {}) as { path?: string; reset?: boolean }
    const defRoot = ctx.config.defaultDataRoot || ctx.paths.dataRoot
    if (b.reset) {
      clearDataRootPointer(defRoot)
      ctx.store.audit(req.user!.id, 'data_root.reset', { defaultDataRoot: defRoot })
      ok(res, { restartRequired: true, target: defRoot, mode: 'os-default' })
      return
    }
    const target = String(b.path || '').trim()
    if (!target || !path.isAbsolute(target)) throw new Error('请输入有效的绝对路径')
    const resolved = path.resolve(target)
    if (resolved === path.parse(resolved).root) throw new Error('数据目录不能是文件系统根目录')
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error('目标目录不存在')
    writeDataRootPointer(defRoot, resolved)
    ctx.store.audit(req.user!.id, 'data_root.pointer', { target: resolved })
    ok(res, { restartRequired: true, target: resolved, mode: 'pointer' })
  })

  r.get('/updates/status', (_req: AuthedRequest, res) => {
    const appDir = ctx.config.appDir || process.cwd()
    const channel = normalizeChannel(ctx.store.getSetting('app.updateChannel', ctx.config.appVersion.includes('-') ? 'beta' : 'stable'))
    const configuredRepo = String(ctx.store.getSetting('app.updateRepo', '') || process.env.KAIRODEN_MARKETS_UPDATE_REPO || DEFAULT_UPDATE_REPO)
    const git = getLocalGitInfo(appDir, configuredRepo)
    const lastPlan = ctx.store.getSetting<UpdatePlan | null>('app.lastUpdatePlan', null)
    ok(res, {
      version: ctx.config.appVersion,
      channel,
      repo: git.effectiveRepo,
      appDir,
      dataRoot: ctx.paths.dataRoot,
      dataMode: ctx.config.dataMode || 'os-default',
      git,
      lastPlan
    })
  })

  r.put('/updates/channel', requireAdmin, (req: AuthedRequest, res) => {
    const channel = normalizeChannel(req.body?.channel)
    ctx.store.setSetting('app.updateChannel', channel)
    ctx.store.setSetting('app.lastUpdatePlan', null)
    ctx.store.audit(req.user!.id, 'updates.channel', { channel })
    ok(res, { channel })
  })

  r.post('/updates/check', async (req: AuthedRequest, res) => {
    const appDir = ctx.config.appDir || process.cwd()
    const savedChannel = ctx.store.getSetting('app.updateChannel', ctx.config.appVersion.includes('-') ? 'beta' : 'stable')
    const channel = req.body?.channel ? normalizeChannel(req.body.channel) : normalizeChannel(savedChannel)
    const configuredRepo = String(ctx.store.getSetting('app.updateRepo', '') || process.env.KAIRODEN_MARKETS_UPDATE_REPO || DEFAULT_UPDATE_REPO)
    const result = await checkForUpdates({
      currentVersion: ctx.config.appVersion,
      channel,
      appDir,
      configuredRepo
    })
    ctx.store.setSetting('app.lastUpdatePlan', result.plan)
    ok(res, result)
  })

  r.post('/updates/apply', requireAdmin, (req: AuthedRequest, res) => {
    const appDir = ctx.config.appDir || process.cwd()
    const channel = normalizeChannel(ctx.store.getSetting('app.updateChannel', ctx.config.appVersion.includes('-') ? 'beta' : 'stable'))
    const configuredRepo = String(ctx.store.getSetting('app.updateRepo', '') || process.env.KAIRODEN_MARKETS_UPDATE_REPO || DEFAULT_UPDATE_REPO)
    const plan = ctx.store.getSetting<UpdatePlan | null>('app.lastUpdatePlan', null)
    if (!plan || (req.body?.planId && String(req.body.planId) !== plan.planId)) {
      throw new Error('更新计划缺失或不匹配，请重新点击“检查远程更新”')
    }
    const result = applyGitUpdate({
      plan,
      appDir,
      expectedRepo: configuredRepo,
      expectedChannel: channel
    })
    if (result.ok) {
      ctx.store.setSetting('app.lastUpdatePlan', null)
      ctx.store.audit(req.user!.id, 'updates.apply', { target: result.updatedTo, commit: result.commit })
    }
    ok(res, result)
  })

  return r
}
