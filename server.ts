import 'dotenv/config';
import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer as createViteServer } from 'vite';
import { cleanupExpiredOperationalState, closeDb, getDb, sanitizeHttpError } from './server/db.ts';
import { resolveSessionMiddleware } from './server/auth.ts';
import { buildApiRouter } from './server/routes.ts';
import { seedDatabaseIfEmpty } from './server/seed.ts';
import { startDailyBackupScheduler, stopDailyBackupScheduler } from './server/services/backupService.ts';

const execFileAsync = promisify(execFile);

const isAiStudioDevSandbox =
  process.env.NODE_ENV !== 'production' &&
  process.platform === 'linux' &&
  Boolean(process.env.CONTROL_PLANE_PORT && process.env.NGINX_PORT);

function buildSandboxPgBootstrapScript(installIfMissing: boolean): string {
  const dataDir = path.resolve(process.cwd(), 'data', 'pg15');
  const installStep = installIfMissing
    ? `if [ ! -x /usr/lib/postgresql/15/bin/pg_ctl ]; then
         DEBIAN_FRONTEND=noninteractive apt-get update -qq && \
         DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
           -o Dpkg::Options::="--path-exclude=/var/log/*" \
           -o Dpkg::Options::="--force-confdef" \
           -o Dpkg::Options::="--force-confold" \
           postgresql-15 postgresql-client-15 < /dev/null;
       fi`
    : '';
  return `set -e
${installStep}
if [ ! -x /usr/lib/postgresql/15/bin/pg_ctl ]; then exit 1; fi
id postgres >/dev/null 2>&1 || adduser --system --group --no-create-home --home /var/lib/postgresql --shell /bin/bash postgres
mkdir -p "${dataDir}" /var/run/postgresql /var/tmp/postgresql-logs
chown -R postgres:postgres "${dataDir}" /var/run/postgresql /var/tmp/postgresql-logs
chmod 700 "${dataDir}"
if [ ! -f "${dataDir}/PG_VERSION" ]; then
  su -s /bin/bash postgres -c "/usr/lib/postgresql/15/bin/initdb -D '${dataDir}' -U postgres -E UTF8 --locale=C.UTF-8 --auth-local=trust --auth-host=trust"
fi
if ! /usr/lib/postgresql/15/bin/pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
  su -s /bin/bash postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D '${dataDir}' -l /var/tmp/postgresql-logs/postgresql.log -o '-k /var/run/postgresql -h 127.0.0.1 -p 5432' start"
fi
/usr/lib/postgresql/15/bin/pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1
psql -h 127.0.0.1 -U postgres -d postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'medinest'" | grep -q 1 || \
  psql -h 127.0.0.1 -U postgres -d postgres -c "CREATE DATABASE medinest ENCODING 'UTF8';"
`;
}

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
  if (isAiStudioDevSandbox && fs.existsSync('/usr/lib/postgresql/15/bin/pg_ctl')) {
    try {
      execFileSync('bash', ['-c', buildSandboxPgBootstrapScript(false)], { stdio: 'inherit' });
    } catch (err) {
      console.warn('Dev sandbox PostgreSQL pre-start warning:', (err as Error).message);
    }
  }

  try {
    await getDb();
    await seedDatabaseIfEmpty();
    await cleanupExpiredOperationalState();
  } catch (err) {
    if (!isAiStudioDevSandbox) {
      throw err;
    }
    console.warn('PostgreSQL unavailable at dev sandbox startup; binding port and bootstrapping in background...');
    void execFileAsync('bash', ['-c', buildSandboxPgBootstrapScript(true)], { maxBuffer: 16 * 1024 * 1024 })
      .then(async () => {
        await getDb();
        await seedDatabaseIfEmpty();
        await cleanupExpiredOperationalState();
        console.log('Dev sandbox PostgreSQL bootstrap complete.');
      })
      .catch((bootErr) => {
        console.error('Dev sandbox PostgreSQL bootstrap failed:', bootErr);
      });
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.use(express.json({ limit: '12mb' }));
  app.use(cookieParser());
  app.use(resolveSessionMiddleware);

  app.use('/api', buildApiRouter());

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd || !fs.existsSync(distDir)) {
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

  if (process.env.NODE_ENV !== 'test') {
    startDailyBackupScheduler();
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`MediNest Pharmacy Management Server running on ${HOST}:${PORT}`);
    for (const u of getLanUrls(PORT)) {
      console.log(`  Access URL: ${u}`);
    }
  });

  let shuttingDown = false;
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
