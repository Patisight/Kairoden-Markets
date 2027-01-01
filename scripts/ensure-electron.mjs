#!/usr/bin/env node
/**
 * Ensure the local Electron desktop runtime binary is installed and matches
 * `node_modules/electron/package.json`. Some Electron releases omit `postinstall`,
 * so fresh `git clone && npm ci` checkouts need this before launching the app.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const electronPkgPath = path.join(ROOT, 'node_modules/electron/package.json')
if (!fs.existsSync(electronPkgPath)) {
  console.error('[ensure-electron] node_modules/electron not found. Run "npm install" first.')
  process.exit(1)
}

const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf8'))
const expectedVer = String(electronPkg.version || '').replace(/^v/, '')
const distDir = path.join(ROOT, 'node_modules/electron/dist')
const versionFile = path.join(distDir, 'version')
const pathFile = path.join(ROOT, 'node_modules/electron/path.txt')

function isReady() {
  try {
    const installedVer = fs.readFileSync(versionFile, 'utf8').trim().replace(/^v/, '')
    const relExe = fs.readFileSync(pathFile, 'utf8').trim()
    if (!relExe || installedVer !== expectedVer) return false
    return fs.existsSync(path.join(distDir, relExe))
  } catch {
    return false
  }
}

if (isReady()) {
  console.log(`[ensure-electron] Electron v${expectedVer} desktop runtime ready.`)
  process.exit(0)
}

const installScript = path.join(ROOT, 'node_modules/electron/install.js')
const hasCustomMirror = Boolean(process.env.ELECTRON_MIRROR || process.env.npm_config_electron_mirror)

console.log(`[ensure-electron] Installing Electron v${expectedVer} desktop runtime...`)
let res = spawnSync(process.execPath, [installScript], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
  timeout: 90_000
})

if (res.status !== 0 && !hasCustomMirror) {
  console.warn('[ensure-electron] Default download failed or timed out; retrying via npmmirror...')
  res = spawnSync(process.execPath, [installScript], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/' },
    timeout: 180_000
  })
}

if (!isReady()) {
  console.error(
    '[ensure-electron] Failed to prepare Electron runtime. Try setting ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ and re-running.'
  )
  process.exit(res.status || 1)
}
console.log(`[ensure-electron] Electron v${expectedVer} installed successfully.`)
