import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const target = (process.argv[2] || 'electron').toLowerCase()
if (target !== 'node' && target !== 'electron') {
  console.error('Usage: node scripts/sqlite-abi.mjs <node|electron>')
  process.exit(1)
}

if (process.platform !== 'win32') {
  // Non-Windows builds use standard electron-rebuild / native toolchain
  process.exit(0)
}

const root = process.cwd()
const sqlitePkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/better-sqlite3/package.json'), 'utf8'))
const sqliteVer = sqlitePkg.version
const dest = path.join(root, 'node_modules/better-sqlite3/build/Release/better_sqlite3.node')
const cacheDir = path.join(root, '.cache/better-sqlite3')
fs.mkdirSync(cacheDir, { recursive: true })

let abi
let label
if (target === 'node') {
  abi = process.versions.modules
  label = `node-v${abi}`
} else {
  const abiFile = path.join(root, 'node_modules/electron/abi_version')
  abi = fs.readFileSync(abiFile, 'utf8').trim()
  label = `electron-v${abi}`
}

const cachedNode = path.join(cacheDir, `better_sqlite3-${sqliteVer}-${label}-win32-${process.arch}.node`)
const metaFile = path.join(cacheDir, 'active-abi.txt')

if (!fs.existsSync(cachedNode)) {
  const asset = `better-sqlite3-v${sqliteVer}-${label}-win32-${process.arch}.tar.gz`
  const tgz = path.join(cacheDir, asset)
  if (!fs.existsSync(tgz)) {
    const url = `https://github.com/WiseLibs/better-sqlite3/releases/download/v${sqliteVer}/${asset}`
    console.log(`[sqlite-abi] Downloading ${url} ...`)
    const res = await fetch(url)
    if (!res.ok) {
      throw new Error(`Failed to download prebuild ${asset}: HTTP ${res.status}`)
    }
    const buf = Buffer.from(await res.arrayBuffer())
    fs.writeFileSync(tgz, buf)
  }
  const tmp = path.join(cacheDir, `extract-${label}`)
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(tmp, { recursive: true })
  execFileSync('tar', ['-xzf', tgz, '-C', tmp], { stdio: 'inherit' })
  const extracted = path.join(tmp, 'build/Release/better_sqlite3.node')
  if (!fs.existsSync(extracted)) throw new Error(`Missing better_sqlite3.node inside ${asset}`)
  fs.copyFileSync(extracted, cachedNode)
  fs.rmSync(tmp, { recursive: true, force: true })
}

fs.mkdirSync(path.dirname(dest), { recursive: true })
fs.copyFileSync(cachedNode, dest)
fs.writeFileSync(metaFile, `${label}\n`, 'utf8')
console.log(`[sqlite-abi] Active better_sqlite3.node -> ${label} (${sqliteVer})`)
