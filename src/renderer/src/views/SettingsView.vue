<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Bot, Check, Cpu, Database, KeyRound, Receipt, RefreshCw, Save, Settings2, ShieldCheck } from 'lucide-vue-next'
import SettingsProvidersTab from '../components/settings/SettingsProvidersTab.vue'
import SettingsDataBackfillTab from '../components/settings/SettingsDataBackfillTab.vue'
import SettingsStorageCard from '../components/settings/SettingsStorageCard.vue'
import { apiBase, get, post, put, setToken } from '../api'
import { refreshSettings, saveUi, setAppLocale, state, toast } from '../store'
import { locale, t } from '../i18n'
import { trayLabel } from '../utils/desktop'
import { fmtBytes } from '../utils/format'

type SettingsTab = 'model' | 'agent' | 'trading' | 'general' | 'data' | 'security'

const route = useRoute()
const router = useRouter()
const VALID_TABS: SettingsTab[] = ['model', 'agent', 'trading', 'general', 'data', 'security']

function cleanTab(value: unknown): SettingsTab {
  const t = String(value || '')
  if (t === 'backup') return 'data'
  return (VALID_TABS as string[]).includes(t) ? (t as SettingsTab) : 'model'
}

const tab = ref<SettingsTab>(cleanTab(route.query.tab))
const agent = reactive({ maxSteps: 24, autoCompact: true, compactThreshold: 0.78, memoryBudgetTokens: 32000, maxContextTokens: 300000 })
const fees = reactive({ commissionRate: 0.00025, minCommission: 5, stampTaxRate: 0.0005, transferFeeRate: 0.00001, lotSize: 100, slippageBps: 2 })
const appCfg = reactive({
  autoLaunch: false,
  closeToTray: true,
  startMinimized: false,
  notifications: true,
  preventSleepWhileAutonomous: false,
  autoBackup: true,
  backupIntervalHours: 24,
  quoteRefreshSec: 10,
  klineFullHistory: true
})
const pwd = reactive({ current: '', next: '', confirm: '' })
const changingPwd = ref(false)
const savingAgent = ref(false)
const savingFees = ref(false)
const savingApp = ref(false)
const health = ref<any>(null)
const healthLoading = ref(false)
const conn = ref<{ ok: boolean; version?: string; time?: string; error?: string } | null>(null)
const connLoading = ref(false)
const fontScale = ref(100)
const theme = ref('gold')

const appInfo = computed(() => state.settings?.app || {})
const isDesktop = computed(() => Boolean(window.kairoden))
const isAdmin = computed(() => state.user?.role === 'admin')
const autoLaunchStatus = ref<{
  supported: boolean
  isPackaged: boolean
  platform: string
  openAtLogin: boolean
  hasCorrectArgs: boolean
  wasOpenedAtLogin: boolean
  execPath: string
  ok?: boolean
  error?: string
} | null>(null)
const autoLaunchBadge = computed(() => {
  if (!isDesktop.value) return { text: t('settings.autoLaunch.webUnsupported'), cls: 'flat' }
  const st = autoLaunchStatus.value
  if (!st) return null
  if (!st.isPackaged) return { text: t('settings.autoLaunch.devUnsupported'), cls: 'flat' }
  if (!st.supported) return { text: t('settings.autoLaunch.webUnsupported'), cls: 'flat' }
  if (appCfg.autoLaunch && (!st.openAtLogin || !st.hasCorrectArgs)) return { text: t('settings.autoLaunch.mismatch'), cls: 'warn' }
  if (!appCfg.autoLaunch && st.openAtLogin) return { text: t('settings.autoLaunch.mismatch'), cls: 'warn' }
  return st.openAtLogin
    ? { text: t('settings.autoLaunch.registered'), cls: 'ok' }
    : { text: t('settings.autoLaunch.unregistered'), cls: 'flat' }
})

async function refreshAutoLaunchStatus(): Promise<void> {
  if (!window.kairoden?.getAutoLaunchStatus) return
  try {
    autoLaunchStatus.value = await window.kairoden.getAutoLaunchStatus()
  } catch {
    autoLaunchStatus.value = null
  }
}
const themes = computed(() => [
  { key: 'gold', name: t('settings.theme.gold'), color: '#d3ae5e' },
  { key: 'blue', name: t('settings.theme.blue'), color: '#6ea9e8' },
  { key: 'jade', name: t('settings.theme.jade'), color: '#61c2a5' },
  { key: 'cinnabar', name: t('settings.theme.cinnabar'), color: '#e07863' }
])

function sync(): void {
  const s = state.settings || {}
  const a = (s.agent || {}) as any
  agent.maxSteps = a.maxSteps ?? 24
  agent.autoCompact = a.autoCompact ?? true
  agent.compactThreshold = a.compactThreshold ?? 0.78
  agent.memoryBudgetTokens = a.memoryBudgetTokens ?? 60000
  agent.maxContextTokens = a.maxContextTokens ?? 300000
  const f = (s.trading || {}) as any
  fees.commissionRate = f.commissionRate ?? 0.00025
  fees.minCommission = f.minCommission ?? 5
  fees.stampTaxRate = f.stampTaxRate ?? 0.0005
  fees.transferFeeRate = f.transferFeeRate ?? 0.00001
  fees.lotSize = f.lotSize ?? 100
  fees.slippageBps = f.slippageBps ?? 2
  const app = (s.app || {}) as any
  appCfg.autoLaunch = !!app.autoLaunch
  appCfg.closeToTray = app.closeToTray !== false
  appCfg.startMinimized = !!app.startMinimized
  appCfg.notifications = app.notifications !== false
  appCfg.preventSleepWhileAutonomous = !!app.preventSleepWhileAutonomous
  appCfg.autoBackup = app.autoBackup !== false
  appCfg.backupIntervalHours = app.backupIntervalHours ?? 24
  appCfg.quoteRefreshSec = app.quoteRefreshSec ?? 10
  appCfg.klineFullHistory = app.klineFullHistory !== false
  const ui = (s.ui || {}) as any
  theme.value = ui.theme || state.theme
  fontScale.value = ui.fontScale || state.fontScale
}

async function saveAgent(): Promise<void> {
  if (savingAgent.value) return
  savingAgent.value = true
  try {
    await put('/settings/agent', agent)
    await refreshSettings()
    toast('智能体配置已保存', 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    savingAgent.value = false
  }
}

async function saveFees(): Promise<void> {
  if (savingFees.value) return
  const checkReq = (raw: unknown, label: string, min = 0, max = Infinity): number => {
    if (raw == null || String(raw).trim() === '') throw new Error(`请填写${label}（若为零费率请明确输入 0）`)
    const n = Number(raw)
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label}数值无效`)
    return n
  }
  savingFees.value = true
  try {
    const payload = {
      commissionRate: checkReq(fees.commissionRate, '佣金率', 0, 0.01),
      minCommission: checkReq(fees.minCommission, '最低佣金', 0, 100),
      stampTaxRate: checkReq(fees.stampTaxRate, '印花税率', 0, 0.01),
      transferFeeRate: checkReq(fees.transferFeeRate, '过户费率', 0, 0.01),
      lotSize: Math.round(checkReq(fees.lotSize, '每手股数', 1, 1000)),
      slippageBps: checkReq(fees.slippageBps, '滑点（bps）', 0, 100)
    }
    await put('/settings/trading', payload)
    await refreshSettings()
    toast('交易规则已保存，仅影响新成交记录', 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    savingFees.value = false
  }
}

async function changeTheme(t: string): Promise<void> {
  theme.value = t
  await saveUi({ theme: t })
}

async function changeFont(v: number): Promise<void> {
  fontScale.value = v
  await saveUi({ fontScale: v })
}

async function saveApp(scope = '通用偏好'): Promise<void> {
  if (savingApp.value) return
  savingApp.value = true
  try {
    const isWindowScope = scope.includes('窗口')
    const isMarketScope = scope.includes('行情')
    const payload = isWindowScope
      ? {
          autoLaunch: appCfg.autoLaunch,
          closeToTray: appCfg.closeToTray,
          startMinimized: appCfg.startMinimized,
          notifications: appCfg.notifications,
          preventSleepWhileAutonomous: appCfg.preventSleepWhileAutonomous
        }
      : isMarketScope
        ? {
            quoteRefreshSec: appCfg.quoteRefreshSec,
            klineFullHistory: appCfg.klineFullHistory,
            autoBackup: appCfg.autoBackup,
            backupIntervalHours: appCfg.backupIntervalHours
          }
        : { ...appCfg }
    await put('/settings/app', payload)
    if (isWindowScope || !isMarketScope) {
      if (window.kairoden?.setAutoLaunch) {
        try {
          const res = await window.kairoden.setAutoLaunch(appCfg.autoLaunch)
          if (typeof res === 'object' && res) {
            autoLaunchStatus.value = res
            if (res.ok === false && res.supported) {
              toast(t('settings.autoLaunch.syncFailed', { reason: res.error || 'OS rejected' }), 'warn', 6000)
            }
          }
        } catch (err) {
          toast(t('settings.autoLaunch.syncFailed', { reason: (err as Error).message || 'OS rejected' }), 'warn', 6000)
        }
      }
      try {
        await window.kairoden?.setStartMinimized?.(appCfg.startMinimized)
      } catch {
        /* ignore */
      }
      try {
        await window.kairoden?.setCloseToTray(appCfg.closeToTray)
      } catch {
        /* ignore */
      }
      await refreshAutoLaunchStatus()
    }
    await refreshSettings()
    toast(`${scope}已保存`, 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    savingApp.value = false
  }
}

async function changePassword(): Promise<void> {
  if (changingPwd.value) return
  if (!pwd.current || pwd.next.length < 6) {
    toast('请填写当前密码，且新密码至少 6 位', 'warn')
    return
  }
  if (pwd.next !== pwd.confirm) {
    toast('两次输入的新密码不一致', 'warn')
    return
  }
  changingPwd.value = true
  try {
    const r = await post<any>('/me/password', { current: pwd.current, next: pwd.next })
    if (r.token) setToken(r.token)
    pwd.current = ''
    pwd.next = ''
    pwd.confirm = ''
    toast('密码已修改，其他旧会话已失效', 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    changingPwd.value = false
  }
}

async function runHealth(): Promise<void> {
  healthLoading.value = true
  try {
    health.value = await get<any>('/settings/health')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    healthLoading.value = false
  }
}

async function testConnection(): Promise<void> {
  connLoading.value = true
  try {
    const r = await get<any>('/health')
    conn.value = { ok: true, version: r?.version, time: r?.time }
  } catch (e) {
    conn.value = { ok: false, error: (e as Error).message }
  } finally {
    connLoading.value = false
  }
}

function syncTabQuery(next: SettingsTab): void {
  const query = { ...route.query }
  query.tab = next
  if (String(route.query.tab || '') === next) return
  router.replace({ path: '/settings', query })
}

onMounted(async () => {
  await refreshSettings()
  sync()
  tab.value = cleanTab(route.query.tab)
  if (route.query.tab && String(route.query.tab) !== tab.value) syncTabQuery(tab.value)
  void refreshAutoLaunchStatus()
  void testConnection()
})

watch(
  () => state.settings,
  () => sync()
)

watch(tab, (next) => syncTabQuery(next))

watch(
  () => route.query.tab,
  (value) => {
    const next = cleanTab(value)
    if (next !== tab.value) tab.value = next
  }
)
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <div class="page-title">{{ t('nav.settings') }}</div>
        <div class="page-desc">{{ t('settings.appearance.desc') }}</div>
      </div>
      <div class="page-actions">
        <button type="button" class="btn" @click="refreshSettings().then(sync)">
          <RefreshCw :size="14" /> {{ t('common.refresh') }}
        </button>
      </div>
    </div>

    <div class="tabs">
      <button type="button" class="tab" :class="{ on: tab === 'model' }" @click="tab = 'model'">
        <Cpu :size="13" /> {{ t('settings.tab.model') }}
      </button>
      <button type="button" class="tab" :class="{ on: tab === 'agent' }" @click="tab = 'agent'">
        <Bot :size="13" /> {{ t('settings.tab.agent') }}
      </button>
      <button type="button" class="tab" :class="{ on: tab === 'trading' }" @click="tab = 'trading'">
        <Receipt :size="13" /> {{ t('settings.tab.trading') }}
      </button>
      <button type="button" class="tab" :class="{ on: tab === 'general' }" @click="tab = 'general'">
        <Settings2 :size="13" /> {{ t('settings.tab.general') }}
      </button>
      <button type="button" class="tab" :class="{ on: tab === 'data' }" @click="tab = 'data'">
        <Database :size="13" /> {{ t('settings.tab.data') }}
      </button>
      <button type="button" class="tab" :class="{ on: tab === 'security' }" @click="tab = 'security'">
        <ShieldCheck :size="13" /> {{ t('settings.tab.security') }}
      </button>
    </div>

    <SettingsProvidersTab v-if="tab === 'model'" :is-admin="isAdmin" />

    <template v-else-if="tab === 'agent'">
      <div class="card" style="max-width: 720px">
        <div class="card-head">
          <div class="card-title">智能体运行参数</div>
          <span class="spacer"></span>
          <span v-if="!isAdmin" class="badge flat">只读（仅管理员可修改）</span>
        </div>
        <div class="card-body">
          <fieldset class="plain-fieldset" :disabled="!isAdmin">
            <div class="form-grid">
              <div class="field">
                <span class="field-label">最大工具步数</span>
                <input v-model.number="agent.maxSteps" class="input num" type="number" min="1" max="30" />
                <span class="field-hint">单次对话最多允许连续调用工具的轮次。</span>
              </div>
              <div class="field">
                <span class="field-label">自动压缩阈值</span>
                <input v-model.number="agent.compactThreshold" class="input num" type="number" min="0.3" max="0.95" step="0.01" />
                <span class="field-hint">上下文占用超过该比例时自动整理历史对话。</span>
              </div>
              <div class="field">
                <span class="field-label">记忆预算（tokens）</span>
                <input v-model.number="agent.memoryBudgetTokens" class="input num" type="number" min="8000" max="64000" step="1000" />
                <span class="field-hint">常驻 L0–L3 核心记忆预算（上限 64,000，推荐 28k–36k），其余历史通过 FTS5 按需召回，兼顾记忆深度与防冗余。</span>
              </div>
              <div class="field">
                <span class="field-label">上下文硬上限（tokens）</span>
                <input v-model.number="agent.maxContextTokens" class="input num" type="number" min="32000" max="300000" step="10000" />
                <span class="field-hint">即使模型支持更大窗口，也不会超过 300,000 tokens。</span>
              </div>
              <label class="check full"><input v-model="agent.autoCompact" type="checkbox" /> 自动压缩长对话历史</label>
            </div>
            <div class="row wrap mt12 gap6">
              <span class="badge accent">完全自主模拟</span>
              <span class="badge flat">零人工下单拦截</span>
              <span class="badge flat">真实账户只读</span>
            </div>
            <div class="notice mt12">
              <b>Kairoden是模拟盘中独立决策的投资者。</b>
              <div class="tiny muted mt8" style="line-height: 1.75">
                模拟盘的研究、调仓与记忆整理会自主执行，不设人工审批拦截。你可以随时通过长期指引与复盘讨论启发它的判断。T+1 交收、资金校验、费用滑点、涨跌停与行情新鲜度规则始终生效；真实记录账户保持只读。
              </div>
            </div>
            <button type="button" class="btn btn-primary mt12" :disabled="!isAdmin || savingAgent" @click="saveAgent">
              <Save :size="13" /> {{ savingAgent ? '保存中…' : '保存参数' }}
            </button>
          </fieldset>
        </div>
      </div>
    </template>

    <template v-else-if="tab === 'trading'">
      <div class="card" style="max-width: 760px">
        <div class="card-head">
          <div class="card-title">费用与交易规则</div>
          <span class="spacer"></span>
          <span v-if="!isAdmin" class="badge flat">只读（仅管理员可修改）</span>
          <span v-else class="tiny faint">仅影响新成交</span>
        </div>
        <div class="card-body">
          <fieldset class="plain-fieldset" :disabled="!isAdmin">
            <div class="form-grid">
              <div class="field">
                <span class="field-label">佣金率</span>
                <input v-model.number="fees.commissionRate" class="input num" type="number" step="0.00001" min="0" />
                <span class="field-hint">默认 0.00025（万分之 2.5）</span>
              </div>
              <div class="field">
                <span class="field-label">最低佣金（元）</span>
                <input v-model.number="fees.minCommission" class="input num" type="number" step="0.5" min="0" />
              </div>
              <div class="field">
                <span class="field-label">印花税率（卖出）</span>
                <input v-model.number="fees.stampTaxRate" class="input num" type="number" step="0.0001" min="0" />
              </div>
              <div class="field">
                <span class="field-label">过户费率</span>
                <input v-model.number="fees.transferFeeRate" class="input num" type="number" step="0.000001" min="0" />
              </div>
              <div class="field">
                <span class="field-label">买入最小单位（股）</span>
                <input v-model.number="fees.lotSize" class="input num" type="number" step="100" min="1" />
              </div>
              <div class="field">
                <span class="field-label">模拟滑点（基点 bps）</span>
                <input v-model.number="fees.slippageBps" class="input num" type="number" step="0.5" min="0" max="100" />
                <span class="field-hint">买入成交价上浮、卖出下浮；默认 2 bps。</span>
              </div>
            </div>
            <div class="notice mt12">
              持仓、现金与已实现盈亏由成交流水实时重算，费用调整不会改写历史成交。每笔模拟下单均须记录投资逻辑、证伪条件与仓位计划。
            </div>
            <button type="button" class="btn btn-primary mt12" :disabled="!isAdmin || savingFees" @click="saveFees">
              <Save :size="13" /> {{ savingFees ? '保存中…' : '保存规则' }}
            </button>
          </fieldset>
        </div>
      </div>
    </template>

    <template v-else-if="tab === 'general'">
      <div class="settings-grid">
        <div class="card">
          <div class="card-head"><div class="card-title">{{ t('settings.appearance.theme') }}</div></div>
          <div class="card-body">
            <div class="theme-grid">
              <button v-for="th in themes" :key="th.key" type="button" class="theme-card" :class="{ on: theme === th.key }" @click="changeTheme(th.key)">
                <span class="theme-swatch" :style="{ background: `linear-gradient(135deg, ${th.color}, #1a1e26)` }"></span>
                <span>{{ th.name }}</span>
                <Check v-if="theme === th.key" :size="13" class="accent" />
              </button>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">{{ t('settings.appearance.fontSize') }}</div><span class="spacer"></span><span class="num small">{{ fontScale }}%</span></div>
          <div class="card-body">
            <input
              type="range"
              min="85"
              max="130"
              step="5"
              :value="fontScale"
              aria-label="字体缩放比例"
              style="width: 100%; accent-color: var(--accent)"
              @input="changeFont(Number(($event.target as HTMLInputElement).value))"
            />
            <div class="tiny faint mt8">支持 85% – 130%，重启后自动保留。数值与价格统一使用等宽数字排版。</div>
          </div>
        </div>
        <div class="card">
          <div class="card-head">
            <div class="card-title">{{ t('settings.appearance.language') }}</div>
            <span class="spacer"></span>
            <span class="badge accent">{{ locale === 'zh-CN' ? '泊见投研' : 'Kairoden Markets' }}</span>
          </div>
          <div class="card-body">
            <div class="row gap6 wrap">
              <button
                type="button"
                class="btn"
                :class="locale === 'zh-CN' ? 'btn-primary' : ''"
                @click="setAppLocale('zh-CN')"
              >
                <Check v-if="locale === 'zh-CN'" :size="13" /> {{ t('common.langZhFull') }} · 泊见投研
              </button>
              <button
                type="button"
                class="btn"
                :class="locale === 'en-US' ? 'btn-primary' : ''"
                @click="setAppLocale('en-US')"
              >
                <Check v-if="locale === 'en-US'" :size="13" /> {{ t('common.langEnFull') }} · Kairoden Markets
              </button>
            </div>
            <div class="tiny faint mt8">{{ t('settings.appearance.languageHint') }}</div>
          </div>
        </div>
        <div class="card">
          <div class="card-head">
            <div class="card-title">{{ t('settings.window.title') }}</div>
            <span class="spacer"></span>
            <span v-if="!isAdmin" class="badge flat">{{ t('common.readonly') }}</span>
          </div>
          <div class="card-body">
            <fieldset class="plain-fieldset check-stack" :disabled="!isAdmin">
              <div class="row wrap gap6">
                <label class="check"><input v-model="appCfg.autoLaunch" type="checkbox" :disabled="!isDesktop" /> {{ t('settings.autoLaunch') }}</label>
                <span v-if="autoLaunchBadge" class="badge" :class="autoLaunchBadge.cls">{{ autoLaunchBadge.text }}</span>
              </div>
              <div class="tiny faint" style="margin-top: -4px; line-height: 1.55">{{ t('settings.autoLaunch.hint') }}</div>
              <label class="check"><input v-model="appCfg.closeToTray" type="checkbox" :disabled="!isDesktop" /> {{ t('settings.closeToTray') }} ({{ trayLabel }})</label>
              <label class="check"><input v-model="appCfg.startMinimized" type="checkbox" :disabled="!isDesktop" /> {{ t('settings.startMinimized') }}</label>
              <label class="check"><input v-model="appCfg.notifications" type="checkbox" /> {{ t('settings.notifications') }}</label>
              <label class="check">
                <input v-model="appCfg.preventSleepWhileAutonomous" type="checkbox" />
                {{ t('settings.preventSleep') }}
              </label>
              <div>
                <button type="button" class="btn btn-primary mt8" :disabled="!isAdmin || savingApp" @click="saveApp('窗口与后台设置')">
                  <Save :size="13" /> {{ savingApp ? t('common.saving') : t('settings.saveWindow') }}
                </button>
              </div>
            </fieldset>
          </div>
        </div>
        <div class="card">
          <div class="card-head">
            <div class="card-title">{{ t('settings.market.title') }}</div>
            <span class="spacer"></span>
            <span v-if="!isAdmin" class="badge flat">{{ t('common.readonly') }}</span>
          </div>
          <div class="card-body">
            <fieldset class="plain-fieldset check-stack" :disabled="!isAdmin">
              <div class="field">
                <span class="field-label">{{ t('settings.quoteRefresh') }}</span>
                <input v-model.number="appCfg.quoteRefreshSec" class="input num" type="number" min="3" max="120" />
              </div>
              <label class="check"><input v-model="appCfg.klineFullHistory" type="checkbox" /> {{ t('settings.klineFull') }}</label>
              <label class="check"><input v-model="appCfg.autoBackup" type="checkbox" /> {{ t('settings.autoBackup') }}</label>
              <div class="field">
                <span class="field-label">{{ t('settings.backupInterval') }}</span>
                <input v-model.number="appCfg.backupIntervalHours" class="input num" type="number" min="1" max="168" />
              </div>
              <div>
                <button type="button" class="btn btn-primary mt4" :disabled="!isAdmin || savingApp" @click="saveApp('行情与数据设置')">
                  <Save :size="13" /> {{ savingApp ? t('common.saving') : t('settings.saveMarket') }}
                </button>
              </div>
            </fieldset>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">{{ t('settings.paths.title') }}</div></div>
          <div class="card-body kv-info tiny muted">
            <div><span>应用版本</span><span class="num">{{ appInfo.version || '—' }}</span></div>
            <div><span>数据目录</span><span class="mono">{{ appInfo.dataRoot || '—' }}</span></div>
            <div><span>数据库</span><span class="mono">{{ appInfo.dbPath || '—' }}</span></div>
            <div><span>记忆库</span><span class="mono">{{ appInfo.brainPath || '—' }}</span></div>
          </div>
        </div>
      </div>
    </template>

    <template v-else-if="tab === 'data'">
      <SettingsStorageCard :is-admin="isAdmin" />
      <div class="mt12">
        <SettingsDataBackfillTab :is-admin="isAdmin" :app-info="appInfo" />
      </div>
    </template>

    <template v-else>
      <div class="settings-grid">
        <div class="card">
          <div class="card-head"><KeyRound :size="14" class="accent" /><div class="card-title">修改登录密码</div></div>
          <div class="card-body">
            <form class="col" style="gap: 10px" @submit.prevent="changePassword">
              <input v-model="pwd.current" class="input" type="password" placeholder="当前密码" autocomplete="current-password" />
              <input v-model="pwd.next" class="input" type="password" placeholder="新密码（至少 6 位）" autocomplete="new-password" />
              <input v-model="pwd.confirm" class="input" type="password" placeholder="确认新密码" autocomplete="new-password" />
              <button type="submit" class="btn btn-primary" :disabled="changingPwd">{{ changingPwd ? '修改中…' : '修改密码' }}</button>
            </form>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><ShieldCheck :size="14" class="success" /><div class="card-title">本地安全状态</div></div>
          <div class="card-body tiny muted" style="line-height: 1.9">
            本地数据服务仅监听本机回环地址，不对外暴露端口<br />
            账户密码采用加盐不可逆哈希存储，不保留明文<br />
            模型密钥在本机加密保存，不随记忆导出包传播<br />
            所有外部文档与网页渲染前均经过安全过滤<br />
            导入包自动拦截异常脚本、越权路径与符号链接<br />
            真实记录账户保持只读，永不自动交易
            <div class="row mt12">
              <button type="button" class="btn btn-sm" :disabled="healthLoading" @click="runHealth">
                {{ healthLoading ? '检查中…' : '运行健康检查' }}
              </button>
            </div>
            <div v-if="health" class="notice success mt12 num">
              进程 PID {{ health.server?.pid }} · 数据库 {{ fmtBytes(health.db?.size) }} · 记忆库 {{ health.brain?.documents ?? 0 }} 篇 · 模型
              {{ health.provider?.ready ? '已就绪' : '未配置' }}
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head">
            <Database :size="14" class="accent" />
            <div class="card-title">本地服务诊断</div>
            <span class="spacer"></span>
            <span v-if="conn" class="badge" :class="conn.ok ? 'ok' : 'danger'">{{ conn.ok ? '已连接' : '连接失败' }}</span>
          </div>
          <div class="card-body tiny muted" style="line-height: 1.9">
            <div>服务地址 <span class="mono">{{ apiBase() }}</span></div>
            <div v-if="conn?.ok" class="num">服务版本 {{ conn.version || '—' }} · {{ conn.time || '' }}</div>
            <div v-if="conn?.error" class="notice danger mt8">{{ conn.error }}</div>
            <div class="row mt12">
              <button type="button" class="btn btn-sm" :disabled="connLoading" @click="testConnection">
                {{ connLoading ? '测试中…' : '测试服务连接' }}
              </button>
            </div>
          </div>
        </div>
        <div v-if="isAdmin" class="card">
          <div class="card-head"><div class="card-title">账户与权限</div></div>
          <div class="card-body">
            <button type="button" class="btn" @click="router.push('/admin')">打开账户管理</button>
            <div class="tiny faint mt8">创建用户、启停账户、重置密码与查看操作审计。</div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.plain-fieldset {
  border: none;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}
.theme-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.theme-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
  color: var(--text-2);
  cursor: pointer;
  font-size: 12px;
}
.theme-card.on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
}
.theme-swatch {
  width: 20px;
  height: 20px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line-strong);
}
.kv-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kv-info > div {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 8px;
  align-items: baseline;
  word-break: break-all;
}
.kv-info > div > span:first-child {
  color: var(--faint);
}
.check-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.check-stack .check {
  display: flex;
  align-items: center;
  gap: 8px;
}
@media (max-width: 1240px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
