import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { NextFunction, Request, Response } from 'express'
import { Store } from './db'
import { nowIso, randomToken } from './util'

export interface AuthUser {
  id: number
  username: string
  displayName: string
  role: 'admin' | 'user'
  tokenVersion: number
}

export interface AuthedRequest extends Request {
  user?: AuthUser
}

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEYLEN = 64

export function hashPassword(password: string): string {
  if (!password || password.length < 6) throw new Error('密码至少 6 位')
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${hash.toString('hex')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [algo, n, r, p, salt, expected] = stored.split('$')
    if (algo !== 'scrypt' || !salt || !expected) return false
    const actual = crypto.scryptSync(password, salt, Buffer.from(expected, 'hex').length, {
      N: Number(n),
      r: Number(r),
      p: Number(p)
    })
    const exp = Buffer.from(expected, 'hex')
    return actual.length === exp.length && crypto.timingSafeEqual(actual, exp)
  } catch {
    return false
  }
}

export function loadSecret(file: string): string {
  try {
    const s = fs.readFileSync(file, 'utf8').trim()
    if (s.length >= 32) return s
  } catch {
    /* generate */
  }
  const secret = randomToken(48)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, secret, { mode: 0o600 })
  return secret
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function fromB64url(input: string): Buffer {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

export interface TokenPayload {
  sub: number
  role: string
  tv: number
  exp: number
  iat: number
}

export function signToken(
  user: { id: number; role: string; tokenVersion: number },
  secret: string,
  days = 7
): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const now = Math.floor(Date.now() / 1000)
  const payload = b64url(
    JSON.stringify({ sub: user.id, role: user.role, tv: user.tokenVersion, iat: now, exp: now + days * 86400 })
  )
  const sig = b64url(crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest())
  return `${header}.${payload}.${sig}`
}

export function verifyToken(token: string, secret: string): TokenPayload | null {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const [h, p, s] = parts
    if (!h || !p || !s) return null
    const header = JSON.parse(fromB64url(h).toString('utf8')) as { alg?: unknown }
    if (!header || header.alg !== 'HS256') return null
    const expected = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest()
    const actual = fromB64url(s)
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null
    const payload = JSON.parse(fromB64url(p).toString('utf8')) as TokenPayload
    if (
      !payload ||
      typeof payload.sub !== 'number' ||
      !Number.isFinite(payload.sub) ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp < Math.floor(Date.now() / 1000)
    ) {
      return null
    }
    return payload
  } catch {
    return null
  }
}

export function findUser(store: Store, id: number): AuthUser | null {
  const row = store.db
    .prepare('SELECT id, username, display_name, role, status, token_version FROM users WHERE id = ?')
    .get(id) as
    | { id: number; username: string; display_name: string; role: string; status: string; token_version: number }
    | undefined
  if (!row || row.status !== 'active') return null
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role === 'admin' ? 'admin' : 'user',
    tokenVersion: row.token_version
  }
}

export function makeAuthMiddleware(store: Store, secret: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const header = req.headers.authorization || ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : ''
    const payload = token ? verifyToken(token, secret) : null
    if (!payload) {
      res.status(401).json({ error: '未登录或登录已过期', code: 'UNAUTHORIZED' })
      return
    }
    const user = findUser(store, payload.sub)
    if (!user || user.tokenVersion !== payload.tv) {
      res.status(401).json({ error: '登录已失效，请重新登录', code: 'UNAUTHORIZED' })
      return
    }
    req.user = user
    next()
  }
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: '需要管理员权限', code: 'FORBIDDEN' })
    return
  }
  next()
}

export function createUser(
  store: Store,
  input: { username: string; password: string; displayName?: string; role?: 'admin' | 'user' }
): AuthUser {
  const username = input.username.trim()
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) throw new Error('用户名需为 3-32 位字母、数字、下划线')
  if (!input.password || input.password.length < 6) throw new Error('密码至少 6 位')
  const exists = store.db.prepare('SELECT id FROM users WHERE username = ?').get(username)
  if (exists) throw new Error('用户名已存在')
  const role = input.role || 'user'
  const res = store.db
    .prepare(
      'INSERT INTO users (username, password_hash, display_name, role, status, token_version, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)'
    )
    .run(username, hashPassword(input.password), input.displayName?.trim() || username, role, 'active', nowIso())
  const user = findUser(store, Number(res.lastInsertRowid))!
  store.audit(user.id, 'user.create', { username, role })
  return user
}

export function login(
  store: Store,
  username: string,
  password: string,
  secret: string,
  days = 365
): { token: string; user: AuthUser } {
  const row = store.db
    .prepare('SELECT id, password_hash, status FROM users WHERE username = ?')
    .get(username.trim()) as { id: number; password_hash: string; status: string } | undefined
  if (!row || !verifyPassword(password, row.password_hash)) throw new Error('用户名或密码错误')
  if (row.status !== 'active') throw new Error('账户已被停用')
  const user = findUser(store, row.id)!
  store.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), user.id)
  store.audit(user.id, 'user.login', { username })
  return { token: signToken(user, secret, Math.max(1, Math.min(3650, days))), user }
}
