import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApiRouter } from './server/routes.ts';
import { ensureCloudSqlHydrated } from './server/cloudSync.ts';
import { ensureCompanionProfile } from './server/companion.ts';
import { stopMeteredTurnUsagePoller } from './server/metered.ts';
import { resumeInterruptedTranslateJobsOnBoot } from './server/translate.ts';
import { attachWebSocketServer } from './server/ws.ts';
import { attachMikoVoiceServer } from './server/mikoVoice.ts';

import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import {
  createLimiter,
  extractClientIp,
  getSessionUserIdFast,
  getTrustProxyHops,
  isBanned,
  isUnderAttack,
  recordSecurityBlock,
  sendRateLimit429,
  strike,
} from './server/security.ts';

async function startServer() {
  // Apply any persisted admin secret overrides from local SQLite
  applyAdminSecretOverrides();

  void ensureCloudSqlHydrated()
    .catch((err) => {
      console.warn('[startup] Cloud SQL hydration warning:', err instanceof Error ? err.message : err);
    })
    .then(() => {
      // Re-apply admin secret overrides so hydrated Cloud SQL values win
      applyAdminSecretOverrides();
      return ensureCompanionProfile().catch((err) => {
        console.warn('[startup] Companion profile warning:', err instanceof Error ? err.message : err);
      });
    })
    .then(() =>
      resumeInterruptedTranslateJobsOnBoot().catch((err) => {
        console.warn('[startup] Translate resume warning:', err instanceof Error ? err.message : err);
      })
    );

  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.resolve(distDir, 'index.html'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.npm_lifecycle_event === 'start' && hasBuiltDist);

  app.set('trust proxy', getTrustProxyHops());

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // 2a. Temporary ban gate (checked before JSON parsing or API router)
  app.use((req, res, next) => {
    const ip = extractClientIp(req);
    const bannedSec = isBanned(ip);
    if (bannedSec > 0) {
      sendRateLimit429(res, bannedSec);
      return;
    }
    next();
  });

  // 2b. Cheap request sanity checks before body parsing
  const MAX_NON_UPLOAD_BODY_BYTES = 2 * 1024 * 1024;
  const isLargeUploadRoute = (urlPath: string): boolean => {
    const cleanPath = urlPath.length > 1 ? urlPath.replace(/\/+$/, '') : urlPath;
    return (
      cleanPath.startsWith('/api/attachments/upload/') ||
      cleanPath === '/api/attachments/upload' ||
      cleanPath.startsWith('/api/khuljasimsim/releases/') ||
      cleanPath === '/api/khuljasimsim/exclusives' ||
      cleanPath.startsWith('/api/khuljasimsim/exclusives/') ||
      cleanPath === '/api/translate/upload' ||
      cleanPath === '/api/profile/avatar'
    );
  };

  app.use((req, res, next) => {
    const ip = extractClientIp(req);
    if (req.originalUrl.length > 4096) {
      strike(ip, 2);
      recordSecurityBlock('malformed', ip);
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }
    if (req.rawHeaders.length > 200 || Object.keys(req.headers).length > 100) {
      strike(ip, 2);
      recordSecurityBlock('malformed', ip);
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }
    if (req.headers['content-length'] !== undefined && !isLargeUploadRoute(req.path)) {
      const contentLen = Number(req.headers['content-length']);
      if (!Number.isFinite(contentLen) || contentLen < 0 || contentLen > MAX_NON_UPLOAD_BODY_BYTES) {
        strike(ip, 2);
        recordSecurityBlock('malformed', ip);
        res.status(400).json({ error: 'Request payload is too large.' });
        return;
      }
    }
    next();
  });

  // 2c. Global API rate limiter (userId-keyed for logged-in CGNAT safety, IP-keyed for anonymous)
  const globalUserApiLimiter = createLimiter({
    name: 'global_api_user',
    capacity: 240,
    refillPerSec: 6,
  });
  const globalAnonApiLimiter = createLimiter({
    name: 'global_api_anon',
    capacity: 120,
    refillPerSec: 3,
  });
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' && req.path === '/health') {
      next();
      return;
    }
    if (req.method === 'PUT' && /^\/attachments\/upload\/[^/]+\/chunk$/.test(req.path)) {
      next();
      return;
    }
    if (/^\/khuljasimsim\/releases\/[^/]+\/chunk(\/|$)/.test(req.path)) {
      next();
      return;
    }

    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
    if (userId) {
      const hit = globalUserApiLimiter.take(`u:${userId}`, 1);
      if (!hit.ok) {
        recordSecurityBlock('429', ip);
        sendRateLimit429(res, hit.retryAfterSec);
        return;
      }
    } else {
      const cost = isUnderAttack() ? 2 : 1;
      const hit = globalAnonApiLimiter.take(`ip:${ip}`, cost);
      if (!hit.ok) {
        strike(ip, 1);
        recordSecurityBlock('429', ip);
        sendRateLimit429(res, hit.retryAfterSec);
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use('/api/admin', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });
  app.use('/api', createApiRouter());
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });
  app.use('/admin', (_req, res) => {
    res.status(404).type('text/plain').send('Not Found');
  });

  // Protect large static 3D buddy .glb egress quota (300/10min anon, 150 under attack, per-userId when logged in)
  const buddyGlbLimiter = createLimiter({
    name: 'buddy_glb',
    capacity: 300,
    refillPerSec: 300 / (10 * 60),
  });
  app.get(['/buddy/models/:file', '/buddy/*.glb'], (req, res, next) => {
    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
    const key = userId ? `u:${userId}` : `ip:${ip}`;
    const cost = !userId && isUnderAttack() ? 2 : 1;
    const hit = buddyGlbLimiter.take(key, cost);
    if (!hit.ok) {
      if (!userId) {
        strike(ip, 1);
      }
      recordSecurityBlock('429', ip);
      sendRateLimit429(res, hit.retryAfterSec);
      return;
    }
    next();
  });

  const httpServer = http.createServer(app);
  httpServer.headersTimeout = 20_000;
  httpServer.requestTimeout = 300_000;
  httpServer.keepAliveTimeout = 65_000;
  httpServer.maxHeadersCount = 100;
  attachWebSocketServer(httpServer);
  attachMikoVoiceServer(httpServer);

  const serveBuiltDist = () => {
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  };

  if (!isProd) {
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer, path: '/__vite_hmr' },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (err) {
      if (hasBuiltDist) {
        console.warn('[startup] Vite unavailable; falling back to built dist/ assets.');
        serveBuiltDist();
      } else {
        throw err;
      }
    }
  } else {
    serveBuiltDist();
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled server error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error.' });
    }
  });

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`p2p chats server running on http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    stopMeteredTurnUsagePoller();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
