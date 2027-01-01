<script setup lang="ts">
import { computed, ref } from 'vue'
import { Activity, ArrowUpRight, CalendarClock, Moon, X } from 'lucide-vue-next'
import type { SchedulePastRun, ScheduleTimeline, ScheduleUpcomingItem } from '../types/cognitive'

const props = withDefaults(
  defineProps<{
    timeline?: ScheduleTimeline | null
    compact?: boolean
  }>(),
  { compact: false }
)

const emit = defineEmits<{ openStock: [code: string] }>()

type Selected =
  | { kind: 'past'; run: SchedulePastRun }
  | { kind: 'upcoming'; item: ScheduleUpcomingItem }

const selected = ref<Selected | null>(null)
const showAllUpcoming = ref(false)

const TICKS = ['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00', '24:00']

const SOURCE_META: Record<string, { label: string; cls: string }> = {
  ai_plan: { label: 'AI 预约', cls: 'src-ai' },
  agenda_pulse: { label: '议程深研', cls: 'src-agenda' },
  market_anchor: { label: '市场锚点', cls: 'src-market' }
}

const PHASE_LABELS: Record<string, string> = {
  pre_market: '盘前准备',
  intraday_check: '盘中巡检',
  post_close: '收盘复盘',
  evening_research: '晚间深研',
  weekly_monthly: '周度月度',
  research_pulse: '深度投研脉冲',
  heartbeat: '自主巡检',
  wake: '定时唤醒'
}

const STATUS_LABELS: Record<string, string> = {
  done: '正常完成',
  ok: '正常完成',
  running: '运行中',
  stopped: '手动中止',
  low_quality: '质量未达标',
  warn: '留意',
  skip: '已跳过',
  skipped: '已跳过',
  paused: '已暂停',
  error: '异常',
  failed: '失败',
  fail: '失败',
  timeout: '执行超时',
  abort: '已中止'
}

function phaseLabel(phase: string): string {
  return PHASE_LABELS[phase] || phase || '自主巡检'
}

function statusLabel(status: string): string {
  const key = String(status || '').toLowerCase()
  return STATUS_LABELS[key] || status || '已完成'
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, n))
}

function bandStyle(start: number, end: number): Record<string, string> {
  const left = clampPct(start)
  const right = clampPct(end)
  return { left: `${left}%`, width: `${Math.max(0, right - left)}%` }
}

function bandWidth(start: number, end: number): number {
  return Math.max(0, clampPct(end) - clampPct(start))
}

function sourceMeta(source: string): { label: string; cls: string } {
  return SOURCE_META[source] || { label: source, cls: '' }
}

function runClass(status: string): string {
  const s = String(status || '').toLowerCase()
  if (/fail|error|abort|timeout/.test(s)) return 'danger'
  if (/warn|skip|partial|paused|low_quality/.test(s)) return 'warn'
  return 'ok'
}

function bjTimeLabel(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit'
    }).format(d)
  } catch {
    return ''
  }
}

function selectPast(run: SchedulePastRun): void {
  selected.value = { kind: 'past', run }
}

function selectUpcoming(item: ScheduleUpcomingItem): void {
  selected.value = { kind: 'upcoming', item }
}

function openStock(code?: string | null): void {
  if (code) emit('openStock', code)
}

const modeLabel = computed(() => {
  const t = props.timeline
  if (!t) return ''
  return t.unlimited
    ? `不限每日次数 · 间隔 ${t.intervalMin} 分钟`
    : `每日上限 ${t.dailyLimit} 次 · 间隔 ${t.intervalMin} 分钟`
})

const sleepBands = computed(() => props.timeline?.sleepBands || [])
const marketBands = computed(() => props.timeline?.marketBands || [])

const pastMarkers = computed(() =>
  (props.timeline?.pastRuns || []).map((run) => ({ run, pct: clampPct(run.pct) }))
)

const upcomingOnBar = computed(() =>
  (props.timeline?.upcoming || [])
    .filter((item) => typeof item.pct === 'number')
    .map((item) => ({ item, pct: clampPct(item.pct as number) }))
)

const sliceLimit = computed(() => (props.compact ? 4 : 10))
const totalUpcoming = computed(() => (props.timeline?.upcoming || []).length)
const upcomingList = computed(() => {
  const list = props.timeline?.upcoming || []
  return showAllUpcoming.value ? list : list.slice(0, sliceLimit.value)
})

const nowPct = computed(() => clampPct(props.timeline?.nowPct ?? 0))
const nowLabel = computed(() => (props.timeline ? bjTimeLabel(props.timeline.nowIso) : ''))
const nowEdge = computed(() => {
  if (nowPct.value < 9) return 'edge-left'
  if (nowPct.value > 91) return 'edge-right'
  return ''
})
</script>

<template>
  <div class="schedule-timeline" :class="{ compact }">
    <div v-if="!timeline" class="st-empty">暂无节律时间轴数据</div>

    <template v-else>
      <div class="st-head">
        <span
          class="status-pill"
          :class="timeline.enabled === false ? 'paused' : timeline.isQuietNow ? 'quiet' : 'active'"
        >
          <Moon v-if="timeline.enabled !== false && timeline.isQuietNow" :size="13" />
          <span v-else-if="timeline.enabled !== false" class="pulse-dot" />
          <Activity v-if="timeline.enabled !== false && !timeline.isQuietNow" :size="13" class="status-icon" />
          <span v-if="timeline.enabled === false">已暂停 · 开启后按日程运转</span>
          <span v-else-if="timeline.isQuietNow">休眠中（{{ timeline.quietStart }}–{{ timeline.quietEnd }}）</span>
          <span v-else>自主运转中</span>
        </span>
        <span class="mode-pill num">{{ modeLabel }}</span>
      </div>

      <div v-if="!compact" class="legend">
        <span class="legend-item"><i class="legend-dot sleep" />休眠时段</span>
        <span class="legend-item"><i class="legend-dot market" />A股交易</span>
        <span class="legend-item"><i class="legend-dot done" />已执行</span>
        <span class="legend-item"><i class="legend-dot plan" />后续计划</span>
        <span class="legend-item"><i class="legend-dot now" />当前时刻</span>
      </div>

      <div class="rhythm-bar">
        <div class="track">
          <div
            v-for="(band, idx) in sleepBands"
            :key="`sleep-${idx}`"
            class="band sleep"
            :style="bandStyle(band.startPct, band.endPct)"
          >
            <span v-if="bandWidth(band.startPct, band.endPct) >= 10" class="band-label">休眠</span>
          </div>
          <div
            v-for="(band, idx) in marketBands"
            :key="`market-${idx}`"
            class="band market"
            :style="bandStyle(band.startPct, band.endPct)"
          >
            <span v-if="bandWidth(band.startPct, band.endPct) >= 6" class="band-label">交易</span>
          </div>
        </div>

        <div class="markers">
          <button
            v-for="marker in pastMarkers"
            :key="`past-${marker.run.id}`"
            type="button"
            class="marker past"
            :class="runClass(marker.run.status)"
            :style="{ left: `${marker.pct}%` }"
            :title="`${marker.run.bjTime} · ${phaseLabel(marker.run.phase)} · ${statusLabel(marker.run.status)}${marker.run.summary ? ' · ' + marker.run.summary : ''}`"
            @mouseenter="selectPast(marker.run)"
            @focus="selectPast(marker.run)"
            @click="selectPast(marker.run)"
          />

          <button
            v-for="marker in upcomingOnBar"
            :key="`up-${marker.item.at}-${marker.item.label}`"
            type="button"
            class="marker up"
            :class="sourceMeta(marker.item.source).cls"
            :style="{ left: `${marker.pct}%` }"
            :title="`${marker.item.dayLabel} ${marker.item.bjTime} · ${marker.item.label}`"
            @mouseenter="selectUpcoming(marker.item)"
            @focus="selectUpcoming(marker.item)"
            @click="selectUpcoming(marker.item)"
          />

          <div class="needle" :style="{ left: `${nowPct}%` }">
            <span class="needle-label num" :class="nowEdge">{{ nowLabel || '现在' }}</span>
          </div>
        </div>
      </div>

      <div class="ticks">
        <span v-for="tick in TICKS" :key="tick" class="tick num">{{ tick }}</span>
      </div>

      <!-- Fixed-height reserved inspector bar prevents vertical layout shift on marker hover -->
      <div class="inspector-slot" :class="{ active: !!selected }" aria-live="polite">
        <template v-if="selected && selected.kind === 'past'">
          <i class="ins-dot" :class="runClass(selected.run.status)" />
          <span class="ins-time num">{{ selected.run.bjTime }}</span>
          <span class="ins-badge">{{ phaseLabel(selected.run.phase) }}</span>
          <span class="ins-status" :class="runClass(selected.run.status)">{{ statusLabel(selected.run.status) }}</span>
          <span class="ins-focus">{{ selected.run.summary || '已完成一次自主巡检' }}</span>
          <button type="button" class="ins-close" aria-label="清除选中" @click="selected = null"><X :size="12" /></button>
        </template>
        <template v-else-if="selected && selected.kind === 'upcoming'">
          <i class="ins-diamond" :class="sourceMeta(selected.item.source).cls" />
          <span class="ins-day">{{ selected.item.dayLabel }}</span>
          <span class="ins-time num">{{ selected.item.bjTime }}</span>
          <span class="ins-badge" :class="sourceMeta(selected.item.source).cls">{{ sourceMeta(selected.item.source).label }}</span>
          <span class="ins-title">{{ selected.item.label }}</span>
          <span class="ins-focus">{{ selected.item.focus }}</span>
          <button v-if="selected.item.targetCode" type="button" class="ins-stock" @click="openStock(selected.item.targetCode)">
            {{ selected.item.targetName || selected.item.targetCode }}
            <ArrowUpRight :size="11" />
          </button>
          <button type="button" class="ins-close" aria-label="清除选中" @click="selected = null"><X :size="12" /></button>
        </template>
        <span v-else class="ins-placeholder">悬停或点击时间轴上的圆点查看执行记录与后续计划详情</span>
      </div>

      <section class="upcoming">
        <div class="upcoming-head">
          <CalendarClock :size="14" />
          <span>后续日程安排</span>
          <em class="num">{{ totalUpcoming }} 项</em>
          <span class="spacer"></span>
          <button
            v-if="totalUpcoming > sliceLimit"
            type="button"
            class="btn btn-xs btn-ghost"
            @click="showAllUpcoming = !showAllUpcoming"
          >
            {{ showAllUpcoming ? '收起' : `查看全部 ${totalUpcoming} 项` }}
          </button>
        </div>

        <div class="upcoming-list" :class="{ compact }">
          <div v-for="item in upcomingList" :key="`${item.at}-${item.label}`" class="up-row">
            <div class="up-when">
              <span class="up-day">{{ item.dayLabel }}</span>
              <span class="up-time num">{{ item.bjTime }}</span>
            </div>
            <div class="up-main">
              <div class="up-title-row">
                <span class="up-src" :class="sourceMeta(item.source).cls">{{ sourceMeta(item.source).label }}</span>
                <span class="up-label">{{ item.label }}</span>
              </div>
              <div v-if="item.focus" class="up-focus">{{ item.focus }}</div>
            </div>
            <button v-if="item.targetCode" type="button" class="up-stock" @click="openStock(item.targetCode)">
              {{ item.targetName || item.targetCode }}
              <ArrowUpRight :size="11" />
            </button>
          </div>
          <div v-if="!upcomingList.length" class="up-empty">今日暂无后续计划</div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.schedule-timeline {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 15px 16px 16px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.015);
}
.schedule-timeline.compact {
  padding: 12px 13px 13px;
  gap: 8px;
}
.st-empty {
  padding: 18px 0;
  text-align: center;
  color: var(--faint);
  font-size: 12px;
}
.st-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--r-pill);
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--line);
  white-space: nowrap;
}
.status-pill.quiet {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 34%, transparent);
  background: var(--status-info-soft);
}
.status-pill.active {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.status-pill.paused {
  color: var(--muted);
  border-color: var(--line-strong);
  background: rgba(255, 255, 255, 0.04);
}
.status-icon {
  opacity: 0.8;
}
.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--r-pill);
  background: var(--status-ok);
  box-shadow: 0 0 0 3px var(--status-ok-soft);
}
.mode-pill {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--r-pill);
  font-size: 11px;
  color: var(--muted);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.02);
  white-space: nowrap;
}
.legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 13px;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--faint);
}
.legend-dot {
  width: 9px;
  height: 9px;
  border-radius: var(--r-pill);
  display: inline-block;
}
.legend-dot.sleep {
  border-radius: 3px;
  border: 1px solid color-mix(in srgb, var(--status-info) 38%, transparent);
  background: repeating-linear-gradient(
    135deg,
    color-mix(in srgb, var(--status-info) 28%, transparent) 0,
    color-mix(in srgb, var(--status-info) 28%, transparent) 2px,
    transparent 2px,
    transparent 4px
  );
}
.legend-dot.market {
  border-radius: 3px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
}
.legend-dot.done {
  background: var(--status-ok);
}
.legend-dot.plan {
  background: var(--accent);
  transform: rotate(45deg);
  border-radius: 2px;
}
.legend-dot.now {
  width: 2px;
  height: 11px;
  border-radius: 1px;
  background: var(--status-err);
}
.rhythm-bar {
  position: relative;
  margin-top: 18px;
}
.track {
  position: relative;
  height: 44px;
  border-radius: var(--r-md);
  background: var(--bg-soft);
  border: 1px solid var(--line-strong);
  overflow: hidden;
}
.compact .track {
  height: 36px;
}
.band {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.band.sleep {
  background: repeating-linear-gradient(
    135deg,
    color-mix(in srgb, var(--status-info) 12%, transparent) 0,
    color-mix(in srgb, var(--status-info) 12%, transparent) 6px,
    transparent 6px,
    transparent 12px
  );
}
.band.market {
  background: var(--accent-soft);
  border-left: 1px solid var(--accent-line);
  border-right: 1px solid var(--accent-line);
}
.band-label {
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--faint);
  white-space: nowrap;
}
.band.market .band-label {
  color: var(--accent-2);
}
.markers {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.marker {
  position: absolute;
  top: 50%;
  padding: 0;
  border: none;
  cursor: pointer;
  pointer-events: auto;
  transition: filter 0.12s ease;
}
.marker:hover,
.marker:focus-visible {
  filter: brightness(1.25);
  z-index: 3;
}
.marker.past {
  width: 11px;
  height: 11px;
  margin: 0;
  border-radius: var(--r-pill);
  transform: translate(-50%, -50%);
  border: 2px solid var(--bg-soft);
  box-shadow: 0 0 0 1px var(--line-strong);
}
.marker.past.ok {
  background: var(--status-ok);
}
.marker.past.warn {
  background: var(--status-warn);
}
.marker.past.danger {
  background: var(--status-err);
}
.marker.up {
  width: 11px;
  height: 11px;
  border-radius: 3px;
  transform: translate(-50%, -50%) rotate(45deg);
}
.marker.up.src-ai {
  background: linear-gradient(180deg, var(--accent-2), var(--accent));
}
.marker.up.src-agenda {
  background: var(--status-info);
}
.marker.up.src-market {
  background: var(--bg-soft);
  border: 2px solid var(--status-warn);
}
.needle {
  position: absolute;
  top: -5px;
  bottom: -5px;
  width: 0;
  border-left: 1.5px solid var(--status-err);
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 4;
}
.needle::before {
  content: '';
  position: absolute;
  top: -3px;
  left: -4px;
  width: 6px;
  height: 6px;
  border-radius: var(--r-pill);
  background: var(--status-err);
}
.needle-label {
  position: absolute;
  top: -22px;
  left: 0;
  transform: translateX(-50%);
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: var(--status-err-soft);
  border: 1px solid color-mix(in srgb, var(--status-err) 35%, transparent);
  color: var(--status-err-text);
  font-size: 11px;
  white-space: nowrap;
}
.needle-label.edge-left {
  transform: translateX(0);
}
.needle-label.edge-right {
  transform: translateX(-100%);
}
.ticks {
  display: flex;
  justify-content: space-between;
  margin-top: 2px;
  padding: 0 1px;
}
.tick {
  font-size: 11px;
  color: var(--faint);
}
.inspector-slot {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 8px;
  height: 36px;
  padding: 0 11px;
  border-radius: var(--r-md);
  border: 1px dashed var(--line);
  background: var(--bg-soft);
  font-size: 11.5px;
  color: var(--text-2);
  overflow: hidden;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.inspector-slot.active {
  border-style: solid;
  border-color: var(--line-strong);
  background: var(--panel-2);
}
.ins-placeholder {
  color: var(--faint);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ins-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: var(--r-pill);
  background: var(--status-ok);
}
.ins-dot.warn {
  background: var(--status-warn);
}
.ins-dot.danger {
  background: var(--status-err);
}
.ins-diamond {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  transform: rotate(45deg);
  background: var(--accent);
}
.ins-diamond.src-agenda {
  background: var(--status-info);
}
.ins-diamond.src-market {
  background: transparent;
  border: 2px solid var(--status-warn);
}
.ins-time {
  font-weight: 600;
  color: var(--text);
  flex: none;
}
.ins-day {
  color: var(--muted);
  font-size: 11px;
  flex: none;
}
.ins-badge {
  padding: 2px 6px;
  border-radius: var(--r-xs);
  font-size: 11px;
  line-height: 1.1;
  color: var(--muted);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.03);
  white-space: nowrap;
  flex: none;
}
.ins-badge.src-ai {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.ins-badge.src-agenda {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 34%, transparent);
  background: var(--status-info-soft);
}
.ins-badge.src-market {
  color: var(--status-warn-text);
  border-color: color-mix(in srgb, var(--status-warn) 34%, transparent);
  background: var(--status-warn-soft);
}
.ins-title {
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  flex: none;
}
.ins-status {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  flex: none;
}
.ins-status.ok {
  color: var(--status-ok-text);
}
.ins-status.warn {
  color: var(--status-warn-text);
}
.ins-status.danger {
  color: var(--status-err-text);
}
.ins-focus {
  flex: 1;
  min-width: 80px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ins-stock {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: var(--r-sm);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
  font-size: 11px;
  cursor: pointer;
  flex: none;
}
.ins-stock:hover {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}
.ins-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin-left: auto;
  border-radius: var(--r-sm);
  border: none;
  background: rgba(255, 255, 255, 0.04);
  color: var(--faint);
  cursor: pointer;
  flex: none;
}
.ins-close:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.08);
}
.upcoming {
  margin-top: 2px;
}
.upcoming-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-2);
}
.upcoming-head svg {
  color: var(--accent);
}
.upcoming-head em {
  font-style: normal;
  color: var(--faint);
  font-weight: 400;
  font-size: 11px;
}
.upcoming-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
  gap: 7px;
}
.upcoming-list.compact {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.up-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.018);
  min-width: 0;
}
.upcoming-list.compact .up-row {
  padding: 6px 9px;
}
.up-when {
  display: flex;
  flex-direction: column;
  flex: none;
  min-width: 48px;
}
.up-day {
  font-size: 11px;
  color: var(--faint);
}
.up-time {
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
  line-height: 1.25;
}
.up-main {
  flex: 1;
  min-width: 0;
}
.up-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.up-src {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--r-xs);
  font-size: 11px;
  border: 1px solid var(--line);
  color: var(--muted);
  background: rgba(255, 255, 255, 0.03);
  white-space: nowrap;
}
.up-src.src-ai {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.up-src.src-agenda {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 34%, transparent);
  background: var(--status-info-soft);
}
.up-src.src-market {
  color: var(--status-warn-text);
  border-color: color-mix(in srgb, var(--status-warn) 34%, transparent);
  background: var(--status-warn-soft);
}
.up-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.up-focus {
  margin-top: 2px;
  font-size: 11px;
  color: var(--faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.up-stock {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  padding: 2px 7px;
  border-radius: var(--r-sm);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.up-stock:hover {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}
.up-empty {
  padding: 12px 0;
  text-align: center;
  color: var(--faint);
  font-size: 11.5px;
  grid-column: 1 / -1;
}
@media (max-width: 620px) {
  .upcoming-list {
    grid-template-columns: 1fr;
  }
}
</style>
