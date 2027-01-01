<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Cpu, Plus, Trash2 } from 'lucide-vue-next'
import ProviderEditModal from './ProviderEditModal.vue'
import EmptyState from '../ui/EmptyState.vue'
import { del, post, put } from '../../api'
import { confirmDialog, refreshSettings, state, toast } from '../../store'
import { isProviderReady, openExternalUrl } from '../../utils/desktop'

defineProps<{ isAdmin: boolean }>()

const providerOpen = ref(false)
const providerForm = reactive<any>({})
const testLoading = ref('')
const testResults = reactive<Record<string, any>>({})
const draftTest = ref<any>(null)
const modelLoading = ref('')
const providerSaving = ref(false)

const providers = computed(() => (state.settings?.providers || []) as any[])
const activeId = computed(() => state.settings?.activeProviderId || '')
const presets = computed(() => (state.settings?.providerPresets || []) as any[])
const formModels = computed(() => (providerForm.models || []) as any[])

function isLocalUrl(url: unknown): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(String(url || ''))
}

function keyStatusLabel(p: any): string {
  if (p.hasKey) return `密钥 ${p.apiKeyMasked}`
  if (isLocalUrl(p.baseUrl)) return '本地免密服务'
  return '未配置密钥'
}

function openAddProvider(presetId = 'opencode-go'): void {
  const preset = presets.value.find((p) => p.id === presetId) || presets.value.find((p) => p.id === 'custom')
  Object.assign(providerForm, {
    id: '',
    preset: preset?.id || 'custom',
    name: preset?.name || '',
    protocol: preset?.protocol || 'openai',
    baseUrl: preset?.baseUrl || 'https://api.openai.com/v1',
    model: preset?.defaultModel || '',
    subModel: '',
    apiKey: '',
    temperature: 0.3,
    maxTokens: preset?.defaultMaxTokens || 4096,
    contextWindow: preset?.models?.[0]?.contextWindow || 128000,
    enabled: true,
    models: preset?.models ? [...preset.models] : []
  })
  draftTest.value = null
  providerOpen.value = true
}

function applyPreset(p: any): void {
  if (p.id === 'custom') {
    providerForm.preset = 'custom'
    providerForm.models = []
    if (!providerForm.name || presets.value.some((x) => x.name === providerForm.name)) providerForm.name = '自定义供应商'
    draftTest.value = null
    return
  }
  Object.assign(providerForm, {
    preset: p.id,
    name: p.name,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    model: p.defaultModel,
    subModel: '',
    maxTokens: p.models?.find((m: any) => m.id === p.defaultModel)?.maxOutput || p.defaultMaxTokens,
    contextWindow: p.models?.find((m: any) => m.id === p.defaultModel)?.contextWindow || 128000,
    models: p.models ? [...p.models] : []
  })
  draftTest.value = null
}

function openEditProvider(p: any): void {
  Object.assign(providerForm, {
    id: p.id,
    preset: p.preset || 'custom',
    name: p.name,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    model: p.model,
    subModel: p.subModel || '',
    apiKey: '',
    temperature: p.temperature,
    maxTokens: p.maxTokens,
    contextWindow: p.contextWindow,
    enabled: p.enabled,
    models: p.models ? [...p.models] : []
  })
  draftTest.value = null
  providerOpen.value = true
}

function protocolDefaults(protocol: string): void {
  providerForm.protocol = 'openai'
  if (protocol === 'openai') {
    providerForm.baseUrl = 'https://api.openai.com/v1'
    providerForm.model = 'gpt-4.1'
    providerForm.contextWindow = 128000
    providerForm.models = []
  }
}

function applyModelLimits(modelId: string): void {
  providerForm.model = modelId
  const m = formModels.value.find((x) => x.id === modelId)
  if (!m) return
  if (m.contextWindow) providerForm.contextWindow = m.contextWindow
  if (m.maxOutput) providerForm.maxTokens = m.maxOutput
}

async function autoConfigureModels(p: any): Promise<void> {
  if (!p?.id || modelLoading.value) return
  modelLoading.value = p.id
  try {
    const r = await post<any>(`/providers/${p.id}/models/refresh`)
    await refreshSettings()
    const fresh = (state.settings?.providers || []).find((x: any) => x.id === p.id)
    toast(`已识别 ${r.models.length} 个模型，并按官方上限更新参数`, 'success', 6000)
    if (fresh && providerOpen.value && providerForm.id === p.id) {
      providerForm.models = fresh.models ? [...fresh.models] : []
      providerForm.contextWindow = fresh.contextWindow
      providerForm.maxTokens = fresh.maxTokens
    }
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    modelLoading.value = ''
  }
}

function openKeyPage(presetId: string): void {
  const preset = presets.value.find((p) => p.id === presetId)
  openExternalUrl(preset?.apiKeyUrl)
}

async function saveProvider(testAfter: boolean, payload: Record<string, any>): Promise<void> {
  if (providerSaving.value) return
  providerSaving.value = true
  try {
    if (!String(payload.name || '').trim() || !String(payload.model || '').trim()) {
      throw new Error('名称与主模型不能为空')
    }
    const saved = payload.id
      ? await put<any>(`/providers/${payload.id}`, payload)
      : await post<any>('/providers', payload)
    Object.assign(providerForm, { ...payload, id: saved.id, models: saved.models || payload.models || [] })
    if (!providerForm.models?.length && providerForm.protocol === 'openai') {
      try {
        const r = await post<any>(`/providers/${saved.id}/models/refresh`)
        providerForm.models = r.models || []
      } catch {
        /* connectivity test below still reports the real error */
      }
    }
    await refreshSettings()
    if (testAfter) {
      draftTest.value = { loading: true }
      try {
        const result = await post<any>(`/providers/${saved.id}/test`)
        draftTest.value = result
        if (result.ok) toast(`已保存，连接成功（${result.latencyMs}ms）`, 'success')
        else toast(`已保存，但连接失败：${result.message}`, 'error', 8000)
      } catch (e) {
        const msg = (e as Error).message || '连接测试请求失败'
        draftTest.value = { ok: false, latencyMs: 0, message: msg }
        toast(`已保存，但连接测试异常：${msg}`, 'error', 8000)
      }
    } else {
      providerOpen.value = false
      toast('供应商已保存', 'success')
    }
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    providerSaving.value = false
  }
}

async function activate(p: any): Promise<void> {
  try {
    await post(`/providers/${p.id}/activate`)
    await refreshSettings()
    toast(`已切换到 ${p.name}（全链路生效）`, 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function testProvider(p: any): Promise<void> {
  if (testLoading.value) return
  testLoading.value = p.id
  testResults[p.id] = null
  try {
    testResults[p.id] = await post<any>(`/providers/${p.id}/test`)
  } catch (e) {
    testResults[p.id] = { ok: false, message: (e as Error).message, latencyMs: 0 }
  } finally {
    testLoading.value = ''
  }
}

async function removeProvider(p: any): Promise<void> {
  const yes = await confirmDialog({
    title: '删除供应商？',
    message: `将删除 ${p.name} 的配置与加密密钥。`,
    confirmText: '删除',
    danger: true
  })
  if (!yes) return
  try {
    await del(`/providers/${p.id}`)
    await refreshSettings()
    toast('已删除', 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}
</script>

<template>
  <div>
    <div v-if="!isAdmin" class="notice warn mb12">模型供应商为全局配置，只有管理员可以修改；当前账户仍可正常使用已配置的模型。</div>
    <div class="row wrap mb12">
      <span class="tiny faint">切换供应商后主对话、自主节律与子代理立即生效；API Key 加密存储于本机。</span>
      <span class="spacer"></span>
      <button v-if="isAdmin" type="button" class="btn btn-primary btn-sm" @click="openAddProvider()">
        <Plus :size="13" /> 添加供应商
      </button>
    </div>

    <div class="provider-grid">
      <div v-for="p in providers" :key="p.id" class="card provider-card" :class="{ active: p.id === activeId }">
        <div class="row wrap gap6">
          <span class="badge" :class="p.preset === 'opencode-go' ? 'ok' : 'flat'">
            {{ p.preset === 'opencode-go' ? 'OpenCode Go' : p.preset === 'custom' ? 'OpenAI 兼容' : p.presetName }}
          </span>
          <span v-if="p.id === activeId" class="badge ok">当前使用</span>
          <span v-if="!p.enabled" class="badge flat">已停用</span>
          <span v-if="!isProviderReady(p)" class="badge warn">待配置密钥</span>
          <span class="spacer"></span>
          <span class="tiny faint">{{ keyStatusLabel(p) }}</span>
        </div>
        <div class="provider-name">{{ p.name }}</div>
        <div class="mono tiny faint">{{ p.model }}</div>
        <div class="mono tiny faint ellipsis">{{ p.baseUrl }}</div>
        <div class="row wrap tiny faint mt8 gap6">
          <span>子模型 {{ p.subModel || '同主模型' }}</span>
          <span class="num">温度 {{ p.temperature }}</span>
          <span class="num">窗口 {{ (p.contextWindow || 0).toLocaleString() }}</span>
          <span class="num">最大输出 {{ (p.maxTokens || 0).toLocaleString() }}</span>
          <span v-if="p.models?.length" class="num">{{ p.models.length }} 个可选模型</span>
        </div>
        <div v-if="isAdmin" class="provider-actions mt12">
          <button type="button" class="btn btn-sm" :disabled="testLoading === p.id" @click="testProvider(p)">
            {{ testLoading === p.id ? '测试中…' : '测试连接' }}
          </button>
          <button v-if="p.id !== activeId" type="button" class="btn btn-sm" @click="activate(p)">设为当前</button>
          <button type="button" class="btn btn-sm btn-ghost" @click="openEditProvider(p)">编辑</button>
          <button type="button" class="btn btn-sm btn-ghost" :disabled="modelLoading === p.id" @click="autoConfigureModels(p)">
            {{ modelLoading === p.id ? '检测中…' : '检测模型' }}
          </button>
          <span class="spacer"></span>
          <button
            type="button"
            class="icon-btn"
            title="删除供应商"
            aria-label="删除供应商"
            @click="removeProvider(p)"
          >
            <Trash2 :size="14" />
          </button>
        </div>
        <div v-if="testResults[p.id]" class="notice mt8" :class="testResults[p.id].ok ? 'success' : 'danger'">
          {{ testResults[p.id].ok ? '连接成功' : '连接失败' }} · {{ testResults[p.id].latencyMs }}ms · {{ testResults[p.id].message }}
        </div>
      </div>

      <EmptyState
        v-if="!providers.length"
        :icon="Cpu"
        title="还没有模型供应商"
        description="Kairoden对话、自主节律与子代理需要配置模型后运行；行情、持仓与历史记忆不受影响。"
        style="grid-column: 1 / -1"
      >
        <button v-if="isAdmin" type="button" class="btn btn-primary btn-sm" @click="openAddProvider('opencode-go')">
          <Plus :size="13" /> 添加 OpenCode Go
        </button>
        <span v-else class="tiny faint">请联系管理员配置模型供应商。</span>
      </EmptyState>
    </div>

    <ProviderEditModal
      :open="providerOpen"
      :form="providerForm"
      :presets="presets"
      :form-models="formModels"
      :model-loading="modelLoading"
      :provider-saving="providerSaving"
      :draft-test="draftTest"
      @close="providerOpen = false"
      @save="saveProvider"
      @apply-preset="applyPreset"
      @protocol-defaults="protocolDefaults"
      @model-change="applyModelLimits"
      @auto-configure="autoConfigureModels(providerForm)"
      @open-key-page="openKeyPage"
    />
  </div>
</template>

<style scoped>
.provider-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.provider-card {
  padding: 14px 16px;
  border-left: 2px solid var(--line);
  min-width: 0;
}
.provider-card.active {
  border-left-color: var(--accent);
}
.provider-name {
  font-size: 15px;
  font-weight: 650;
  margin: 8px 0 2px;
}
.provider-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
@media (max-width: 1240px) {
  .provider-grid {
    grid-template-columns: 1fr;
  }
}
</style>
