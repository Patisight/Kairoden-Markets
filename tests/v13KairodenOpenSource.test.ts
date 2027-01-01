import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clearDataRootPointer,
  DB_FILE_NAME,
  resolveDataRootInfo,
  resolveDbPath,
  writeDataRootPointer
} from '../src/server/config'
import { Store } from '../src/server/db'
import { BrainService } from '../src/server/brain'
import { providerPresets, ProviderService } from '../src/server/providers'
import {
  checkForUpdates,
  compareSemver,
  isAllowedAssetUrl,
  isPrerelease,
  isSafeWindowsInstallerName,
  parseGitHubRepo,
  parseSha256Sums,
  validateUpdatePlan
} from '../src/server/updater'

const ROOT = process.cwd()

function tmp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `km-oss-${name}-`))
}

describe('Kairoden Markets open-source & governance suite', () => {
  it('separates software from user data with env > pointer > os-default precedence', () => {
    const base = tmp('data-root')
    const defDir = path.join(base, 'default')
    const ptrDir = path.join(base, 'pointer')
    const envDir = path.join(base, 'env')
    fs.mkdirSync(defDir, { recursive: true })
    fs.mkdirSync(ptrDir, { recursive: true })
    fs.mkdirSync(envDir, { recursive: true })

    const prevK = process.env.KAIRODEN_MARKETS_HOME
    delete process.env.KAIRODEN_MARKETS_HOME
    try {
      expect(resolveDataRootInfo(defDir)).toEqual({ dataRoot: path.resolve(defDir), mode: 'os-default' })
      writeDataRootPointer(defDir, ptrDir)
      expect(resolveDataRootInfo(defDir)).toEqual({ dataRoot: path.resolve(ptrDir), mode: 'pointer' })
      process.env.KAIRODEN_MARKETS_HOME = envDir
      expect(resolveDataRootInfo(defDir)).toEqual({ dataRoot: path.resolve(envDir), mode: 'env' })
      clearDataRootPointer(defDir)
      delete process.env.KAIRODEN_MARKETS_HOME
      expect(resolveDataRootInfo(defDir).mode).toBe('os-default')
    } finally {
      if (prevK !== undefined) process.env.KAIRODEN_MARKETS_HOME = prevK
      else delete process.env.KAIRODEN_MARKETS_HOME
    }
  })

  it('uses kairoden-markets.db as the sole clean database filename', () => {
    const fresh = tmp('db-fresh')
    expect(resolveDbPath(fresh)).toBe(path.join(fresh, DB_FILE_NAME))
  })

  it('enforces MITNC-1.0 provider hygiene with no built-in Anthropic/Claude preset', () => {
    const presets = providerPresets()
    expect(presets.length).toBeGreaterThanOrEqual(3)
    for (const p of presets) {
      expect(p.id.toLowerCase()).not.toContain('anthropic')
      expect(p.name.toLowerCase()).not.toContain('anthropic')
      expect(p.protocol).toBe('openai')
      for (const m of p.models) {
        expect(m.id.toLowerCase()).not.toContain('claude')
      }
    }
    const dir = tmp('provider')
    const store = new Store(path.join(dir, DB_FILE_NAME))
    const svc = new ProviderService(store, 'test-secret')
    const added = svc.add({
      name: 'Local Ollama',
      preset: 'custom',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3:8b'
    })
    expect(added.protocol).toBe('openai')
    store.close()
  })

  it('verifies scrubbed brain_template root-manifest.json integrity', () => {
    const dir = tmp('root-verify')
    const store = new Store(path.join(dir, DB_FILE_NAME))
    const brain = new BrainService(store, {
      vaultPath: path.join(dir, 'brain'),
      backupsDir: path.join(dir, 'backups'),
      templateDir: path.join(ROOT, 'resources/brain_template')
    })
    const init = brain.init()
    expect(init.rootVersion).toBe('6')
    expect(brain.verifyRoot()).toBe(false)
    store.close()
  })

  it('enforces channel isolation and semver ordering in the remote updater', async () => {
    expect(isPrerelease('v0.1.0-beta.1')).toBe(true)
    expect(isPrerelease('v0.1.0')).toBe(false)
    expect(compareSemver('0.1.0-alpha.1', '0.1.0-beta.1')).toBe(-1)
    expect(compareSemver('0.1.0-beta.1', '0.1.0-rc.1')).toBe(-1)
    expect(compareSemver('0.1.0-rc.1', '0.1.0')).toBe(-1)
    expect(parseGitHubRepo('https://github.com/Patisight/Kairoden-Markets.git')).toBe('Patisight/Kairoden-Markets')

    const mockFetch = async () =>
      new Response(
        JSON.stringify([
          { tag_name: 'v0.2.0-beta.1', prerelease: true, draft: false, html_url: 'https://example.com/beta', assets: [] },
          { tag_name: 'v0.1.5', prerelease: false, draft: false, html_url: 'https://example.com/stable', assets: [] }
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    const stableRes = await checkForUpdates({
      currentVersion: '0.1.0-beta.1',
      channel: 'stable',
      appDir: tmp('not-git'),
      configuredRepo: 'Patisight/Kairoden-Markets',
      fetchImpl: mockFetch as typeof fetch
    })
    expect(stableRes.ok).toBe(true)
    expect(stableRes.plan?.targetTag).toBe('v0.1.5')
    expect(validateUpdatePlan(stableRes.plan, { expectedRepo: 'Patisight/Kairoden-Markets', expectedChannel: 'stable' }).ok).toBe(true)

    const betaRes = await checkForUpdates({
      currentVersion: '0.1.0-beta.1',
      channel: 'beta',
      appDir: tmp('not-git-beta'),
      configuredRepo: 'Patisight/Kairoden-Markets',
      fetchImpl: mockFetch as typeof fetch
    })
    expect(betaRes.ok).toBe(true)
    expect(betaRes.plan?.targetTag).toBe('v0.2.0-beta.1')
    expect(
      validateUpdatePlan(betaRes.plan, { expectedRepo: 'Patisight/Kairoden-Markets', expectedChannel: 'stable' }).ok
    ).toBe(false)
    expect(
      validateUpdatePlan(betaRes.plan, { expectedRepo: 'Other/Repo', expectedChannel: 'beta' }).ok
    ).toBe(false)
  })

  it('validates Windows installer asset allowlists and SHA256SUMS.txt parsing', async () => {
    const fakeHash = 'a'.repeat(64)
    expect(parseSha256Sums(`${fakeHash}  Kairoden-Markets-Setup-0.1.0-beta.2.exe\n`)).toEqual({
      'kairoden-markets-setup-0.1.0-beta.2.exe': fakeHash
    })
    expect(isAllowedAssetUrl('https://github.com/Patisight/Kairoden-Markets/releases/download/v0.1.0-beta.2/Kairoden-Markets-Setup-0.1.0-beta.2.exe')).toBe(true)
    expect(isAllowedAssetUrl('http://github.com/evil.exe')).toBe(false)
    expect(isAllowedAssetUrl('https://evil.example.com/Kairoden-Markets-Setup-0.1.0-beta.2.exe')).toBe(false)
    expect(isSafeWindowsInstallerName('Kairoden-Markets-Setup-0.1.0-beta.2.exe')).toBe(true)
    expect(isSafeWindowsInstallerName('../evil.exe')).toBe(false)
    expect(isSafeWindowsInstallerName('other-app.exe')).toBe(false)

    const exeUrl = 'https://github.com/Patisight/Kairoden-Markets/releases/download/v0.1.0-beta.2/Kairoden-Markets-Setup-0.1.0-beta.2.exe'
    const sumUrl = 'https://github.com/Patisight/Kairoden-Markets/releases/download/v0.1.0-beta.2/SHA256SUMS.txt'
    const mockFetch = async (input: unknown) => {
      const u = String(input)
      if (u === sumUrl) {
        return new Response(`${fakeHash}  Kairoden-Markets-Setup-0.1.0-beta.2.exe\n`, { status: 200 })
      }
      return new Response(
        JSON.stringify([
          {
            tag_name: 'v0.1.0-beta.2',
            prerelease: true,
            draft: false,
            html_url: 'https://github.com/Patisight/Kairoden-Markets/releases/tag/v0.1.0-beta.2',
            assets: [
              { name: 'Kairoden-Markets-Setup-0.1.0-beta.2.exe', size: 123456, browser_download_url: exeUrl },
              { name: 'SHA256SUMS.txt', size: 120, browser_download_url: sumUrl }
            ]
          }
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const winRes = await checkForUpdates({
      currentVersion: '0.1.0-beta.1',
      channel: 'beta',
      platform: 'win32',
      appDir: tmp('not-git-win'),
      configuredRepo: 'Patisight/Kairoden-Markets',
      fetchImpl: mockFetch as typeof fetch
    })
    expect(winRes.plan?.installerAssetUrl).toBe(exeUrl)
    expect(winRes.plan?.installerSha256).toBe(fakeHash)

    const macRes = await checkForUpdates({
      currentVersion: '0.1.0-beta.1',
      channel: 'beta',
      platform: 'darwin',
      appDir: tmp('not-git-mac'),
      configuredRepo: 'Patisight/Kairoden-Markets',
      fetchImpl: mockFetch as typeof fetch
    })
    expect(macRes.plan?.installerAssetUrl).toBe('')
  })
})
