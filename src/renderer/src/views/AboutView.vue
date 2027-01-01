<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Database, Download, ExternalLink, FolderOpen, GitBranch, HardDrive, Info, RefreshCw, ShieldCheck, Sparkles } from 'lucide-vue-next'
import Modal from '../components/Modal.vue'
import KairodenLogo from '../components/ui/KairodenLogo.vue'
import { brandName, companyName, t } from '../i18n'
import { get, post, put } from '../api'
import { confirmDialog, refreshSettings, state, toast } from '../store'
import { openExternalUrl, openLocalPath } from '../utils/desktop'
import { fmtBytes } from '../utils/format'

const router = useRouter()
const info = ref<any>(null)
const health = ref<any>(null)
const updateStatus = ref<any>(null)
const updateResult = ref<any>(null)
const loadError = ref('')
const checking = ref(false)
const applying = ref(false)
const downloading = ref(false)
const downloadProgress = ref<{ phase: string; percent?: number; received?: number; total?: number; message?: string } | null>(null)
const licensesOpen = ref(false)

let unsubProgress: (() => void) | null = null

const app = computed(() => state.settings?.app || {})
const version = computed(() => info.value?.version || app.value.version || '—')
const isAdmin = computed(() => state.user?.role === 'admin')
const isWebMode = computed(() => !window.kairoden)
const isWinDesktop = computed(() => Boolean(window.kairoden?.downloadAndInstallUpdate) && (info.value?.platform || app.value.platform) === 'win32')
const channel = computed<'stable' | 'beta'>(() => (updateStatus.value?.channel || app.value.updateChannel || 'beta') as 'stable' | 'beta')
const canOneClickWinInstall = computed(() => {
  const plan = updateResult.value?.plan
  return Boolean(
    isWinDesktop.value &&
      !updateStatus.value?.git?.isGitRepo &&
      updateResult.value?.hasUpdate &&
      plan?.installerAssetUrl &&
      plan?.installerAssetName &&
      /^[a-f0-9]{64}$/i.test(String(plan?.installerSha256 || ''))
  )
})
const dataModeLabel = computed(() => {
  const mode = updateStatus.value?.dataMode || app.value.dataMode || 'os-default'
  if (mode === 'env') return t('about.dataModeEnv')
  if (mode === 'pointer') return t('about.dataModePointer')
  return t('about.dataModeDefault')
})
const runtimeModeLabel = computed(() => {
  if (updateStatus.value?.git?.isGitRepo) {
    return `${isWebMode.value ? t('about.runtimeGitWeb') : t('about.runtimeGitDesktop')} (${updateStatus.value.git.branch || 'detached'} @ ${updateStatus.value.git.commit || '—'})`
  }
  return isWebMode.value ? t('about.runtimeWeb') : t('about.runtimeWin')
})

const thirdPartyLicenses = [
  { name: 'Vue 3 & Vue Router', license: 'MIT', role: '桌面界面响应式框架与路由' },
  { name: 'Electron', license: 'MIT', role: '跨平台桌面容器与安全进程隔离' },
  { name: 'Apache ECharts', license: 'Apache-2.0', role: 'K 线、净值曲线与关系图谱渲染' },
  { name: 'better-sqlite3', license: 'MIT', role: '本地高性能 SQLite 存储引擎' },
  { name: 'Lucide Icons', license: 'ISC', role: '矢量界面图标库' },
  { name: 'marked', license: 'MIT', role: 'Markdown 研报与记忆文档解析' },
  { name: 'DOMPurify', license: 'Apache-2.0 / MPL-2.0', role: '渲染前 HTML 安全过滤与防注入' },
  { name: 'Express', license: 'MIT', role: '本地回环数据服务接口层' }
]

async function load(): Promise<void> {
  loadError.value = ''
  try {
    const [h, u] = await Promise.all([
      get<any>('/settings/health'),
      get<any>('/updates/status').catch(() => null)
    ])
    health.value = h
    if (u) updateStatus.value = u
  } catch (e) {
    loadError.value = (e as Error).message || '本地服务暂未响应'
  }
}

async function switchChannel(next: 'stable' | 'beta'): Promise<void> {
  if (!isAdmin.value) return
  try {
    await put('/updates/channel', { channel: next })
    await refreshSettings()
    updateResult.value = null
    downloadProgress.value = null
    updateStatus.value = await get<any>('/updates/status')
    toast(`更新通道已切换为${next === 'beta' ? '抢先体验版 (Beta)' : '正式版 (Stable)'}`, 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function checkUpdate(): Promise<void> {
  if (checking.value) return
  checking.value = true
  downloadProgress.value = null
  try {
    const res = await post<any>('/updates/check', { channel: channel.value })
    updateResult.value = res
    updateStatus.value = await get<any>('/updates/status').catch(() => updateStatus.value)
    if (res.hasUpdate) toast(res.message, 'success', 8000)
    else if (res.ok) toast(res.message, 'info', 6000)
    else toast(res.message || '暂未检测到远程版本', 'warn', 7000)
  } catch (e) {
    toast((e as Error).message || '检查更新失败', 'error', 7000)
  } finally {
    checking.value = false
  }
}

async function downloadAndInstall(): Promise<void> {
  const plan = updateResult.value?.plan
  if (!plan?.installerAssetUrl || !plan?.installerAssetName || !plan?.installerSha256 || downloading.value) return
  const sizeHint = plan.installerAssetSize ? `（${fmtBytes(plan.installerAssetSize)}）` : ''
  const yes = await confirmDialog({
    title: `下载并安装 ${plan.targetTag}？`,
    message: `将从 GitHub Releases 下载 ${plan.installerAssetName}${sizeHint}，校验 SHA-256 后静默覆盖安装并自动重启。你的个人数据目录（数据库、记忆库与密钥）不会受到任何影响。`,
    confirmText: '一键更新'
  })
  if (!yes) return
  downloading.value = true
  downloadProgress.value = { phase: 'downloading', percent: 0, message: '准备下载…' }
  try {
    const res = await window.kairoden!.downloadAndInstallUpdate({
      url: plan.installerAssetUrl,
      fileName: plan.installerAssetName,
      expectedSha256: plan.installerSha256,
      version: plan.targetVersion
    })
    if (res.ok) {
      toast(res.message, 'success', 9000)
    } else {
      toast(res.message, 'error', 9000)
    }
  } catch (e) {
    toast((e as Error).message || '下载安装失败', 'error', 8000)
  } finally {
    downloading.value = false
  }
}

async function applyUpdate(): Promise<void> {
  const plan = updateResult.value?.plan
  if (!plan?.planId || applying.value) return
  const yes = await confirmDialog({
    title: `切换到 ${plan.targetTag}？`,
    message: '仅更新程序源码至已验证的发布标签，个人数据目录与记忆库保持独立不变。完成后请重新执行 npm ci && npm run build 并重启（或直接运行 update.bat / ./update.sh 自动完成）。',
    confirmText: '执行更新'
  })
  if (!yes) return
  applying.value = true
  try {
    const res = await post<any>('/updates/apply', { planId: plan.planId })
    if (res.ok) {
      toast(res.message, 'success', 9000)
      updateResult.value = null
      updateStatus.value = await get<any>('/updates/status').catch(() => updateStatus.value)
    } else {
      toast(res.message, 'warn', 9000)
    }
  } catch (e) {
    toast((e as Error).message, 'error', 8000)
  } finally {
    applying.value = false
  }
}

onMounted(async () => {
  try {
    info.value = await window.kairoden?.info()
  } catch {
    info.value = null
  }
  if (window.kairoden?.onUpdateProgress) {
    unsubProgress = window.kairoden.onUpdateProgress((data) => {
      downloadProgress.value = data
    })
  }
  await load()
})

onUnmounted(() => {
  unsubProgress?.()
  unsubProgress = null
})
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <div class="page-title">{{ t('nav.about') }}</div>
        <div class="page-desc">{{ t('about.subtitle') }}</div>
      </div>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="checking || downloading" @click="checkUpdate">
          <RefreshCw :size="14" :class="{ spin: checking }" /> {{ checking ? t('about.checking') : t('about.checkUpdate') }}
        </button>
      </div>
    </div>

    <div class="about-hero">
      <KairodenLogo :size="56" />
      <div>
        <div class="about-name">{{ brandName }} <span class="badge accent num">v{{ version }}</span></div>
        <div class="about-sub">{{ companyName }} · {{ t('about.dataNotice') }}</div>
      </div>
    </div>

    <div v-if="loadError" class="notice warn mb12 row wrap gap6">
      <span class="grow">读取运行环境状态失败：{{ loadError }}</span>
      <button type="button" class="btn btn-xs" @click="load">重试</button>
    </div>

    <div class="about-grid">
      <div class="card">
        <div class="card-head"><GitBranch :size="14" class="accent" /><div class="card-title">通道隔离远程更新</div></div>
        <div class="card-body about-kv">
          <div><span>更新仓库</span><code>{{ updateStatus?.repo || app.updateRepo || 'Patisight/Kairoden-Markets' }}</code></div>
          <div>
            <span>更新通道</span>
            <div class="row gap6">
              <button
                type="button"
                class="btn btn-xs"
                :class="channel === 'stable' ? 'btn-primary' : ''"
                :disabled="!isAdmin || downloading"
                @click="switchChannel('stable')"
              >
                正式版 Stable
              </button>
              <button
                type="button"
                class="btn btn-xs"
                :class="channel === 'beta' ? 'btn-primary' : ''"
                :disabled="!isAdmin || downloading"
                @click="switchChannel('beta')"
              >
                抢先体验 Beta
              </button>
            </div>
          </div>
          <div><span>程序目录</span><code>{{ updateStatus?.appDir || app.appDir || '—' }}</code></div>
          <div><span>运行模式</span><code>{{ runtimeModeLabel }}</code></div>

          <div v-if="updateResult" class="notice mt12" :class="updateResult.hasUpdate ? 'success' : updateResult.ok ? '' : 'warn'">
            <div>{{ updateResult.message }}</div>
            <div v-if="updateResult.warning" class="tiny muted mt4">{{ updateResult.warning }}</div>
            <div v-if="updateResult.hasUpdate && updateResult.plan?.installerSha256" class="tiny faint mt4">
              SHA-256: <code>{{ String(updateResult.plan.installerSha256).slice(0, 16) }}…</code>
            </div>
            <div v-if="downloadProgress" class="mt8">
              <div class="tiny muted row" style="justify-content: space-between">
                <span>{{ downloadProgress.message || downloadProgress.phase }}</span>
                <span v-if="downloadProgress.percent != null" class="num">{{ downloadProgress.percent }}%</span>
              </div>
              <div class="upd-bar mt4">
                <div class="upd-bar-fill" :style="{ width: `${Math.max(4, downloadProgress.percent || 0)}%` }"></div>
              </div>
            </div>
            <div v-if="updateResult.hasUpdate && updateResult.plan" class="row wrap gap6 mt8">
              <button
                v-if="canOneClickWinInstall"
                type="button"
                class="btn btn-xs btn-primary"
                :disabled="downloading"
                @click="downloadAndInstall"
              >
                <Download :size="11" /> {{ downloading ? '更新中…' : `一键下载并安装 ${updateResult.plan.targetTag}` }}
              </button>
              <button
                v-if="updateStatus?.git?.isGitRepo && isAdmin"
                type="button"
                class="btn btn-xs btn-primary"
                :disabled="applying"
                @click="applyUpdate"
              >
                {{ applying ? '切换中…' : `精准切换至 ${updateResult.plan.targetTag}` }}
              </button>
              <button
                v-if="updateResult.plan.installerAssetUrl"
                type="button"
                class="btn btn-xs"
                @click="openExternalUrl(updateResult.plan.installerAssetUrl)"
              >
                手动下载安装包 <ExternalLink :size="11" />
              </button>
              <button
                v-if="updateResult.plan.releaseUrl"
                type="button"
                class="btn btn-xs"
                @click="openExternalUrl(updateResult.plan.releaseUrl)"
              >
                查看 Release <ExternalLink :size="11" />
              </button>
            </div>
          </div>
          <div class="tiny muted mt8">
            正式版通道禁止拉取预发布 Beta 标签；Windows 桌面端支持应用内 SHA-256 校验一键升级，网页/源码模式可通过 <code>update.bat</code> / <code>./update.sh</code> 同步标签，个人数据目录始终独立保留。
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><Database :size="14" class="accent" /><div class="card-title">本地数据（与程序分离）</div></div>
        <div class="card-body about-kv">
          <div><span>分离模式</span><code>{{ dataModeLabel }}</code></div>
          <div><span>数据目录</span><code>{{ app.dataRoot || '—' }}</code></div>
          <div><span>数据库</span><code>{{ app.dbPath || '—' }}</code></div>
          <div><span>记忆库</span><code>{{ app.brainPath || '—' }}</code></div>
          <div class="row wrap mt12 gap6">
            <button type="button" class="btn btn-sm" @click="openLocalPath(app.dataRoot)"><FolderOpen :size="13" /> 打开数据目录</button>
            <button type="button" class="btn btn-sm" @click="openLocalPath(app.brainPath)"><FolderOpen :size="13" /> 打开记忆库</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><Info :size="14" class="accent" /><div class="card-title">三条生命线</div></div>
        <div class="card-body about-list">
          <div><b>记忆连续性</b><span>日记、研究、交易反思与预测记分卡持续沉淀，升级与迁移不丢历史。</span></div>
          <div><b>数据真实性</b><span>持仓、现金与盈亏由成交和行情实时计算，不由手写数字或记忆臆测决定。</span></div>
          <div><b>交易边界</b><span>仅操作模拟盘；真实账户只记录、只读，永不自动下单。</span></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><HardDrive :size="14" class="accent" /><div class="card-title">运行环境</div></div>
        <div class="card-body about-kv">
          <div><span>应用版本</span><code class="num">{{ version }}</code></div>
          <div><span>Electron</span><code class="num">{{ info?.electron || '网页模式' }}</code></div>
          <div><span>Node</span><code class="num">{{ info?.node || app.node || '—' }}</code></div>
          <div><span>平台架构</span><code>{{ info?.platform || app.platform || '—' }} {{ info?.arch || '' }}</code></div>
          <div><span>数据库大小</span><code class="num">{{ health?.db?.size != null ? fmtBytes(health.db.size) : '—' }}</code></div>
          <div><span>记忆库规模</span><code class="num">{{ health?.brain?.documents ?? '—' }} 篇 · 基座 v{{ health?.brain?.rootVersion ?? '—' }}</code></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><ShieldCheck :size="14" class="success" /><div class="card-title">安全与隐私</div></div>
        <div class="card-body about-bullets">
          <div>本地服务仅监听本机回环地址，不对外暴露网络端口。</div>
          <div>账户密码采用加盐不可逆哈希，模型密钥在本机加密保存。</div>
          <div>记忆导出包默认排除密钥、密码、登录凭证与历史会话。</div>
          <div>外部文档与 Markdown 渲染前均经过严格安全过滤。</div>
          <div>无厂商遥测上报，所有个人数据完全保存在你的本机目录。</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><Sparkles :size="14" class="muted" /><div class="card-title">许可与致谢</div></div>
        <div class="card-body about-bullets">
          <div>开源协议：<b>MIT + NO CLAUDE License (MITNC-1.0)</b>（<code>LicenseRef-MITNC-1.0</code>）。</div>
          <div>基于 Vue、Electron、ECharts、better-sqlite3、Express、Lucide、marked 与 DOMPurify 等开源组件构建。</div>
          <div>
            查看开源依赖许可证摘要：
            <button type="button" class="license-link" @click="licensesOpen = true">第三方许可声明</button>
          </div>
          <div>本产品不提供投资建议，不承诺收益；模拟盘结果不代表实盘表现。</div>
        </div>
      </div>
    </div>

    <div class="row wrap gap6 mt16" style="justify-content: center">
      <button type="button" class="btn btn-sm" @click="router.push('/settings?tab=data')">备份中心</button>
      <button type="button" class="btn btn-sm" @click="router.push('/brain?tab=transfer')">记忆库回滚</button>
      <button v-if="isAdmin" type="button" class="btn btn-sm" @click="router.push('/admin')">审计日志</button>
    </div>

    <div class="tiny faint mt16 center">{{ brandName }} · v{{ version }} · {{ companyName }}</div>

    <Modal :open="licensesOpen" title="第三方开源许可摘要" @close="licensesOpen = false">
      <div class="table-wrap">
        <table class="tbl">
          <thead>
            <tr><th>组件</th><th>许可证</th><th>用途</th></tr>
          </thead>
          <tbody>
            <tr v-for="item in thirdPartyLicenses" :key="item.name">
              <td class="semibold small">{{ item.name }}</td>
              <td><span class="badge flat">{{ item.license }}</span></td>
              <td class="tiny muted">{{ item.role }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="notice mt12">完整许可证原文随安装包与仓库附带，仅供合规查阅。</div>
      <template #footer>
        <button type="button" class="btn btn-primary" @click="licensesOpen = false">关闭</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.about-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 22px 24px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background:
    radial-gradient(60% 120% at 0% 0%, var(--accent-soft), transparent 60%),
    linear-gradient(180deg, var(--panel-2), var(--panel));
  margin-bottom: 12px;
}
.about-name {
  font-size: 22px;
  font-weight: 650;
  display: flex;
  align-items: center;
  gap: 8px;
}
.about-sub {
  color: var(--muted);
  font-size: 12px;
  margin-top: 5px;
}
.about-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.about-list > div {
  padding: 9px 0;
  border-bottom: 1px solid var(--line-subtle);
}
.about-list > div:last-child {
  border-bottom: none;
}
.about-list b {
  display: block;
  font-size: 12.5px;
  color: var(--text);
  margin-bottom: 3px;
}
.about-list span {
  font-size: 11.5px;
  color: var(--muted);
}
.about-kv > div {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding: 7px 0;
  border-bottom: 1px solid var(--line-subtle);
  font-size: 12px;
}
.about-kv > div:last-child {
  border-bottom: none;
}
.about-kv span {
  color: var(--muted);
  flex: none;
}
.about-kv code {
  font-size: 11px;
  color: var(--text-2);
  word-break: break-all;
  text-align: right;
}
.about-bullets > div {
  position: relative;
  padding: 5px 0 5px 14px;
  font-size: 12px;
  color: var(--text-2);
}
.about-bullets > div::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 12px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
}
.upd-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-soft);
  overflow: hidden;
  border: 1px solid var(--line-subtle);
}
.upd-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.18s ease;
}
.license-link {
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--accent-2);
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.license-link:hover {
  color: var(--text);
}
</style>
