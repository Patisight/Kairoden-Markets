# Kairoden Markets · 数据字典（v2.3.1）

数据库：SQLite `kairoden-markets.db`（WAL）。所有时间为北京时间 ISO 字符串（`+08:00`）或日期 `YYYY-MM-DD`。

## 1. 账户与交易

### users
`id, username, password_hash, display_name, role(admin/user), status(active/disabled), token_version, created_at, last_login_at`

### accounts
`id, user_id, name, type(simulated/real_record), initial_capital, current_capital, frozen_capital, strategy, status, readonly, note, created_at, updated_at, last_decision_date`

### positions（缓存，可重算）
`id, account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source(trades/manual/holdings_history)`
唯一键：`(account_id, code)`

### orders
`id, account_id, user_id, code, name, direction(buy/sell), order_type(market/limit), quantity, price, filled_qty, filled_price, status(filled/pending/cancelled/rejected), reason, falsification, position_plan, strategy, commission, stamp_tax, transfer_fee, reject_reason, created_at, updated_at`

### trades（唯一事实源）
`id, account_id, user_id, order_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, strategy, reason, falsification, position_plan, traded_at, trade_date`

- 买入 `cash_delta = -net_amount`；卖出 `cash_delta = +net_amount`。
- `net_amount` 买入=金额+费用，卖出=金额−费用。
- 持仓、现金、已实现盈亏均可由 trades 重放。

### account_snapshots
`id, account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, benchmark_close, note, created_at`
唯一键：`(account_id, date)`

### cash_flows
`id, account_id, user_id, date, amount, kind(deposit/withdraw/dividend/fee), note, created_at`（TWR 现金流中性）

### holdings_history / dividends
旧系统导入与分红记录；`holdings_history` 用于真实记录盘快照。

## 2. 市场与知识

### stock_meta
`code(pk), name, market, category, industry, list_date, updated_at`

### klines
`code, period(day/week/month/60m/...), ts(ms), open, high, low, close, volume, turnover`
主键：`(code, period, ts)`

### quote_cache
`code(pk), payload(JSON), fetched_at, source`

### drawings
`id, user_id, code, period(all/…), type(hline/trend/rect), points(JSON), color, label, created_at, updated_at`

### intel_items
`id, category, stock_code, stock_name, sector, title, summary, content, extended, source_url, source_name, importance, tags, content_hash, published_at, created_at, news_type, content_type, deleted_at, deleted_reason`

### intel_reads
`(user_id, intel_id), read_at`

### research_items
`id, category(macro/industry/strategy/scan), title, summary, content, conclusions, risks, related_codes, tags, importance, source_name, source_url, status(active/superseded), content_hash, created_at, updated_at, deleted_at, deleted_reason, created_by, supersedes_id`

### stock_evaluations
`id, stock_code, stock_name, eval_date, fundamental_eval, sector_eval, supply_chain_eval, chain_position_eval, overall_eval, rating(核心/持有/观察/警惕/回避), deep_analysis, approval_status(pending/approved/rejected), analysis_date, approve_comment, created_at, updated_at, created_by`
唯一键：`(stock_code, eval_date)`

### stock_feedback
`id, stock_code, stock_name, eval_id, kind, content, source, status(open/answered), answer, user_id, created_at, updated_at, answered_at`

### watchlist
`id, user_id, code, group_name, sort, note, added_at`
唯一键：`(user_id, code)`

## 3. Brain

### brain_docs
`path(pk), title, type, tags(JSON), mtime, bytes, sha256, excerpt, links(JSON), frontmatter(JSON), updated_at`

### brain_links
`id, source_path, target, target_path, kind`

### brain_tags
`(path, tag)`

### brain_audit
`id, user_id, action, path, detail, backup_path, created_at`

### brain_backups
`id, kind(import-pre/…), path, label, meta, created_at`

## 4. Agent / 心跳

### agent_sessions
`id, user_id, title, summary, model, provider_id, status, created_at, updated_at`

### agent_messages
`id, session_id, role(user/assistant/system/tool), content, tool_calls(JSON), tool_call_id, name, status, error, tokens_in, tokens_out, duration_ms, created_at`

### agent_tool_calls
`id, session_id, message_id, name, args, result, status, duration_ms, approval_id, created_at`

### approvals
`id, user_id, session_id, kind(trade/memory), title, detail, tool_name, args(JSON), status(pending/approved/rejected/expired), result, created_at, expires_at, decided_at`

### heartbeat_state
`user_id(pk), enabled, interval_min, quiet_start, quiet_end, daily_limit, max_steps, next_wake_at, next_reason, last_run_at, last_status, runs_today, runs_date`

### heartbeat_runs
`id, user_id, started_at, finished_at, status(done/low_quality/error/stopped/running), trigger, plan, actions(JSON), artifacts(JSON), tool_count, quality_score, quality_notes, next_wake_at, error`

### todos
`id, session_id, user_id, content, status(pending/in_progress/completed), sort, created_at, updated_at`

## 5. 设置 / 审计

### settings
`key(pk), value(JSON), updated_at`（模型 Provider、Agent、费用、备份、Brain 路径等）

### user_settings
`(user_id, key), value(JSON), updated_at`（主题/字号等）

### audit_log
`id, user_id, action, entity, entity_id, detail, created_at`

### backups
`id, kind(manual/auto), path, label, size, note, created_at`

### notifications
`id, user_id, kind, title, body, read_at, created_at`

### migrations
`id(pk), applied_at, report(JSON)`
