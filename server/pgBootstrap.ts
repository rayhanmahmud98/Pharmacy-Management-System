import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, isLocalPgHost, type PgConnectionDetails } from './db.ts';

export function isAiStudioDevSandboxEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  return (
    platform === 'linux' &&
    env.NODE_ENV !== 'production' &&
    Boolean(env.CONTROL_PLANE_PORT && env.NGINX_PORT)
  );
}

export function isCloudRunRuntimeEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === 'linux' && Boolean(env.K_SERVICE) && !isAiStudioDevSandboxEnv(env, platform);
}

export function shouldUseManagedPgBootstrap(options: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  pgHost: string;
}): boolean {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== 'linux') return false;
  if (!isAiStudioDevSandboxEnv(env, platform) && !env.K_SERVICE) {
    return false;
  }
  return isLocalPgHost(options.pgHost);
}

export function shouldServeBuiltDist(options: {
  env?: NodeJS.ProcessEnv;
  distExists: boolean;
  platform?: NodeJS.Platform;
}): boolean {
  if (!options.distExists) return false;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (env.NODE_ENV === 'production') return true;
  // In Cloud Run production containers (K_SERVICE without dev sandbox control plane), serve built dist/
  return Boolean(env.K_SERVICE) && !isAiStudioDevSandboxEnv(env, platform);
}

export const AI_STUDIO_FRAME_ANCESTORS = [
  "'self'",
  'https://aistudio.google.com',
  'https://makersuite.google.com',
  'https://aistudio.corp.google.com',
  'https://aistudio-prod.corp.google.com',
  'https://aistudio-preprod.corp.google.com',
  'https://aistudio-staging.corp.google.com',
  'https://aistudio-autopush.corp.google.com',
  'https://aistudio-dev.corp.google.com',
  'https://aistudio-internal.corp.google.com',
  'https://aistudio-preprod-internal.corp.google.com',
  'https://aistudio-staging-internal.corp.google.com',
  'https://aistudio-autopush-internal.corp.google.com',
  'https://aistudio-dev-internal.corp.google.com',
  'https://localhost.corp.google.com:26001',
].join(' ');

export function getTrustedAiStudioPreviewHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const hosts = new Set<string>();
  const addHost = (raw: string | undefined) => {
    if (!raw) return;
    const hostname = raw.trim().toLowerCase().replace(/:\d+$/, '');
    if (hostname && hostname !== '*' && !hostname.startsWith('.')) {
      hosts.add(hostname);
    }
  };

  if (env.APP_URL) {
    try {
      const hostname = new URL(env.APP_URL).hostname.toLowerCase();
      addHost(hostname);
      if (/^ais-dev-.+\.run\.app$/.test(hostname)) {
        addHost(hostname.replace(/^ais-dev-/, 'ais-pre-'));
      }
    } catch {
      // Ignore invalid APP_URL
    }
  }

  if (env.NG_ALLOWED_HOSTS) {
    for (const entry of env.NG_ALLOWED_HOSTS.split(',')) {
      addHost(entry);
    }
  }

  return hosts;
}

export function isTrustedAiStudioPreviewHost(
  rawHost: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!rawHost) return false;
  const first = rawHost.split(',')[0]?.trim().toLowerCase() || '';
  const hostname = first.replace(/:\d+$/, '');
  if (!hostname) return false;

  const allowed = getTrustedAiStudioPreviewHosts(env);
  if (allowed.has(hostname)) return true;

  const serviceName = env.K_SERVICE?.trim().toLowerCase();
  if (serviceName && hostname.startsWith(`${serviceName}-`) && hostname.endsWith('.run.app')) {
    return true;
  }

  return false;
}

export interface PreviewRequestLike {
  secure?: boolean;
  get(name: string): string | undefined;
}

export function isTrustedAiStudioPreviewRequest(
  req: PreviewRequestLike,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!isAiStudioDevSandboxEnv(env, platform) && !isCloudRunRuntimeEnv(env, platform)) {
    return false;
  }
  const forwardedProto = (req.get('x-forwarded-proto') || '').split(',')[0]?.trim().toLowerCase();
  const isHttps = Boolean(req.secure || forwardedProto === 'https');
  if (!isHttps) {
    return false;
  }
  const effectiveHost = req.get('x-forwarded-host') || req.get('host');
  return isTrustedAiStudioPreviewHost(effectiveHost, env);
}

export function getSessionCookieOptions(
  req: PreviewRequestLike,
  maxAgeMs?: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): {
  httpOnly: boolean;
  sameSite: 'lax' | 'none';
  secure: boolean;
  path: string;
  maxAge?: number;
} {
  const isPreview = isTrustedAiStudioPreviewRequest(req, env, platform);
  const isHttps = Boolean(req.secure || env.COOKIE_SECURE === 'true');
  return {
    httpOnly: true,
    sameSite: isPreview ? 'none' : 'lax',
    secure: isPreview ? true : isHttps,
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function findInstalledPgCtl(): string | null {
  const base = '/usr/lib/postgresql';
  if (!fs.existsSync(base)) return null;
  try {
    const versions = fs
      .readdirSync(base)
      .filter((entry) => /^\d+(\.\d+)?$/.test(entry))
      .sort((a, b) => Number.parseFloat(b) - Number.parseFloat(a));
    for (const ver of versions) {
      const candidate = path.join(base, ver, 'bin', 'pg_ctl');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function assertSafePgIdentifier(value: string, label: string): string {
  const trimmed = value.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/.test(trimmed)) {
    throw new Error(`Unsafe PostgreSQL ${label} identifier: ${trimmed}`);
  }
  return trimmed;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildManagedPgBootstrapScript(
  installIfMissing: boolean,
  cfg: Pick<PgConnectionDetails, 'port' | 'database' | 'user'>,
  dataDirBase: string = DATA_DIR
): string {
  const pgPort = Number.isInteger(cfg.port) && cfg.port >= 1 && cfg.port <= 65535 ? cfg.port : 5432;
  const pgDatabase = assertSafePgIdentifier(cfg.database || 'medinest', 'database');
  const pgUser = assertSafePgIdentifier(cfg.user || 'postgres', 'user');
  const resolvedBase = path.resolve(dataDirBase);
  const quotedBase = shellSingleQuote(resolvedBase);

  const installStep = installIfMissing
    ? `if [ -z "$PG_CTL" ]; then
         if [ "$(id -u)" -ne 0 ]; then
           echo "PostgreSQL binary not found and container is not root (uid=$(id -u)); cannot install via apt-get." >&2
           exit 1
         fi
         DEBIAN_FRONTEND=noninteractive apt-get update -qq && (
           DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends -o Dpkg::Options::="--path-exclude=/var/log/*" -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" postgresql-15 postgresql-client-15 < /dev/null ||
           DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends -o Dpkg::Options::="--path-exclude=/var/log/*" -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" postgresql postgresql-client < /dev/null
         );
         PG_CTL="$(find_pg_ctl)"
       fi`
    : '';

  const ensureRoleStep =
    pgUser !== 'postgres'
      ? `"$PG_BIN/psql" -h 127.0.0.1 -p ${pgPort} -U postgres -d postgres -tc "SELECT 1 FROM pg_roles WHERE rolname = '${pgUser}'" | grep -q 1 || \\
  "$PG_BIN/psql" -h 127.0.0.1 -p ${pgPort} -U postgres -d postgres -c "CREATE ROLE \\"${pgUser}\\" WITH LOGIN SUPERUSER;"`
      : '';

  return `set -e
find_pg_ctl() {
  ls -1 /usr/lib/postgresql/*/bin/pg_ctl 2>/dev/null | sort -V | tail -n 1 || true
}
PG_CTL="$(find_pg_ctl)"
${installStep}
if [ -z "$PG_CTL" ] || [ ! -x "$PG_CTL" ]; then
  echo "PostgreSQL server binary (pg_ctl) not available." >&2
  exit 1
fi
PG_BIN="$(dirname "$PG_CTL")"
PG_MAJOR="$(basename "$(dirname "$PG_BIN")")"
id postgres >/dev/null 2>&1 || adduser --system --group --no-create-home --home /var/lib/postgresql --shell /bin/bash postgres
mkdir -p ${quotedBase} /var/run/postgresql /var/tmp/postgresql-logs
PG_DATA_BASE=${quotedBase}
PG_DATA_DIR="$PG_DATA_BASE/pg$PG_MAJOR"
if ! su -s /bin/bash postgres -c "test -x '$PG_DATA_BASE'" 2>/dev/null; then
  chmod a+rx "$PG_DATA_BASE" 2>/dev/null || true
fi
if ! su -s /bin/bash postgres -c "test -x '$PG_DATA_BASE'" 2>/dev/null; then
  PG_DATA_DIR="/var/lib/postgresql/medinest_pg$PG_MAJOR"
fi
mkdir -p "$PG_DATA_DIR"
chown -R postgres:postgres "$PG_DATA_DIR" /var/run/postgresql /var/tmp/postgresql-logs
chmod 700 "$PG_DATA_DIR"
if [ ! -f "$PG_DATA_DIR/PG_VERSION" ]; then
  su -s /bin/bash postgres -c "'$PG_BIN/initdb' -D '$PG_DATA_DIR' -U postgres -E UTF8 --locale=C.UTF-8 --auth-local=trust --auth-host=trust"
fi
if ! "$PG_BIN/pg_isready" -h 127.0.0.1 -p ${pgPort} >/dev/null 2>&1; then
  su -s /bin/bash postgres -c "'$PG_BIN/pg_ctl' -D '$PG_DATA_DIR' -l /var/tmp/postgresql-logs/postgresql.log -o '-k /var/run/postgresql -h 127.0.0.1 -p ${pgPort}' start"
fi
"$PG_BIN/pg_isready" -h 127.0.0.1 -p ${pgPort} >/dev/null 2>&1
${ensureRoleStep}
"$PG_BIN/psql" -h 127.0.0.1 -p ${pgPort} -U postgres -d postgres -tc "SELECT 1 FROM pg_database WHERE datname = '${pgDatabase}'" | grep -q 1 || \\
  "$PG_BIN/psql" -h 127.0.0.1 -p ${pgPort} -U postgres -d postgres -c "CREATE DATABASE \\"${pgDatabase}\\" OWNER \\"${pgUser}\\" ENCODING 'UTF8';"
`;
}
