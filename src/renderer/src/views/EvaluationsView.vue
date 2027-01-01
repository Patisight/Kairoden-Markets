<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowUpRight,
  BrainCircuit,
  ClipboardCheck,
  MessageSquare,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert
} from 'lucide-vue-next'
import MarkdownView from '../components/MarkdownView.vue'
import Modal from '../components/Modal.vue'
import StockSearchInput from '../components/StockSearchInput.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import RatingBadge from '../components/ui/RatingBadge.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { researchTabs } from '../components/workspaceTabs'
import { get, post } from '../api'
import { toast } from '../store'
import { openExternalUrl } from '../utils/desktop'
import { bjToday, fmtDateTime, truncate } from '../utils/format'

const route = useRoute()
const router = useRouter()
const listPane = useSplitPane({ storageKey: 'evaluations.list', defaultSize: 295, min: 220, max: 440, side: 'left' })
const rating = ref('')
const q = ref('')
const items = ref<any[]>([])
const loading = ref(false)
const selected = ref<any>(null)
const feedback = ref<any[]>([])
const feedbackText = ref('')
const submittingFeedback = ref(false)
const editOpen = ref(false)
const editId = ref(0)
const saving = ref(false)
const form = ref<any>({})

let timer: number | null = null
let loadSeq = 0
let detailSeq = 0
let thesisSeq = 0
const feedbackDrafts = new Map<number, string>()

const ratings = ['核心', '持有', '观察', '警惕', '回避']

const sameStockVersions = computed(() => {
  const code = selected.value?.stock_code
  if (!code) return []
  return items.value.filter((i) => i.stock_code === code)
})

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  try {
    const res = await get<any[]>(`/evaluations?rating=${encodeURIComponent(rating.value)}&q=${encodeURIComponent(q.value)}`)
    if (seq !== loadSeq) return
    items.value = res || []
    if (selected.value && !items.value.some((i) => i.id === selected.value?.id)) {
      selected.value = null
      feedback.value = []
      feedbackText.value = ''
    } else if (!selected.value && items.value.length && !Number(route.query.id || 0)) {
      await open(items.value[0])
    }
  } catch (e) {
    if (seq === loadSeq) toast((e as Error).message || '加载评估档案失败', 'error')
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function openById(id: number, syncRoute = false): Promise<void> {
  const prevId = Number(selected.value?.id || 0)
  if (prevId && prevId !== Number(id)) {
    if (feedbackText.value.trim()) feedbackDrafts.set(prevId, feedbackText.value)
    else feedbackDrafts.delete(prevId)
  }
  const seq = ++detailSeq
  try {
    const doc = await get<any>(`/evaluations/${id}`)
    if (seq !== detailSeq) return
    selected.value = doc
    feedbackText.value = feedbackDrafts.get(Number(id)) || ''
    const fb = await get<any[]>(`/feedback?code=${encodeURIComponent(doc.stock_code)}`).catch(() => [] as any[])
    if (seq !== detailSeq) return
    feedback.value = fb || []
    if (syncRoute && Number(route.query.id || 0) !== Number(id)) {
      void router.replace({ path: '/evaluations', query: { id: String(id) } })
    }
  } catch (e) {
    if (seq === detailSeq) toast((e as Error).message || '加载评估详情失败', 'error')
  }
}

async function open(item: any): Promise<void> {
  await openById(Number(item.id), true)
}

function openNew(code = ''): void {
  editId.value = 0
  form.value = {
    stock_code: code,
    stock_name: '',
    eval_date: bjToday(),
    fundamental_eval: '',
    sector_eval: '',
    supply_chain_eval: '',
    chain_position_eval: '',
    overall_eval: '',
    rating: '观察',
    deep_analysis: ''
  }
  editOpen.value = true
}

function openEdit(): void {
  if (!selected.value) return
  editId.value = selected.value.id
  form.value = { ...selected.value }
  editOpen.value = true
}

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  try {
    const r = await post<any>('/evaluations', form.value)
    toast(editId.value ? '五步评估已更新' : '五步评估已归档', 'success')
    editOpen.value = false
    await load()
    await openById(Number(r.id), true)
  } catch (e) {
    toast((e as Error).message || '保存评估失败', 'error', 6000)
  } finally {
    saving.value = false
  }
}

function onFeedbackEnter(e: KeyboardEvent): void {
  const n = e as KeyboardEvent & { isComposing?: boolean; keyCode?: number }
  if (n.isComposing || n.keyCode === 229) return
  void submitFeedback()
}

async function submitFeedback(): Promise<void> {
  if (!selected.value || !feedbackText.value.trim() || submittingFeedback.value) return
  submittingFeedback.value = true
  try {
    const code = selected.value.stock_code
    await post('/feedback', {
      stockCode: code,
      stockName: selected.value.stock_name,
      evalId: selected.value.id,
      content: feedbackText.value.trim()
    })
    feedbackText.value = ''
    feedbackDrafts.delete(Number(selected.value.id))
    feedback.value = await get<any[]>(`/feedback?code=${encodeURIComponent(code)}`)
    toast('思辨批注已保存', 'success')
  } catch (e) {
    toast((e as Error).message || '提交思辨批注失败', 'error')
  } finally {
    submittingFeedback.value = false
  }
}

function onOpenLink(target: string): void {
  const raw = String(target || '').trim()
  if (!raw) return
  if (/^(sh|sz|bj|hk)\d{5,6}$/i.test(raw)) {
    void router.push(`/chart/${raw.toLowerCase()}`)
    return
  }
  void router.push('/brain?path=' + encodeURIComponent(raw))
}

function buildMoatAlphaFromEval(s: any): string {
  const parts: string[] = []
  if (String(s.fundamental_eval || '').trim()) parts.push(`【财务排雷】${String(s.fundamental_eval).trim()}`)
  if (String(s.chain_position_eval || '').trim()) parts.push(`【产业链位置】${String(s.chain_position_eval).trim()}`)
  return parts.join('\n\n')
}

const thesisOpen = ref(false)
const thesisSaving = ref(false)
const thesisLoading = ref(false)
const thesisForm = ref<any>({
  rating: '观察',
  track_beta: '',
  moat_alpha: '',
  valuation_ruler: '',
  key_catalysts: '',
  falsifiers: '',
  reason: ''
})

async function openThesisFromEval(): Promise<void> {
  if (!selected.value) return
  const s = selected.value
  const seq = ++thesisSeq
  const defaultMoatAlpha = buildMoatAlphaFromEval(s)
  thesisForm.value = {
    rating: s.rating || '观察',
    track_beta: s.sector_eval || '',
    moat_alpha: defaultMoatAlpha,
    valuation_ruler: s.overall_eval || '',
    key_catalysts: s.supply_chain_eval || '',
    falsifiers: '',
    reason: `由五步深研评估 #${s.id}（${s.eval_date}）转入：${truncate(s.fundamental_eval || s.overall_eval, 120)}`
  }
  thesisOpen.value = true
  thesisLoading.value = true
  try {
    const cog = await get<any>(`/stock/${encodeURIComponent(s.stock_code)}/cognitive`)
    if (seq !== thesisSeq || selected.value?.stock_code !== s.stock_code) return
    const t = cog?.thesis
    if (t) {
      thesisForm.value = {
        rating: t.rating || s.rating || '观察',
        track_beta: t.track_beta || s.sector_eval || '',
        moat_alpha: t.moat_alpha || defaultMoatAlpha,
        valuation_ruler: t.valuation_ruler || s.overall_eval || '',
        key_catalysts: t.key_catalysts || s.supply_chain_eval || '',
        falsifiers: t.falsifiers || '',
        reason: thesisForm.value.reason
      }
    }
  } catch {
    /* no existing ledger: keep the evaluation-derived draft */
  } finally {
    if (seq === thesisSeq) thesisLoading.value = false
  }
}

async function saveThesis(): Promise<void> {
  if (!selected.value || thesisSaving.value) return
  thesisSaving.value = true
  try {
    const s = selected.value
    const f = thesisForm.value
    const r = await post<any>('/cognitive/theses', {
      code: s.stock_code,
      name: s.stock_name,
      rating: f.rating,
      trackBeta: f.track_beta,
      moatAlpha: f.moat_alpha,
      valuationRuler: f.valuation_ruler,
      keyCatalysts: f.key_catalysts,
      key_catalysts: f.key_catalysts,
      falsifiers: f.falsifiers,
      reason: f.reason || `由五步深研评估 #${s.id} 转入`
    })
    const version = r?.thesis?.version
    toast(`已转入认知台账${version ? `（v${version}）` : ''}`, 'success', 4200)
    thesisOpen.value = false
  } catch (e) {
    toast((e as Error).message || '写入认知台账失败', 'error', 6000)
  } finally {
    thesisSaving.value = false
  }
}

function goDiscussEval(): void {
  if (!selected.value) return
  const s = selected.value
  void router.push({
    path: '/agent',
    query: {
      mode: 'mentor',
      stock: s.stock_code,
      prompt: `我想围绕 ${s.stock_name || s.stock_code}（${s.stock_code}）的五步深研评估（#${s.id}，${s.eval_date}，评级「${s.rating}」）和你做一轮思辨讨论：`
    }
  })
}

function goFalsifyDebate(): void {
  if (!selected.value) return
  const s = selected.value
  void router.push({
    path: '/agent',
    query: {
      mode: 'mentor',
      stock: s.stock_code,
      prompt: `请对 ${s.stock_name || s.stock_code}（${s.stock_code}）的五步深研评估（#${s.id}，评级「${s.rating}」）做反向证伪思辨：独立查证财务与公告，逐条挑战财务排雷、产业链位置与估值锚结论，列出最强反方证据、失效条件与需要补齐的数据缺口。`
    }
  })
}

watch(q, () => {
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = null
    void load()
  }, 260)
})
watch(rating, () => void load())
watch(
  () => route.query.id,
  async (value) => {
    const id = Number(value || 0)
    if (!id || id === selected.value?.id) return
    await openById(id, false)
  }
)

onMounted(async () => {
  const initialId = Number(route.query.id || 0)
  const code = String(route.query.code || '')
  await load()
  if (initialId) {
    await openById(initialId, false)
  } else if (code) {
    openNew(code)
  }
})

onBeforeUnmount(() => {
  loadSeq++
  detailSeq++
  thesisSeq++
  if (timer) window.clearTimeout(timer)
  timer = null
})
</script>

<template>
  <div class="ws-frame evaluations-ws">
    <WorkspaceSubnav title="投研情报" :tabs="researchTabs(route)">
      <template #actions>
        <div class="seg">
          <button type="button" :class="{ on: rating === '' }" @click="rating = ''">全部评级</button>
          <button v-for="r in ratings" :key="r" type="button" :class="{ on: rating === r, accent: rating === r }" @click="rating = r">
            {{ r }}
          </button>
        </div>
        <button type="button" class="btn btn-sm" :disabled="loading" title="刷新" aria-label="刷新" @click="load">
          <RefreshCw :size="13" :class="{ spin: loading }" />
        </button>
        <button type="button" class="btn btn-sm btn-primary" @click="openNew()"><Plus :size="13" /> 新建评估</button>
      </template>
    </WorkspaceSubnav>

    <div class="split-page split-shell">
      <PaneRestoreRail
        v-if="listPane.collapsed.value"
        side="left"
        label="评估列表"
        :badge="items.length"
        class="restore-rail-left"
        @restore="listPane.expand()"
      />
      <div
        class="card list-pane split-pane"
        :class="{ 'is-collapsed': listPane.collapsed.value, animating: !listPane.dragging.value }"
        :style="{ width: listPane.styleWidth.value }"
      >
        <div class="card-head list-head">
          <Search :size="14" class="muted" />
          <input v-model="q" class="input grow min0" style="height: 28px" placeholder="搜索代码 / 名称…" />
          <button
            type="button"
            class="icon-btn pane-collapse-btn"
            title="收起评估列表"
            aria-label="收起评估列表"
            @click="listPane.collapse()"
          >
            <PanelLeftClose :size="13" />
          </button>
        </div>
        <div v-if="loading && !items.length" class="loading"><span class="spinner"></span> 加载评估档案…</div>
        <div v-else class="list-scroll">
          <button
            v-for="i in items"
            :key="i.id"
            type="button"
            class="list-item"
            :class="{ active: selected?.id === i.id }"
            @click="open(i)"
          >
            <div class="list-meta-row">
              <RatingBadge :rating="i.rating" compact />
              <span class="mono tiny faint">#{{ i.id }}</span>
              <span class="spacer"></span>
              <span class="tiny faint nowrap">{{ i.eval_date }}</span>
            </div>
            <div class="list-title">{{ i.stock_name || i.stock_code }} <span class="tiny faint mono">{{ i.stock_code }}</span></div>
            <div class="list-summary">{{ truncate(i.overall_eval, 90) }}</div>
          </button>
          <EmptyState
            v-if="!items.length"
            compact
            :icon="ClipboardCheck"
            title="暂无五步深研评估"
            description="AI 完成标的深度研判后会在此归档，也可点击右上角手动新增。"
          />
        </div>
      </div>

      <SplitHandle
        v-show="!listPane.collapsed.value"
        :dragging="listPane.dragging.value"
        :collapsed="listPane.collapsed.value"
        side="left"
        @dragstart="listPane.startDrag"
        @reset="listPane.reset"
        @keydown="listPane.onKeydown"
      />

      <div class="card detail-pane split-main">
        <template v-if="selected">
          <div class="card-head detail-head">
            <div class="grow min0">
              <div class="row wrap">
                <RatingBadge :rating="selected.rating" />
                <span class="tiny faint mono">五步深研档案 #{{ selected.id }}</span>
                <span class="spacer"></span>
                <span class="tiny faint">{{ selected.eval_date }}</span>
              </div>
              <button type="button" class="detail-title-btn" @click="router.push('/chart/' + selected.stock_code)">
                <span>{{ selected.stock_name || selected.stock_code }}</span>
                <span class="detail-code mono">{{ selected.stock_code }}</span>
                <ArrowUpRight :size="15" class="detail-arrow" />
              </button>
            </div>
            <div class="row wrap" style="justify-content: flex-end; gap: 6px">
              <button type="button" class="btn btn-sm" @click="goDiscussEval">
                <MessageSquare :size="13" /> 在Kairoden思辨
              </button>
              <button type="button" class="btn btn-sm" title="基于此评估发起反向证伪思辨" @click="goFalsifyDebate">
                <ShieldAlert :size="13" /> 反向证伪思辨
              </button>
              <button type="button" class="btn btn-sm" title="把五步评估核心逻辑同步到认知台账" @click="openThesisFromEval">
                <BrainCircuit :size="13" /> 转入认知台账
              </button>
              <button type="button" class="btn btn-sm" @click="openEdit">编辑</button>
            </div>
          </div>

          <div v-if="sameStockVersions.length > 1" class="version-bar">
            <span class="tiny faint">版本对比</span>
            <button
              v-for="v in sameStockVersions"
              :key="v.id"
              type="button"
              class="version-chip"
              :class="{ on: v.id === selected.id }"
              @click="open(v)"
            >
              <span>{{ v.eval_date }}</span>
              <span class="version-rating">{{ v.rating }}</span>
            </button>
          </div>

          <div class="detail-body">
            <div class="detail-inner">
              <div
                v-if="selected.fundamental_eval || selected.sector_eval || selected.supply_chain_eval || selected.chain_position_eval || selected.overall_eval"
                class="five-grid"
              >
                <div class="research-block"><div class="research-label">1 · 财务排雷</div><div class="research-text">{{ selected.fundamental_eval }}</div></div>
                <div class="research-block"><div class="research-label">2 · 宏观 / 方向</div><div class="research-text">{{ selected.sector_eval }}</div></div>
                <div class="research-block"><div class="research-label">3 · 需求 / 订单</div><div class="research-text">{{ selected.supply_chain_eval }}</div></div>
                <div class="research-block"><div class="research-label">4 · 产业链位置</div><div class="research-text">{{ selected.chain_position_eval }}</div></div>
                <div class="research-block"><div class="research-label">5 · 护城河 / 估值锚 / K 线</div><div class="research-text">{{ selected.overall_eval }}</div></div>
              </div>
              <div v-else class="notice">这是旧版评估：五步法字段为空，但深度分析全文保留在下方。可点击“编辑”补齐。</div>

              <div class="section-title">深度分析</div>
              <MarkdownView
                :content="selected.deep_analysis || ''"
                @open="onOpenLink"
                @external="openExternalUrl"
              />

              <div class="section-title">个人思辨笔记与追问</div>
              <div class="row" style="gap: 6px; margin-bottom: 8px">
                <span class="tiny faint">共 {{ feedback.length }} 条</span>
                <span v-if="feedback.filter((f) => f.status !== 'answered').length" class="badge warn">
                  待回应 {{ feedback.filter((f) => f.status !== 'answered').length }}
                </span>
                <span class="spacer"></span>
                <span class="tiny faint">按 Enter 保存，Kairoden会在后续对话中引用</span>
              </div>
              <div class="row">
                <input
                  v-model="feedbackText"
                  class="input grow"
                  placeholder="记录不同视角、反例或关键问题，与 AI 保持持续思辨…"
                  @keydown.enter="onFeedbackEnter"
                />
                <button type="button" class="btn btn-sm btn-primary" :disabled="submittingFeedback || !feedbackText.trim()" @click="submitFeedback">
                  {{ submittingFeedback ? '提交中…' : '记录' }}
                </button>
              </div>
              <div v-for="f in feedback" :key="f.id" class="feedback-item">
                <div class="row">
                  <span class="badge" :class="f.status === 'answered' ? 'success' : 'warn'">
                    {{ f.status === 'answered' ? '已回应' : '待思辨' }}
                  </span>
                  <span class="tiny faint">{{ fmtDateTime(f.created_at) }}</span>
                </div>
                <div class="small mt8">{{ f.content }}</div>
                <div v-if="f.answer" class="notice success mt8">{{ f.answer }}</div>
              </div>
              <div class="tiny faint mt16">归档于 {{ fmtDateTime(selected.created_at) }} · 档案更新于 {{ fmtDateTime(selected.updated_at || selected.created_at) }}</div>
            </div>
          </div>
        </template>
        <EmptyState
          v-else
          :icon="ClipboardCheck"
          title="选择一份五步深研评估"
          description="集中查看 AI 的财务排雷、产业位置、估值锚、风险证伪与历次版本演化。"
          class="pane-empty"
        />
      </div>
    </div>

    <Modal :open="editOpen" :title="editId ? '编辑五步深研评估' : '新建五步深研评估'" wide @close="editOpen = false">
      <div class="form-grid">
        <div class="field">
          <span class="field-label">标的</span>
          <StockSearchInput :model-value="form.stock_code" width="100%" @select="(s) => { form.stock_code = s.code; form.stock_name = s.name }" />
        </div>
        <div class="field">
          <span class="field-label">评估日期</span>
          <input v-model="form.eval_date" class="input" type="date" />
        </div>
        <div class="field">
          <span class="field-label">名称</span>
          <input v-model="form.stock_name" class="input" />
        </div>
        <div class="field">
          <span class="field-label">评级</span>
          <select v-model="form.rating" class="select">
            <option v-for="r in ratings" :key="r" :value="r">{{ r }}</option>
          </select>
        </div>
        <div class="field full"><span class="field-label">1 · 财务排雷（≥10 字）</span><textarea v-model="form.fundamental_eval" class="textarea" rows="3"></textarea></div>
        <div class="field full"><span class="field-label">2 · 宏观 / 方向（≥10 字）</span><textarea v-model="form.sector_eval" class="textarea" rows="3"></textarea></div>
        <div class="field full"><span class="field-label">3 · 需求 / 订单（≥10 字）</span><textarea v-model="form.supply_chain_eval" class="textarea" rows="3"></textarea></div>
        <div class="field full"><span class="field-label">4 · 产业链位置（≥10 字）</span><textarea v-model="form.chain_position_eval" class="textarea" rows="3"></textarea></div>
        <div class="field full"><span class="field-label">5 · 护城河 / 估值锚 / K 线（≥10 字）</span><textarea v-model="form.overall_eval" class="textarea" rows="3"></textarea></div>
        <div class="field full"><span class="field-label">深度分析（≥50 字，包含来源清单）</span><textarea v-model="form.deep_analysis" class="textarea" rows="8"></textarea></div>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="editOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存评估' }}</button>
      </template>
    </Modal>

    <Modal :open="thesisOpen" title="同步至认知台账" wide @close="thesisOpen = false">
      <div v-if="selected" class="thesis-intro">
        <div class="row wrap">
          <RatingBadge :rating="selected.rating" compact />
          <b>{{ selected.stock_name || selected.stock_code }}</b>
          <span class="code-chip">{{ selected.stock_code }}</span>
          <span class="spacer"></span>
          <span class="tiny faint">来自五步深研评估 #{{ selected.id }} · {{ selected.eval_date }}</span>
        </div>
        <div class="notice mt8">
          已将财务排雷、产业链位置、板块判断与估值结论预填为台账草稿；保存后将生成新版本修订轨迹。
        </div>
      </div>
      <div v-if="thesisLoading" class="loading" style="height: 70px"><span class="spinner"></span> 读取现有台账…</div>
      <div v-else class="form-grid mt12">
        <div class="field">
          <span class="field-label">评级</span>
          <select v-model="thesisForm.rating" class="select">
            <option v-for="r in ratings" :key="r" :value="r">{{ r }}</option>
          </select>
        </div>
        <div class="field">
          <span class="field-label">修订理由（写入修订轨迹）</span>
          <input v-model="thesisForm.reason" class="input" />
        </div>
        <div class="field full">
          <span class="field-label">行业贝塔（板块方向）</span>
          <textarea v-model="thesisForm.track_beta" class="textarea" rows="2"></textarea>
        </div>
        <div class="field full">
          <span class="field-label">核心逻辑与阿尔法（含财务排雷与产业链位置）</span>
          <textarea v-model="thesisForm.moat_alpha" class="textarea" rows="4"></textarea>
        </div>
        <div class="field full">
          <span class="field-label">估值标尺</span>
          <textarea v-model="thesisForm.valuation_ruler" class="textarea" rows="3"></textarea>
        </div>
        <div class="field full">
          <span class="field-label">关键催化（需求 / 订单）</span>
          <textarea v-model="thesisForm.key_catalysts" class="textarea" rows="2"></textarea>
        </div>
        <div class="field full">
          <span class="field-label">证伪线</span>
          <textarea v-model="thesisForm.falsifiers" class="textarea" rows="2" placeholder="出现什么事实就必须推翻当前判断"></textarea>
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="thesisOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="thesisSaving || thesisLoading" @click="saveThesis">
          {{ thesisSaving ? '写入中…' : '写入认知台账' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.evaluations-ws {
  height: 100%;
  min-height: 0;
  overflow: hidden !important;
}
.split-page {
  flex: 1;
  min-height: 0;
  min-width: 0;
  height: auto;
  max-height: none;
  display: flex;
  align-items: stretch;
  gap: 0;
  overflow: hidden;
}
.list-pane {
  flex: none;
  max-width: 65%;
  height: 100%;
  min-height: 0;
  max-height: none;
  overflow: hidden;
}
.list-pane.is-collapsed {
  border-width: 0 !important;
  padding: 0 !important;
}
.detail-pane {
  flex: 1;
  min-width: 0;
  height: 100%;
  min-height: 0;
  max-height: none;
  overflow: hidden;
}
.list-head {
  padding: 8px 10px;
  gap: 6px;
  flex-wrap: nowrap;
}
.min0 {
  min-width: 0;
}
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
}
.restore-rail-left {
  margin-right: 8px;
}
.list-scroll {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}
.list-item {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  border-bottom: 1px solid var(--line);
  padding: 10px 14px;
  cursor: pointer;
  color: var(--text-2);
}
.list-item:hover {
  background: var(--panel-2);
}
.list-item.active {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}
.list-meta-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.list-title {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text);
  margin-top: 6px;
}
.list-summary {
  font-size: 11px;
  color: var(--muted);
  margin-top: 4px;
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.detail-head {
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px 12px;
}
.detail-title-btn {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  margin-top: 8px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 18px;
  font-weight: 650;
  text-align: left;
  cursor: pointer;
}
.detail-title-btn:hover {
  color: var(--accent-2);
}
.detail-code {
  font-size: 12px;
  font-weight: 400;
  color: var(--faint);
}
.detail-arrow {
  align-self: center;
  color: var(--faint);
}
.version-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 7px 18px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-soft);
}
.version-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--muted);
  font-size: 11px;
  font-family: var(--mono);
  cursor: pointer;
}
.version-chip:hover {
  color: var(--text);
  border-color: var(--line-strong);
}
.version-chip.on {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.version-rating {
  font-family: var(--font);
}
.detail-body {
  flex: 1;
  min-height: 0;
  width: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.detail-inner {
  width: 100%;
  max-width: 78ch;
  margin: 0 auto;
  padding: 16px 20px 32px;
  line-height: 1.72;
}
.pane-empty {
  flex: 1;
}
.five-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.five-grid > :last-child {
  grid-column: 1 / -1;
}
.research-block {
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  padding: 10px 12px;
  background: var(--panel-2);
  border-left: 2px solid var(--accent);
}
.research-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  color: var(--faint);
  margin-bottom: 5px;
}
.research-text {
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.7;
  white-space: pre-wrap;
}
.feedback-item {
  border-top: 1px solid var(--line);
  padding: 9px 0;
}
</style>
