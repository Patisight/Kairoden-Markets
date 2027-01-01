<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, Check, Database, HardDrive, KeyRound, ShieldCheck, Sparkles } from 'lucide-vue-next'
import KairodenLogo from '../components/ui/KairodenLogo.vue'
import { brandName, companyName, locale, t } from '../i18n'
import { login, setAppLocale, setup, toast } from '../store'

const props = defineProps<{ setupRequired: boolean; bootError?: string; authStatus?: Record<string, unknown> | null }>()

const mode = ref<'login' | 'setup'>(props.setupRequired ? 'setup' : 'login')
const step = ref(1)
const loading = ref(false)
const error = ref('')
const loginForm = ref({ username: '', password: '' })
const remember = ref(true)
const form = ref({ username: '', displayName: '', password: '', confirm: '' })

const hasLegacy = computed(() => !!props.authStatus?.hasLegacySeed)
const hasBrain = computed(() => !!props.authStatus?.hasBrainSeed)

const dataMode = ref<'legacy' | 'empty'>(props.authStatus?.hasLegacySeed ? 'legacy' : 'empty')
const loadBrain = ref(Boolean(props.authStatus?.hasBrainSeed))
const setupResult = ref<Record<string, any> | null>(null)

watch(
  () => props.setupRequired,
  (required) => {
    mode.value = required ? 'setup' : 'login'
  }
)

watch(
  () => props.authStatus,
  (status) => {
    if (!status) return
    if (!status.hasLegacySeed && dataMode.value === 'legacy') dataMode.value = 'empty'
    if (!status.hasBrainSeed && loadBrain.value) loadBrain.value = false
  }
)

async function doLogin(): Promise<void> {
  if (loading.value) return
  error.value = ''
  if (!loginForm.value.username.trim() || !loginForm.value.password) {
    error.value = t('auth.login.errEmpty')
    return
  }
  loading.value = true
  try {
    await login(loginForm.value.username.trim(), loginForm.value.password, remember.value)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}

function switchLocale(next: 'zh-CN' | 'en-US'): void {
  if (locale.value === next) return
  void setAppLocale(next)
}

function nextStep(): void {
  error.value = ''
  if (step.value === 1) {
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(form.value.username.trim())) {
      error.value = t('auth.setup.errUsername')
      return
    }
    if (!form.value.displayName.trim()) {
      error.value = t('auth.setup.errDisplayName')
      return
    }
    if (form.value.password.length < 6) {
      error.value = t('auth.setup.errPasswordLen')
      return
    }
    if (form.value.password !== form.value.confirm) {
      error.value = t('auth.setup.errPasswordMatch')
      return
    }
    step.value = 2
  } else if (step.value === 2) {
    step.value = 3
  }
}

async function doSetup(): Promise<void> {
  if (loading.value) return
  error.value = ''
  loading.value = true
  try {
    const result = await setup({
      username: form.value.username.trim(),
      displayName: form.value.displayName.trim(),
      password: form.value.password,
      dataMode: hasLegacy.value ? dataMode.value : 'empty',
      loadBrain: hasBrain.value ? loadBrain.value : false
    })
    setupResult.value = result
    const warnings = (result.warnings as string[]) || []
    for (const w of warnings) toast(w, 'warn', 7000)
    const migration = result.migration as Record<string, any> | null
    const brain = result.brainImport as Record<string, any> | null
    if (migration) {
      toast(`历史数据迁移完成：${migration.counts?.trades ?? 0} 笔成交、${migration.counts?.intel_items ?? 0} 条资讯`, 'success', 6000)
    }
    if (brain) {
      toast(`记忆档案导入完成：${brain.documents ?? 0} 篇文档`, 'success', 6000)
    }
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}
function onTitlebarDblClick(): void {
  void window.kairoden?.titlebarDoubleClick?.()
}
</script>

<template>
  <div class="auth-screen">
    <div class="mac-auth-drag-bar" @dblclick="onTitlebarDblClick"></div>
    <div class="auth-lang-bar">
      <div class="lang-switch" role="group" :aria-label="t('nav.switchLang')">
        <button type="button" class="lang-btn" :class="{ on: locale === 'zh-CN' }" @click="switchLocale('zh-CN')">
          {{ t('common.langZh') }}
        </button>
        <button type="button" class="lang-btn" :class="{ on: locale === 'en-US' }" @click="switchLocale('en-US')">
          {{ t('common.langEn') }}
        </button>
      </div>
    </div>
    <section class="auth-aside">
      <div class="auth-brand">
        <KairodenLogo :size="48" />
        <div>
          <div class="auth-brand-name">{{ brandName }}</div>
          <div class="auth-brand-sub">{{ companyName }} · {{ t('brand.tagline') }}</div>
        </div>
      </div>

      <div class="auth-headline">{{ t('auth.headlineLine1') }}<br /><em>{{ t('auth.headlineEm') }}</em>{{ t('auth.headlineLine2') }}</div>
      <div class="auth-sub">
        {{ t('auth.sub') }}
      </div>

      <div class="auth-points">
        <div class="auth-point">
          <b>{{ t('auth.point1.title') }}</b>
          <span>{{ t('auth.point1.desc') }}</span>
        </div>
        <div class="auth-point">
          <b>{{ t('auth.point2.title') }}</b>
          <span>{{ t('auth.point2.desc') }}</span>
        </div>
        <div class="auth-point">
          <b>{{ t('auth.point3.title') }}</b>
          <span>{{ t('auth.point3.desc') }}</span>
        </div>
        <div class="auth-point">
          <b>{{ t('auth.point4.title') }}</b>
          <span>{{ t('auth.point4.desc') }}</span>
        </div>
      </div>
    </section>

    <section class="auth-main">
      <div v-if="!setupResult" class="auth-card">
        <template v-if="mode === 'login'">
          <div class="auth-title">{{ t('auth.login.title') }}</div>
          <div class="auth-desc">{{ t('auth.login.desc') }}</div>
          <form class="auth-form" @submit.prevent="doLogin">
            <div class="field">
              <span class="field-label">{{ t('auth.login.username') }}</span>
              <input v-model="loginForm.username" class="input" autocomplete="username" :placeholder="t('auth.login.usernamePlaceholder')" />
            </div>
            <div class="field">
              <span class="field-label">{{ t('auth.login.password') }}</span>
              <input v-model="loginForm.password" class="input" type="password" autocomplete="current-password" :placeholder="t('auth.login.passwordPlaceholder')" />
            </div>
            <label class="check"><input v-model="remember" type="checkbox" /> {{ t('auth.login.remember') }}</label>
            <div v-if="error || bootError" class="auth-error">{{ error || bootError }}</div>
            <button class="btn btn-primary btn-block" type="submit" :disabled="loading">
              <span v-if="loading" class="spinner" style="border-top-color: var(--on-accent)"></span>
              <template v-else>{{ t('auth.login.submit') }} <ArrowRight :size="15" /></template>
            </button>
          </form>
          <div class="auth-foot">
            {{ t('auth.login.foot1') }}<br />
            {{ t('auth.login.foot2') }}
          </div>
        </template>

        <template v-else>
          <div class="row" style="justify-content: space-between; align-items: baseline">
            <div class="auth-title">{{ t('auth.setup.title') }}</div>
            <span class="tiny faint num">{{ step }} / 3</span>
          </div>
          <div class="auth-desc">{{ t('auth.setup.desc') }}</div>
          <div class="steps" aria-hidden="true">
            <div class="step" :class="{ on: step >= 1 }"></div>
            <div class="step" :class="{ on: step >= 2 }"></div>
            <div class="step" :class="{ on: step >= 3 }"></div>
          </div>

          <form v-if="step === 1" class="auth-form" @submit.prevent="nextStep">
            <div class="field">
              <span class="field-label">{{ t('auth.login.username') }}</span>
              <input v-model="form.username" class="input" autocomplete="username" placeholder="admin" />
            </div>
            <div class="field">
              <span class="field-label">{{ t('auth.setup.displayName') }}</span>
              <input v-model="form.displayName" class="input" :placeholder="t('auth.setup.displayNamePlaceholder')" />
            </div>
            <div class="field">
              <span class="field-label">{{ t('auth.login.password') }}</span>
              <input v-model="form.password" class="input" type="password" autocomplete="new-password" :placeholder="t('auth.login.passwordPlaceholder')" />
            </div>
            <div class="field">
              <span class="field-label">{{ t('auth.setup.confirmPassword') }}</span>
              <input v-model="form.confirm" class="input" type="password" autocomplete="new-password" :placeholder="t('auth.setup.confirmPasswordPlaceholder')" />
            </div>
            <div v-if="error" class="auth-error">{{ error }}</div>
            <button type="submit" class="btn btn-primary btn-block">{{ t('auth.setup.next') }} <ArrowRight :size="15" /></button>
          </form>

          <div v-else-if="step === 2" class="auth-form">
            <button
              type="button"
              role="radio"
              :aria-checked="dataMode === 'legacy'"
              :disabled="!hasLegacy"
              class="choice choice-btn"
              :class="{ on: dataMode === 'legacy' }"
              @click="hasLegacy && (dataMode = 'legacy')"
            >
              <span class="choice-radio"></span>
              <span class="choice-copy">
                <b>载入已有历史数据</b>
                <span>
                  {{ hasLegacy
                    ? '保留已有交易记录、组合净值与研究评估档案，并重建模拟盘与只读记录盘。'
                    : '未检测到随附历史数据包，请选择「从空白开始」。' }}
                </span>
              </span>
            </button>

            <button
              type="button"
              role="radio"
              :aria-checked="dataMode === 'empty'"
              class="choice choice-btn"
              :class="{ on: dataMode === 'empty' }"
              @click="dataMode = 'empty'"
            >
              <span class="choice-radio"></span>
              <span class="choice-copy">
                <b>从空白开始</b>
                <span>创建一个 100 万初始资金的独立模拟盘。之后也可随时导入历史数据。</span>
              </span>
            </button>

            <button
              type="button"
              role="checkbox"
              :aria-checked="loadBrain"
              :disabled="!hasBrain"
              class="choice choice-btn"
              :class="{ on: loadBrain }"
              @click="hasBrain && (loadBrain = !loadBrain)"
            >
              <span class="choice-radio"></span>
              <span class="choice-copy">
                <b>载入预置认知记忆库</b>
                <span>
                  {{ hasBrain
                    ? '保留已有研究、事实、日记与技能档案；导入前自动备份，可随时用笔记软件打开。'
                    : '未检测到随附认知记忆包，将自动初始化空白模板。' }}
                </span>
              </span>
            </button>

            <div v-if="error" class="auth-error">{{ error }}</div>
            <div class="row" style="gap: 8px">
              <button type="button" class="btn" style="flex: 1" @click="step = 1">上一步</button>
              <button type="button" class="btn btn-primary" style="flex: 2" @click="nextStep">下一步 <ArrowRight :size="15" /></button>
            </div>
          </div>

          <div v-else class="auth-form">
            <div class="notice">
              <div class="row gap6"><ShieldCheck :size="15" class="accent" /> <b>即将创建</b></div>
              <div class="mt8 small" style="line-height: 1.9">
                管理员 <b>{{ form.displayName.trim() }}</b>（{{ form.username.trim() }}）<br />
                {{ dataMode === 'legacy' && hasLegacy ? '历史数据迁移 + 重建模拟盘与记录盘' : '空白模拟盘（100 万初始资金）' }}<br />
                {{ loadBrain && hasBrain ? '载入预置认知记忆库（核心基座只读）' : '初始化空白记忆模板（核心基座只读）' }}
              </div>
            </div>
            <div class="notice warn">
              全部数据写入本机目录。初始化完成后，可在「设置 → 模型服务」配置模型接口；未配置模型也可正常查看行情、持仓与档案。
            </div>
            <div v-if="error" class="auth-error">{{ error }}</div>
            <button type="button" class="btn btn-primary btn-block" :disabled="loading" @click="doSetup">
              <span v-if="loading" class="spinner" style="border-top-color: var(--on-accent)"></span>
              <template v-else>开始初始化 <Sparkles :size="15" /></template>
            </button>
            <div v-if="loading" class="tiny faint center">正在创建账户、整理数据并建立记忆索引，请勿关闭窗口…</div>
            <button type="button" class="btn btn-ghost btn-block" :disabled="loading" @click="step = 2">上一步</button>
          </div>
        </template>
      </div>

      <div v-else class="auth-card">
        <div class="auth-title">初始化完成</div>
        <div class="auth-desc">本地终端已经就绪。</div>
        <div class="notice success">
          <div class="row gap6"><Check :size="15" /> <b>数据与记忆已落盘</b></div>
          <div class="mt8 small">
            现在可以进入工作台查看组合、行情与自选；也可先配置模型服务，开启Kairoden自主研判。
          </div>
        </div>
        <div class="auth-foot auth-foot-icons">
          <div><Database :size="13" /> 数据库与记忆档案均保存在本机</div>
          <div><HardDrive :size="13" /> 卸载软件默认保留用户数据</div>
          <div><KeyRound :size="13" /> 模型密钥加密存储，不写入导出包</div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.choice-btn {
  width: 100%;
  text-align: left;
  color: inherit;
}
.choice-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.choice-copy {
  flex: 1;
  min-width: 0;
}
.auth-foot-icons {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.auth-foot-icons > div {
  display: flex;
  align-items: center;
  gap: 7px;
}
</style>
