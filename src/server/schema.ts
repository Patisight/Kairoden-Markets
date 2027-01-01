export const SCHEMA_VERSION = 4

export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'simulated',
  initial_capital REAL NOT NULL DEFAULT 1000000,
  current_capital REAL NOT NULL DEFAULT 1000000,
  frozen_capital REAL NOT NULL DEFAULT 0,
  manual_cash REAL,
  strategy TEXT DEFAULT 'ai_auto',
  status TEXT NOT NULL DEFAULT 'active',
  readonly INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_decision_date TEXT
);
CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);

CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  name TEXT,
  quantity INTEGER NOT NULL DEFAULT 0,
  available_qty INTEGER NOT NULL DEFAULT 0,
  avg_cost REAL NOT NULL DEFAULT 0,
  market_value REAL NOT NULL DEFAULT 0,
  unrealized_pnl REAL NOT NULL DEFAULT 0,
  unrealized_pnl_pct REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  source TEXT DEFAULT 'trades',
  UNIQUE(account_id, code)
);
CREATE INDEX IF NOT EXISTS idx_positions_user ON positions(user_id);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  name TEXT,
  direction TEXT NOT NULL,
  order_type TEXT NOT NULL DEFAULT 'market',
  quantity INTEGER NOT NULL,
  price REAL,
  filled_qty INTEGER DEFAULT 0,
  filled_price REAL,
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT,
  falsification TEXT,
  position_plan TEXT,
  strategy TEXT,
  commission REAL DEFAULT 0,
  stamp_tax REAL DEFAULT 0,
  transfer_fee REAL DEFAULT 0,
  reject_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_account ON orders(account_id, status, created_at);

CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  user_id INTEGER NOT NULL,
  order_id INTEGER REFERENCES orders(id),
  code TEXT NOT NULL,
  name TEXT,
  direction TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  price REAL NOT NULL,
  amount REAL NOT NULL,
  commission REAL DEFAULT 0,
  stamp_tax REAL DEFAULT 0,
  transfer_fee REAL DEFAULT 0,
  net_amount REAL NOT NULL,
  cash_delta REAL NOT NULL,
  pnl REAL DEFAULT 0,
  pnl_pct REAL DEFAULT 0,
  cost_basis REAL DEFAULT 0,
  strategy TEXT,
  reason TEXT,
  falsification TEXT,
  position_plan TEXT,
  traded_at TEXT NOT NULL,
  trade_date TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trades_account ON trades(account_id, traded_at);
CREATE INDEX IF NOT EXISTS idx_trades_code ON trades(code);

CREATE TABLE IF NOT EXISTS account_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  total_capital REAL NOT NULL,
  cash REAL NOT NULL,
  market_value REAL NOT NULL,
  daily_pnl REAL DEFAULT 0,
  daily_pnl_pct REAL DEFAULT 0,
  total_pnl REAL DEFAULT 0,
  total_pnl_pct REAL DEFAULT 0,
  max_drawdown REAL DEFAULT 0,
  position_count INTEGER DEFAULT 0,
  benchmark_close REAL,
  note TEXT,
  created_at TEXT,
  UNIQUE(account_id, date)
);

CREATE TABLE IF NOT EXISTS cash_flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  kind TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS holdings_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  account_id INTEGER,
  snapshot_date TEXT NOT NULL,
  source TEXT,
  stock_code TEXT NOT NULL,
  stock_name TEXT,
  shares INTEGER,
  cost_price REAL,
  market_price REAL,
  amount REAL,
  ratio REAL,
  note TEXT,
  asset_type TEXT DEFAULT 'stock',
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS dividends (
  code TEXT NOT NULL,
  ex_date TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT '',
  bonus_rmb_per_10 REAL,
  progress TEXT,
  notice_date TEXT,
  record_date TEXT,
  pay_date TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (code, ex_date, plan)
);

CREATE TABLE IF NOT EXISTS stock_meta (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  market TEXT NOT NULL,
  category TEXT,
  industry TEXT,
  list_date TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_stock_meta_name ON stock_meta(name);
CREATE INDEX IF NOT EXISTS idx_stock_meta_industry ON stock_meta(industry);

CREATE TABLE IF NOT EXISTS intel_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  stock_code TEXT,
  stock_name TEXT,
  sector TEXT,
  title TEXT NOT NULL,
  summary TEXT,
  content TEXT,
  extended TEXT,
  source_url TEXT,
  source_name TEXT,
  importance INTEGER DEFAULT 3,
  tags TEXT,
  content_hash TEXT UNIQUE,
  published_at TEXT,
  created_at TEXT NOT NULL,
  news_type TEXT,
  content_type TEXT DEFAULT 'fact',
  signal_grade TEXT DEFAULT 'A',
  deleted_at TEXT,
  deleted_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_intel_category ON intel_items(category, published_at);
CREATE INDEX IF NOT EXISTS idx_intel_stock ON intel_items(stock_code, published_at);
CREATE INDEX IF NOT EXISTS idx_intel_published ON intel_items(published_at);

CREATE TABLE IF NOT EXISTS intel_reads (
  user_id INTEGER NOT NULL,
  intel_id INTEGER NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, intel_id)
);

CREATE TABLE IF NOT EXISTS research_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT,
  content TEXT,
  conclusions TEXT,
  risks TEXT,
  related_codes TEXT,
  tags TEXT,
  importance INTEGER DEFAULT 3,
  source_name TEXT,
  source_url TEXT,
  status TEXT DEFAULT 'active',
  content_hash TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  deleted_at TEXT,
  deleted_reason TEXT,
  created_by INTEGER,
  supersedes_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_research_category ON research_items(category, created_at);
CREATE INDEX IF NOT EXISTS idx_research_status ON research_items(status);

CREATE TABLE IF NOT EXISTS stock_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stock_code TEXT NOT NULL,
  stock_name TEXT,
  eval_date TEXT NOT NULL,
  fundamental_eval TEXT,
  sector_eval TEXT,
  supply_chain_eval TEXT,
  chain_position_eval TEXT,
  overall_eval TEXT,
  rating TEXT,
  deep_analysis TEXT,
  approval_status TEXT DEFAULT 'pending',
  analysis_date TEXT,
  approve_comment TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  created_by INTEGER,
  UNIQUE(stock_code, eval_date)
);
CREATE INDEX IF NOT EXISTS idx_eval_code ON stock_evaluations(stock_code);

CREATE TABLE IF NOT EXISTS stock_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stock_code TEXT NOT NULL,
  stock_name TEXT,
  eval_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'comment',
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  user_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  answered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_feedback_status ON stock_feedback(status, created_at);

CREATE TABLE IF NOT EXISTS watchlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  group_name TEXT DEFAULT '默认',
  sort INTEGER DEFAULT 0,
  note TEXT,
  added_at TEXT NOT NULL,
  UNIQUE(user_id, code)
);
CREATE INDEX IF NOT EXISTS idx_watchlist_user ON watchlist(user_id, sort);

CREATE TABLE IF NOT EXISTS klines (
  code TEXT NOT NULL,
  period TEXT NOT NULL,
  ts INTEGER NOT NULL,
  open REAL, high REAL, low REAL, close REAL,
  volume INTEGER, turnover REAL,
  PRIMARY KEY (code, period, ts)
);
CREATE INDEX IF NOT EXISTS idx_klines_code_period ON klines(code, period, ts);

CREATE TABLE IF NOT EXISTS kline_sync (
  code TEXT NOT NULL,
  period TEXT NOT NULL,
  adjust INTEGER NOT NULL DEFAULT 1,
  first_ts INTEGER,
  last_ts INTEGER,
  count INTEGER NOT NULL DEFAULT 0,
  full INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT,
  PRIMARY KEY (code, period, adjust)
);

CREATE TABLE IF NOT EXISTS quote_cache (
  code TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  source TEXT
);

CREATE TABLE IF NOT EXISTS drawings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT 'day',
  type TEXT NOT NULL,
  points TEXT NOT NULL,
  color TEXT,
  label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_drawings ON drawings(user_id, code, period);

CREATE TABLE IF NOT EXISTS brain_docs (
  path TEXT PRIMARY KEY,
  doc_id TEXT,
  title TEXT,
  type TEXT,
  tags TEXT,
  mtime INTEGER,
  bytes INTEGER,
  sha256 TEXT,
  excerpt TEXT,
  links TEXT,
  frontmatter TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_brain_title ON brain_docs(title);

CREATE TABLE IF NOT EXISTS brain_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_path TEXT NOT NULL,
  target TEXT NOT NULL,
  target_path TEXT,
  kind TEXT DEFAULT 'link'
);
CREATE INDEX IF NOT EXISTS idx_brain_links_target ON brain_links(target_path);

CREATE TABLE IF NOT EXISTS brain_tags (
  path TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (path, tag)
);
CREATE INDEX IF NOT EXISTS idx_brain_tags_tag ON brain_tags(tag);

CREATE TABLE IF NOT EXISTS brain_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  path TEXT,
  detail TEXT,
  backup_path TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS brain_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  label TEXT,
  meta TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'autonomous',
  summary TEXT,
  model TEXT,
  provider_id TEXT,
  status TEXT DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_user ON agent_sessions(user_id, updated_at);

CREATE TABLE IF NOT EXISTS agent_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT,
  reasoning TEXT,
  tool_calls TEXT,
  tool_call_id TEXT,
  name TEXT,
  status TEXT,
  error TEXT,
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0,
  duration_ms INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_messages_session ON agent_messages(session_id, id);

CREATE TABLE IF NOT EXISTS agent_tool_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  message_id INTEGER,
  name TEXT NOT NULL,
  args TEXT,
  result TEXT,
  status TEXT,
  duration_ms INTEGER DEFAULT 0,
  approval_id INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  session_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  tool_name TEXT,
  args TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  result TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(user_id, status, created_at);

CREATE TABLE IF NOT EXISTS heartbeat_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  trigger TEXT DEFAULT 'schedule',
  plan TEXT,
  actions TEXT,
  artifacts TEXT,
  tool_count INTEGER DEFAULT 0,
  quality_score INTEGER,
  quality_notes TEXT,
  next_wake_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_user ON heartbeat_runs(user_id, started_at);

CREATE TABLE IF NOT EXISTS backfill_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  mode TEXT NOT NULL DEFAULT 'standard',
  dates TEXT NOT NULL,
  cursor INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_backfill_jobs_user ON backfill_jobs(user_id, id DESC);

CREATE TABLE IF NOT EXISTS backfill_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  session_id TEXT,
  tool_count INTEGER DEFAULT 0,
  artifacts TEXT,
  error TEXT,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_backfill_items_job ON backfill_items(job_id, id);


CREATE TABLE IF NOT EXISTS heartbeat_state (
  user_id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  interval_min INTEGER NOT NULL DEFAULT 30,
  quiet_start TEXT DEFAULT '23:00',
  quiet_end TEXT DEFAULT '07:30',
  daily_limit INTEGER NOT NULL DEFAULT 24,
  max_steps INTEGER NOT NULL DEFAULT 24,
  next_wake_at TEXT,
  next_reason TEXT,
  next_plan TEXT,
  last_run_at TEXT,
  last_status TEXT,
  runs_today INTEGER DEFAULT 0,
  runs_date TEXT,
  rhythm_config TEXT,
  last_phase_dates TEXT
);

CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  user_id INTEGER NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);

CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  label TEXT,
  size INTEGER,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at);

CREATE TABLE IF NOT EXISTS migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL,
  report TEXT
);

CREATE VIRTUAL TABLE IF NOT EXISTS brain_fts USING fts5(
  path UNINDEXED,
  title,
  tags,
  tokens,
  body,
  tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS theses_meta (
  code TEXT PRIMARY KEY,
  name TEXT,
  track_beta TEXT,
  moat_alpha TEXT,
  valuation_ruler TEXT,
  rating TEXT DEFAULT '观察',
  status TEXT DEFAULT 'active',
  key_catalysts TEXT,
  falsifiers TEXT,
  target_pct REAL DEFAULT 0,
  brain_path TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_theses_meta_status ON theses_meta(status, updated_at);

CREATE TABLE IF NOT EXISTS thesis_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  change_type TEXT NOT NULL,
  prev_rating TEXT,
  next_rating TEXT,
  prev_summary TEXT,
  next_summary TEXT,
  reason TEXT NOT NULL,
  evidence_paths TEXT,
  session_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thesis_revisions_code ON thesis_revisions(code, created_at);

CREATE TABLE IF NOT EXISTS prediction_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_num INTEGER,
  created_date TEXT NOT NULL,
  target_code TEXT,
  target_name TEXT,
  claim TEXT NOT NULL,
  verify_metric TEXT,
  falsify_condition TEXT,
  verify_by TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  outcome_note TEXT,
  evidence_path TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prediction_status ON prediction_items(status, verify_by);

CREATE TABLE IF NOT EXISTS reflection_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL,
  target_doc TEXT,
  proposed_change TEXT NOT NULL,
  rationale TEXT NOT NULL,
  evidence_refs TEXT,
  evidence_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',
  month_bucket TEXT,
  session_id TEXT,
  archive_path TEXT,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reflection_status ON reflection_candidates(status, created_at);

CREATE TABLE IF NOT EXISTS philosophy_evolutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_doc TEXT NOT NULL,
  trigger_type TEXT NOT NULL,
  title TEXT NOT NULL,
  before_belief TEXT NOT NULL,
  after_belief TEXT NOT NULL,
  dialectical_reasoning TEXT NOT NULL,
  counterargument TEXT NOT NULL,
  personality_shift TEXT,
  evidence_refs TEXT DEFAULT '[]',
  archive_path TEXT,
  status TEXT DEFAULT 'active',
  session_id TEXT,
  created_at TEXT NOT NULL,
  rolled_back_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_phil_evo_status ON philosophy_evolutions(status, created_at);

CREATE TABLE IF NOT EXISTS case_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_id INTEGER,
  code TEXT NOT NULL,
  name TEXT,
  direction TEXT,
  context_summary TEXT NOT NULL,
  thesis_at_entry TEXT NOT NULL,
  outcome_summary TEXT,
  pnl_pct REAL,
  attribution_type TEXT,
  lesson TEXT NOT NULL,
  tags TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_case_memories_code ON case_memories(code, created_at);

CREATE TABLE IF NOT EXISTS mentor_dialogues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  user_insight TEXT NOT NULL,
  ai_stance TEXT NOT NULL,
  ai_response TEXT NOT NULL,
  evidence_used TEXT,
  status TEXT NOT NULL DEFAULT 'staged',
  principle_path TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mentor_status ON mentor_dialogues(status, created_at);

CREATE TABLE IF NOT EXISTS rhythm_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL DEFAULT 1,
  phase TEXT NOT NULL,
  run_date TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  ended_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  trigger TEXT DEFAULT 'schedule',
  trigger_type TEXT DEFAULT 'schedule',
  session_id TEXT,
  summary TEXT,
  artifacts TEXT,
  decisions_json TEXT,
  quiet_ok INTEGER DEFAULT 0,
  tool_count INTEGER DEFAULT 0,
  quality_notes TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_rhythm_runs_date ON rhythm_runs(user_id, run_date, phase);

CREATE TABLE IF NOT EXISTS agent_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL DEFAULT 1,
  task_type TEXT NOT NULL DEFAULT 'deep_stock_eval',
  title TEXT NOT NULL,
  target_code TEXT,
  target_name TEXT,
  sector TEXT,
  priority INTEGER NOT NULL DEFAULT 60,
  status TEXT NOT NULL DEFAULT 'pending',
  rationale TEXT,
  source TEXT NOT NULL DEFAULT 'agent',
  due_at TEXT,
  outcome_summary TEXT,
  artifact_paths TEXT,
  session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_queue ON agent_tasks(user_id, status, priority DESC, id ASC);
`
