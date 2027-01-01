#!/usr/bin/env node
/**
 * Zero-server channel-safe updater CLI for Kairoden Markets source checkouts.
 * Uses pure Node.js stdlib + git subprocess; returns strict exit codes.
 *
 * Usage:
 *   node scripts/updater.mjs --check [--channel=stable|beta]
 *   node scripts/updater.mjs --apply [--channel=stable|beta]
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const CURRENT_VERSION = String(PKG.version || '0.0.0')
const args = process.argv.slice(2)
const apply = args.includes('--apply')
const channelArg = args.find((a) => a.startsWith('--channel='))?.split('=')[1]
const channel = (channelArg || (/-?(alpha|beta|preview|rc)\./i.test(CURRENT_VERSION) ? 'beta' : 'stable')).toLowerCase() === 'beta' ? 'beta' : 'stable'
const repo = (process.env.KAIRODEN_MARKETS_UPDATE_REPO || 'Patisight/Kairoden-Markets').trim()

const PRERELEASE_RE = /[-+](alpha|beta|preview|rc)(?:[.-]?(\d+))?/i
const PRE_STAGE = { alpha: 1, beta: 2, preview: 3, rc: 4 }
const VALID_TAG_RE = /^v?\d+\.\d+\.\d+(?:\.\d+)?(?:-(?:alpha|beta|preview|rc)\.\d+)?$/i

function isPre(v) {
  return PRERELEASE_RE.test(String(v || '').trim())
}
function parseSemver(v) {
  const raw = String(v || '').trim().replace(/^[vV]/, '')
  const nums = ((raw.split(/[-+]/, 1)[0] || '').match(/\d+/g) || []).slice(0, 4).map(Number)
  while (nums.length < 4) nums.push(0)
  const m = raw.match(PRERELEASE_RE)
  if (!m) return [...nums, 1, 0, 0]
  return [...nums, 0, PRE_STAGE[m[1].toLowerCase()] || 0, Number(m[2] || 0)]
}
function cmp(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  return 0
}
function git(gitArgs) {
  try {
    return {
      ok: true,
      out: execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim()
    }
  } catch (e) {
    return { ok: false, out: String(e.stderr || e.message || '').trim() }
  }
}

async function findLatest() {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Kairoden-Markets/${CURRENT_VERSION}` },
      signal: AbortSignal.timeout(12_000)
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const releases = await res.json()
    const eligible = (Array.isArray(releases) ? releases : [])
      .filter((r) => !r.draft && VALID_TAG_RE.test(String(r.tag_name || '').trim()) && (channel === 'beta' || (!r.prerelease && !isPre(r.tag_name))))
      .sort((a, b) => cmp(b.tag_name, a.tag_name))
    if (eligible.length) {
      return { tag: eligible[0].tag_name, source: 'github-releases', url: eligible[0].html_url }
    }
  } catch (e) {
    console.warn(`[warn] GitHub API fallback (${e.message}); trying git ls-remote...`)
  }
  const tags = git(['ls-remote', '--tags', '--refs', `https://github.com/${repo}.git`])
  if (!tags.ok || !tags.out) throw new Error(`Unable to query releases or tags for ${repo}: ${tags.out}`)
  const list = tags.out
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter((p) => p.length === 2 && p[1].startsWith('refs/tags/'))
    .map(([sha, ref]) => ({ sha, tag: ref.slice('refs/tags/'.length) }))
    .filter((x) => VALID_TAG_RE.test(x.tag) && (channel === 'beta' || !isPre(x.tag)))
    .sort((a, b) => cmp(b.tag, a.tag))
  if (!list.length) return null
  return { tag: list[0].tag, sha: list[0].sha, source: 'git-tags', url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(list[0].tag)}` }
}

async function main() {
  console.log(`[Kairoden Markets] Current: v${CURRENT_VERSION} | Channel: ${channel} | Repo: ${repo}`)
  const latest = await findLatest()
  if (!latest) {
    console.log('[info] No eligible releases/tags found for this channel yet.')
    process.exit(0)
  }
  const targetVer = latest.tag.replace(/^[vV]/, '')
  const hasUpdate = cmp(targetVer, CURRENT_VERSION) > 0
  if (!hasUpdate) {
    console.log(`[ok] Already up to date (latest ${channel}: ${latest.tag} via ${latest.source}).`)
    process.exit(0)
  }
  console.log(`[update] Found ${channel} release ${latest.tag} (${latest.source}): ${latest.url}`)
  if (!apply) process.exit(0)

  const inside = git(['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok || inside.out.toLowerCase() !== 'true') {
    console.error('[error] Current folder is not a Git repository. Download the installer from the release URL above.')
    process.exit(2)
  }
  const status = git(['status', '--porcelain'])
  if (status.ok && status.out.length > 0) {
    console.error('[error] Working tree is dirty. Commit or stash local changes before updating.')
    process.exit(3)
  }
  if (channel === 'stable' && isPre(latest.tag)) {
    console.error('[error] Refusing to install prerelease tag on stable channel.')
    process.exit(4)
  }
  const fetchRes = git(['fetch', '--tags', '--force', 'origin', `refs/tags/${latest.tag}:refs/tags/${latest.tag}`])
  if (!fetchRes.ok) {
    console.error(`[error] git fetch failed: ${fetchRes.out}`)
    process.exit(5)
  }
  const co = git(['checkout', '--detach', `refs/tags/${latest.tag}`])
  if (!co.ok) {
    console.error(`[error] git checkout failed: ${co.out}`)
    process.exit(6)
  }
  const head = git(['rev-parse', '--short', 'HEAD']).out
  console.log(`[ok] Updated to ${latest.tag} (${head}). Run "npm install && npm run build" to finish.`)
}

main().catch((e) => {
  console.error(`[error] ${e.message}`)
  process.exit(1)
})
