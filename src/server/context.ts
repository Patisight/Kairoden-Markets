import path from 'node:path'
import { AppConfig, AppPaths, createPaths } from './config'
import { Store, openStore } from './db'
import { loadSecret } from './auth'
import { MarketService } from './market'
import { TradingService, DEFAULT_FEES } from './trading'
import { PerformanceService } from './performance'
import { BrainService } from './brain'
import { BrainPackageService } from './brainPackage'
import { ProviderService } from './providers'
import { AgentService } from './agent'
import { AgendaService } from './agenda'
import { HeartbeatService } from './heartbeat'
import { BackfillService } from './backfill'
import { CognitiveRepository } from './cognitiveRepo'
import { EvolutionService } from './evolution'
import { IntelRadarService } from './intelRadar'
import { MentorService } from './mentor'
import { MemoryConsolidationService } from './memoryConsolidation'
import { RhythmService } from './rhythm'
import { StorageMaintenanceService } from './storageMaintenance'
import {
  getAnnouncementDetail,
  getFinancialRedFlags,
  getRevenueBreakdown,
  getValuationAndPeers,
  listAnnouncements,
  multiSearchWeb
} from './researchData'
import { ResearchDataPort } from './tools'
import { uid } from './util'

export interface AppContext {
  config: AppConfig
  paths: AppPaths
  store: Store
  secret: string
  market: MarketService
  trading: TradingService
  performance: PerformanceService
  brain: BrainService
  brainPackages: BrainPackageService
  providers: ProviderService
  cognitive: CognitiveRepository
  evolution: EvolutionService
  mentor: MentorService
  memoryConsolidation: MemoryConsolidationService
  agenda: AgendaService
  intelRadar: IntelRadarService
  researchData: ResearchDataPort
  agent: AgentService
  heartbeat: HeartbeatService
  rhythm: RhythmService
  backfill: BackfillService
  storageMaintenance: StorageMaintenanceService
  stop: () => Promise<void>
}

export async function createAppContext(config: AppConfig): Promise<AppContext> {
  const paths = createPaths(config.paths.dataRoot, config.paths.resourcesDir, config.paths.staticDir)
  const store = openStore(paths.dbPath)
  const secret = loadSecret(paths.secretPath)
  const configuredBrain = store.getSetting<string>('brain.path', '')
  const brainPath = configuredBrain ? path.resolve(configuredBrain) : paths.brainPath

  const market = new MarketService(store)
  const trading = new TradingService(store, market)
  const performance = new PerformanceService(store)
  const brain = new BrainService(store, {
    vaultPath: brainPath,
    backupsDir: paths.backupsDir,
    templateDir: paths.brainTemplateDir
  })
  const brainPackages = new BrainPackageService(store, brain, paths.backupsDir)
  const providers = new ProviderService(store, secret)
  providers.ensureCatalogDefaults()
  const cognitive = new CognitiveRepository(store)
  const evolution = new EvolutionService({ store, performance, trading })
  const mentor = new MentorService(store, brain)
  const memoryConsolidation = new MemoryConsolidationService(store, brain, cognitive)
  const agenda = new AgendaService(store)
  const intelRadar = new IntelRadarService({ store, market })
  const researchData: ResearchDataPort = {
    listAnnouncements: async (rawCode, opts) => {
      const items = await listAnnouncements(rawCode, { limit: opts?.limit || 15, endDate: opts?.endDate })
      if (!opts?.category) return items
      const kw = opts.category.trim()
      return items.filter((x) => x.title.includes(kw) || x.column.includes(kw))
    },
    getAnnouncementDetail: (artCode, opts) => getAnnouncementDetail(artCode, opts),
    getRevenueBreakdown: (rawCode) => getRevenueBreakdown(rawCode),
    getStepZeroRedFlags: (rawCode) => getFinancialRedFlags(rawCode),
    getValuationAndPeers: (rawCode) => getValuationAndPeers(rawCode, market),
    searchWeb: (query, opts) => multiSearchWeb(query, opts)
  }
  const agent = new AgentService({ store, providers, brain, market, trading, performance, cognitive, evolution, mentor, agenda, researchData })
  const heartbeat = new HeartbeatService({ store, agent, brain, providers, market, trading, intelRadar, agenda })
  const rhythm = heartbeat.rhythm
  const backfill = new BackfillService({ store, agent, brain, market, trading, providers })
  const storageMaintenance = new StorageMaintenanceService({
    store,
    dataRoot: paths.dataRoot,
    backupsDir: paths.backupsDir,
    brainPath: () => brain.vaultPath
  })

  store.setSetting('app.version', config.appVersion)
  if (store.getSetting('trading.fees', undefined) == null) store.setSetting('trading.fees', DEFAULT_FEES)
  if (!store.getSetting('brain.package_id', '')) store.setSetting('brain.package_id', uid('brain-'))
  if (store.getSetting('agent.maxSteps', undefined) == null) store.setSetting('agent.maxSteps', 24)
  if (store.getSetting('agent.autoCompact', undefined) == null) store.setSetting('agent.autoCompact', true)
  if (store.getSetting('agent.compactThreshold', undefined) == null) store.setSetting('agent.compactThreshold', 0.78)
  if (store.getSetting('agent.memoryBudgetTokens', undefined) == null) store.setSetting('agent.memoryBudgetTokens', 32000)
  if (store.getSetting('agent.maxContextTokens', undefined) == null) store.setSetting('agent.maxContextTokens', 300000)
  if (store.getSetting('ui.defaultTheme', undefined) == null) store.setSetting('ui.defaultTheme', 'gold')
  if (store.getSetting('backup.retention', undefined) == null) store.setSetting('backup.retention', 7)

  const brainInfo = brain.init()
  store.audit(null, 'app.start', { version: config.appVersion, brainInfo, brainPath })
  await brain.startWatcher()
  return {
    config,
    paths,
    store,
    secret,
    market,
    trading,
    performance,
    brain,
    brainPackages,
    providers,
    cognitive,
    evolution,
    mentor,
    memoryConsolidation,
    agenda,
    intelRadar,
    researchData,
    agent,
    heartbeat,
    rhythm,
    backfill,
    storageMaintenance,
    stop: async () => {
      backfill.stop()
      intelRadar.stopScheduler()
      storageMaintenance.stopScheduler()
      await heartbeat.stopSchedulerAndWait(4000)
      await Promise.race([
        brain.stopWatcher().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 2000))
      ])
      if (store.db.open) store.close()
    }
  }
}
