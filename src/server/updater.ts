import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export type UpdateChannel = 'stable' | 'beta'

export const DEFAULT_UPDATE_REPO = 'Patisight/Kairoden-Markets'

const PRERELEASE_RE = /[-+](alpha|beta|preview|rc)(?:[.-]?(\d+))?/i
const PRE_STAGE_ORDER: Record<string, number> = { alpha: 1, beta: 2, preview: 3, rc: 4 }
const VALID_TAG_RE = /^v?\d+\.\d+\.\d+(?:\.\d+)?(?:-(?:alpha|beta|preview|rc)\.\d+)?$/i
const SAFE_WIN_INSTALLER_RE = /^Kairoden-Markets-Setup-[\w.\-]+\.exe$/i
const ALLOWED_ASSET_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])

export interface LocalGitInfo {
  gitInstalled: boolean
  isGitRepo: boolean
  branch: string
  commit: string
  commitFull: string
  dirty: boolean
  remoteUrl: string
  detectedRepo: string
  configuredRepo: string
  effectiveRepo: string
}

export interface UpdatePlan {
  planId: string
  repo: string
  channel: UpdateChannel
  currentVersion: string
  currentCommit: string
  targetVersion: string
  targetTag: string
  targetCommit: string
  targetIsPrerelease: boolean
  hasUpdate: boolean
  source: 'github-releases' | 'git-tags' | 'none'
  releaseUrl: string
  installerAssetUrl: string
  installerAssetName: string
  installerAssetSize: number
  installerSha256: string
  checksumsUrl: string
  releaseNotesSummary: string
  createdAt: number
  expiresAt: number
}

export interface UpdateCheckResult {
  ok: boolean
  channel: UpdateChannel
  currentVersion: string
  repo: string
  git: LocalGitInfo
  hasUpdate: boolean
  plan: UpdatePlan | null
  message: string
  warning?: string
}

export function isPrerelease(version: string): boolean {
  return PRERELEASE_RE.test(String(version || '').trim())
}

export function normalizeChannel(raw: unknown): UpdateChannel {
  return String(raw || '').toLowerCase() === 'beta' ? 'beta' : 'stable'
}

export function parseSemver(version: string): [number, number, number, number, number, number, number] {
  const raw = String(version || '').trim().replace(/^[vV]/, '')
  const corePart = raw.split(/[-+]/, 1)[0] || ''
  const nums = (corePart.match(/\d+/g) || []).slice(0, 4).map((x) => Number(x))
  while (nums.length < 4) nums.push(0)
  const pm = raw.match(PRERELEASE_RE)
  if (!pm) return [nums[0], nums[1], nums[2], nums[3], 1, 0, 0]
  const stage = PRE_STAGE_ORDER[pm[1].toLowerCase()] || 0
  const preNum = Number(pm[2] || 0)
  return [nums[0], nums[1], nums[2], nums[3], 0, stage, preNum]
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  for (let i = 0; i < pa.length; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

export function parseGitHubRepo(remoteUrl: string): string {
  const s = String(remoteUrl || '').trim()
  if (!s) return ''
  const m = s.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i)
  if (m) return m[1]
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s)) return s
  return ''
}

export function isAllowedAssetUrl(rawUrl: string): boolean {
  try {
    const u = new URL(String(rawUrl || '').trim())
    return u.protocol === 'https:' && ALLOWED_ASSET_HOSTS.has(u.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function isSafeWindowsInstallerName(name: string): boolean {
  return SAFE_WIN_INSTALLER_RE.test(String(name || '').trim())
}

/** Parse standard `sha256sum` output (`<hex>  <filename>`) into lowercase filename -> hash map. */
export function parseSha256Sums(content: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of String(content || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/)
    if (!m) continue
    const file = path.basename(m[2].trim()).toLowerCase()
    out[file] = m[1].toLowerCase()
  }
  return out
}

function runGit(args: string[], cwd: string, timeoutMs = 20_000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    return { ok: true, stdout: out.trim(), stderr: '' }
  } catch (e) {
    const err = e as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string }
    return {
      ok: false,
      stdout: String(err.stdout || '').trim(),
      stderr: String(err.stderr || err.message || '').trim()
    }
  }
}

export function getLocalGitInfo(appDir: string, configuredRepo = ''): LocalGitInfo {
  const cfgRepo = parseGitHubRepo(configuredRepo || process.env.KAIRODEN_MARKETS_UPDATE_REPO || '')
  const ver = runGit(['--version'], appDir, 5_000)
  if (!ver.ok) {
    return {
      gitInstalled: false,
      isGitRepo: false,
      branch: '',
      commit: '',
      commitFull: '',
      dirty: false,
      remoteUrl: '',
      detectedRepo: '',
      configuredRepo: cfgRepo,
      effectiveRepo: cfgRepo || DEFAULT_UPDATE_REPO
    }
  }
  const inside = runGit(['rev-parse', '--is-inside-work-tree'], appDir)
  if (!inside.ok || inside.stdout.toLowerCase() !== 'true') {
    return {
      gitInstalled: true,
      isGitRepo: false,
      branch: '',
      commit: '',
      commitFull: '',
      dirty: false,
      remoteUrl: '',
      detectedRepo: '',
      configuredRepo: cfgRepo,
      effectiveRepo: cfgRepo || DEFAULT_UPDATE_REPO
    }
  }
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], appDir).stdout
  const commitFull = runGit(['rev-parse', 'HEAD'], appDir).stdout
  const remoteUrl = runGit(['remote', 'get-url', 'origin'], appDir).stdout
  const statusOut = runGit(['status', '--porcelain'], appDir).stdout
  const detected = parseGitHubRepo(remoteUrl)
  return {
    gitInstalled: true,
    isGitRepo: true,
    branch,
    commit: commitFull.slice(0, 7),
    commitFull,
    dirty: statusOut.length > 0,
    remoteUrl,
    detectedRepo: detected,
    configuredRepo: cfgRepo,
    effectiveRepo: cfgRepo || detected || DEFAULT_UPDATE_REPO
  }
}

function buildPlan(input: Omit<UpdatePlan, 'planId' | 'createdAt' | 'expiresAt' | 'targetIsPrerelease'>): UpdatePlan {
  const now = Date.now()
  const digestPayload = JSON.stringify({
    repo: input.repo,
    channel: input.channel,
    currentVersion: input.currentVersion,
    currentCommit: input.currentCommit,
    targetVersion: input.targetVersion,
    targetTag: input.targetTag,
    targetCommit: input.targetCommit,
    hasUpdate: input.hasUpdate,
    source: input.source
  })
  const planId = crypto.createHash('sha256').update(digestPayload).digest('hex').slice(0, 16)
  return {
    ...input,
    planId,
    targetIsPrerelease: isPrerelease(input.targetTag || input.targetVersion),
    createdAt: now,
    expiresAt: now + 30 * 60_000
  }
}

interface GitHubAsset {
  name?: string
  size?: number
  digest?: string
  browser_download_url?: string
}

interface GitHubRelease {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  html_url?: string
  body?: string
  assets?: GitHubAsset[]
}

function pickInstallerAsset(
  assets: GitHubAsset[] | undefined,
  platform = process.platform
): { url: string; name: string; size: number; sha256: string; checksumsUrl: string } {
  const empty = { url: '', name: '', size: 0, sha256: '', checksumsUrl: '' }
  if (!Array.isArray(assets) || !assets.length) return empty
  const checksumAsset = assets.find((a) => String(a.name || '').toLowerCase() === 'sha256sums.txt')
  const checksumsUrl =
    checksumAsset?.browser_download_url && isAllowedAssetUrl(checksumAsset.browser_download_url)
      ? String(checksumAsset.browser_download_url)
      : ''

  // Currently only Windows NSIS desktop installer is officially published.
  if (platform !== 'win32') return { ...empty, checksumsUrl }
  const found = assets.find((a) => isSafeWindowsInstallerName(String(a.name || '')))
  if (!found?.browser_download_url || !isAllowedAssetUrl(found.browser_download_url)) {
    return { ...empty, checksumsUrl }
  }
  const digestRaw = String(found.digest || '').trim()
  const digestMatch = digestRaw.match(/^sha256:([a-fA-F0-9]{64})$/)
  return {
    url: String(found.browser_download_url),
    name: String(found.name || ''),
    size: Number(found.size || 0),
    sha256: digestMatch ? digestMatch[1].toLowerCase() : '',
    checksumsUrl
  }
}

function resolveRemoteTagSha(targetTag: string, remoteUrl: string, appDir: string): string {
  if (!targetTag || !remoteUrl) return ''
  const res = runGit(['ls-remote', '--tags', remoteUrl, `refs/tags/${targetTag}`, `refs/tags/${targetTag}^{}`], appDir, 15_000)
  if (!res.ok || !res.stdout) return ''
  let peeled = ''
  let raw = ''
  for (const line of res.stdout.split(/\r?\n/)) {
    const parts = line.trim().split('\t')
    if (parts.length !== 2) continue
    if (parts[1].endsWith('^{}')) peeled = parts[0]
    else raw = parts[0]
  }
  return peeled || raw
}

export async function checkForUpdates(opts: {
  currentVersion: string
  channel: UpdateChannel
  appDir: string
  configuredRepo?: string
  platform?: NodeJS.Platform
  fetchImpl?: typeof fetch
}): Promise<UpdateCheckResult> {
  const channel = normalizeChannel(opts.channel)
  const platform = opts.platform || process.platform
  const git = getLocalGitInfo(opts.appDir, opts.configuredRepo)
  const repo = git.effectiveRepo
  const fetchFn = opts.fetchImpl || fetch

  if (!repo) {
    return {
      ok: false,
      channel,
      currentVersion: opts.currentVersion,
      repo: '',
      git,
      hasUpdate: false,
      plan: null,
      message: '未配置更新仓库（expected owner/repo）。'
    }
  }

  let apiWarning = ''
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/releases?per_page=20`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Kairoden-Markets/${opts.currentVersion}`
      },
      signal: AbortSignal.timeout(12_000)
    })
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`)
    }
    const releases = (await res.json()) as GitHubRelease[]
    const eligible = (Array.isArray(releases) ? releases : [])
      .filter((rel) => {
        if (rel.draft) return false
        const tag = String(rel.tag_name || '').trim()
        if (!tag || !VALID_TAG_RE.test(tag)) return false
        const pre = Boolean(rel.prerelease) || isPrerelease(tag)
        if (channel === 'stable' && pre) return false
        return true
      })
      .sort((a, b) => compareSemver(String(b.tag_name || ''), String(a.tag_name || '')))

    if (eligible.length > 0) {
      const best = eligible[0]
      const targetTag = String(best.tag_name || '').trim()
      const targetVersion = targetTag.replace(/^[vV]/, '')
      const hasUpdate = compareSemver(targetVersion, opts.currentVersion) > 0
      const targetCommit = git.isGitRepo && git.remoteUrl ? resolveRemoteTagSha(targetTag, git.remoteUrl, opts.appDir) : ''
      const asset = pickInstallerAsset(best.assets, platform)

      // Fetch SHA256SUMS.txt when available and the GitHub API asset lacked a digest field.
      let installerSha256 = asset.sha256
      if (hasUpdate && asset.name && !installerSha256 && asset.checksumsUrl) {
        try {
          const sumRes = await fetchFn(asset.checksumsUrl, {
            headers: { 'User-Agent': `Kairoden-Markets/${opts.currentVersion}` },
            signal: AbortSignal.timeout(8_000)
          })
          if (sumRes.ok) {
            const sums = parseSha256Sums(await sumRes.text())
            installerSha256 = sums[asset.name.toLowerCase()] || ''
          }
        } catch {
          /* surfaced as manual download fallback in UI */
        }
      }

      const plan = buildPlan({
        repo,
        channel,
        currentVersion: opts.currentVersion,
        currentCommit: git.commitFull || git.commit,
        targetVersion,
        targetTag,
        targetCommit,
        hasUpdate,
        source: 'github-releases',
        releaseUrl: String(best.html_url || `https://github.com/${repo}/releases/tag/${encodeURIComponent(targetTag)}`),
        installerAssetUrl: asset.url,
        installerAssetName: asset.name,
        installerAssetSize: asset.size,
        installerSha256,
        checksumsUrl: asset.checksumsUrl,
        releaseNotesSummary: String(best.body || '').slice(0, 1200)
      })
      return {
        ok: true,
        channel,
        currentVersion: opts.currentVersion,
        repo,
        git,
        hasUpdate,
        plan,
        message: hasUpdate
          ? `发现 ${channel === 'beta' ? '抢先体验版' : '正式版'} 更新：${targetTag}`
          : `当前已是 ${channel === 'beta' ? '抢先体验版' : '正式版'} 最新版本（${opts.currentVersion}）`
      }
    }
    apiWarning = '仓库暂无符合当前通道的 Release 发布，已回退检查 Git 标签。'
  } catch (e) {
    apiWarning = `GitHub API 不可用（${(e as Error).message}），已尝试回退 git ls-remote。`
  }

  // Fallback: git ls-remote --tags (avoids anonymous API 403 rate limits & works on private repos)
  if (git.gitInstalled) {
    const remote = git.remoteUrl || `https://github.com/${repo}.git`
    const tagsRes = runGit(['ls-remote', '--tags', '--refs', remote], opts.appDir, 15_000)
    if (tagsRes.ok && tagsRes.stdout) {
      const candidates: { tag: string; sha: string; version: string }[] = []
      for (const line of tagsRes.stdout.split(/\r?\n/)) {
        const parts = line.trim().split('\t')
        if (parts.length !== 2) continue
        const sha = parts[0]
        const ref = parts[1]
        if (!ref.startsWith('refs/tags/')) continue
        const tag = ref.slice('refs/tags/'.length)
        if (!VALID_TAG_RE.test(tag)) continue
        if (channel === 'stable' && isPrerelease(tag)) continue
        candidates.push({ tag, sha, version: tag.replace(/^[vV]/, '') })
      }
      candidates.sort((a, b) => compareSemver(b.version, a.version))
      if (candidates.length > 0) {
        const best = candidates[0]
        const hasUpdate = compareSemver(best.version, opts.currentVersion) > 0
        const plan = buildPlan({
          repo,
          channel,
          currentVersion: opts.currentVersion,
          currentCommit: git.commitFull || git.commit,
          targetVersion: best.version,
          targetTag: best.tag,
          targetCommit: best.sha,
          hasUpdate,
          source: 'git-tags',
          releaseUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(best.tag)}`,
          installerAssetUrl: '',
          installerAssetName: '',
          installerAssetSize: 0,
          installerSha256: '',
          checksumsUrl: '',
          releaseNotesSummary: ''
        })
        return {
          ok: true,
          channel,
          currentVersion: opts.currentVersion,
          repo,
          git,
          hasUpdate,
          plan,
          warning: apiWarning || undefined,
          message: hasUpdate
            ? `发现 ${channel === 'beta' ? '抢先体验版' : '正式版'} 标签更新：${best.tag}`
            : `当前已是 ${channel === 'beta' ? '抢先体验版' : '正式版'} 最新版本（${opts.currentVersion}）`
        }
      }
    }
  }

  return {
    ok: false,
    channel,
    currentVersion: opts.currentVersion,
    repo,
    git,
    hasUpdate: false,
    plan: null,
    warning: apiWarning || undefined,
    message: `暂未检测到 ${repo} 的可更新版本（若仓库尚未公开或暂无 Release，请稍后重试）。`
  }
}

export function validateUpdatePlan(
  plan: UpdatePlan | null | undefined,
  opts: { expectedRepo: string; expectedChannel: UpdateChannel; nowMs?: number }
): { ok: true } | { ok: false; error: string } {
  if (!plan || !plan.planId || !plan.targetTag) {
    return { ok: false, error: '缺少有效的更新计划，请先执行“检查远程更新”。' }
  }
  const now = opts.nowMs ?? Date.now()
  if (now > plan.expiresAt) {
    return { ok: false, error: '更新计划已过期，请重新检查更新。' }
  }
  if (!VALID_TAG_RE.test(plan.targetTag)) {
    return { ok: false, error: `非法目标标签格式：${plan.targetTag}` }
  }
  if (opts.expectedRepo && plan.repo.toLowerCase() !== opts.expectedRepo.toLowerCase()) {
    return { ok: false, error: `更新计划仓库不匹配（计划 ${plan.repo} ≠ 当前 ${opts.expectedRepo}）。` }
  }
  if (plan.channel !== opts.expectedChannel) {
    return { ok: false, error: `更新计划通道不匹配（计划 ${plan.channel} ≠ 当前 ${opts.expectedChannel}）。` }
  }
  if (opts.expectedChannel === 'stable' && (plan.targetIsPrerelease || isPrerelease(plan.targetTag))) {
    return { ok: false, error: '正式版（Stable）通道禁止安装预发布（Beta/RC）标签。' }
  }
  if (!plan.hasUpdate) {
    return { ok: false, error: '当前已是目标通道最新版本，无需更新。' }
  }
  return { ok: true }
}

/**
 * Apply a verified tag-pinned update to a source Git checkout.
 * Never runs a blind `git pull` against an untagged branch tip.
 */
export function applyGitUpdate(opts: {
  plan: UpdatePlan
  appDir: string
  expectedRepo: string
  expectedChannel: UpdateChannel
}): { ok: boolean; updatedTo?: string; commit?: string; message: string } {
  const valid = validateUpdatePlan(opts.plan, {
    expectedRepo: opts.expectedRepo,
    expectedChannel: opts.expectedChannel
  })
  if (!valid.ok) return { ok: false, message: valid.error }

  const git = getLocalGitInfo(opts.appDir, opts.expectedRepo)
  if (!git.gitInstalled || !git.isGitRepo) {
    return {
      ok: false,
      message: '当前为独立安装包运行模式，请使用“一键下载并安装更新”或前往 Release 页面下载新版安装包；个人数据目录会自动保留。'
    }
  }
  if (git.dirty) {
    return {
      ok: false,
      message: '检测到本地源码工作区有未提交修改，为保护代码安全已阻止自动更新。请先提交或暂存修改。'
    }
  }
  if (!fs.existsSync(path.join(opts.appDir, 'package.json'))) {
    return { ok: false, message: '未找到 package.json，无法验证更新目录。' }
  }

  const fetchRes = runGit(['fetch', '--tags', '--force', 'origin', `refs/tags/${opts.plan.targetTag}:refs/tags/${opts.plan.targetTag}`], opts.appDir, 60_000)
  if (!fetchRes.ok) {
    return { ok: false, message: `拉取目标标签失败：${fetchRes.stderr || fetchRes.stdout}` }
  }

  if (opts.plan.targetCommit) {
    const rev = runGit(['rev-list', '-n', '1', opts.plan.targetTag], opts.appDir)
    if (!rev.ok || !rev.stdout.startsWith(opts.plan.targetCommit.slice(0, 7))) {
      return { ok: false, message: `目标标签提交校验失败（远端标签已漂移），请重新检查更新。` }
    }
  }

  const co = runGit(['checkout', '--detach', `refs/tags/${opts.plan.targetTag}`], opts.appDir, 30_000)
  if (!co.ok) {
    return { ok: false, message: `切换到 ${opts.plan.targetTag} 失败：${co.stderr || co.stdout}` }
  }
  const head = runGit(['rev-parse', '--short', 'HEAD'], opts.appDir).stdout
  return {
    ok: true,
    updatedTo: opts.plan.targetTag,
    commit: head,
    message: `已精准切换至 ${opts.plan.targetTag}（${head}）。请运行 npm install && npm run build 后重启；个人数据目录保持独立不变。`
  }
}
