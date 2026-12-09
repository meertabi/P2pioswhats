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

  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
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

  const httpServer = http.createServer(app);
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
