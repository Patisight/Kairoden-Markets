<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, Check, Database, HardDrive, KeyRound, ShieldCheck, Sparkles } from 'lucide-vue-next'
import KairodenLogo from '../components/ui/KairodenLogo.vue'
import { login, setup, toast } from '../store'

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
    error.value = '请输入用户名和密码'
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

function nextStep(): void {
  error.value = ''
  if (step.value === 1) {
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(form.value.username.trim())) {
      error.value = '用户名需为 3–32 位字母、数字、下划线、点号或连字符（如 investor_01、test.01-qa）'
      return
    }
    if (!form.value.displayName.trim()) {
      error.value = '请输入显示名称'
      return
    }
    if (form.value.password.length < 6) {
      error.value = '密码至少 6 位'
      return
    }
    if (form.value.password !== form.value.confirm) {
      error.value = '两次输入的密码不一致'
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
    <section class="auth-aside">
      <div class="auth-brand">
        <KairodenLogo :size="44" />
        <div>
          <div class="auth-brand-name">Kairoden Markets</div>
          <div class="auth-brand-sub">PATISIGHT · LOCAL FIRST</div>
        </div>
      </div>

      <div class="auth-headline">软件是工作台，<br /><em>记忆</em>是可以带走的资产。</div>
      <div class="auth-sub">
        行情、持仓、交易、研究、资讯、日记与可迁移的 AI 认知档案，合成为一个本地优先的个人投资认知终端。
      </div>

      <div class="auth-points">
        <div class="auth-point">
          <b>本地优先</b>
          <span>数据库与记忆文档均保存在本机，不上传云端，不锁定数据。</span>
        </div>
        <div class="auth-point">
          <b>账本可复核</b>
          <span>成交流水是唯一事实源，持仓、现金与盈亏由流水实时重算。</span>
        </div>
        <div class="auth-point">
          <b>记忆可迁移</b>
          <span>记忆档案基于通用 Markdown 格式，支持导出、合并与随时回滚。</span>
        </div>
        <div class="auth-point">
          <b>真实资金边界</b>
          <span>仅操作模拟盘；真实账户只记录、只读，永不自动下单。</span>
        </div>
      </div>
    </section>

    <section class="auth-main">
      <div v-if="!setupResult" class="auth-card">
        <template v-if="mode === 'login'">
          <div class="auth-title">登录</div>
          <div class="auth-desc">使用本地账户进入 Kairoden Markets，所有数据仅保存在本机。</div>
          <form class="auth-form" @submit.prevent="doLogin">
            <div class="field">
              <span class="field-label">用户名</span>
              <input v-model="loginForm.username" class="input" autocomplete="username" placeholder="请输入用户名" />
            </div>
            <div class="field">
              <span class="field-label">密码</span>
              <input v-model="loginForm.password" class="input" type="password" autocomplete="current-password" placeholder="请输入密码" />
            </div>
            <label class="check"><input v-model="remember" type="checkbox" /> 保持登录，下次打开自动进入</label>
            <div v-if="error || bootError" class="auth-error">{{ error || bootError }}</div>
            <button class="btn btn-primary btn-block" type="submit" :disabled="loading">
              <span v-if="loading" class="spinner" style="border-top-color: var(--on-accent)"></span>
              <template v-else>进入终端 <ArrowRight :size="15" /></template>
            </button>
          </form>
          <div class="auth-foot">
            本地服务仅监听本机回环地址，密码采用加盐不可逆哈希存储，不保存明文。<br />
            忘记密码时，请先备份数据库目录后再重新初始化。
          </div>
        </template>

        <template v-else>
          <div class="row" style="justify-content: space-between; align-items: baseline">
            <div class="auth-title">初始化</div>
            <span class="tiny faint num">第 {{ step }} / 3 步</span>
          </div>
          <div class="auth-desc">创建本机管理员账户，并选择初始数据方案。</div>
          <div class="steps" aria-hidden="true">
            <div class="step" :class="{ on: step >= 1 }"></div>
            <div class="step" :class="{ on: step >= 2 }"></div>
            <div class="step" :class="{ on: step >= 3 }"></div>
          </div>

          <form v-if="step === 1" class="auth-form" @submit.prevent="nextStep">
            <div class="field">
              <span class="field-label">管理员用户名</span>
              <input v-model="form.username" class="input" autocomplete="username" placeholder="例如 admin" />
            </div>
            <div class="field">
              <span class="field-label">显示名称</span>
              <input v-model="form.displayName" class="input" placeholder="你的称呼" />
            </div>
            <div class="field">
              <span class="field-label">密码（至少 6 位）</span>
              <input v-model="form.password" class="input" type="password" autocomplete="new-password" placeholder="至少 6 位字符" />
            </div>
            <div class="field">
              <span class="field-label">确认密码</span>
              <input v-model="form.confirm" class="input" type="password" autocomplete="new-password" placeholder="再次输入密码" />
            </div>
            <div v-if="error" class="auth-error">{{ error }}</div>
            <button type="submit" class="btn btn-primary btn-block">下一步 <ArrowRight :size="15" /></button>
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
