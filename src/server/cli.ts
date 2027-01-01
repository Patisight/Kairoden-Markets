import fs from 'node:fs'
import path from 'node:path'
import { createServer } from './server'
import { createPaths, defaultDataRoot, resolveDataRootInfo } from './config'

function arg(name: string, fallback = ''): string {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  return fallback
}

const cwd = process.cwd()
const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')) as { version: string }
const defaultRoot = defaultDataRoot('KairodenMarkets')
const argData = arg('data', '')
const resolved = argData
  ? { dataRoot: path.resolve(argData), mode: 'env' as const }
  : resolveDataRootInfo(defaultRoot)
const resourcesDir = path.resolve(arg('resources', path.join(cwd, 'resources')))
const staticDir = path.resolve(arg('static', path.join(cwd, 'out/renderer')))
const port = Number(arg('port', process.env.KAIRODEN_MARKETS_PORT || '8010'))

const running = await createServer(
  {
    paths: createPaths(resolved.dataRoot, resourcesDir, staticDir),
    appVersion: pkg.version,
    isDev: true,
    devOrigin: 'http://localhost:5173',
    dataMode: resolved.mode,
    defaultDataRoot: defaultRoot,
    appDir: cwd
  },
  { port }
)

console.log(`[Kairoden Markets] version: ${pkg.version}`)
console.log(`[Kairoden Markets] app dir: ${cwd}`)
console.log(`[Kairoden Markets] data dir (${resolved.mode}): ${resolved.dataRoot}`)
console.log(`[Kairoden Markets] db: ${running.ctx.paths.dbPath}`)
console.log(`[Kairoden Markets] brain: ${running.ctx.brain.vaultPath}`)
console.log(`[Kairoden Markets] server: ${running.url}`)

const shutdown = async (): Promise<void> => {
  await running.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
