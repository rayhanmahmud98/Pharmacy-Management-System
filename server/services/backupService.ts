import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import Decimal from 'decimal.js';
import { MAX_XLSX_IMPORT_ROWS, isSafeSpreadsheetKey, parseXlsxFirstSheetToRows, writeSheetsToXlsxBuffer } from './excelService.ts';
import {
  BACKUP_DIR,
  RESTORE_STAGING_DIR,
  closeDb,
  generateSequentialCode,
  getDb,
  getMaintenanceDb,
  getPgConnectionDetails,
  isDbMaintenanceMode,
  nowIso,
  setDbMaintenanceMode,
  todayDate,
  uuid,
  withMaintenanceTransaction,
  withTransaction,
} from '../db.ts';
import { recordAudit, verifyAuditChain } from '../audit.ts';
import type { AuthUser } from '../auth.ts';
import {
  qty,
  validateConversionInput,
  validateCostInput,
  validateCurrencyInput,
  validateQuantityInput,
} from '../../src/shared/decimalMath.ts';
import { reconcileInventoryLedger } from './inventoryService.ts';

const execFileAsync = promisify(execFile);

const PG_DUMP_TIMEOUT_MS = Math.max(1000, Number(process.env.PG_DUMP_TIMEOUT_MS || 300_000));
const PG_TOC_TIMEOUT_MS = Math.max(1000, Number(process.env.PG_TOC_TIMEOUT_MS || 60_000));
const PG_RESTORE_TIMEOUT_MS = Math.max(1000, Number(process.env.PG_RESTORE_TIMEOUT_MS || 600_000));
const DEFAULT_MIN_BACKUP_FREE_BYTES = 32 * 1024 * 1024;

let _restoreInProgress = false;
let _backupInProgress = false;

export function isBackupRestoreInProgress(): boolean {
  return _restoreInProgress || _backupInProgress;
}

function getMinBackupFreeBytes(): number {
  const raw = Number(process.env.MIN_BACKUP_FREE_BYTES || DEFAULT_MIN_BACKUP_FREE_BYTES);
  return Number.isFinite(raw) && raw > 0 ? Math.max(1024, Math.trunc(raw)) : DEFAULT_MIN_BACKUP_FREE_BYTES;
}

function assertSufficientDiskSpace(
  dirPath: string,
  requiredBytes: number,
  label: string,
  availableBytesOverride?: number
): void {
  const resolvedDir = path.resolve(dirPath);
  if (!fs.existsSync(resolvedDir)) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  let availableBytes: number | null = null;
  if (typeof availableBytesOverride === 'number' && Number.isFinite(availableBytesOverride)) {
    availableBytes = Math.max(0, Math.trunc(availableBytesOverride));
  } else if (typeof fs.statfsSync === 'function') {
    const stat = fs.statfsSync(resolvedDir);
    const bavail = Number(stat.bavail);
    const bsize = Number(stat.bsize);
    if (Number.isFinite(bavail) && Number.isFinite(bsize) && bavail >= 0 && bsize > 0) {
      availableBytes = bavail * bsize;
    }
  }

  if (availableBytes !== null && availableBytes < requiredBytes) {
    const availMb = (availableBytes / (1024 * 1024)).toFixed(1);
    const reqMb = (requiredBytes / (1024 * 1024)).toFixed(1);
    throw makeHttpError(
      `Insufficient free disk space on ${label} (${availMb} MB available, ${reqMb} MB required). Free up disk space before retrying.`,
      507
    );
  }
}

function makeHttpError(message: string, statusCode: number): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function resolveConfinedPathInDir(
  targetPath: string,
  baseDir: string,
  label = 'Backup'
): { canonicalDir: string; canonicalTarget: string } {
  if (!targetPath || typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new Error(`${label} file path is invalid`);
  }
  const resolvedDir = path.resolve(baseDir);
  if (!fs.existsSync(resolvedDir)) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }
  const dirLstat = fs.lstatSync(resolvedDir);
  if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) {
    throw new Error(`${label} base directory is invalid or a symbolic link`);
  }
  const canonicalDir = fs.realpathSync(resolvedDir);
  const resolvedTarget = path.resolve(targetPath);

  if (resolvedTarget === resolvedDir || !resolvedTarget.startsWith(resolvedDir + path.sep)) {
    throw new Error(`${label} file path is outside the authorized backup directory`);
  }

  const rel = path.relative(resolvedDir, resolvedTarget);
  const parts = rel.split(path.sep).filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`${label} file path is outside the authorized backup directory`);
  }

  let current = resolvedDir;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(current);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        throw new Error(`${label} file does not exist on disk`);
      }
      throw new Error(`${label} file inspection failed: ${(err as Error).message}`);
    }
    if (lst.isSymbolicLink()) {
      throw new Error(`${label} path must not be or traverse a symbolic link`);
    }
    if (i < parts.length - 1) {
      if (!lst.isDirectory()) {
        throw new Error(`${label} parent path is not a directory`);
      }
    } else if (!lst.isFile()) {
      throw new Error(`${label} path is not a regular file`);
    }
  }

  const canonicalTarget = fs.realpathSync(resolvedTarget);
  if (canonicalTarget === canonicalDir || !canonicalTarget.startsWith(canonicalDir + path.sep)) {
    throw new Error(`${label} file path is outside the authorized backup directory`);
  }

  fs.accessSync(canonicalTarget, fs.constants.R_OK);
  return { canonicalDir, canonicalTarget };
}

function safeUnlinkStagingFile(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    const resolvedDir = path.resolve(RESTORE_STAGING_DIR);
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(resolvedDir + path.sep)) return;
    const lst = fs.lstatSync(resolved);
    if (lst.isSymbolicLink() || !lst.isFile()) return;
    try {
      fs.chmodSync(resolved, 0o600);
    } catch {
      // Ignore chmod failure on unsupported filesystems
    }
    fs.unlinkSync(resolved);
  } catch {
    // Ignore missing staging file during cleanup
  }
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function verifyDigestEquals(expectedHex: string, actualHex: string, filename: string): void {
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const actualBuf = Buffer.from(actualHex.toLowerCase(), 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error(
      `Backup SHA-256 checksum mismatch for ${filename}. Restore aborted to prevent corrupted or tampered recovery.`
    );
  }
}

/**
 * Opens the verified confined regular file with O_NOFOLLOW, hashes its exact file descriptor
 * while streaming to an isolated read-only staging file, and verifies both hashes match expectedSha256.
 */
async function stageVerifiedBackupFile(
  canonicalSourcePath: string,
  expectedSha256: string,
  filename: string
): Promise<{ stagingPath: string; actualSha256: string }> {
  if (!fs.existsSync(RESTORE_STAGING_DIR)) {
    fs.mkdirSync(RESTORE_STAGING_DIR, { recursive: true, mode: 0o700 });
  }
  const stagingDirLstat = fs.lstatSync(RESTORE_STAGING_DIR);
  if (stagingDirLstat.isSymbolicLink() || !stagingDirLstat.isDirectory()) {
    throw new Error('Restore staging directory is invalid or a symbolic link');
  }

  const stagingPath = path.join(RESTORE_STAGING_DIR, `restore-${uuid()}.dump`);
  const noFollowFlag = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
  let srcFd: number | null = null;
  let dstFd: number | null = null;

  try {
    srcFd = fs.openSync(canonicalSourcePath, fs.constants.O_RDONLY | noFollowFlag);
    const srcStat = fs.fstatSync(srcFd);
    if (!srcStat.isFile()) {
      throw new Error('Backup descriptor does not point to a regular file');
    }

    dstFd = fs.openSync(stagingPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(64 * 1024);

    while (true) {
      const bytesRead = fs.readSync(srcFd, buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      const slice = buf.subarray(0, bytesRead);
      hash.update(slice);
      let written = 0;
      while (written < bytesRead) {
        written += fs.writeSync(dstFd, slice, written, bytesRead - written);
      }
    }

    fs.fsyncSync(dstFd);
    fs.closeSync(dstFd);
    dstFd = null;
    fs.closeSync(srcFd);
    srcFd = null;

    const sourceSha = hash.digest('hex');
    verifyDigestEquals(expectedSha256, sourceSha, filename);

    try {
      fs.chmodSync(stagingPath, 0o400);
    } catch {
      // Best-effort read-only lock on staging copy
    }

    const { canonicalTarget: stagedCanonical } = resolveConfinedPathInDir(
      stagingPath,
      RESTORE_STAGING_DIR,
      'Staged backup'
    );
    const stagedSha = await sha256File(stagedCanonical);
    verifyDigestEquals(expectedSha256, stagedSha, filename);

    return { stagingPath: stagedCanonical, actualSha256: stagedSha };
  } catch (err) {
    if (dstFd !== null) {
      try {
        fs.closeSync(dstFd);
      } catch {
        // ignore close failure
      }
    }
    if (srcFd !== null) {
      try {
        fs.closeSync(srcFd);
      } catch {
        // ignore close failure
      }
    }
    safeUnlinkStagingFile(stagingPath);
    throw err;
  }
}

function resolvePgBinary(tool: 'pg_dump' | 'pg_restore' | 'psql'): string {
  const candidates: string[] = [];
  const customBinDir = (process.env.PG_BIN_DIR || '').trim();
  if (customBinDir) {
    candidates.push(path.join(customBinDir, process.platform === 'win32' ? `${tool}.exe` : tool));
  }
  candidates.push(tool, `/usr/local/bin/${tool}`, `/usr/bin/${tool}`);

  // Check standard Debian/Ubuntu PostgreSQL versioned paths
  if (fs.existsSync('/usr/lib/postgresql')) {
    for (const dir of fs.readdirSync('/usr/lib/postgresql').sort().reverse()) {
      candidates.push(`/usr/lib/postgresql/${dir}/bin/${tool}`);
    }
  }

  // Check standard Windows PostgreSQL installation paths
  if (process.platform === 'win32') {
    for (const base of ['C:\\Program Files\\PostgreSQL', 'C:\\Program Files (x86)\\PostgreSQL']) {
      if (fs.existsSync(base)) {
        for (const dir of fs.readdirSync(base).sort().reverse()) {
          candidates.push(path.join(base, dir, 'bin', `${tool}.exe`));
        }
      }
    }
  }

  for (const c of candidates) {
    if (c === tool) continue;
    if (fs.existsSync(c)) return c;
  }
  return tool;
}

function buildPgToolEnv(options?: { lockTimeoutMs?: number }): NodeJS.ProcessEnv {
  const cfg = getPgConnectionDetails();
  const env: NodeJS.ProcessEnv = { ...process.env };
  env.PGHOST = cfg.host;
  env.PGPORT = String(cfg.port);
  env.PGDATABASE = cfg.database;
  env.PGUSER = cfg.user;
  if (cfg.password) {
    env.PGPASSWORD = cfg.password;
  } else {
    delete env.PGPASSWORD;
  }
  if (cfg.ssl) {
    env.PGSSLMODE = typeof cfg.ssl === 'object' && cfg.ssl.rejectUnauthorized ? 'verify-full' : 'require';
  }
  if (options?.lockTimeoutMs) {
    const lockOpt = `-c lock_timeout=${Math.max(1000, Math.trunc(options.lockTimeoutMs))}`;
    env.PGOPTIONS = [env.PGOPTIONS, lockOpt].filter(Boolean).join(' ');
  }
  return env;
}

function formatSubprocessError(tool: string, err: unknown, timeoutMs: number): Error {
  const e = err as Error & { killed?: boolean; signal?: string; code?: string | number };
  if (e?.killed || e?.code === 'ETIMEDOUT' || e?.signal === 'SIGTERM' || e?.signal === 'SIGKILL') {
    return new Error(
      `${tool} timed out after ${timeoutMs}ms and was terminated safely (transaction rolled back cleanly)`
    );
  }
  return e instanceof Error ? e : new Error(`${tool} execution failed`);
}

async function verifyDumpArchiveToc(filePath: string, timeoutMs = PG_TOC_TIMEOUT_MS): Promise<string> {
  const pgRestoreBin = resolvePgBinary('pg_restore');
  let stdout = '';
  try {
    const res = await execFileAsync(pgRestoreBin, ['--list', filePath], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: timeoutMs,
      killSignal: 'SIGTERM',
    });
    stdout = res.stdout;
  } catch (err) {
    throw formatSubprocessError('pg_restore --list', err, timeoutMs);
  }
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith(';'));

  const requiredTables = ['users', 'medicines', 'batches', 'sales', 'audit_logs'];
  for (const tbl of requiredTables) {
    if (!stdout.includes(tbl)) {
      throw new Error(`Backup archive verification failed: missing table '${tbl}' in dump TOC`);
    }
  }
  return `pg_restore TOC verified (${lines.length} objects)`;
}

/**
 * Controlled external PostgreSQL session check before pg_restore --clean.
 * - Never touches sessions belonging to other databases.
 * - Rejects restore if any active/in-transaction external clients exist on the target database.
 * - Cleans up stale idle backends only on the target database after our pool has closed.
 */
async function prepareDatabaseForExclusiveRestore(): Promise<void> {
  const cfg = getPgConnectionDetails();
  const controlDb = cfg.database === 'postgres' ? 'template1' : 'postgres';
  const client = new pg.Client({
    host: cfg.host,
    port: cfg.port,
    database: controlDb,
    user: cfg.user,
    password: cfg.password,
    ssl: cfg.ssl,
    application_name: 'medinest_restore_ctrl',
    connectionTimeoutMillis: 10_000,
  });

  try {
    await client.connect();
    const res = await client.query<{
      pid: number;
      usename: string;
      application_name: string;
      state: string;
    }>(
      `SELECT pid, COALESCE(usename, '') AS usename, COALESCE(application_name, '') AS application_name, COALESCE(state, '') AS state
       FROM pg_stat_activity
       WHERE datname = $1
         AND pid <> pg_backend_pid()
         AND backend_type = 'client backend'`,
      [cfg.database]
    );

    const activeSessions = res.rows.filter((r) => r.state !== 'idle');
    if (activeSessions.length > 0) {
      const desc = activeSessions
        .map((r) => `${r.application_name || r.usename || 'client'}(pid:${r.pid},state:${r.state})`)
        .join(', ');
      throw makeHttpError(
        `Cannot restore while ${activeSessions.length} active external database connection(s) remain open on '${cfg.database}': ${desc}. Disconnect external clients and retry.`,
        409
      );
    }

    const idleSessions = res.rows.filter((r) => r.state === 'idle');
    if (idleSessions.length > 0) {
      await new Promise((r) => setTimeout(r, 100));
      await client.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1
           AND pid <> pg_backend_pid()
           AND backend_type = 'client backend'
           AND state = 'idle'`,
        [cfg.database]
      );
    }
  } finally {
    try {
      await client.end();
    } catch {
      // ignore disconnect error
    }
  }
}

export async function createVerifiedBackup(
  user: AuthUser | null,
  backupType: 'MANUAL' | 'AUTO_DAILY' | 'PRE_UPDATE' | 'PRE_RESTORE' = 'MANUAL',
  internalOptions?: {
    bypassRestoreLock?: boolean;
    timeoutMs?: number;
    availableDiskBytesOverride?: number;
    onBeforePgDump?: () => Promise<void> | void;
  }
) {
  if (_backupInProgress) {
    throw makeHttpError('A database backup operation is already in progress. Please retry after completion.', 409);
  }
  if (!internalOptions?.bypassRestoreLock && (_restoreInProgress || isDbMaintenanceMode())) {
    throw makeHttpError('Cannot create a backup while a database restore is in progress', 409);
  }

  _backupInProgress = true;
  const db = await getDb();
  const cfg = getPgConnectionDetails();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `medinest-pg-backup-${backupType.toLowerCase()}-${stamp}.dump`;
  const targetPath = path.join(BACKUP_DIR, filename);
  const ts = nowIso();
  const id = uuid();
  const dumpTimeoutMs = Math.max(50, internalOptions?.timeoutMs ?? PG_DUMP_TIMEOUT_MS);

  try {
    let estimatedDbBytes = 0;
    try {
      const sizeRow = await db.queryOne<{ db_bytes: string | number }>(
        'SELECT pg_database_size(current_database())::bigint AS db_bytes'
      );
      estimatedDbBytes = Math.max(0, Number(sizeRow?.db_bytes || 0));
    } catch {
      estimatedDbBytes = 0;
    }
    const requiredBytes = Math.max(getMinBackupFreeBytes(), Math.ceil(estimatedDbBytes * 0.5));
    assertSufficientDiskSpace(
      BACKUP_DIR,
      requiredBytes,
      'backup directory',
      internalOptions?.availableDiskBytesOverride
    );

    await internalOptions?.onBeforePgDump?.();

    const pgDumpBin = resolvePgBinary('pg_dump');
    try {
      await execFileAsync(
        pgDumpBin,
        [
          '--format=custom',
          '--no-owner',
          '--no-privileges',
          '--schema=public',
          '--file',
          targetPath,
          cfg.database,
        ],
        {
          env: buildPgToolEnv(),
          maxBuffer: 32 * 1024 * 1024,
          timeout: dumpTimeoutMs,
          killSignal: 'SIGTERM',
        }
      );
    } catch (err) {
      throw formatSubprocessError('pg_dump', err, dumpTimeoutMs);
    }

    const { canonicalTarget } = resolveConfinedPathInDir(targetPath, BACKUP_DIR, 'Created backup');
    const integrityResult = await verifyDumpArchiveToc(canonicalTarget);
    const stat = fs.statSync(canonicalTarget);
    if (stat.size <= 0) {
      throw new Error('pg_dump produced an empty backup file');
    }
    const sha256 = await sha256File(canonicalTarget);

    await withTransaction(async (tx) => {
      await tx.execute(
        `INSERT INTO backup_records (id, filename, file_path, size_bytes, sha256, integrity_check_result, backup_type, status, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'VERIFIED', $8, $9)`,
        [id, filename, canonicalTarget, stat.size, sha256, integrityResult, backupType, user?.id || null, ts]
      );

      await recordAudit(tx, {
        userId: user?.id || null,
        username: user?.username || 'system',
        action: 'CREATE_VERIFIED_BACKUP',
        module: 'backup',
        targetType: 'BACKUP',
        targetId: id,
        transactionRef: filename,
        afterState: { backupType, sizeBytes: stat.size, sha256, integrity: integrityResult },
      });
    });

    const settings = await db.queryOne<{ backup_retention_count: number }>(
      'SELECT backup_retention_count FROM pharmacy_settings WHERE id = 1'
    );
    const retain = Math.max(3, Number(settings?.backup_retention_count || 14));
    const typeRetain = backupType === 'PRE_RESTORE' ? Math.max(5, retain) : retain;
    const oldBackups = await db.query<{ id: string; file_path: string }>(
      "SELECT id, file_path FROM backup_records WHERE status = 'VERIFIED' AND backup_type = $1 ORDER BY created_at DESC OFFSET $2",
      [backupType, typeRetain]
    );
    for (const old of oldBackups) {
      try {
        const { canonicalTarget: oldTarget } = resolveConfinedPathInDir(old.file_path, BACKUP_DIR, 'Retention backup');
        fs.unlinkSync(oldTarget);
      } catch (unlinkErr) {
        const msg = (unlinkErr as Error).message || '';
        if (!msg.includes('does not exist on disk')) {
          console.warn(`Skipped unsafe backup retention file unlink (${old.id}): ${msg}`);
        }
      }
      await db.execute('DELETE FROM backup_records WHERE id = $1', [old.id]);
    }

    return {
      id,
      filename,
      filePath: canonicalTarget,
      sizeBytes: stat.size,
      sha256,
      integrityCheck: integrityResult,
      backupType,
      createdAt: ts,
    };
  } catch (err) {
    const msg = (err as Error).message;
    try {
      const resolvedBackupDir = path.resolve(BACKUP_DIR);
      const resolvedTarget = path.resolve(targetPath);
      if (resolvedTarget.startsWith(resolvedBackupDir + path.sep)) {
        const lst = fs.lstatSync(resolvedTarget);
        if (!lst.isSymbolicLink() && lst.isFile()) {
          fs.unlinkSync(resolvedTarget);
        }
      }
    } catch {
      // ignore cleanup error
    }
    try {
      await withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO backup_records (id, filename, file_path, size_bytes, sha256, integrity_check_result, backup_type, status, error_message, created_by, created_at)
           VALUES ($1, $2, $3, 0, '', 'FAILED', $4, 'FAILED', $5, $6, $7)`,
          [id, filename, targetPath, backupType, msg, user?.id || null, ts]
        );

        await recordAudit(tx, {
          userId: user?.id || null,
          username: user?.username || 'system',
          action: 'CREATE_VERIFIED_BACKUP',
          module: 'backup',
          targetType: 'BACKUP',
          targetId: id,
          transactionRef: filename,
          status: 'FAILURE',
          reason: msg,
        });
      });
    } catch {
      // Preserve primary error
    }
    throw err;
  } finally {
    _backupInProgress = false;
  }
}

async function recordRestoreFailureAudit(
  user: AuthUser,
  backupId: string,
  filename: string,
  reason: string,
  useMaintenanceTx = false
) {
  try {
    const run = async (tx: Parameters<typeof recordAudit>[0]) => {
      await recordAudit(tx, {
        userId: user.id,
        username: user.username,
        action: 'RESTORE_BACKUP',
        module: 'backup',
        targetType: 'BACKUP',
        targetId: backupId,
        transactionRef: filename,
        status: 'FAILURE',
        reason,
      });
    };
    if (useMaintenanceTx) {
      await withMaintenanceTransaction(run);
    } else {
      await withTransaction(run);
    }
  } catch (err) {
    console.error('Failed to record restore failure audit entry:', (err as Error).message);
  }
}

async function executePgRestoreArchive(filePath: string, timeoutMs = PG_RESTORE_TIMEOUT_MS): Promise<void> {
  const cfg = getPgConnectionDetails();
  const pgRestoreBin = resolvePgBinary('pg_restore');
  const effectiveTimeout = Math.max(5, timeoutMs);
  try {
    await execFileAsync(
      pgRestoreBin,
      [
        '--clean',
        '--if-exists',
        '--no-owner',
        '--no-privileges',
        '--exit-on-error',
        '--single-transaction',
        '--dbname',
        cfg.database,
        filePath,
      ],
      {
        env: buildPgToolEnv({ lockTimeoutMs: Math.min(15_000, effectiveTimeout) }),
        maxBuffer: 32 * 1024 * 1024,
        timeout: effectiveTimeout,
        killSignal: 'SIGTERM',
      }
    );
  } catch (err) {
    throw formatSubprocessError('pg_restore', err, effectiveTimeout);
  }
}

export interface RestoreBackupOptions {
  restoreTimeoutMs?: number;
  availableDiskBytesOverride?: number;
  onBeforePgRestore?: (stagingPath: string) => Promise<void> | void;
  onBeforeRollback?: (preRestorePath: string, preRestoreStagingPath: string | null) => Promise<void> | void;
}

export async function restoreFromBackup(user: AuthUser, backupId: string, options?: RestoreBackupOptions) {
  if (_restoreInProgress || _backupInProgress || isDbMaintenanceMode()) {
    throw makeHttpError(
      'A database backup or restore operation is already in progress. Please retry after completion.',
      409
    );
  }
  _restoreInProgress = true;

  let stagingPath: string | null = null;
  let preRestoreStagingPath: string | null = null;
  let enteredMaintenanceMode = false;
  let releaseMaintenanceInFinally = false;

  try {
    const db = await getDb();
    const rec = await db.queryOne<{
      id: string;
      filename: string;
      file_path: string;
      size_bytes: string | number;
      sha256: string;
      integrity_check_result: string;
      backup_type: string;
      status: string;
      created_by: string | null;
      created_at: string | Date;
    }>(
      `SELECT id, filename, file_path, size_bytes, sha256, integrity_check_result, backup_type, status, created_by, created_at
       FROM backup_records WHERE id = $1`,
      [backupId]
    );

    if (!rec || rec.status !== 'VERIFIED') {
      const msg = 'Selected backup record is missing or unverified';
      await recordRestoreFailureAudit(user, backupId, rec?.filename || backupId, msg);
      throw new Error(msg);
    }
    if (!rec.sha256 || !/^[a-f0-9]{64}$/i.test(rec.sha256)) {
      const msg = 'Selected backup record is missing a valid expected SHA-256 checksum';
      await recordRestoreFailureAudit(user, rec.id, rec.filename, msg);
      throw new Error(msg);
    }

    let canonicalTarget: string;
    try {
      const confined = resolveConfinedPathInDir(rec.file_path, BACKUP_DIR, 'Backup');
      canonicalTarget = confined.canonicalTarget;
    } catch (pathErr) {
      const msg = (pathErr as Error).message;
      await recordRestoreFailureAudit(user, rec.id, rec.filename, msg);
      throw new Error(msg);
    }

    try {
      const archiveStat = fs.statSync(canonicalTarget);
      const minFloor = getMinBackupFreeBytes();
      assertSufficientDiskSpace(
        BACKUP_DIR,
        Math.max(minFloor, archiveStat.size * 2 + 8 * 1024 * 1024),
        'backup directory',
        options?.availableDiskBytesOverride
      );
      assertSufficientDiskSpace(
        RESTORE_STAGING_DIR,
        Math.max(minFloor, archiveStat.size * 3 + 8 * 1024 * 1024),
        'restore staging directory',
        options?.availableDiskBytesOverride
      );
    } catch (diskErr) {
      const msg = (diskErr as Error).message;
      await recordRestoreFailureAudit(user, rec.id, rec.filename, msg);
      throw diskErr;
    }

    let actualSha256: string;
    try {
      const staged = await stageVerifiedBackupFile(canonicalTarget, rec.sha256, rec.filename);
      stagingPath = staged.stagingPath;
      actualSha256 = staged.actualSha256;
    } catch (stageErr) {
      const msg = (stageErr as Error).message;
      await recordRestoreFailureAudit(user, rec.id, rec.filename, msg);
      throw new Error(msg);
    }

    try {
      await verifyDumpArchiveToc(stagingPath);
    } catch (err) {
      const msg = (err as Error).message || 'Backup archive failed pg_restore verification';
      await recordRestoreFailureAudit(user, rec.id, rec.filename, msg);
      throw new Error(msg);
    }

    let preRestore: Awaited<ReturnType<typeof createVerifiedBackup>>;
    try {
      preRestore = await createVerifiedBackup(user, 'PRE_RESTORE', { bypassRestoreLock: true });
      const preConfined = resolveConfinedPathInDir(path.join(BACKUP_DIR, preRestore.filename), BACKUP_DIR, 'Pre-restore backup');
      const preStaged = await stageVerifiedBackupFile(
        preConfined.canonicalTarget,
        preRestore.sha256,
        preRestore.filename
      );
      preRestoreStagingPath = preStaged.stagingPath;
    } catch (err) {
      const msg = `Pre-restore safety backup failed: ${(err as Error).message}`;
      await recordRestoreFailureAudit(user, rec.id, rec.filename, msg);
      throw new Error(msg);
    }

    // Keep maintenance mode active across closeDb, pg_restore, reopen, audit verification, and inventory reconciliation
    setDbMaintenanceMode(true);
    enteredMaintenanceMode = true;
    releaseMaintenanceInFinally = true;

    await closeDb();
    let pgRestoreInvoked = false;
    try {
      await options?.onBeforePgRestore?.(stagingPath);

      // Re-verify staged archive right before pg_restore executes
      const { canonicalTarget: confirmedStaging } = resolveConfinedPathInDir(
        stagingPath,
        RESTORE_STAGING_DIR,
        'Staged backup'
      );
      const reVerifiedSha = await sha256File(confirmedStaging);
      verifyDigestEquals(rec.sha256, reVerifiedSha, rec.filename);

      await prepareDatabaseForExclusiveRestore();

      pgRestoreInvoked = true;
      await executePgRestoreArchive(confirmedStaging, options?.restoreTimeoutMs);

      const restoredDb = await getMaintenanceDb();
      const auditVerification = await verifyAuditChain(restoredDb);
      if (!auditVerification.valid) {
        throw new Error(`Post-restore audit chain check failed at seq #${auditVerification.brokenAtSeq}`);
      }
      const ledgerCheck = await reconcileInventoryLedger(restoredDb);
      if (!ledgerCheck.healthy) {
        throw new Error(
          `Post-restore inventory ledger reconciliation found ${ledgerCheck.discrepancyCount} discrepancy(ies)`
        );
      }

      const integritySummary = `ok (audit=${auditVerification.totalEntries}, batches=${ledgerCheck.checkedBatches})`;

      await withMaintenanceTransaction(async (tx) => {
        // Re-register the PRE_RESTORE safety backup and target backup record if missing from restored snapshot
        await tx.execute(
          `INSERT INTO backup_records (id, filename, file_path, size_bytes, sha256, integrity_check_result, backup_type, status, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'PRE_RESTORE', 'VERIFIED', $7, $8)
           ON CONFLICT (id) DO NOTHING`,
          [
            preRestore.id,
            preRestore.filename,
            preRestore.filePath,
            preRestore.sizeBytes,
            preRestore.sha256,
            preRestore.integrityCheck,
            user.id,
            preRestore.createdAt,
          ]
        );
        await tx.execute(
          `INSERT INTO backup_records (id, filename, file_path, size_bytes, sha256, integrity_check_result, backup_type, status, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'VERIFIED', $8, $9)
           ON CONFLICT (id) DO NOTHING`,
          [
            rec.id,
            rec.filename,
            canonicalTarget,
            Number(rec.size_bytes),
            rec.sha256,
            rec.integrity_check_result || 'ok',
            rec.backup_type,
            rec.created_by || null,
            rec.created_at instanceof Date ? rec.created_at.toISOString() : String(rec.created_at),
          ]
        );

        await recordAudit(tx, {
          userId: user.id,
          username: user.username,
          action: 'RESTORE_BACKUP',
          module: 'backup',
          targetType: 'BACKUP',
          targetId: rec.id,
          transactionRef: rec.filename,
          afterState: {
            restoredFrom: rec.filename,
            sha256Verified: actualSha256,
            preRestoreBackup: preRestore.filename,
            integrity: integritySummary,
          },
          reason: `Restored PostgreSQL database from SHA-256 verified backup ${rec.filename}`,
        });
      });

      setDbMaintenanceMode(false);
      releaseMaintenanceInFinally = false;

      return {
        restoredFrom: rec.filename,
        sha256: actualSha256,
        preRestoreBackup: preRestore.filename,
        integrity: 'ok',
        details: integritySummary,
      };
    } catch (restoreErr) {
      const msg = (restoreErr as Error).message;
      if (!pgRestoreInvoked) {
        // Pre-execution abort (e.g., 409 active external DB session, staging checksum mismatch, or pre-restore check):
        // pg_restore never touched PostgreSQL, so do NOT invoke destructive rollback or leave maintenance mode locked.
        await recordRestoreFailureAudit(
          user,
          rec.id,
          rec.filename,
          `Restore aborted cleanly before execution: ${msg}`,
          true
        );
        setDbMaintenanceMode(false);
        releaseMaintenanceInFinally = false;
        throw restoreErr;
      }

      const preRestorePath = path.join(BACKUP_DIR, preRestore.filename);
      try {
        setDbMaintenanceMode(true);
        await closeDb();
        await options?.onBeforeRollback?.(preRestorePath, preRestoreStagingPath);

        let rollbackTarget = preRestoreStagingPath;
        if (!rollbackTarget || !fs.existsSync(rollbackTarget)) {
          const preConfined = resolveConfinedPathInDir(preRestorePath, BACKUP_DIR, 'Pre-restore backup');
          const reStaged = await stageVerifiedBackupFile(
            preConfined.canonicalTarget,
            preRestore.sha256,
            preRestore.filename
          );
          preRestoreStagingPath = reStaged.stagingPath;
          rollbackTarget = reStaged.stagingPath;
        }

        const { canonicalTarget: confirmedRollbackStaging } = resolveConfinedPathInDir(
          rollbackTarget,
          RESTORE_STAGING_DIR,
          'Staged pre-restore backup'
        );
        const preSha = await sha256File(confirmedRollbackStaging);
        verifyDigestEquals(preRestore.sha256, preSha, preRestore.filename);

        await prepareDatabaseForExclusiveRestore();
        await executePgRestoreArchive(confirmedRollbackStaging);

        const rolledBackDb = await getMaintenanceDb();
        const rbAudit = await verifyAuditChain(rolledBackDb);
        if (!rbAudit.valid) {
          throw new Error(`Rollback audit chain check failed at seq #${rbAudit.brokenAtSeq}`);
        }
        const rbLedger = await reconcileInventoryLedger(rolledBackDb);
        if (!rbLedger.healthy) {
          throw new Error(
            `Rollback inventory reconciliation found ${rbLedger.discrepancyCount} discrepancy(ies)`
          );
        }

        await withMaintenanceTransaction(async (tx) => {
          await tx.execute(
            `INSERT INTO backup_records (id, filename, file_path, size_bytes, sha256, integrity_check_result, backup_type, status, created_by, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'PRE_RESTORE', 'VERIFIED', $7, $8)
             ON CONFLICT (id) DO NOTHING`,
            [
              preRestore.id,
              preRestore.filename,
              preRestore.filePath,
              preRestore.sizeBytes,
              preRestore.sha256,
              preRestore.integrityCheck,
              user.id,
              preRestore.createdAt,
            ]
          );
          await recordAudit(tx, {
            userId: user.id,
            username: user.username,
            action: 'RESTORE_BACKUP',
            module: 'backup',
            targetType: 'BACKUP',
            targetId: rec.id,
            transactionRef: rec.filename,
            status: 'FAILURE',
            reason: `Restore failed and verified rollback succeeded to ${preRestore.filename}: ${msg}`,
          });
        });

        setDbMaintenanceMode(false);
        releaseMaintenanceInFinally = false;
      } catch (rollbackErr) {
        const rbMsg = (rollbackErr as Error).message;
        // CRITICAL: Rollback failed; keep maintenance mode active so callers cannot mutate unverified DB
        releaseMaintenanceInFinally = false;
        setDbMaintenanceMode(true);
        console.error('CRITICAL: Database restore failed AND automatic rollback failed', {
          backupId: rec.id,
          filename: rec.filename,
          preRestoreBackup: preRestore.filename,
          restoreError: msg,
          rollbackError: rbMsg,
        });
        throw makeHttpError(
          `CRITICAL: Restore failed (${msg}) and automatic rollback to ${preRestore.filename} also failed (${rbMsg}). System remains in maintenance mode for manual recovery.`,
          500
        );
      }
      throw restoreErr;
    }
  } finally {
    safeUnlinkStagingFile(stagingPath);
    safeUnlinkStagingFile(preRestoreStagingPath);
    if (enteredMaintenanceMode && releaseMaintenanceInFinally) {
      setDbMaintenanceMode(false);
    }
    _restoreInProgress = false;
  }
}

export async function buildMedicineImportTemplateBuffer(): Promise<Buffer> {
  const sampleRows = [
    {
      medicine_code: 'MED-0101',
      barcode: '8901234560998',
      brand_name: 'Fexo 120',
      generic_name: 'Fexofenadine HCl',
      strength: '120 mg',
      dosage_form: 'Tablet',
      category: 'Respiratory & Anti-Allergic',
      manufacturer: 'Square Pharmaceuticals PLC',
      storage_info: 'Store below 25°C in a dry place',
      base_unit: 'Tablet',
      secondary_unit: 'Strip',
      secondary_conversion: 10,
      box_unit: 'Box',
      box_conversion: 50,
      min_stock_level: 50,
      rx_required: 'NO',
      opening_batch_number: 'FX-2601',
      opening_expiry_date: '2028-06-30',
      opening_qty_base: 100,
      cost_per_base: 6.5,
      selling_price_per_base: 9.0,
    },
  ];
  return writeSheetsToXlsxBuffer([{ name: 'Medicines_Import', rows: sampleRows }]);
}

export interface ParsedImportRow {
  rowIndex: number;
  raw: Record<string, unknown>;
  medicineCode: string;
  barcode: string;
  brandName: string;
  genericName: string;
  strength: string;
  dosageForm: string;
  category: string;
  manufacturer: string;
  storageInfo: string;
  baseUnit: string;
  secondaryUnit: string;
  secondaryConversion: string;
  boxUnit: string;
  boxConversion: string;
  minStockLevel: string;
  rxRequired: boolean;
  openingBatchNumber: string;
  openingExpiryDate: string;
  openingQtyBase: string;
  costPerBase: string;
  sellingPricePerBase: string;
  duplicateMedicineId: string | null;
  errors: string[];
}

function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeRxFlag(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') {
    if (val === 1) return true;
    if (val === 0) return false;
    throw new Error(`Invalid rx_required flag '${String(val)}'`);
  }
  if (val === null || val === undefined) return false;
  if (typeof val !== 'string') {
    throw new Error('Invalid rx_required flag type');
  }
  const upper = val.trim().toUpperCase();
  if (upper === '' || upper === 'NO' || upper === 'FALSE' || upper === '0') return false;
  if (upper === 'YES' || upper === 'TRUE' || upper === '1') return true;
  throw new Error(`Invalid rx_required flag '${val}'`);
}

function hasUnsafeObjectKeys(val: unknown, depth = 0, seen = new WeakSet<object>()): boolean {
  if (val === null || typeof val !== 'object') return false;
  if (depth > 16) return true;
  if (seen.has(val)) return true;
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (hasUnsafeObjectKeys(item, depth + 1, seen)) return true;
      }
      return false;
    }
    for (const key of Object.getOwnPropertyNames(val)) {
      if (!isSafeSpreadsheetKey(key)) return true;
      const child = (val as Record<string, unknown>)[key];
      if (hasUnsafeObjectKeys(child, depth + 1, seen)) return true;
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function validateSpreadsheetText(
  val: unknown,
  fieldLabel: string,
  maxLen: number,
  options?: { required?: boolean; allowNumber?: boolean }
): string {
  if (val === undefined || val === null) {
    if (options?.required) {
      throw new Error(`${fieldLabel} is required (max ${maxLen} chars)`);
    }
    return '';
  }
  let str: string;
  if (typeof val === 'string') {
    str = val;
  } else if (options?.allowNumber && typeof val === 'number' && Number.isFinite(val)) {
    str = String(val);
  } else {
    throw new Error(`${fieldLabel} must be a valid text value`);
  }
  if (/[\x00-\x1f\x7f]/.test(str)) {
    throw new Error(`${fieldLabel} contains invalid control characters`);
  }
  const trimmed = str.trim();
  if (options?.required && !trimmed) {
    throw new Error(`${fieldLabel} is required (max ${maxLen} chars)`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`${fieldLabel} exceeds maximum length of ${maxLen} characters`);
  }
  return trimmed;
}

export async function parseAndValidateExcelImport(buffer: Buffer): Promise<ParsedImportRow[]> {
  const rows = await parseXlsxFirstSheetToRows(buffer, {
    requiredHeaders: ['brand_name', 'generic_name', 'base_unit'],
  });
  const db = await getDb();
  const today = todayDate();
  const seenBarcodes = new Set<string>();
  const seenCodes = new Set<string>();

  const existingMeds = await db.query<{
    id: string;
    medicine_code: string;
    barcode: string;
    brand_name: string;
    strength: string;
  }>('SELECT id, medicine_code, barcode, brand_name, strength FROM medicines');
  const barcodeMap = new Map<string, string>();
  const codeMap = new Map<string, string>();
  const nameStrengthMap = new Map<string, string>();
  for (const m of existingMeds) {
    if (m.barcode) barcodeMap.set(m.barcode.toLowerCase(), m.id);
    if (m.medicine_code) codeMap.set(m.medicine_code.toLowerCase(), m.id);
    nameStrengthMap.set(`${m.brand_name.toLowerCase()}||${m.strength.toLowerCase()}`, m.id);
  }

  return rows.map((raw, idx) => {
    const errors: string[] = [];
    const readText = (
      val: unknown,
      label: string,
      maxLen: number,
      required = false,
      allowNumber = true
    ): string => {
      try {
        return validateSpreadsheetText(val, label, maxLen, { required, allowNumber });
      } catch (e) {
        errors.push((e as Error).message);
        return typeof val === 'string' || typeof val === 'number' ? String(val).trim() : '';
      }
    };

    const medicineCode = readText(raw.medicine_code, 'medicine_code', 64);
    const barcode = readText(raw.barcode, 'barcode', 64);
    const brandName = readText(raw.brand_name, 'brand_name', 160, true);
    const genericName = readText(raw.generic_name, 'generic_name', 160, true);
    const strength = readText(raw.strength, 'strength', 64);
    const dosageForm = readText(raw.dosage_form, 'dosage_form', 64);
    const category = readText(raw.category, 'category', 100);
    const manufacturer = readText(raw.manufacturer, 'manufacturer', 100);
    const storageInfo = readText(raw.storage_info, 'storage_info', 160);
    const baseUnit = readText(raw.base_unit, 'base_unit', 64, true);
    const secondaryUnit = readText(raw.secondary_unit, 'secondary_unit', 64);
    const secondaryConvRaw = String(raw.secondary_conversion ?? '').trim();
    const boxUnit = readText(raw.box_unit, 'box_unit', 64);
    const boxConvRaw = String(raw.box_conversion ?? '').trim();
    const minStockRaw = String(raw.min_stock_level ?? '0').trim() || '0';
    const openingBatch = readText(raw.opening_batch_number, 'opening_batch_number', 64);
    const openingExp = String(raw.opening_expiry_date || '').trim();
    const openingQtyRaw = String(raw.opening_qty_base ?? '').trim();
    const costRaw = String(raw.cost_per_base ?? '').trim();
    const priceRaw = String(raw.selling_price_per_base ?? '').trim();

    if (medicineCode) {
      const lowerCode = medicineCode.toLowerCase();
      if (seenCodes.has(lowerCode)) {
        errors.push(`Duplicate medicine_code '${medicineCode}' within import file`);
      } else {
        seenCodes.add(lowerCode);
      }
      if (codeMap.has(lowerCode)) {
        errors.push(`medicine_code '${medicineCode}' already exists in database`);
      }
    }

    if (barcode) {
      const lowerBc = barcode.toLowerCase();
      if (seenBarcodes.has(lowerBc)) {
        errors.push(`Duplicate barcode '${barcode}' within import file`);
      } else {
        seenBarcodes.add(lowerBc);
      }
      if (barcodeMap.has(lowerBc)) {
        errors.push(`Barcode '${barcode}' already exists in database`);
      }
    }

    let minStockLevel = '0.000000';
    try {
      minStockLevel = validateQuantityInput(minStockRaw, 'min_stock_level', { allowZero: true }).toFixed(6);
    } catch (e) {
      errors.push((e as Error).message);
    }

    let secondaryConversion = '';
    if (secondaryUnit) {
      if (baseUnit && secondaryUnit.toLowerCase() === baseUnit.toLowerCase()) {
        errors.push('secondary_unit must differ from base_unit');
      }
      try {
        secondaryConversion = validateConversionInput(secondaryConvRaw, 'secondary_conversion').toFixed(6);
      } catch (e) {
        errors.push((e as Error).message);
      }
    } else if (secondaryConvRaw) {
      errors.push('secondary_unit is required when secondary_conversion is provided');
    }

    let boxConversion = '';
    if (boxUnit) {
      if (baseUnit && boxUnit.toLowerCase() === baseUnit.toLowerCase()) {
        errors.push('box_unit must differ from base_unit');
      }
      if (secondaryUnit && boxUnit.toLowerCase() === secondaryUnit.toLowerCase()) {
        errors.push('box_unit must differ from secondary_unit');
      }
      try {
        boxConversion = validateConversionInput(boxConvRaw, 'box_conversion').toFixed(6);
      } catch (e) {
        errors.push((e as Error).message);
      }
    } else if (boxConvRaw) {
      errors.push('box_unit is required when box_conversion is provided');
    }

    let openingQtyBase = '0.000000';
    let costPerBase = '0.000000';
    let sellingPricePerBase = '0.00';

    if (openingBatch || openingExp || openingQtyRaw) {
      if (!openingBatch) errors.push('opening_batch_number required when opening stock provided');
      if (!isValidIsoCalendarDate(openingExp) || openingExp <= today) {
        errors.push(`opening_expiry_date '${openingExp}' must be future YYYY-MM-DD`);
      }
      try {
        const q = validateQuantityInput(openingQtyRaw, 'opening_qty_base');
        openingQtyBase = q.toFixed(6);
      } catch (e) {
        errors.push((e as Error).message);
      }
      try {
        const c = validateCostInput(costRaw || '0', 'cost_per_base', { allowZero: true });
        costPerBase = c.toFixed(6);
      } catch (e) {
        errors.push((e as Error).message);
      }
      try {
        const p = validateCurrencyInput(priceRaw, 'selling_price_per_base');
        sellingPricePerBase = p.toFixed(2);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }

    let rxRequired = false;
    try {
      rxRequired = normalizeRxFlag(raw.rx_required);
    } catch (e) {
      errors.push((e as Error).message);
    }

    const dupId = nameStrengthMap.get(`${brandName.toLowerCase()}||${strength.toLowerCase()}`) || null;

    return {
      rowIndex: idx + 2,
      raw,
      medicineCode,
      barcode,
      brandName,
      genericName,
      strength,
      dosageForm,
      category,
      manufacturer,
      storageInfo,
      baseUnit,
      secondaryUnit,
      secondaryConversion,
      boxUnit,
      boxConversion,
      minStockLevel,
      rxRequired,
      openingBatchNumber: openingBatch,
      openingExpiryDate: openingExp,
      openingQtyBase,
      costPerBase,
      sellingPricePerBase,
      duplicateMedicineId: dupId,
      errors,
    };
  });
}

export async function executeExcelImport(
  user: AuthUser,
  rows: Array<Partial<ParsedImportRow> & { duplicateAction?: 'SKIP' | 'USE_EXISTING' | 'CREATE_NEW' }>
) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('At least one import row is required');
  }
  if (rows.length > MAX_XLSX_IMPORT_ROWS) {
    throw new Error(`Import batch exceeds maximum allowed limit of ${MAX_XLSX_IMPORT_ROWS} rows`);
  }

  return withTransaction(async (tx) => {
    // Serialize concurrent medicine writes & Excel imports so barcode, medicine_code, and duplicate detection remain consistent
    await tx.execute('SELECT pg_advisory_xact_lock(90421004)');

    const ts = nowIso();
    const today = todayDate();
    let createdMeds = 0;
    let addedBatches = 0;
    let skipped = 0;

    const existingMeds = await tx.query<{
      id: string;
      medicine_code: string;
      barcode: string;
      brand_name: string;
      strength: string;
      base_unit_name: string;
    }>('SELECT id, medicine_code, barcode, brand_name, strength, base_unit_name FROM medicines');

    const medById = new Map<string, (typeof existingMeds)[number]>();
    const barcodeMap = new Map<string, string>();
    const codeMap = new Map<string, string>();
    const nameStrengthMap = new Map<string, string>();
    for (const m of existingMeds) {
      medById.set(m.id, m);
      if (m.barcode) barcodeMap.set(m.barcode.toLowerCase(), m.id);
      if (m.medicine_code) codeMap.set(m.medicine_code.toLowerCase(), m.id);
      nameStrengthMap.set(`${m.brand_name.toLowerCase()}||${m.strength.toLowerCase()}`, m.id);
    }

    const existingBatches = await tx.query<{ medicine_id: string; batch_number: string; expiry_date: string }>(
      'SELECT medicine_id, batch_number, expiry_date FROM batches'
    );
    const batchKeys = new Set<string>(
      existingBatches.map((b) => `${b.medicine_id}::${b.batch_number.toLowerCase()}::${b.expiry_date}`)
    );

    const seenBarcodes = new Set<string>();
    const seenCodes = new Set<string>();

    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx];
      if (!r || typeof r !== 'object' || Array.isArray(r) || hasUnsafeObjectKeys(r)) {
        throw new Error(`Row ${idx + 1} has an invalid or unsafe payload structure`);
      }

      const rowNum =
        typeof r.rowIndex === 'number' && Number.isInteger(r.rowIndex) && r.rowIndex > 0 ? r.rowIndex : idx + 2;

      const reqText = (val: unknown, label: string, maxLen: number, required = false): string => {
        try {
          return validateSpreadsheetText(val, label, maxLen, { required, allowNumber: false });
        } catch (e) {
          throw new Error(`Row ${rowNum} failed server validation: ${(e as Error).message}`);
        }
      };

      // Untrusted client validation fields (`r.errors`, `r.duplicateMedicineId`) are never trusted as proof of validity
      const brandName = reqText(r.brandName, 'brand_name', 160, true);
      const genericName = reqText(r.genericName, 'generic_name', 160, true);
      const baseUnit = reqText(r.baseUnit, 'base_unit', 64, true);
      const strength = reqText(r.strength, 'strength', 64);
      const dosageForm = reqText(r.dosageForm, 'dosage_form', 64);
      const category = reqText(r.category, 'category', 100);
      const manufacturer = reqText(r.manufacturer, 'manufacturer', 100);
      const storageInfo = reqText(r.storageInfo, 'storage_info', 160);
      const medicineCode = reqText(r.medicineCode, 'medicine_code', 64);
      const barcode = reqText(r.barcode, 'barcode', 64);
      const secondaryUnit = reqText(r.secondaryUnit, 'secondary_unit', 64);
      const secondaryConvRaw =
        r.secondaryConversion === undefined || r.secondaryConversion === null ? '' : String(r.secondaryConversion).trim();
      const boxUnit = reqText(r.boxUnit, 'box_unit', 64);
      const boxConvRaw = r.boxConversion === undefined || r.boxConversion === null ? '' : String(r.boxConversion).trim();
      const minStockRaw =
        r.minStockLevel === undefined || r.minStockLevel === null || String(r.minStockLevel).trim() === ''
          ? '0'
          : String(r.minStockLevel).trim();
      const openingBatchNumber = reqText(r.openingBatchNumber, 'opening_batch_number', 64);
      const openingExpiryDate = reqText(r.openingExpiryDate, 'opening_expiry_date', 32);
      const rawOpeningQty =
        r.openingQtyBase === undefined || r.openingQtyBase === null ? '' : String(r.openingQtyBase).trim();
      const rawCostPerBase =
        r.costPerBase === undefined || r.costPerBase === null || String(r.costPerBase).trim() === ''
          ? '0'
          : String(r.costPerBase).trim();
      const rawSellingPrice =
        r.sellingPricePerBase === undefined || r.sellingPricePerBase === null
          ? ''
          : String(r.sellingPricePerBase).trim();

      const actionRaw = r.duplicateAction === undefined || r.duplicateAction === null ? 'SKIP' : String(r.duplicateAction);
      if (!['SKIP', 'USE_EXISTING', 'CREATE_NEW'].includes(actionRaw)) {
        throw new Error(`Row ${rowNum} has invalid duplicateAction '${actionRaw}'`);
      }
      const action = actionRaw as 'SKIP' | 'USE_EXISTING' | 'CREATE_NEW';

      // Validate ALL row fields unconditionally BEFORE deciding SKIP / USE_EXISTING / CREATE_NEW
      const rxRequired = normalizeRxFlag(r.rxRequired ?? false);
      const minStock = validateQuantityInput(minStockRaw, `Row ${rowNum} min_stock_level`, { allowZero: true });

      let secConv: Decimal | null = null;
      if (secondaryUnit) {
        if (secondaryUnit.toLowerCase() === baseUnit.toLowerCase()) {
          throw new Error(`Row ${rowNum} failed server validation: secondary_unit must differ from base_unit`);
        }
        secConv = validateConversionInput(secondaryConvRaw, `Row ${rowNum} secondary_conversion`);
      } else if (secondaryConvRaw) {
        throw new Error(`Row ${rowNum} failed server validation: secondary_unit is required when secondary_conversion is provided`);
      }

      let boxConv: Decimal | null = null;
      if (boxUnit) {
        if (boxUnit.toLowerCase() === baseUnit.toLowerCase()) {
          throw new Error(`Row ${rowNum} failed server validation: box_unit must differ from base_unit`);
        }
        if (secondaryUnit && boxUnit.toLowerCase() === secondaryUnit.toLowerCase()) {
          throw new Error(`Row ${rowNum} failed server validation: box_unit must differ from secondary_unit`);
        }
        boxConv = validateConversionInput(boxConvRaw, `Row ${rowNum} box_conversion`);
      } else if (boxConvRaw) {
        throw new Error(`Row ${rowNum} failed server validation: box_unit is required when box_conversion is provided`);
      }

      let parsedOpeningQty = new Decimal(0);
      if (rawOpeningQty !== '') {
        parsedOpeningQty = validateQuantityInput(rawOpeningQty, `Row ${rowNum} opening_qty_base`, { allowZero: true });
      }
      const hasOpeningStock = Boolean(openingBatchNumber || openingExpiryDate || parsedOpeningQty.gt(0));

      let openCost = new Decimal(0);
      let openPrice = new Decimal(0);
      if (hasOpeningStock) {
        if (!openingBatchNumber) {
          throw new Error(`Row ${rowNum} failed server validation: opening_batch_number is required when opening stock is provided`);
        }
        if (!isValidIsoCalendarDate(openingExpiryDate) || openingExpiryDate <= today) {
          throw new Error(
            `Row ${rowNum} failed server validation: opening_expiry_date '${openingExpiryDate}' must be a valid future YYYY-MM-DD date`
          );
        }
        if (parsedOpeningQty.lte(0)) {
          throw new Error(`Row ${rowNum} failed server validation: opening_qty_base must be greater than 0`);
        }
        openCost = validateCostInput(rawCostPerBase, `Row ${rowNum} cost_per_base`, { allowZero: true });
        openPrice = validateCurrencyInput(rawSellingPrice, `Row ${rowNum} selling_price_per_base`);
      }

      const authoritativeDupId = nameStrengthMap.get(`${brandName.toLowerCase()}||${strength.toLowerCase()}`) || null;

      let medId: string | null = null;
      if (action === 'USE_EXISTING') {
        if (!authoritativeDupId) {
          throw new Error(
            `Row ${rowNum} failed server validation: USE_EXISTING requested, but no matching medicine '${brandName}' (${strength}) exists`
          );
        }
        const existingMed = medById.get(authoritativeDupId)!;
        if (existingMed.base_unit_name.toLowerCase() !== baseUnit.toLowerCase()) {
          throw new Error(
            `Row ${rowNum} failed server validation: base_unit '${baseUnit}' does not match existing medicine base unit '${existingMed.base_unit_name}'`
          );
        }
        if (barcode) {
          const lowerBc = barcode.toLowerCase();
          const ownerId = barcodeMap.get(lowerBc);
          if (ownerId && ownerId !== authoritativeDupId) {
            throw new Error(`Row ${rowNum} failed server validation: Barcode '${barcode}' belongs to a different medicine`);
          }
        }
        if (medicineCode) {
          const lowerCode = medicineCode.toLowerCase();
          const ownerId = codeMap.get(lowerCode);
          if (ownerId && ownerId !== authoritativeDupId) {
            throw new Error(`Row ${rowNum} failed server validation: medicine_code '${medicineCode}' belongs to a different medicine`);
          }
        }
        medId = authoritativeDupId;
      } else if (action === 'SKIP' && authoritativeDupId) {
        skipped++;
        continue;
      }

      if (!medId) {
        if (barcode) {
          const lowerBc = barcode.toLowerCase();
          if (seenBarcodes.has(lowerBc)) {
            throw new Error(`Row ${rowNum} failed server validation: Duplicate barcode '${barcode}' within import batch`);
          }
          if (barcodeMap.has(lowerBc)) {
            throw new Error(`Row ${rowNum} failed server validation: Barcode '${barcode}' already exists in database`);
          }
          seenBarcodes.add(lowerBc);
        }

        if (medicineCode) {
          const lowerCode = medicineCode.toLowerCase();
          if (seenCodes.has(lowerCode)) {
            throw new Error(`Row ${rowNum} failed server validation: Duplicate medicine_code '${medicineCode}' within import batch`);
          }
          if (codeMap.has(lowerCode)) {
            throw new Error(`Row ${rowNum} failed server validation: medicine_code '${medicineCode}' already exists in database`);
          }
          seenCodes.add(lowerCode);
        }

        let catId: string | null = null;
        if (category) {
          const cat = await tx.queryOne<{ id: string }>('SELECT id FROM categories WHERE LOWER(name) = LOWER($1)', [
            category,
          ]);
          if (cat) catId = cat.id;
          else {
            catId = uuid();
            await tx.execute('INSERT INTO categories (id, name) VALUES ($1, $2)', [catId, category]);
          }
        }
        let mfgId: string | null = null;
        if (manufacturer) {
          const mfg = await tx.queryOne<{ id: string }>('SELECT id FROM manufacturers WHERE LOWER(name) = LOWER($1)', [
            manufacturer,
          ]);
          if (mfg) mfgId = mfg.id;
          else {
            mfgId = uuid();
            await tx.execute('INSERT INTO manufacturers (id, name) VALUES ($1, $2)', [mfgId, manufacturer]);
          }
        }

        const resolvedCode =
          medicineCode || (await generateSequentialCode(tx, 'CODE-MED', 'MED', 4, 'medicines', 'medicine_code'));

        medId = uuid();
        await tx.execute(
          `INSERT INTO medicines (
            id, medicine_code, barcode, brand_name, generic_name, bangla_name, strength, dosage_form,
            category_id, manufacturer_id, storage_info, base_unit_name, min_stock_level, rx_required,
            is_active, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, '', $6, $7, $8, $9, $10, $11, $12, $13, TRUE, $14, $15)`,
          [
            medId,
            resolvedCode,
            barcode,
            brandName,
            genericName,
            strength,
            dosageForm,
            catId,
            mfgId,
            storageInfo,
            baseUnit,
            minStock.toFixed(6),
            rxRequired,
            ts,
            ts,
          ]
        );

        await tx.execute(
          `INSERT INTO medicine_units (id, medicine_id, unit_name, conversion_to_base, is_base, allow_purchase, allow_sale, is_active, created_at, updated_at)
           VALUES ($1, $2, $3, '1.000000', TRUE, TRUE, TRUE, TRUE, $4, $5)`,
          [uuid(), medId, baseUnit, ts, ts]
        );

        if (secondaryUnit && secConv) {
          await tx.execute(
            `INSERT INTO medicine_units (id, medicine_id, unit_name, conversion_to_base, is_base, allow_purchase, allow_sale, is_active, created_at, updated_at)
             VALUES ($1, $2, $3, $4, FALSE, TRUE, TRUE, TRUE, $5, $6)`,
            [uuid(), medId, secondaryUnit, secConv.toFixed(6), ts, ts]
          );
        }
        if (boxUnit && boxConv) {
          await tx.execute(
            `INSERT INTO medicine_units (id, medicine_id, unit_name, conversion_to_base, is_base, allow_purchase, allow_sale, is_active, created_at, updated_at)
             VALUES ($1, $2, $3, $4, FALSE, TRUE, TRUE, TRUE, $5, $6)`,
            [uuid(), medId, boxUnit, boxConv.toFixed(6), ts, ts]
          );
        }

        const insertedRecord = {
          id: medId,
          medicine_code: resolvedCode,
          barcode,
          brand_name: brandName,
          strength,
          base_unit_name: baseUnit,
        };
        medById.set(medId, insertedRecord);
        if (barcode) barcodeMap.set(barcode.toLowerCase(), medId);
        codeMap.set(resolvedCode.toLowerCase(), medId);
        if (!nameStrengthMap.has(`${brandName.toLowerCase()}||${strength.toLowerCase()}`)) {
          nameStrengthMap.set(`${brandName.toLowerCase()}||${strength.toLowerCase()}`, medId);
        }
        createdMeds++;
      }

      if (hasOpeningStock) {
        const batchKey = `${medId}::${openingBatchNumber.toLowerCase()}::${openingExpiryDate}`;
        if (batchKeys.has(batchKey)) {
          throw new Error(
            `Row ${rowNum} failed server validation: Batch '${openingBatchNumber}' (${openingExpiryDate}) already exists for '${brandName}'`
          );
        }
        batchKeys.add(batchKey);

        const batchId = uuid();
        await tx.execute(
          `INSERT INTO batches (
            id, medicine_id, batch_number, expiry_date, received_date,
            purchase_cost_per_base, selling_price_per_base, initial_qty_base, current_qty_base,
            base_unit_name, status, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', 'Imported via Excel', $11, $12)`,
          [
            batchId,
            medId,
            openingBatchNumber,
            openingExpiryDate,
            today,
            openCost.toFixed(6),
            openPrice.toFixed(2),
            parsedOpeningQty.toFixed(6),
            parsedOpeningQty.toFixed(6),
            medById.get(medId)!.base_unit_name,
            ts,
            ts,
          ]
        );
        await tx.execute(
          `INSERT INTO stock_movements (
            id, medicine_id, batch_id, qty_change_base, movement_type, reference_type, reference_id,
            cost_per_base_snapshot, reason, created_by, created_at
          ) VALUES ($1, $2, $3, $4, 'OPENING_STOCK', 'EXCEL_IMPORT', $5, $6, 'Excel opening stock import', $7, $8)`,
          [uuid(), medId, batchId, parsedOpeningQty.toFixed(6), batchId, openCost.toFixed(6), user.id, ts]
        );
        addedBatches++;
      }
    }

    await recordAudit(tx, {
      userId: user.id,
      username: user.username,
      action: 'EXCEL_IMPORT',
      module: 'medicines',
      targetType: 'IMPORT',
      targetId: uuid(),
      afterState: { createdMeds, addedBatches, skipped },
    });

    return { createdMeds, addedBatches, skipped };
  });
}

let _autoBackupTimer: NodeJS.Timeout | null = null;
let _autoBackupStartupTimer: NodeJS.Timeout | null = null;
let _autoBackupRunPromise: Promise<{
  status: 'CREATED' | 'ALREADY_EXISTS' | 'DISABLED' | 'BEFORE_SCHEDULE' | 'BUSY' | 'DB_UNAVAILABLE';
  backupId?: string;
  filename?: string;
}> | null = null;

function isTransientPgUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const transientCodes = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', '57P03', '57P01', '08006', '08001']);
  const e = err as { code?: unknown; message?: unknown; errors?: unknown[] };
  if (typeof e.code === 'string' && transientCodes.has(e.code)) return true;
  if (Array.isArray(e.errors)) {
    for (const inner of e.errors) {
      if (isTransientPgUnavailableError(inner)) return true;
    }
  }
  const msg = typeof e.message === 'string' ? e.message : '';
  return /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|Database restore in progress|starting up/i.test(msg);
}

export function isAutoBackupEnabled(): boolean {
  return process.env.AUTO_BACKUP_ENABLED !== 'false';
}

export function getAutoBackupHour(): number {
  const raw = Number(process.env.AUTO_BACKUP_HOUR ?? 2);
  if (!Number.isFinite(raw)) return 2;
  return Math.max(0, Math.min(23, Math.trunc(raw)));
}

export async function ensureDailyAutoBackup(options?: {
  forceRun?: boolean;
  now?: Date;
}): Promise<{
  status: 'CREATED' | 'ALREADY_EXISTS' | 'DISABLED' | 'BEFORE_SCHEDULE' | 'BUSY' | 'DB_UNAVAILABLE';
  backupId?: string;
  filename?: string;
}> {
  if (_autoBackupRunPromise) {
    return _autoBackupRunPromise;
  }

  const run = async (): Promise<{
    status: 'CREATED' | 'ALREADY_EXISTS' | 'DISABLED' | 'BEFORE_SCHEDULE' | 'BUSY' | 'DB_UNAVAILABLE';
    backupId?: string;
    filename?: string;
  }> => {
    if (!options?.forceRun && !isAutoBackupEnabled()) {
      return { status: 'DISABLED' };
    }
    if (isBackupRestoreInProgress() || isDbMaintenanceMode()) {
      return { status: 'BUSY' };
    }

    const now = options?.now ?? new Date();
    const targetHour = getAutoBackupHour();
    const localDayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const localDayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);

    let db: Awaited<ReturnType<typeof getDb>>;
    let existing: { id: string; filename: string } | undefined;
    try {
      db = await getDb();
      existing = await db.queryOne<{ id: string; filename: string }>(
        `SELECT id, filename
         FROM backup_records
         WHERE backup_type = 'AUTO_DAILY'
           AND status = 'VERIFIED'
           AND created_at >= $1
           AND created_at < $2
         ORDER BY created_at DESC
         LIMIT 1`,
        [localDayStart.toISOString(), localDayEnd.toISOString()]
      );
    } catch (err) {
      if (isTransientPgUnavailableError(err)) {
        return { status: 'DB_UNAVAILABLE' };
      }
      throw err;
    }

    if (existing) {
      return { status: 'ALREADY_EXISTS', backupId: existing.id, filename: existing.filename };
    }

    if (!options?.forceRun && now.getHours() < targetHour) {
      return { status: 'BEFORE_SCHEDULE' };
    }

    try {
      const created = await createVerifiedBackup(null, 'AUTO_DAILY');
      return { status: 'CREATED', backupId: created.id, filename: created.filename };
    } catch (err) {
      if (isTransientPgUnavailableError(err)) {
        return { status: 'DB_UNAVAILABLE' };
      }
      throw err;
    }
  };

  _autoBackupRunPromise = run().finally(() => {
    _autoBackupRunPromise = null;
  });
  return _autoBackupRunPromise;
}

export function startDailyBackupScheduler(): NodeJS.Timeout | null {
  if (!isAutoBackupEnabled()) {
    return null;
  }
  if (_autoBackupTimer) {
    return _autoBackupTimer;
  }

  const triggerCheck = () => {
    void ensureDailyAutoBackup()
      .then((res) => {
        if (res.status === 'CREATED') {
          console.log(`Automated daily PostgreSQL backup verified: ${res.filename}`);
        } else if (res.status === 'DB_UNAVAILABLE') {
          console.warn('Automated daily PostgreSQL backup deferred: database not accepting connections yet.');
        }
      })
      .catch((err) => {
        console.error('Automated daily PostgreSQL backup failed:', (err as Error).message);
      });
  };

  _autoBackupStartupTimer = setTimeout(() => {
    _autoBackupStartupTimer = null;
    triggerCheck();
  }, 10_000);
  _autoBackupStartupTimer.unref();

  _autoBackupTimer = setInterval(triggerCheck, 60 * 60 * 1000);
  _autoBackupTimer.unref();
  return _autoBackupTimer;
}

export function stopDailyBackupScheduler(): void {
  if (_autoBackupStartupTimer) {
    clearTimeout(_autoBackupStartupTimer);
    _autoBackupStartupTimer = null;
  }
  if (_autoBackupTimer) {
    clearInterval(_autoBackupTimer);
    _autoBackupTimer = null;
  }
}

