import fs from 'node:fs'
import path from 'node:path'

const releaseDir = path.resolve(process.cwd(), 'release')
const apply = process.argv.includes('--apply')
const keep = Math.max(1, Number(process.argv.find((a) => a.startsWith('--keep='))?.split('=')[1] || 2))

if (!fs.existsSync(releaseDir)) {
  console.log('release/ 目录不存在，无需清理。')
  process.exit(0)
}

const entries = fs
  .readdirSync(releaseDir, { withFileTypes: true })
  .filter((d) => d.isFile() && /\.(exe|dmg|blockmap|zip|AppImage)$/i.test(d.name))
  .map((d) => {
    const full = path.join(releaseDir, d.name)
    const st = fs.statSync(full)
    return { name: d.name, full, mtime: st.mtimeMs, size: st.size }
  })

const groups = new Map()
for (const e of entries) {
  const key = e.name.endsWith('.exe') || e.name.endsWith('.exe.blockmap') ? 'win' : e.name.endsWith('.dmg') || e.name.endsWith('.dmg.blockmap') ? 'mac' : 'other'
  const base = e.name.replace(/\.blockmap$/i, '')
  if (!groups.has(key)) groups.set(key, new Map())
  const byBase = groups.get(key)
  if (!byBase.has(base)) byBase.set(base, [])
  byBase.get(base).push(e)
}

let reclaimBytes = 0
const toDelete = []
for (const [, byBase] of groups) {
  const sorted = [...byBase.entries()].sort((a, b) => Math.max(...b[1].map((x) => x.mtime)) - Math.max(...a[1].map((x) => x.mtime)))
  for (const [, files] of sorted.slice(keep)) {
    for (const f of files) {
      toDelete.push(f)
      reclaimBytes += f.size
    }
  }
}

if (!toDelete.length) {
  console.log(`release/ 已保持精简（每平台最多保留 ${keep} 个版本）。`)
  process.exit(0)
}

console.log(`${apply ? '正在清理' : '预览清理（加 --apply 执行）'} ${toDelete.length} 个旧安装包，预计释放 ${(reclaimBytes / 1024 / 1024).toFixed(1)} MB：`)
for (const f of toDelete) {
  console.log(`  - ${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)`)
  if (apply) fs.unlinkSync(f.full)
}
if (apply) console.log('清理完成。')
