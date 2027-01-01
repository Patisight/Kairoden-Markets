import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { ensureDir, readJson, writeJson } from './util'

export type DataRootMode = 'env' | 'pointer' | 'os-default'

export interface AppPaths {
  dataRoot: string
  dbPath: string
  brainPath: string
  backupsDir: string
  logsDir: string
  secretPath: string
  resourcesDir: string
  staticDir: string
  seedDir: string
  brainTemplateDir: string
}

export interface AppConfig {
  paths: AppPaths
  appVersion: string
  isDev: boolean
  devOrigin?: string
  dataMode?: DataRootMode
  defaultDataRoot?: string
  appDir?: string
}

export const DB_FILE_NAME = 'kairoden-markets.db'
const POINTER = 'data-location.json'

/**
 * Resolve the OS-standard personal data directory for Kairoden Markets.
 * Software code and personal runtime data are strictly separated so Git
 * updates or reinstalling new packages never overwrite user state.
 */
export function defaultDataRoot(appName = 'KairodenMarkets'): string {
  const envRoot = (process.env.KAIRODEN_MARKETS_HOME || '').trim()
  if (envRoot) return path.resolve(envRoot)
  const home = os.homedir()
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
    return path.join(appData, appName)
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', appName)
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), appName.toLowerCase().replace(/\s+/g, '-'))
}

/**
 * Three-tier personal data root resolution matching Kairoden Lab:
 *   1. Explicit env var `KAIRODEN_MARKETS_HOME` -> `env`
 *   2. `data-location.json` pointer inside `defaultRoot` -> `pointer`
 *   3. OS-standard user directory -> `os-default`
 */
export function resolveDataRootInfo(defaultRoot: string): { dataRoot: string; mode: DataRootMode } {
  const envRoot = (process.env.KAIRODEN_MARKETS_HOME || '').trim()
  if (envRoot) return { dataRoot: path.resolve(envRoot), mode: 'env' }
  const pointer = path.join(defaultRoot, POINTER)
  const cfg = readJson<{ dataRoot?: string }>(pointer, {})
  if (cfg.dataRoot && path.isAbsolute(cfg.dataRoot) && fs.existsSync(cfg.dataRoot)) {
    return { dataRoot: path.resolve(cfg.dataRoot), mode: 'pointer' }
  }
  return { dataRoot: path.resolve(defaultRoot), mode: 'os-default' }
}

export function resolveDataRoot(defaultRoot: string): string {
  return resolveDataRootInfo(defaultRoot).dataRoot
}

export function resolveDbPath(dataRoot: string): string {
  return path.join(dataRoot, DB_FILE_NAME)
}

/** Find the backup DB file inside a backup directory. */
export function findBackupDbFile(backupDir: string): string {
  const candidates = [
    path.join(backupDir, DB_FILE_NAME),
    path.join(backupDir, `${DB_FILE_NAME}.gz`)
  ]
  return candidates.find((p) => fs.existsSync(p)) || ''
}

export function createPaths(dataRoot: string, resourcesDir: string, staticDir: string): AppPaths {
  const root = ensureDir(dataRoot)
  const paths: AppPaths = {
    dataRoot: root,
    dbPath: resolveDbPath(root),
    brainPath: path.join(root, 'brain'),
    backupsDir: path.join(root, 'backups'),
    logsDir: path.join(root, 'logs'),
    secretPath: path.join(root, 'secret.key'),
    resourcesDir,
    staticDir,
    seedDir: path.join(resourcesDir, 'seed'),
    brainTemplateDir: path.join(resourcesDir, 'brain_template')
  }
  ensureDir(paths.backupsDir)
  ensureDir(paths.logsDir)
  ensureDir(path.dirname(paths.brainPath))
  return paths
}

export function writeDataRootPointer(defaultRoot: string, dataRoot: string): void {
  ensureDir(defaultRoot)
  writeJson(path.join(defaultRoot, POINTER), { dataRoot: path.resolve(dataRoot), updatedAt: new Date().toISOString() })
}

export function clearDataRootPointer(defaultRoot: string): void {
  const pointer = path.join(defaultRoot, POINTER)
  if (fs.existsSync(pointer)) fs.rmSync(pointer, { force: true })
}

export function projectResourcesDir(cwd = process.cwd()): string {
  return path.join(cwd, 'resources')
}
