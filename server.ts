import 'dotenv/config';
import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cleanupExpiredOperationalState,
  closeDb,
  getDb,
  getPgConnectionDetails,
  isTransientDbConnectionError,
  resetDbInitializationState,
  sanitizeHttpError,
} from './server/db.ts';
import {
  AI_STUDIO_FRAME_ANCESTORS,
  buildManagedPgBootstrapScript,
  findInstalledPgCtl,
  isAiStudioDevSandboxEnv,
  isCloudRunRuntimeEnv,
  isTrustedAiStudioPreviewRequest,
  shouldServeBuiltDist,
  shouldUseManagedPgBootstrap,
} from './server/pgBootstrap.ts';
import { resolveSessionMiddleware } from './server/auth.ts';
import { buildApiRouter } from './server/routes.ts';
import { seedDatabaseIfEmpty } from './server/seed.ts';
import { startDailyBackupScheduler, stopDailyBackupScheduler } from './server/services/backupService.ts';

const execFileAsync = promisify(execFile);

function getLanUrls(port: number): string[] {
  const ifaces = os.networkInterfaces();
  const urls: string[] = [`http://localhost:${port}`];
  const lanIps: string[] = [];
  for (const entries of Object.values(ifaces)) {
    for (const iface of entries || []) {
      if (iface.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.')) {
        lanIps.push(iface.address);
      }
    }
  }
  lanIps.sort((a, b) => {
    const aPrivate = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) ? 0 : 1;
    const bPrivate = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(b) ? 0 : 1;
    return aPrivate - bPrivate || a.localeCompare(b);
  });
  for (const ip of lanIps) {
    urls.push(`http://${ip}:${port}`);
  }
  return urls;
}

async function startServer() {
  const cfg = getPgConnectionDetails();
  const isDevSandbox = isAiStudioDevSandboxEnv();
  const isCloudRun = isCloudRunRuntimeEnv();
  const managedPg = shouldUseManagedPgBootstrap({ pgHost: cfg.host });

  let shuttingDown = false;
  let serverListening = false;
  let dbReadyForScheduler = false;
  let backgroundBootstrapStarted = false;

  const initializeDbAndServices = async () => {
    resetDbInitializationState();
    await getDb();
    await seedDatabaseIfEmpty();
    await cleanupExpiredOperationalState();
    dbReadyForScheduler = true;
    if (serverListening && !shuttingDown && process.env.NODE_ENV !== 'test') {
      startDailyBackupScheduler();
    }
  };

  const runBackgroundManagedPgBootstrap = () => {
    if (backgroundBootstrapStarted || shuttingDown) return;
    backgroundBootstrapStarted = true;
    void execFileAsync('bash', ['-c', buildManagedPgBootstrapScript(true, cfg)], { maxBuffer: 16 * 1024 * 1024 })
      .then(async () => {
        if (shuttingDown) return;
        await initializeDbAndServices();
        console.log('Managed PostgreSQL bootstrap complete.');
      })
      .catch((bootErr) => {
        console.error('Managed PostgreSQL bootstrap failed:', bootErr);
      });
  };

  const runBackgroundExternalDbRetry = () => {
    if (backgroundBootstrapStarted || shuttingDown) return;
    backgroundBootstrapStarted = true;
    void (async () => {
      const delays = [3000, 5000, 8000, 12000, 20000, 30000];
      let attempt = 0;
      while (!shuttingDown) {
        const waitMs = delays[Math.min(attempt, delays.length - 1)];
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        if (shuttingDown) return;
        try {
          await initializeDbAndServices();
          console.log('PostgreSQL connection established after startup retry.');
          return;
        } catch (retryErr) {
          console.warn('Waiting for PostgreSQL to accept connections:', (retryErr as Error).message);
        }
      }
    })();
  };

  const installedPgCtl = managedPg ? findInstalledPgCtl() : null;
  if (managedPg && installedPgCtl) {
    try {
      execFileSync('bash', ['-c', buildManagedPgBootstrapScript(false, cfg)], { stdio: 'inherit' });
    } catch (err) {
      console.warn('Container PostgreSQL pre-start warning:', (err as Error).message);
    }
  }

  if (managedPg && !installedPgCtl) {
    console.warn('PostgreSQL binary not installed yet; binding HTTP port immediately and bootstrapping in background...');
    runBackgroundManagedPgBootstrap();
  } else if (isCloudRun || isDevSandbox) {
    const initAttempt = initializeDbAndServices().catch((err) => {
      if (shuttingDown) return;
      if (managedPg) {
        console.warn('PostgreSQL unavailable at container startup; bootstrapping in background...');
        runBackgroundManagedPgBootstrap();
      } else if (isTransientDbConnectionError(err)) {
        console.warn('PostgreSQL temporarily unreachable at cloud startup; retrying in background...');
        runBackgroundExternalDbRetry();
      } else {
        console.error('Initial PostgreSQL setup error (continuing HTTP server in degraded mode):', (err as Error).message);
      }
    });
    await Promise.race([initAttempt, new Promise((resolve) => setTimeout(resolve, 1500))]);
  } else {
    await initializeDbAndServices();
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === 'true' || isCloudRun ? 1 : false);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (isTrustedAiStudioPreviewRequest(req)) {
      res.setHeader('Content-Security-Policy', `frame-ancestors ${AI_STUDIO_FRAME_ANCESTORS}`);
    } else {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    }
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.use(express.json({ limit: '12mb' }));
  app.use(cookieParser());
  app.use(resolveSessionMiddleware);

  app.use('/api', buildApiRouter());

  const distDir = path.resolve(process.cwd(), 'dist');
  const serveStaticDist = shouldServeBuiltDist({ distExists: fs.existsSync(distDir) });

  if (!serveStaticDist) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global sanitized JSON error handler (handles body-parser SyntaxError & middleware DB outages)
  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body' });
      return;
    }
    const sanitized = sanitizeHttpError(err);
    if (req.path.startsWith('/api')) {
      res.status(sanitized.status).json({ error: sanitized.message });
      return;
    }
    res.status(sanitized.status).type('text/plain').send(sanitized.message);
  });

  const rawEnvPort = Number(process.env.PORT || 3000);
  const PORT =
    process.env.NGINX_PORT && String(rawEnvPort) === String(process.env.NGINX_PORT)
      ? Number(process.env.DEFAULT_APP_PORT || 3000)
      : rawEnvPort;
  const HOST = process.env.BIND_HOST || '0.0.0.0';

  const cleanupTimer = setInterval(() => {
    void cleanupExpiredOperationalState();
  }, 6 * 60 * 60 * 1000);
  cleanupTimer.unref();

  const server = app.listen(PORT, HOST, () => {
    serverListening = true;
    if (dbReadyForScheduler && !shuttingDown && process.env.NODE_ENV !== 'test') {
      startDailyBackupScheduler();
    }
    console.log(`MediNest Pharmacy Management Server running on ${HOST}:${PORT}`);
    for (const u of getLanUrls(PORT)) {
      console.log(`  Access URL: ${u}`);
    }
  });

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(cleanupTimer);
    stopDailyBackupScheduler();
    console.log(`Received ${signal}; closing MediNest server and PostgreSQL connection pool...`);
    server.close(() => {
      closeDb()
        .catch(() => undefined)
        .finally(() => process.exit(0));
    });
    setTimeout(() => {
      closeDb()
        .catch(() => undefined)
        .finally(() => process.exit(0));
    }, 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection in MediNest server:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start MediNest server:', err);
  process.exit(1);
});
