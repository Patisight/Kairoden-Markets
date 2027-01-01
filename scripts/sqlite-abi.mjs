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

async function downloadPrebuild(urls, outPath) {
  let lastErr = null
  for (const url of urls) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        console.log(`[sqlite-abi] Downloading ${url} (attempt ${attempt}) ...`)
        const res = await fetch(url, { signal: AbortSignal.timeout(45_000) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length < 10_000) throw new Error(`Truncated archive (${buf.length} bytes)`)
        fs.writeFileSync(outPath, buf)
        return
      } catch (e) {
        lastErr = e
        console.warn(`[sqlite-abi] Download failed (${e.message}), trying next source...`)
      }
    }
  }
  throw lastErr || new Error('All prebuild download sources failed')
}

if (!fs.existsSync(cachedNode)) {
  const asset = `better-sqlite3-v${sqliteVer}-${label}-win32-${process.arch}.tar.gz`
  const tgz = path.join(cacheDir, asset)
  if (!fs.existsSync(tgz)) {
    const urls = [
      `https://github.com/WiseLibs/better-sqlite3/releases/download/v${sqliteVer}/${asset}`,
      `https://registry.npmmirror.com/-/binary/better-sqlite3/v${sqliteVer}/${asset}`
    ]
    await downloadPrebuild(urls, tgz)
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
