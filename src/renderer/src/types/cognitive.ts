/**
 * Shared read models for the Kairoden Markets cognitive surface.
 *
 * The server returns snake_case rows for most cognitive tables, so these types
 * mirror the SQL row shape rather than inventing a second DTO layer.
 */

export type ThesisRating = '核心' | '持有' | '观察' | '警惕' | '回避'
export type PredictionStatus = 'pending' | 'hit' | 'miss' | 'expired' | 'void'
export type MentorStance = 'agree' | 'challenge' | 'partial'
export type ReflectionStatus = 'draft' | 'validated' | 'promoted' | 'superseded' | 'rejected'
export type SignalGrade = 'A' | 'B' | 'C'
export type RhythmPhase =
  | 'pre_market'
  | 'intraday_check'
  | 'post_close'
  | 'evening_research'
  | 'weekly_monthly'
  | 'research_pulse'

export type AgentTaskType =
  | 'macro_news'
  | 'discover_targets'
  | 'deep_stock_eval'
  | 'kline_technical'
  | 'thesis_refresh'
  | 'prediction_audit'
  | 'sector_chain'
  | 'follow_up'

export type AgentTaskStatus = 'pending' | 'in_progress' | 'done' | 'skipped'

export interface AgentTaskItem {
  id: number
  user_id?: number
  task_type: AgentTaskType
  title: string
  target_code: string | null
  target_name: string | null
  sector: string | null
  priority: number
  status: AgentTaskStatus
  rationale: string | null
  source: string
  due_at: string | null
  outcome_summary: string | null
  artifact_paths: string | null
  session_id: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export interface AgentTaskStats {
  pending: number
  inProgress: number
  doneToday: number
  totalDone: number
}

export interface IntelRadarScan {
  scannedAt?: string | null
  lastScanAt?: string | null
  macroWires?: number
  scannedCodesCount?: number
  ingestedA?: number
  filteredNoise?: number
  duplicates?: number
}

export interface IntelRadarStats {
  lastScan?: IntelRadarScan | null
  lastScanAt?: string | null
  macroWires?: number
  scannedCodesCount?: number
  ingestedA?: number
  filteredNoise?: number
  duplicates?: number
  grades?: { A?: number; B?: number; C?: number; deleted?: number }
}

export interface AccountSnapshot {
  id: number
  name: string
  type: string
  initialCapital?: number
  cash?: number
  marketValue?: number
  totalAssets?: number
  totalPnl?: number
  totalPnlPct?: number
  todayPnl?: number
  todayPnlPct?: number
  positionCount?: number
  quoteStale?: boolean
  quoteTime?: string
}

export interface ThesisRecord {
  code: string
  name: string
  track_beta: string
  moat_alpha: string
  valuation_ruler: string
  rating: string
  status: string
  key_catalysts: string
  falsifiers: string
  target_pct: number
  brain_path: string
  version: number
  created_at: string
  updated_at: string
}

export interface ThesisRevision {
  id: number
  code: string
  change_type: string
  prev_rating: string | null
  next_rating: string | null
  prev_summary: string | null
  next_summary: string | null
  reason: string
  evidence_paths: string | null
  session_id: string | null
  created_at: string
}

export interface PredictionStats {
  total: number
  pending: number
  hit: number
  miss: number
  expired: number
  hitRatePct: number | null
}

export interface PredictionItem {
  id: number
  created_date: string
  target_code: string | null
  target_name: string | null
  claim: string
  verify_metric: string | null
  falsify_condition: string | null
  verify_by: string | null
  status: PredictionStatus
  outcome_note: string | null
  evidence_path: string | null
  resolved_at: string | null
  created_at: string
}

export interface ReflectionCandidate {
  id: number
  source_type: string
  target_doc: string
  proposed_change: string
  rationale: string
  evidence_refs: string
  evidence_count: number
  status: ReflectionStatus
  month_bucket: string
  archive_path?: string | null
  session_id: string | null
  created_at: string
  reviewed_at: string | null
}

export interface PhilosophyEvolutionRecord {
  id: number
  target_doc: string
  trigger_type: string
  title: string
  before_belief: string
  after_belief: string
  dialectical_reasoning: string
  counterargument: string
  personality_shift: string | null
  evidence_refs: string
  archive_path: string | null
  status: string
  session_id: string | null
  created_at: string
  rolled_back_at: string | null
}

export interface HeartbeatHealthDiagnostics {
  total7d: number
  done7d: number
  error7d: number
  stopped7d: number
  successRatePct: number
  byReason: { rate_limit: number; billing?: number; timeout: number; network: number; other: number }
  consecutiveErrors: number
  suspended: boolean
  lastError: string | null
  lastFailureKind: string | null
}

export interface MemoryHealthTierStat {
  tier: 'L0' | 'L1' | 'L2' | 'L3' | 'Archive' | 'Other'
  label: string
  docs: number
  bytes: number
}

export interface MemoryHealthReport {
  generatedAt: string
  oversizedLivingDocs: { path: string; bytes: number; thresholdBytes: number; rotatable: boolean }[]
  readyReflections: { id: number; targetDoc: string; evidenceCount: number; proposedChange: string }[]
  duplicateReflections: { primaryId: number; duplicateIds: number[]; similarity: number; sample: string }[]
  stagedMentorCount: number
  adoptedMentorCount: number
  activePhilosophyCount: number
  overduePredictionsCount: number
  tiers: MemoryHealthTierStat[]
  totalDocs: number
  totalBytes: number
  archiveSharePct: number
  needsAttention: boolean
}

export interface MentorDialogue {
  id: number
  session_id: string | null
  user_insight: string
  ai_stance: MentorStance
  ai_response: string
  evidence_used: string
  status: 'staged' | 'adopted' | 'rejected'
  principle_path: string | null
  created_at: string
}

export interface CaseMemory {
  id: number
  trade_id: number | null
  code: string
  name: string | null
  direction: string | null
  context_summary: string
  thesis_at_entry: string
  outcome_summary: string | null
  pnl_pct: number | null
  attribution_type: string | null
  lesson: string
  tags: string | null
  created_at: string
}

export interface PendingEvaluation {
  id: number
  stock_code: string
  stock_name: string | null
  eval_date: string
  rating: string
  approval_status: string
  overall_eval: string | null
  updated_at: string
}

export interface ASignal {
  id: number
  category: string
  stock_code: string | null
  stock_name: string | null
  title: string
  summary: string | null
  source_name: string | null
  published_at: string
}

export interface DriftAudit {
  windowDays: number
  totalThesisRevisions: number
  byChangeType: Record<string, number>
  frequentFlippers: { code: string; count: number }[]
  driftRisk: 'stable' | 'elevated' | string
  predictionStats: PredictionStats
  pendingReflections: number
  validatedReflections: number
}

export interface RhythmPhaseMeta {
  id: RhythmPhase
  label: string
  windowLabel: string
  description: string
}

export interface RhythmHeartbeatState {
  enabled?: boolean
  running?: boolean
  currentPhase?: RhythmPhase
  nextWakeAt?: string | null
  nextReason?: string | null
  nextInSeconds?: number | null
  lastRunAt?: string | null
  lastStatus?: string | null
  runsToday?: number
  dailyLimit?: number
  quietStart?: string
  quietEnd?: string
  quiet?: boolean
  lastPhaseDates?: Record<string, string>
  health?: HeartbeatHealthDiagnostics
  suspended?: boolean
}

export interface RhythmRun {
  id: number
  phase: string
  run_date?: string
  trigger?: string
  trigger_type?: string
  status: string
  summary?: string | null
  started_at: string
  finished_at?: string | null
  ended_at?: string | null
  session_id?: string | null
  tool_count?: number
  quiet_ok?: number | boolean | null
  decisions_json?: string | null
  error?: string | null
}

export interface ScheduleSleepBand {
  startPct: number
  endPct: number
  startLabel: string
  endLabel: string
}

export interface ScheduleMarketBand {
  startPct: number
  endPct: number
  label: string
}

export interface SchedulePastRun {
  id: number
  at: string
  bjTime: string
  pct: number
  phase: string
  status: string
  summary: string
}

export interface ScheduleUpcomingItem {
  at: string
  bjTime: string
  dayLabel: string
  pct: number | null
  phase: string
  label: string
  focus: string
  source: 'ai_plan' | 'agenda_pulse' | 'market_anchor'
  targetCode?: string | null
  targetName?: string | null
}

export interface ScheduleTimeline {
  windowStart: string
  windowEnd: string
  nowIso: string
  bjDate: string
  quietStart: string
  quietEnd: string
  enabled?: boolean
  isQuietNow: boolean
  intervalMin: number
  dailyLimit: number
  unlimited: boolean
  nowPct: number
  sleepBands: ScheduleSleepBand[]
  marketBands: ScheduleMarketBand[]
  pastRuns: SchedulePastRun[]
  upcoming: ScheduleUpcomingItem[]
}

export interface DeepReportFiveSteps {
  fundamental?: string
  sector?: string
  supplyChain?: string
  chainPosition?: string
  overall?: string
}

export interface DeepReportSummary {
  uid: string
  sourceType: 'stock_eval' | 'research'
  id: number
  scope: 'stock' | 'industry'
  subCategory?: string | null
  title: string
  stockCode?: string | null
  stockName?: string | null
  rating?: string | null
  date: string
  summary?: string | null
  conclusions?: string | null
  risks?: string | null
  relatedCodes?: string | null
  charCount: number
  hasFiveSteps?: boolean
  fiveSteps?: DeepReportFiveSteps | null
}

export interface DeepReportDetail extends DeepReportSummary {
  content: string
  sourceName?: string | null
  sourceUrl?: string | null
  tags?: string | null
}

export interface CockpitData {
  account: AccountSnapshot | null
  rhythm: RhythmHeartbeatState
  rhythmRuns: RhythmRun[]
  phases: RhythmPhaseMeta[]
  theses: ThesisRecord[]
  duePredictions: PredictionItem[]
  predictionStats: PredictionStats
  reflections: ReflectionCandidate[]
  recentCases: CaseMemory[]
  mentorDialogues: MentorDialogue[]
  driftAudit: DriftAudit
  pendingEvaluations: PendingEvaluation[]
  pendingFeedbackCount: number
  aSignals: ASignal[]
  agenda?: AgentTaskItem[]
  agendaStats?: AgentTaskStats
  scheduleTimeline?: ScheduleTimeline | null
  latestReports?: DeepReportSummary[]
}

export interface MonthlyScorecard {
  month: string
  periodReturnPct: number | null
  benchmarkReturnPct: number | null
  excessReturnPct: number | null
  cumulativeTwrPct: number
  maxDrawdownPct: number
  tradeCount: number
  sellCount: number
  winRatePct: number | null
  profitLossRatio: number | null
  maxConcentrationPct: number | null
  styleWarning: string | null
  predictionStats: PredictionStats
  driftAudit: DriftAudit
}

export type AgentMode = 'autonomous' | 'mentor' | 'aide'

export interface AgentSessionRecord {
  id: string
  title: string
  mode: string
  status?: string
  running?: boolean
  updated_at: string
  last_message?: string | null
}

export interface SubagentRun {
  id: string
  role: string
  task: string
  status: 'running' | 'done' | 'error'
  durationMs?: number
  error?: string
}
