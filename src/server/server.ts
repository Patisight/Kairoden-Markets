import express from 'express'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { AppConfig } from './config'
import { AppContext, createAppContext } from './context'
import { createCoreRouter } from './api/core'
import { createContentRouter } from './api/content'
import { createBrainRouter } from './api/brain'
import { createAgentRouter } from './api/agent'
import { createHeartbeatRouter, createSettingsRouter } from './api/settings'
import { createCognitiveRouter } from './api/cognitive'
import { BackupService } from './backup'

export interface RunningServer {
  app: express.Express
  server: http.Server
  ctx: AppContext
  port: number
  url: string
  close: () => Promise<void>
}

export async function createServer(config: AppConfig, opts: { port?: number } = {}): Promise<RunningServer> {
  const ctx = await createAppContext(config)
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', false)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!config.isDev) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' http://127.0.0.1:*; font-src 'self' data:; frame-ancestors 'none'"
      )
    }
    const origin = req.headers.origin || ''
    if (config.isDev && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end()
      return
    }
    next()
  })
  app.use('/api/brain/import/upload', express.json({ limit: '150mb' }))
  app.use(express.json({ limit: '40mb' }))
  app.use('/api', createCoreRouter(ctx))
  app.use('/api', createContentRouter(ctx))
  app.use('/api', createBrainRouter(ctx))
  app.use('/api', createAgentRouter(ctx))
  app.use('/api', createHeartbeatRouter(ctx))
  app.use('/api', createCognitiveRouter(ctx))
  app.use('/api', createSettingsRouter(ctx))
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '接口不存在' })
  })

  const staticDir = path.resolve(config.paths.staticDir)
  if (fs.existsSync(path.join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir, { index: false, maxAge: config.isDev ? 0 : '1h' }))
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next()
        return
      }
      if (req.path.startsWith('/api')) {
        next()
        return
      }
      res.sendFile(path.join(staticDir, 'index.html'))
    })
  } else {
    app.use((_req, res) => {
      res
        .status(200)
        .type('html')
        .send(
          '<html><head><meta charset="utf-8"><title>Kairoden Markets</title></head><body style="font-family:-apple-system;background:#0b0d10;color:#ddd;padding:40px"><h2>Kairoden Markets 数据服务已启动</h2><p>前端尚未构建。开发模式请使用 electron-vite；生产模式请先执行 npm run build。</p></body></html>'
        )
    })
  }

  app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err.message || '服务器内部错误'
    ctx.store.audit(null, 'api.error', { path: req.path, message: message.slice(0, 500) })
    if (res.headersSent) return
    res.status(400).json({ error: message })
  })

  const port = opts.port ?? Number(process.env.KAIRODEN_MARKETS_PORT || 0)
  const server = http.createServer(app)
  // Long-running research / red-team / parallel subagent SSE streams can exceed Node's 300s default requestTimeout.
  server.requestTimeout = 0
  server.timeout = 0
  server.keepAliveTimeout = 65_000
  server.headersTimeout = 66_000
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve())
    })
  } catch (err) {
    await ctx.stop().catch(() => {})
    throw err
  }
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  const url = `http://127.0.0.1:${actualPort}`
  ctx.heartbeat.startScheduler()
  ctx.intelRadar.startScheduler(() => (ctx.store.db.prepare('SELECT id FROM users ORDER BY id').all() as { id: number }[]).map((u) => u.id))
  ctx.storageMaintenance.startScheduler()
  const backups = new BackupService(ctx)
  backups.start()
  // Keep the equity curve current even when the app stays open across the close.
  const snapshotTimer = setInterval(() => {
    void ctx.trading.snapshotAll().catch(() => {
      /* never break the server because of one snapshot */
    })
  }, 10 * 60_000)
  snapshotTimer.unref()
  void ctx.trading.snapshotAll().catch(() => {
    /* startup snapshot is best effort */
  })
  ctx.store.audit(null, 'server.start', { port: actualPort, version: config.appVersion })

  return {
    app,
    server,
    ctx,
    port: actualPort,
    url,
    close: async () => {
      clearInterval(snapshotTimer)
      backups.stop()
      ctx.heartbeat.stopScheduler()
      ctx.intelRadar.stopScheduler()
      ctx.storageMaintenance.stopScheduler()
      server.closeAllConnections?.()
      await Promise.race([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 3000)
          timer.unref?.()
        })
      ])
      try {
        ctx.storageMaintenance.checkpointWal()
      } catch {
        /* best-effort final WAL checkpoint before closing the database */
      }
      await ctx.stop()
    }
  }
}
