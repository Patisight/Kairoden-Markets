<script setup lang="ts">
import { computed, reactive, useId, watch } from 'vue'
import { ArrowUpRight, Check } from 'lucide-vue-next'
import Modal from '../Modal.vue'
import { toast } from '../../store'

const props = defineProps<{
  open: boolean
  form: Record<string, any>
  presets: any[]
  formModels: any[]
  modelLoading: string
  providerSaving: boolean
  draftTest: any
}>()
const emit = defineEmits<{
  close: []
  save: [testAfter: boolean, payload: Record<string, any>]
  applyPreset: [preset: any]
  protocolDefaults: [protocol: string]
  modelChange: [modelId: string]
  autoConfigure: []
  openKeyPage: [presetId: string]
}>()

const datalistId = `provider-models-${useId()}`

const draft = reactive<Record<string, any>>({
  id: '',
  preset: 'custom',
  name: '',
  protocol: 'openai',
  baseUrl: '',
  model: '',
  subModel: '',
  apiKey: '',
  temperature: 0.3,
  maxTokens: 4096,
  contextWindow: 128000,
  enabled: true
})

function cloneFromProps(): void {
  const f = props.form || {}
  draft.id = f.id || ''
  draft.preset = f.preset || 'custom'
  draft.name = f.name || ''
  draft.protocol = f.protocol || 'openai'
  draft.baseUrl = f.baseUrl || ''
  draft.model = f.model || ''
  draft.subModel = f.subModel || ''
  draft.apiKey = f.apiKey || ''
  draft.temperature = f.temperature ?? 0.3
  draft.maxTokens = f.maxTokens ?? 4096
  draft.contextWindow = f.contextWindow ?? 128000
  draft.enabled = f.enabled !== false
}

watch(
  () => [props.open, props.form.id, props.form.preset, props.form.protocol, props.form.baseUrl, props.form.model, props.form.maxTokens, props.form.contextWindow],
  () => {
    cloneFromProps()
  },
  { immediate: true }
)

const formPreset = computed(() => props.presets.find((p) => p.id === draft.preset) || null)
const selectedModel = computed(() => props.formModels.find((m) => m.id === draft.model) || null)

function submit(testAfter: boolean): void {
  if (!String(draft.name || '').trim()) {
    toast('请填写供应商名称', 'warn')
    return
  }
  if (!String(draft.model || '').trim()) {
    toast('请填写主模型名称', 'warn')
    return
  }
  const temp = Number(draft.temperature)
  if (!Number.isFinite(temp) || temp < 0 || temp > 2) {
    toast('温度需在 0 至 2 之间', 'warn')
    return
  }
  const maxTokens = Number(draft.maxTokens)
  if (!Number.isFinite(maxTokens) || maxTokens < 1) {
    toast('最大输出 tokens 必须为正整数', 'warn')
    return
  }
  const ctx = Number(draft.contextWindow)
  if (!Number.isFinite(ctx) || ctx < 1024) {
    toast('上下文窗口需至少为 1024 tokens', 'warn')
    return
  }
  emit('save', testAfter, {
    ...draft,
    name: String(draft.name).trim(),
    baseUrl: String(draft.baseUrl || '').trim(),
    model: String(draft.model).trim(),
    subModel: String(draft.subModel || '').trim(),
    temperature: temp,
    maxTokens: Math.round(maxTokens),
    contextWindow: Math.round(ctx),
    models: props.formModels ? [...props.formModels] : []
  })
}
</script>

<template>
  <Modal :open="open" :title="draft.id ? '编辑供应商' : '添加供应商'" wide @close="emit('close')">
    <div v-if="!draft.id" class="preset-picker">
      <div class="preset-chips">
        <button
          v-for="p in presets"
          :key="p.id"
          type="button"
          class="preset-chip"
          :class="{ on: draft.preset === p.id }"
          @click="emit('applyPreset', p)"
        >
          {{ p.shortName }}
          <span v-if="p.recommended" class="badge ok">推荐</span>
          <Check v-if="draft.preset === p.id" :size="13" class="accent" />
        </button>
      </div>
      <div v-if="formPreset" class="preset-desc">
        {{ formPreset.description }}
        <span v-if="formPreset.models?.length" class="faint num"> · {{ formPreset.models.length }} 个内置模型</span>
      </div>
    </div>

    <div class="form-grid">
      <div class="field">
        <span class="field-label">名称</span>
        <input v-model="draft.name" class="input" placeholder="如：OpenCode Go" />
      </div>
      <div class="field">
        <span class="field-label">协议</span>
        <select v-model="draft.protocol" class="select" @change="emit('protocolDefaults', draft.protocol)">
          <option value="openai">OpenAI 兼容</option>
        </select>
      </div>
      <div class="field full">
        <span class="field-label">Base URL</span>
        <input v-model="draft.baseUrl" class="input" placeholder="https://opencode.ai/zen/go/v1" />
        <span v-if="draft.preset === 'opencode-go'" class="field-hint">OpenCode Go 官方网关，会自动附带会话路由头。</span>
      </div>
      <div class="field full">
        <span class="field-label">API Key（留空表示不修改；本地模型服务可不填）</span>
        <div class="row gap6">
          <input v-model="draft.apiKey" class="input grow" type="password" placeholder="sk-…" autocomplete="off" />
          <button
            v-if="formPreset?.apiKeyUrl"
            class="btn btn-sm"
            type="button"
            @click="emit('openKeyPage', draft.preset)"
          >
            获取 Key <ArrowUpRight :size="12" />
          </button>
        </div>
        <span class="field-hint">在本机加密保存，不会写入记忆导出包。</span>
      </div>
      <div class="field">
        <span class="field-label">主模型</span>
        <input
          v-model="draft.model"
          class="input"
          :list="datalistId"
          placeholder="deepseek-v4.1-flash"
          @change="emit('modelChange', draft.model)"
        />
        <datalist :id="datalistId">
          <option v-for="m in formModels" :key="m.id" :value="m.id">{{ m.name }}</option>
        </datalist>
        <span v-if="formModels.length" class="field-hint num">已载入 {{ formModels.length }} 个模型，可下拉选择或手动输入。</span>
        <div v-if="selectedModel" class="model-meta">
          <span class="num">上下文 {{ (selectedModel.contextWindow || 0).toLocaleString() }}</span>
          <span class="num">最大输出 {{ (selectedModel.maxOutput || 0).toLocaleString() }}</span>
          <span>{{ selectedModel.tools ? '支持工具' : '无工具' }}</span>
          <span>{{ selectedModel.reasoning ? '推理模型' : '普通模型' }}</span>
          <span v-if="selectedModel.chatCompletions === false" class="warn">该模型推荐 Responses 接口，Chat Completions 可能不可用</span>
        </div>
        <button v-if="draft.id" class="btn btn-sm mt8" type="button" :disabled="modelLoading === draft.id" @click="emit('autoConfigure')">
          自动检测并应用官方参数
        </button>
      </div>
      <div class="field">
        <span class="field-label">子代理模型</span>
        <input v-model="draft.subModel" class="input" placeholder="默认同主模型" />
      </div>
      <div class="field">
        <span class="field-label">温度（0–2）</span>
        <input v-model.number="draft.temperature" class="input num" type="number" step="0.1" min="0" max="2" />
      </div>
      <div class="field">
        <span class="field-label">最大输出 tokens</span>
        <input v-model.number="draft.maxTokens" class="input num" type="number" min="1" step="1" />
      </div>
      <div class="field">
        <span class="field-label">上下文窗口（≥1024）</span>
        <input v-model.number="draft.contextWindow" class="input num" type="number" min="1024" step="1024" />
      </div>
      <label class="check"><input v-model="draft.enabled" type="checkbox" /> 启用该供应商</label>
    </div>

    <div class="notice mt12">密钥在本机加密保存；切换供应商后，新对话、自主节律与子代理立即生效。</div>
    <div v-if="draftTest" class="notice mt8" :class="draftTest.loading ? '' : draftTest.ok ? 'success' : 'danger'">
      <template v-if="draftTest.loading">正在测试连接…</template>
      <template v-else>{{ draftTest.ok ? '连接成功' : '连接失败' }} · {{ draftTest.latencyMs }}ms · {{ draftTest.message }}</template>
    </div>

    <template #footer>
      <button type="button" class="btn" :disabled="providerSaving" @click="emit('close')">取消</button>
      <button type="button" class="btn" :disabled="providerSaving" @click="submit(true)">
        {{ providerSaving ? '保存中…' : '保存并测试' }}
      </button>
      <button type="button" class="btn btn-primary" :disabled="providerSaving" @click="submit(false)">保存</button>
    </template>
  </Modal>
</template>

<style scoped>
.preset-picker {
  margin-bottom: 14px;
}
.preset-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.preset-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-pill);
  background: var(--bg-soft);
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.preset-chip:hover {
  border-color: var(--line-strong);
}
.preset-chip.on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
}
.model-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-top: 6px;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
  font-size: 11px;
  color: var(--muted);
}
.preset-desc {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.55;
  margin-top: 8px;
}
</style>
