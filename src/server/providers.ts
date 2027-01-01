import crypto from 'node:crypto'
import { Store } from './db'
import { nowIso, sha256, uid } from './util'

export type ProviderProtocol = 'openai'

export interface ProviderModel {
  id: string
  name: string
  contextWindow: number
  maxOutput: number
  tools: boolean
  reasoning: boolean
  /** Whether the gateway documents an OpenAI-compatible chat endpoint for this model. */
  chatCompletions?: boolean
  recommendedApi?: string
  reasoningEffort?: string[]
  description?: string
}

export interface ProviderConfig {
  id: string
  name: string
  preset: string
  protocol: ProviderProtocol
  baseUrl: string
  model: string
  subModel: string
  temperature: number
  maxTokens: number
  contextWindow: number
  apiKeyEnc: string
  enabled: boolean
  /** Stable routing id for gateways such as OpenCode Go (sent as x-opencode-session). */
  sessionId: string
  /** Cached model catalog fetched from an OpenAI-compatible /models endpoint. */
  models?: ProviderModel[]
}

export interface ProviderPublic extends Omit<ProviderConfig, 'apiKeyEnc' | 'sessionId'> {
  apiKeyMasked: string
  hasKey: boolean
  presetName: string
  models: ProviderModel[]
}

export interface ProviderInput {
  id?: string
  name: string
  preset?: string
  protocol: ProviderProtocol
  baseUrl?: string
  model: string
  subModel?: string
  temperature?: number
  maxTokens?: number
  contextWindow?: number
  apiKey?: string
  enabled?: boolean
}

export interface ProviderPreset {
  id: string
  name: string
  shortName: string
  description: string
  protocol: ProviderProtocol
  baseUrl: string
  apiKeyUrl?: string
  defaultModel: string
  defaultMaxTokens: number
  recommended?: boolean
  models: ProviderModel[]
}

const DEFAULT_BASE: Record<ProviderProtocol, string> = {
  openai: 'https://api.openai.com/v1'
}

function model(
  id: string,
  name: string,
  contextWindow: number,
  maxOutput: number,
  tools = true,
  reasoning = false,
  chatCompletions = true
): ProviderModel {
  return { id, name, contextWindow, maxOutput, tools, reasoning, chatCompletions }
}

const OPENCODE_MODELS: ProviderModel[] = [
  model('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1000000, 384000, true, true),
  model('deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000, 384000, true, true),
  model('kimi-k3.1-pro', 'Kimi K3.1 Pro', 1048576, 1048576, true, true),
  model('kimi-k3', 'Kimi K3', 1048576, 1048576, true, true),
  model('glm-5.3-flash', 'GLM-5.3 Flash', 1000000, 131072, true, true),
  model('glm-5.3', 'GLM-5.3', 1000000, 131072, true, true),
  model('minimax-m3.1-flash', 'MiniMax M3.1 Flash', 1000000, 512000, true, true),
  model('mimo-v2.6-pro', 'MiMo V2.6 Pro', 1048576, 131072, true, true),
  model('mimo-v2.6-flash', 'MiMo V2.6 Flash', 1048576, 131072, true, true),
  model('hy4-preview', 'Hy4 Preview', 1048576, 65536, true, true),
  model('hy4', 'Hy4', 1048576, 65536, true, true),
  model('hy4-flash', 'Hy4 Flash', 1048576, 65536, true, true),
  model('hy3', 'Hy3', 256000, 128000, true, true),
  model('longcat-2.5', 'LongCat 2.5', 1000000, 262144, true, true),
  model('step-5', 'Step 5', 1000000, 65536, true, true),
  model('iceman-contributor-free', 'Iceman Contributor Free', 262144, 131072, true, true),
  model('beam-contributor', 'Beam Contributor', 1048576, 131072, true, true)
]

const PRESETS: ProviderPreset[] = [
  {
    id: 'opencode-go',
    name: 'OpenCode Go (Chat)',
    shortName: 'OpenCode Go',
    description:
      '官方聚合网关，一个 Key 使用 DeepSeek、Kimi、GLM、MiniMax 等模型；支持流式输出、工具调用与推理模型。',
    protocol: 'openai',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    apiKeyUrl: 'https://opencode.ai/auth',
    defaultModel: 'deepseek-v4.1-flash',
    // Follow the model's official maximum; the UI applies the exact catalog value
    // when the model is selected or the catalog is refreshed.
    defaultMaxTokens: 384000,
    recommended: true,
    models: OPENCODE_MODELS
  },
  {
    id: 'openai',
    name: 'OpenAI',
    shortName: 'OpenAI',
    description: 'OpenAI 官方接口，适合 GPT-4.1 / o 系列；国内网络可能需要自建代理地址。',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    defaultModel: 'gpt-4.1',
    defaultMaxTokens: 4096,
    models: [
      model('gpt-4.1', 'GPT-4.1', 1047576, 32768),
      model('gpt-4.1-mini', 'GPT-4.1 mini', 1047576, 32768),
      model('o3', 'o3', 200000, 100000, true, true),
      model('o4-mini', 'o4-mini', 200000, 100000, true, true)
    ]
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    shortName: 'DeepSeek',
    description: 'DeepSeek 官方 OpenAI 兼容接口，中文投资研究与长文分析性价比高。',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    defaultModel: 'deepseek-chat',
    defaultMaxTokens: 4096,
    models: [
      model('deepseek-chat', 'DeepSeek Chat', 128000, 8192),
      model('deepseek-reasoner', 'DeepSeek Reasoner', 128000, 65536, true, true)
    ]
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容',
    shortName: '自定义',
    description: '任何兼容 OpenAI Chat Completions 的服务，例如本地 Ollama、vLLM、自建网关。',
    protocol: 'openai',
    baseUrl: '',
    defaultModel: '',
    defaultMaxTokens: 4096,
    models: []
  }
]

export function providerPresets(): ProviderPreset[] {
  return PRESETS
}

export function presetById(id: string | undefined): ProviderPreset | undefined {
  return PRESETS.find((p) => p.id === id)
}

export function sanitizeBaseUrl(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) throw new Error('Base URL 不能为空')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('Base URL 不是合法地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL 仅支持 http/https')
  if (url.username || url.password) throw new Error('Base URL 不能包含账号密码')
  return url.toString().replace(/\/+$/, '')
}

function isOpenCodeGateway(p: Pick<ProviderConfig, 'preset' | 'baseUrl'>): boolean {
  if (p.preset === 'opencode-go') return true
  try {
    const u = new URL(p.baseUrl)
    return u.hostname === 'opencode.ai' && u.pathname.replace(/\/+$/, '') === '/zen/go/v1'
  } catch {
    return false
  }
}

/** Headers shared by chat requests, connectivity tests and model discovery. */
export function providerHeaders(
  p: ProviderConfig & { apiKey: string },
  withContentType = false
): Record<string, string> {
  const headers: Record<string, string> = {}
  if (withContentType) headers['Content-Type'] = 'application/json'
  headers.Authorization = `Bearer ${p.apiKey}`
  if (isOpenCodeGateway(p)) {
    headers['x-opencode-session'] = p.sessionId || `kairoden-markets-${p.id}`
  }
  return headers
}

function keyFor(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret + ':agent-provider-key').digest()
}

export function encryptSecret(plain: string, secret: string): string {
  if (!plain) return ''
  const iv = crypto.randomBytes(12)
  const key = keyFor(secret)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1.${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`
}

export function decryptSecret(enc: string, secret: string): string {
  if (!enc) return ''
  try {
    const [v, ivB, tagB, dataB] = enc.split('.')
    if (v !== 'v1' || !ivB || !tagB || !dataB) return ''
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(secret), Buffer.from(ivB, 'base64'))
    decipher.setAuthTag(Buffer.from(tagB, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(dataB, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

function normalizeModel(item: unknown): ProviderModel | null {
  if (!item || typeof item !== 'object') return null
  const o = item as Record<string, unknown>
  const id = String(o.id || o.model || o.name || '').trim()
  if (!id) return null
  const limit = (o.limit || {}) as Record<string, unknown>
  const caps = (o.capabilities || {}) as Record<string, Record<string, unknown>>
  const api = (o.api || {}) as Record<string, unknown>
  const chatApi = api['chat-completions'] as Record<string, unknown> | undefined
  const recommendedApi = o.recommended_api ? String(o.recommended_api) : undefined
  const contextRaw = Number(limit.context || o.context_window || o.context_length || 128000)
  const outputRaw = Number(limit.output || o.max_output_tokens || o.max_tokens || 4096)
  return {
    id,
    name: String(o.name || o.display_name || id).slice(0, 120),
    contextWindow: Math.max(8000, Math.min(4000000, contextRaw || 128000)),
    maxOutput: Math.max(256, Math.min(2000000, outputRaw || 4096)),
    tools: caps.tools?.supported === true || o.tools === true,
    reasoning: caps.reasoning?.supported === true || o.reasoning === true,
    chatCompletions: !!chatApi || recommendedApi === 'chat-completions' || (!recommendedApi && !api.responses && !api.messages),
    recommendedApi,
    reasoningEffort: Array.isArray(caps.reasoning?.effort) ? (caps.reasoning.effort as string[]) : undefined,
    description: o.description ? String(o.description).slice(0, 300) : undefined
  }
}

function modelsEndpoint(p: Pick<ProviderConfig, 'baseUrl' | 'protocol'>): string {
  const base = p.baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  return base.endsWith('/models') ? base : `${base}/models`
}

export class ProviderService {
  store: Store
  secret: string

  constructor(store: Store, secret: string) {
    this.store = store
    this.secret = secret
  }

  private all(): ProviderConfig[] {
    return this.store.getSetting<ProviderConfig[]>('agent.providers', [])
  }

  private save(providers: ProviderConfig[]): void {
    this.store.setSetting('agent.providers', providers)
  }

  /** Fill missing model limits without overwriting user-customized values. */
  ensureCatalogDefaults(): void {
    const providers = this.all()
    let changed = false
    const next = providers.map((p) => {
      const before = `${p.contextWindow}:${p.maxTokens}`
      const copy = { ...p, models: p.models?.length ? p.models : presetById(p.preset)?.models || [] }
      this.applyCatalogDefaults(copy, copy.model, true)
      if (`${copy.contextWindow}:${copy.maxTokens}` !== before) changed = true
      return copy
    })
    if (changed) this.save(next)
  }

  activeId(): string {
    const providers = this.all()
    const id = this.store.getSetting<string>('agent.active_provider', '')
    if (id && providers.some((p) => p.id === id && p.enabled)) return id
    return providers.find((p) => p.enabled)?.id || ''
  }

  setActive(id: string): void {
    const p = this.all().find((x) => x.id === id)
    if (!p) throw new Error('供应商不存在')
    this.store.setSetting('agent.active_provider', id)
  }

  publicList(): ProviderPublic[] {
    return this.all().map((p) => {
      let masked = ''
      const key = decryptSecret(p.apiKeyEnc, this.secret)
      if (key) masked = key.length > 8 ? `${key.slice(0, 4)}…${key.slice(-4)}` : '••••'
      const { apiKeyEnc: _drop, sessionId: _session, ...rest } = p
      void _drop
      void _session
      const preset = presetById(p.preset)
      return {
        ...rest,
        apiKeyMasked: masked,
        hasKey: !!key,
        presetName: preset?.name || '自定义',
        models: (p.models?.length ? p.models : preset?.models || []).filter((m) => !/embedding/i.test(m.id))
      }
    })
  }

  /**
   * Apply the official context/output limits from the catalog. This is what makes
   * model selection behave like ZCode: pick a model and the provider is configured
   * to its documented maximum instead of a hard-coded 8k/64k.
   */
  private applyCatalogDefaults(
    p: ProviderConfig,
    modelId = p.model,
    onlyIfMissing = false,
    opts?: { keepContextWindow?: boolean; keepMaxTokens?: boolean }
  ): void {
    const preset = presetById(p.preset)
    const catalog = p.models?.length ? p.models : preset?.models || []
    const info = catalog.find((m) => m.id === modelId) || preset?.models.find((m) => m.id === modelId)
    if (!info) return
    const missingCtx = !Number.isFinite(p.contextWindow) || p.contextWindow <= 0
    const missingMax = !Number.isFinite(p.maxTokens) || p.maxTokens <= 0
    if (!opts?.keepContextWindow && (!onlyIfMissing || missingCtx)) {
      p.contextWindow = Math.max(8000, Math.min(4000000, info.contextWindow || p.contextWindow || 128000))
    }
    if (!opts?.keepMaxTokens && (!onlyIfMissing || missingMax)) {
      p.maxTokens = Math.max(256, Math.min(2000000, info.maxOutput || p.maxTokens || 4096))
    }
  }

  private clampNum(raw: unknown, fallback: number, min: number, max: number): number {
    const n = Number(raw)
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
  }

  add(input: ProviderInput): ProviderPublic {
    const preset = presetById(input.preset)
    const name = input.name?.trim() || preset?.name || ''
    if (!name) throw new Error('供应商名称不能为空')
    if (!input.model?.trim()) throw new Error('模型名称不能为空')
    const protocol: ProviderProtocol = 'openai'
    const id = input.id || uid('prov-')
    const existing = this.all()
    if (existing.some((p) => p.id === id)) throw new Error('供应商已存在')
    const hasExplicitCtx = input.contextWindow != null && Number.isFinite(Number(input.contextWindow)) && Number(input.contextWindow) > 0
    const hasExplicitMax = input.maxTokens != null && Number.isFinite(Number(input.maxTokens)) && Number(input.maxTokens) > 0
    const provider: ProviderConfig = {
      id,
      name,
      preset: preset?.id || 'custom',
      protocol,
      baseUrl: sanitizeBaseUrl(input.baseUrl?.trim() || preset?.baseUrl || DEFAULT_BASE[protocol]),
      model: input.model.trim(),
      subModel: (input.subModel || input.model).trim(),
      temperature: this.clampNum(input.temperature, 0.3, 0, 2),
      maxTokens: this.clampNum(input.maxTokens, preset?.defaultMaxTokens ?? 4096, 256, 2000000),
      contextWindow: this.clampNum(input.contextWindow, 128000, 8000, 4000000),
      apiKeyEnc: input.apiKey ? encryptSecret(input.apiKey, this.secret) : '',
      enabled: input.enabled !== false,
      sessionId: crypto.randomUUID(),
      models: preset?.models || []
    }
    this.applyCatalogDefaults(provider, provider.model, false, {
      keepContextWindow: hasExplicitCtx,
      keepMaxTokens: hasExplicitMax
    })
    this.save([...existing, provider])
    if (!this.store.getSetting<string>('agent.active_provider', '')) {
      this.store.setSetting('agent.active_provider', id)
    }
    this.store.audit(null, 'provider.add', { id, name: provider.name, preset: provider.preset, model: provider.model })
    return this.publicList().find((p) => p.id === id)!
  }

  update(id: string, input: Partial<ProviderInput>): ProviderPublic {
    const providers = this.all()
    const idx = providers.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error('供应商不存在')
    const p = providers[idx]
    const nextPreset = input.preset !== undefined ? presetById(input.preset)?.id || 'custom' : p.preset
    const presetChanged = nextPreset !== p.preset
    const preset = presetById(nextPreset)
    const hasExplicitCtx = input.contextWindow != null && Number.isFinite(Number(input.contextWindow)) && Number(input.contextWindow) > 0
    const hasExplicitMax = input.maxTokens != null && Number.isFinite(Number(input.maxTokens)) && Number(input.maxTokens) > 0
    const updated: ProviderConfig = {
      ...p,
      name: input.name?.trim() || p.name,
      preset: nextPreset,
      protocol: input.protocol || p.protocol,
      baseUrl: input.baseUrl ? sanitizeBaseUrl(input.baseUrl) : p.baseUrl,
      model: input.model?.trim() || p.model,
      subModel: input.subModel?.trim() || p.subModel,
      temperature: input.temperature != null ? this.clampNum(input.temperature, p.temperature, 0, 2) : p.temperature,
      maxTokens: input.maxTokens != null ? this.clampNum(input.maxTokens, p.maxTokens, 256, 2000000) : p.maxTokens,
      contextWindow:
        input.contextWindow != null ? this.clampNum(input.contextWindow, p.contextWindow, 8000, 4000000) : p.contextWindow,
      enabled: input.enabled != null ? !!input.enabled : p.enabled,
      sessionId: p.sessionId || crypto.randomUUID(),
      models: presetChanged ? preset?.models || [] : p.models || preset?.models || []
    }
    if (input.apiKey) updated.apiKeyEnc = encryptSecret(input.apiKey, this.secret)
    // Only fill catalog defaults when switching models without explicit overrides.
    if (input.model && input.model.trim() !== p.model) {
      this.applyCatalogDefaults(updated, updated.model, false, {
        keepContextWindow: hasExplicitCtx,
        keepMaxTokens: hasExplicitMax
      })
    } else {
      this.applyCatalogDefaults(updated, updated.model, true)
    }
    providers[idx] = updated
    this.save(providers)
    this.store.audit(null, 'provider.update', {
      id,
      preset: updated.preset,
      model: updated.model,
      keyChanged: !!input.apiKey
    })
    return this.publicList().find((x) => x.id === id)!
  }

  remove(id: string): void {
    const providers = this.all().filter((p) => p.id !== id)
    this.save(providers)
    if (this.store.getSetting<string>('agent.active_provider', '') === id) {
      this.store.setSetting('agent.active_provider', providers.find((p) => p.enabled)?.id || '')
    }
    this.store.audit(null, 'provider.remove', { id })
  }

  get(id?: string): (ProviderConfig & { apiKey: string }) | null {
    const providers = this.all()
    const target = id ? providers.find((p) => p.id === id) : providers.find((p) => p.id === this.activeId())
    if (!target) return null
    return { ...target, apiKey: decryptSecret(target.apiKeyEnc, this.secret) }
  }

  getSub(): (ProviderConfig & { apiKey: string }) | null {
    const p = this.get()
    if (!p) return null
    return { ...p, model: p.subModel || p.model }
  }

  /**
   * Fetch the live model catalog from an OpenAI-compatible endpoint and cache it
   * on the provider. Only serves as UI convenience; chat always uses the typed model id.
   */
  async refreshModels(id: string): Promise<ProviderModel[]> {
    const p = this.get(id)
    if (!p) throw new Error('供应商不存在')
    if (!p.apiKey && !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(p.baseUrl)) {
      throw new Error('请先配置 API Key')
    }
    const res = await fetch(modelsEndpoint(p), {
      headers: providerHeaders(p),
      signal: AbortSignal.timeout(20000)
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`获取模型清单失败 ${res.status}: ${text.slice(0, 300)}`)
    }
    const json = (await res.json()) as { data?: unknown[]; models?: unknown[] }
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : []
    const models = list
      .map((item) => normalizeModel(item))
      .filter((m): m is ProviderModel => !!m && !/embedding/i.test(m.id))
      .slice(0, 300)
    if (!models.length) throw new Error('该接口未返回可用模型')
    models.sort((a, b) => {
      const ac = a.chatCompletions === false ? 1 : 0
      const bc = b.chatCompletions === false ? 1 : 0
      return ac - bc || a.id.localeCompare(b.id)
    })
    const providers = this.all()
    const idx = providers.findIndex((x) => x.id === id)
    if (idx >= 0) {
      const next = { ...providers[idx], models }
      // Fill missing limits only; preserve user-customized contextWindow/maxTokens.
      this.applyCatalogDefaults(next, next.model, true)
      providers[idx] = next
      this.save(providers)
    }
    this.store.audit(null, 'provider.models', { id, count: models.length, model: p.model })
    return models
  }
}

export function providerFingerprint(p: ProviderConfig): string {
  return sha256(`${p.id}:${p.model}:${p.baseUrl}`).slice(0, 12)
}

export function providerDefaults(_protocol: ProviderProtocol = 'openai'): { baseUrl: string; model: string; contextWindow: number } {
  return { baseUrl: DEFAULT_BASE.openai, model: 'gpt-4.1', contextWindow: 128000 }
}

export function touchProvider(p: ProviderConfig): ProviderConfig {
  return { ...p, apiKeyEnc: p.apiKeyEnc || '' }
}

export function providerUpdatedAt(): string {
  return nowIso()
}
