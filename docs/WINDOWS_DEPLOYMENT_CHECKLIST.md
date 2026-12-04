# MediNest — Windows Local Deployment & Pilot Validation Checklist

> **Current Windows Execution Status:** **`0 / 16` target-machine tests executed (`0 PASSED`).**
> Automated TypeScript and integration checks executed in the Linux development container do **not** validate Windows Service Control Manager (SCM), NSSM, Windows Defender Firewall, BitLocker, physical USB barcode scanners, thermal receipt printers, or target-host PostgreSQL 15 persistence. Mark a test `[x] PASS` **only** after collecting live execution evidence on the target Windows host.

---

## Deployment Stages & Mandatory Stage Gates

Every validation area below specifies its applicability across three distinct deployment stages:

1. **Stage 1 — Isolated Laboratory / Local Testing (Synthetic / Seeded Data Only)**
   - Local 64-bit **Windows 10 or Windows 11** PC (Home or Pro) or **Windows Server** PC running Node.js v22.18+ LTS and PostgreSQL 15 on the host or an isolated local test network. *(TPM 2.0, BitLocker, Windows 11 Pro/Server production OS policy, TLS reverse proxy, and physical scanner/printer hardware are **not** required for Stage 1 synthetic-data compatibility testing.)*
   - **Network Scope:** Use `BIND_HOST=127.0.0.1` for host-only local testing, or `BIND_HOST=0.0.0.0` **only** when isolated LAN access from test counter browsers is required (`TRUST_PROXY=false`, `COOKIE_SECURE=false`). Keep PostgreSQL port `5432` loopback-only and **never** expose MediNest or PostgreSQL to the public internet.
   - **Stage 1 Functional Coverage:** Authentication, RBAC, inventory, batch FEFO, POS, finance, returns, internal audit-chain integrity, local backup & isolated `medinest_restore_test` restore, Windows service crash/pool recovery (**Test 5A** & **Test 5B-1**), Windows reboot recovery (**Test 15**), and lab unexpected shutdown (**Test 16**). Physical USB barcode scanner (**Test 13**), receipt printer (**Test 14**), and production controls are **deferred to Stage 2/3**.
2. **Stage 2 — Controlled Real-Data Pilot (Parallel Ledger Operation)**
   - Live pharmacy workstation(s) running alongside existing paper/POS register; do **not** decommission existing billing ledgers during Stage 2.
   - **Mandatory Security, OS & Confidentiality Gates before entering real data:**
     - **Supported Host OS:** **Windows 11 Pro** or a currently supported **Windows Server** edition (`2022` / `2025`, 64-bit). Ordinary **Windows 10 Pro** (22H2 EOL October 14, 2025) is **NOT approved** as a Stage 2 or Stage 3 host. A Windows 10 host is permitted **only** if a specifically eligible **LTSC** edition or active **Extended Security Updates (ESU)** arrangement is verified, with its exact edition, version/build, and support/ESU validity documented in Test 1 evidence.
     - Local TLS reverse proxy terminating **HTTPS on TCP `443`** in front of MediNest (`BIND_HOST=127.0.0.1`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`; TCP `3000` LAN rule disabled; public internet exposure strictly prohibited).
     - **BitLocker** on the host OS/data drive and **BitLocker To Go** on rotated off-site USB backup drives (with offline 48-digit Recovery Password custody).
     - Daily off-server **Audit Hash-Chain Anchor** recorded alongside off-site backups.
     - Physical USB barcode scanner (**Test 13**), receipt printer (**Test 14**: `80mm Thermal` / `A5` / `A4`), and multi-counter (`COUNTER-1`, `COUNTER-2`, ...) testing completed on-site.
3. **Stage 3 — Production Go-Live (Primary Pharmacy System)**
   - **No-Go** until `16 / 16` applicable checks pass with collected evidence on an approved supported OS (**Windows 11 Pro**, supported **Windows Server**, or documented LTSC/active ESU exception), a secondary-PC BitLocker key-recovery drill succeeds, and an isolated test-database restore drill succeeds.
   - Live destructive process-kill injection (Test 16) is **prohibited** in Stage 3; UPS graceful shutdown readiness is used instead.

---

## Deferred / Removed Procedure Notice — Test 5B-2

* **Test 5B-2 (Full PostgreSQL Service Stop/Start Outage Recovery via Temporary SCM Dependency Removal) is REMOVED from operational execution and DEFERRED.**
* **Reason:** Read-only verification established that Test 5B-2's temporary `sc.exe config MediNestServer depend= /` clearing syntax, PowerShell `$LASTEXITCODE` handling, `nssm set MediNestServer DependOnService` live-SCM propagation in a `finally` block, and `Win32_DependentService` verification remain **UNVERIFIED** on live Windows 10/11 without VM execution. Test 5B-2 also exhibited PowerShell 7 `HttpResponseException` vs. `WebException` differences and assumed `nssm.exe` is on `PATH`.
* **Policy:** **Do not execute Test 5B-2** on any laboratory, pilot, or production host until it has been manually validated end-to-end inside an isolated Windows 10/11 VM.
* **Retained Coverage:** Windows service and recovery behavior is covered by **Test 5A** (NSSM crash restart of `MediNestServer`), **Test 5B-1** (live `pg.Pool` recovery from PostgreSQL backend termination via `pg_terminate_backend` without mutating SCM dependencies), and **Test 15** (Windows reboot verification of `DependOnService` startup ordering).

---

## Execution Tracker (`0 / 16` Completed on Target Windows Hardware)

| Test # | Validation Area | Stage Scope | Windows Status |
| --- | --- | --- | --- |
| 1 | PostgreSQL 15 Installation & Configuration | Stage 1 (Local), Stage 2, 3 | `[ ] NOT RUN` |
| 2 | Database Initialization & Connection Verification | Stage 1 (Local), Stage 2, 3 | `[ ] NOT RUN` |
| 3 | Node.js 22 Runtime Compatibility | Stage 1 (Local), Stage 2 | `[ ] NOT RUN` |
| 4 | Production Build & Startup | Stage 1 (Local), Stage 2, 3 | `[ ] NOT RUN` |
| 5 | Windows Service Installation & Recovery (**Test 5A** & **Test 5B-1**; *5B-2 deferred*) | Stage 1 (5A/5B-1), Stage 2/3 (status only) | `[ ] NOT RUN` |
| 6 | Environment Variables, Secret Management & Service Account ACLs | Stage 1 (Local), Stage 2, 3 | `[ ] NOT RUN` |
| 7 | Local / Isolated LAN Access & Firewall Configuration | Stage 1 (`127.0.0.1` / Lab LAN HTTP), Stage 2/3 (HTTPS) | `[ ] NOT RUN` |
| 8 | Authentication, RBAC & Multi-User Testing | Stage 1 (Local), Stage 2, 3 | `[ ] NOT RUN` |
| 9 | Inventory, Batch, FEFO & Stock Reconciliation | Stage 1 (Local), Stage 2 | `[ ] NOT RUN` |
| 10 | Purchase, Sales, Returns & Financial Reconciliation | Stage 1 (Local), Stage 2 | `[ ] NOT RUN` |
| 11 | Backup Scheduling, Verification & Restore Drill *(BitLocker deferred to Stage 2/3)* | Stage 1 (Local Restore Drill), Stage 2/3 (+ BitLocker) | `[ ] NOT RUN` |
| 12 | Audit Log Integrity *(Off-server anchor deferred to Stage 2/3)* | Stage 1 (Internal Chain), Stage 2/3 (+ Anchor) | `[ ] NOT RUN` |
| 13 | Barcode Scanner Testing | **Deferred to Stage 2/3** (Physical Scanner) | `[ ] NOT RUN` |
| 14 | Thermal / A5 Receipt Printer Testing | **Deferred to Stage 2/3** (Physical Printer) | `[ ] NOT RUN` |
| 15 | Windows Restart & Automatic Service Recovery (SCM `DependOnService`) | Stage 1 (Local), Stage 2 (windowed) | `[ ] NOT RUN` |
| 16 | Data Persistence After Unexpected Shutdown | Stage 1 (`taskkill`), Stage 3 (UPS audit) | `[ ] NOT RUN` |

---

## Detailed Validation Tests (Tests 1–16)

### Test 1 — Host OS Eligibility, PostgreSQL 15 Installation & Configuration
* **Stage Scope:** Stage 1 (Local Compatibility), Stage 2, Stage 3
* **Prerequisites:**
  * **Stage 1 Local Synthetic Testing:** Any 64-bit **Windows 10 or Windows 11** PC (Home or Pro) or **Windows Server** PC with Administrator access. *(Production OS support and BitLocker edition gates are **not** required for Stage 1 synthetic testing.)*
  * **Stage 2 / Stage 3 Real-Data Gate:** 64-bit **Windows 11 Pro** or currently supported **Windows Server** (`2022` / `2025`). Ordinary Windows 10 Pro 22H2 (EOL October 14, 2025) is not approved for Stage 2/3 unless a specifically eligible **LTSC** edition or active **ESU** arrangement is verified and documented.
  * PostgreSQL 15 installer with **Command Line Tools** (`pg_dump.exe`, `pg_restore.exe`, `psql.exe`) selected.
* **Exact Steps:**
  1. Record the Windows OS caption, version, build, and edition (`Stage 1` records OS compatibility baseline; `Stage 2/3` enforces supported Pro/Server + BitLocker or documented LTSC/ESU exception):
     ```powershell
     $os = Get-CimInstance Win32_OperatingSystem
     [PSCustomObject]@{
       Caption     = $os.Caption
       Version     = $os.Version
       BuildNumber = $os.BuildNumber
       Edition     = (Get-WindowsEdition -Online).Edition
     }
     ```
  2. Confirm PostgreSQL 15 Windows service and binaries exist:
     ```powershell
     Get-Service -Name "postgresql*15*" | Format-Table Name, DisplayName, Status, StartType
     Get-ChildItem "C:\Program Files\PostgreSQL\15\bin" -Filter "pg_*.exe" | Select-Object Name
     ```
  3. Inspect `postgresql.conf` (`listen_addresses` and `port`) and `pg_hba.conf` (authentication method) inside PostgreSQL 15's `data` directory:
     ```powershell
     Select-String -Path "C:\Program Files\PostgreSQL\15\data\postgresql.conf" -Pattern "^listen_addresses|^port"
     Select-String -Path "C:\Program Files\PostgreSQL\15\data\pg_hba.conf" -Pattern "127\.0\.0\.1|::1"
     ```
  4. Confirm TCP `5432` binds only to loopback (`127.0.0.1` / `::1`) and not `0.0.0.0`:
     ```powershell
     Get-NetTCPConnection -LocalPort 5432 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress, LocalPort, OwningProcess
     ```
* **Expected Result:** OS recorded (`Stage 1`: any 64-bit Windows 10/11/Server; `Stage 2/3`: Windows 11 Pro, supported Windows Server, or documented LTSC/ESU exception); PostgreSQL 15 service is `Running` with `Automatic` startup; `pg_dump.exe`, `pg_restore.exe`, and `psql.exe` are present; `listen_addresses = 'localhost'` on port `5432`; `pg_hba.conf` enforces `scram-sha-256` (never `trust`).
* **Pass/Fail Criteria:** PASS in Stage 1 if PostgreSQL 15 runs locally on `127.0.0.1:5432` with `scram-sha-256` and CLI tools present (PASS in Stage 2/3 additionally requires supported OS eligibility); FAIL if PostgreSQL binds to `0.0.0.0:5432`, uses `trust`, or lacks CLI binaries.
* **Evidence to Collect:** OS version/edition output, `Get-Service`, `Get-NetTCPConnection`, and redacted `pg_hba.conf` lines.
* **Risk if Failed:** Unauthenticated local DB access, exposed port `5432` on LAN, or broken backups (`admin.backup`).

---

### Test 2 — Database Initialization & Connection Verification
* **Stage Scope:** Stage 1, Stage 2, Stage 3
* **Prerequisites:** Test 1 PASS; `postgres` superuser password available.
* **Exact Steps:**
  1. Create a non-superuser role `medinest_app`, set its password interactively, and create database `medinest` in **separate `psql.exe` invocations**. *(CRITICAL: Never execute `CREATE DATABASE` inside a transaction block or combine it with another statement in a single `psql -c "..."` call—PostgreSQL runs multi-statement `-c` strings inside an implicit transaction and will reject `CREATE DATABASE` with SQLSTATE `25001`.)*
     ```powershell
     # Invocation 1: Create least-privilege role (prompts interactively for postgres password; no CLI password)
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
       -c "CREATE ROLE medinest_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;"

     # Invocation 2: Assign medinest_app password securely via masked interactive prompt (never in CLI args)
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d postgres
     # Inside psql interactive prompt:
     #   \password medinest_app
     #   \q

     # Invocation 3 (MUST be separate): Create medinest database owned by medinest_app
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
       -c "CREATE DATABASE medinest OWNER medinest_app ENCODING 'UTF8';"
     ```
  2. Verify role attributes (`rolsuper = f`) and connection as `medinest_app` using masked `Read-Host -AsSecureString` and `try/finally` environment cleanup:
     ```powershell
     $appSec = Read-Host "Enter medinest_app password" -AsSecureString
     $env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $appSec).Password
     try {
       & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U medinest_app -d medinest `
         -c "SELECT current_user, current_database(), rolsuper FROM pg_roles WHERE rolname = current_user;"
     } finally {
       Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
     }
     ```
* **Expected Result:** All three separate `psql` invocations succeed without transaction-block errors; `medinest_app` connects cleanly with `rolsuper = f` and owns `medinest` (`UTF8`); `$env:PGPASSWORD` is cleared from the PowerShell process even on failure/`Ctrl+C`.
* **Pass/Fail Criteria:** PASS if `medinest_app` connects, `rolsuper` is `f`, and `medinest` is `UTF8` owned by `medinest_app`; FAIL if superuser privileges are granted, `CREATE DATABASE` fails in a transaction block, or authentication fails.
* **Evidence to Collect:** Query output (`current_user`, `current_database`, `rolsuper`) with zero passwords visible.
* **Risk if Failed:** Database initialization fails or over-privileged DB role widens blast radius of errors.

---

### Test 3 — Node.js 22 Runtime Compatibility
* **Stage Scope:** Stage 1, Stage 2
* **Prerequisites:** 64-bit **Node.js v22.18+ LTS** installed on target Windows host; repository placed in `C:\MediNest`.
* **Exact Steps:**
  1. Verify installed Node.js version and native TypeScript module loading against an existing repository module (non-destructive, read-only):
     ```powershell
     Set-Location C:\MediNest
     node -v
     node -p "process.features.typescript"
     node --input-type=module -e "import { isLocalPgHost } from './server/pgBootstrap.ts'; console.log('TS_OK:', isLocalPgHost('127.0.0.1'));"
     ```
  2. Install dependencies cleanly from `package-lock.json` (`npm ci`) and verify build/typecheck:
     ```powershell
     npm ci
     npm run lint
     ```
* **Expected Result:** `node -v` reports `v22.18.0` or higher LTS; importing `./server/pgBootstrap.ts` prints `TS_OK: true` without extra flags or `tsx`; `npm ci` and `npm run lint` succeed with zero errors.
* **Pass/Fail Criteria:** PASS if Node `>= v22.18.0`, native TypeScript import succeeds, and `tsc --noEmit` (`npm run lint`) exits `0`; FAIL if Node requires unsupported loader flags or build fails.
* **Evidence to Collect:** Terminal output of `node -v`, `TS_OK`, and `npm run lint`.
* **Risk if Failed:** `MediNestServer` NSSM startup (`node "C:\MediNest\server.ts"`) will crash immediately on boot.

---

### Test 4 — Production Build & Startup
* **Stage Scope:** Stage 1 (Lab HTTP), Stage 2 (Pilot HTTPS), Stage 3 (Production HTTPS)
* **Prerequisites:** Tests 1–3 PASS; `C:\MediNest\.env` configured appropriately for the stage (see Test 6).
* **Exact Steps:**
  1. Build the production frontend bundle (`dist/`):
     ```powershell
     Set-Location C:\MediNest
     npm run build
     Test-Path C:\MediNest\dist\index.html
     ```
  2. Perform a brief foreground production startup test:
     ```powershell
     $env:NODE_ENV = "production"
     npm start
     ```
     *(After confirming startup logs, stop foreground test with `Ctrl+C` before installing the Windows Service in Test 5.)*
  3. From a second PowerShell window while `npm start` is running, verify `/api/health`, confirm Vite dev middleware is **not** active (note: `server.ts:179-181` serves `dist/index.html` with HTTP `200` on unmatched GET routes, so check response body rather than expecting `404`), and inspect security headers cleanly across PS 5.1 and PS 7:
     ```powershell
     Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 5

     $viteProbe = Invoke-WebRequest -Uri "http://127.0.0.1:3000/@vite/client" -UseBasicParsing -TimeoutSec 5
     if ($viteProbe.StatusCode -ne 200 -or $viteProbe.Content -notmatch '<title>MediNest' -or $viteProbe.Content -match 'createHotContext') {
       throw "Unexpected Vite dev handler active in production mode"
     }

     $homeResp = Invoke-WebRequest -Uri "http://127.0.0.1:3000/" -UseBasicParsing -TimeoutSec 5
     [PSCustomObject]@{
       XFrameOptions = ($homeResp.Headers['X-Frame-Options'] -join ', ')
       CSP           = ($homeResp.Headers['Content-Security-Policy'] -join ', ')
     }
     ```
  4. **Stage 1 vs. Stage 2/3 Gate:**
     - **Stage 1 (Local Synthetic):** Set `BIND_HOST=127.0.0.1` for single-PC local testing, or `BIND_HOST=0.0.0.0` **only** when isolated test-LAN browser access is required. Confirm `getPgConnectionDetails` initialized `medinest` schema and seeded synthetic demo users (`admin`, `manager`, `cashier`). Public internet exposure is strictly prohibited.
     - **Stage 2/3 (Pilot/Production):** Confirm local TLS reverse proxy terminates HTTPS on `443` and proxies to `http://127.0.0.1:3000` (`BIND_HOST=127.0.0.1`).
* **Expected Result:** `dist\index.html` exists; `/api/health` returns `{"ok":true,"database":"medinest",...}`; `/@vite/client` returns production HTML fallback (not Vite HMR JS); `X-Frame-Options` is `SAMEORIGIN` and `Content-Security-Policy` is `frame-ancestors 'self'`.
* **Pass/Fail Criteria:** PASS if all probes succeed; FAIL if Vite dev server loads, schema init fails, or framing headers are missing.
* **Evidence to Collect:** Foreground startup output + PowerShell probe output.
* **Risk if Failed:** Dev server exposed in production, unbuilt UI, or clickjacking protection broken.

---

### Test 5 — Windows Service Installation & Recovery (`Test 5A` & `Test 5B-1`)
* **Stage Scope:** Stage 1 (Full fault-injection **5A** and **5B-1**), Stage 2/3 (Service status & log inspection only)
* **Prerequisites:** Tests 1–4 PASS; `nssm.exe` (win64) placed in `C:\Tools\nssm\nssm.exe` (on `PATH` or passed via `-NssmPath`); Administrator PowerShell.
* **Note:** **Test 5B-2 is DEFERRED / NOT RUN** (see *Deferred / Removed Procedure Notice* above). Do not run `sc.exe config MediNestServer depend= /` or `Restart-Service -Force` on PostgreSQL.

#### Test 5A — NSSM Installation & `node.exe` Crash Recovery
1. Install and start `MediNestServer` via `tools\windows-install-service.ps1`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "C:\MediNest\tools\windows-install-service.ps1"
   ```
   *(Pass `-NssmPath "C:\Tools\nssm\nssm.exe"` if `nssm.exe` is not on system `PATH`.)*
2. Verify service configuration and SCM dependency (`DependOnService` matches PostgreSQL 15):
   ```powershell
   Get-Service -Name MediNestServer, postgresql* | Format-Table Name, Status, StartType
   sc.exe qc MediNestServer
   ```
3. **Crash Recovery Drill (Stage 1 Lab ONLY):** Record the child `node.exe` PID, force-kill it, wait ~8 seconds, and confirm NSSM restarts a new `node.exe` process automatically:
   ```powershell
   $svc = Get-CimInstance Win32_Service -Filter "Name='MediNestServer'"
   $childNode = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($svc.ProcessId) AND Name='node.exe'" | Select-Object -First 1
   if (-not $childNode) { throw "Could not find child node.exe under MediNestServer" }
   $oldPid = $childNode.ProcessId

   Stop-Process -Id $oldPid -Force
   Start-Sleep -Seconds 8

   $svcAfter = Get-CimInstance Win32_Service -Filter "Name='MediNestServer'"
   $newNode = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($svcAfter.ProcessId) AND Name='node.exe'" | Select-Object -First 1
   $health = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 5
   [PSCustomObject]@{ OldPid = $oldPid; NewPid = $newNode.ProcessId; HealthOk = $health.ok }
   ```

#### Test 5B-1 — Live PostgreSQL Connection-Pool Recovery (`pg_terminate_backend` + Bounded Polling)
1. Record the running `MediNestServer` child `node.exe` PID (`$beforeNode`), terminate active `medinest_app` connections inside PostgreSQL (without touching Windows SCM dependencies), and poll `/api/health` with a bounded `15s` timeout (`500 ms` intervals) to prove `pg.Pool` (`server/db.ts:200-218`) recovers cleanly on the **exact same** `node.exe` process:
   ```powershell
   $svc = Get-CimInstance Win32_Service -Filter "Name='MediNestServer'"
   $beforeNode = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($svc.ProcessId) AND Name='node.exe'" | Select-Object -First 1
   if (-not $beforeNode) { throw "Could not find child node.exe under MediNestServer" }

   $pgSec = Read-Host "Enter postgres superuser password" -AsSecureString
   $env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $pgSec).Password
   try {
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
       -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'medinest' AND usename = 'medinest_app' AND pid <> pg_backend_pid();"
   } finally {
     Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
   }

   # Bounded polling loop (max 15s, 500ms step) — avoids flaky single-attempt checks
   $deadline = [DateTime]::UtcNow.AddSeconds(15)
   $health = $null
   $lastErr = $null
   while ([DateTime]::UtcNow -lt $deadline) {
     try {
       $probe = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 3
       if ($probe.ok -eq $true) {
         $health = $probe
         break
       }
     } catch {
       $lastErr = $_.Exception.Message
     }
     Start-Sleep -Milliseconds 500
   }
   if (-not $health) {
     throw "PostgreSQL pool recovery timed out after 15s. Last error: $lastErr"
   }

   $afterNode = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($svc.ProcessId) AND Name='node.exe'" | Select-Object -First 1
   if (-not $afterNode -or $afterNode.ProcessId -ne $beforeNode.ProcessId) {
     throw "Pool recovery check failed: node.exe PID changed ($($beforeNode.ProcessId) -> $($afterNode.ProcessId))"
   }
   Get-Content "C:\ProgramData\MediNest\logs\medinest-stderr.log" -Tail 20
   ```
* **Expected Result:**
  * **Test 5A:** `NewPid -ne OldPid`, `MediNestServer` returns `Running`, and `/api/health` responds `ok: true` within ~5–10s.
  * **Test 5B-1:** `medinest-stderr.log` records the pool error (`PostgreSQL pool background error: terminating connection due to administrator command` / `57P01`), bounded polling observes `/api/health` returning `ok: true` within `<= 15s`, and `afterNode.ProcessId -eq beforeNode.ProcessId`.
  * **SCM Verification:** `sc.exe qc MediNestServer` confirms `DEPENDENCIES` still lists the PostgreSQL 15 service (**Test 5B-2 remains DEFERRED**).
* **Pass/Fail Criteria:** PASS if both **Test 5A** and **Test 5B-1** succeed and `sc.exe qc MediNestServer` confirms `DependOnService` is intact; FAIL if service does not auto-restart or pool fails to reconnect.
* **Evidence to Collect:** Output of `sc.exe qc MediNestServer`, PID comparison tables from 5A and 5B-1, and tail of `medinest-stderr.log` / `medinest-stdout.log`.
* **Risk if Failed:** Unattended backend crashes or transient PostgreSQL disconnects take down pharmacy billing until manual intervention.

---

### Test 6 — Environment Variables, Secret Management & Service Account ACLs
* **Stage Scope:** Stage 1, Stage 2, Stage 3
* **Prerequisites:** `.env` copied from `.env.example` to `C:\MediNest\.env`; `MediNestServer` registered (Test 5A).
* **Exact Steps:**
  1. Verify `.env` uses **only** actual environment variables supported by the codebase (`.env.example`):
     * **All Stages:** `PORT=3000`, `NODE_ENV=production`, `PGHOST=127.0.0.1`, `PGPORT=5432`, `PGDATABASE=medinest`, `PGUSER=medinest_app`, `PGPASSWORD=<configured-secret>`, `PGSSL=disable`, `PGPOOL_MAX=20`, `PG_CONNECT_RETRIES=6`, `PHARMACY_DATA_DIR=C:\ProgramData\MediNest`, `AUTO_BACKUP_ENABLED=true`, `AUTO_BACKUP_HOUR=2`, `MIN_BACKUP_FREE_BYTES=33554432`.
     * **Stage 1 Local Testing (Host-Only vs. Isolated LAN):** Set `BIND_HOST=127.0.0.1` when testing only on the host PC; set `BIND_HOST=0.0.0.0` **only** when isolated LAN access is required. Keep `TRUST_PROXY=false`, `COOKIE_SECURE=false`.
     * **Stage 2 Pilot & Stage 3 Production (Mandatory HTTPS Gate):** `BIND_HOST=127.0.0.1`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`.
     * Confirm `APP_URL` and `NG_ALLOWED_HOSTS` are left blank/unset on Windows deployments.
  2. **Service Privilege Assessment (`LocalSystem` vs. Dedicated Account):**
     * Unmodified `tools\windows-install-service.ps1` runs `MediNestServer` under `LocalSystem` (`NT AUTHORITY\SYSTEM`), which is acceptable for Stage 1 local testing.
     * For hardened Stage 2/3 deployments, a non-admin dedicated local account (e.g., `.\MediNestSvc` with `"Log on as a service"` / `SeServiceLogonRight`) can safely replace `LocalSystem` (verify in a lab VM first) because MediNest connects to PostgreSQL via TCP `scram-sha-256` (`server/db.ts:81-89`), binds unprivileged port `3000`, and only writes inside `PHARMACY_DATA_DIR` (`C:\ProgramData\MediNest`).
  3. Lock down `.env` and `PHARMACY_DATA_DIR` ACLs dynamically against the actual service `StartName` (removing broad `Users`, `Authenticated Users`, and `Everyone` explicit/inherited ACEs without locking out the service or Administrators):
     ```powershell
     $svcStartName = (Get-CimInstance Win32_Service -Filter "Name='MediNestServer'").StartName
     if ([string]::IsNullOrWhiteSpace($svcStartName)) { throw "MediNestServer service not found" }
     $svcPrincipal = if ($svcStartName -match '^(LocalSystem|NT AUTHORITY\\SYSTEM)$') { '*S-1-5-18' } else { $svcStartName }

     icacls "C:\MediNest\.env" /inheritance:r
     icacls "C:\MediNest\.env" /remove:g "*S-1-5-32-545" "*S-1-5-11" "*S-1-1-0" 2>$null
     icacls "C:\MediNest\.env" /grant:r "*S-1-5-32-544:(F)" "*S-1-5-18:(R)" "${svcPrincipal}:(R)"
     icacls "C:\MediNest\.env"

     icacls "C:\ProgramData\MediNest" /inheritance:r
     icacls "C:\ProgramData\MediNest" /remove:g "*S-1-5-32-545" "*S-1-5-11" "*S-1-1-0" 2>$null
     icacls "C:\ProgramData\MediNest" /grant:r "*S-1-5-32-544:(OI)(CI)(F)" "*S-1-5-18:(OI)(CI)(F)" "${svcPrincipal}:(OI)(CI)(M)"
     icacls "C:\ProgramData\MediNest"
     ```
  4. Verify service restart succeeds after ACL hardening and standard Windows staff users cannot read `C:\MediNest\.env`.
* **Expected Result:** Only `Administrators`, `SYSTEM`, and the resolved service principal can read `.env`; service writes backups/logs cleanly in `C:\ProgramData\MediNest`; standard staff accounts receive `Access is denied` on `.env`.
* **Pass/Fail Criteria:** PASS if `icacls` shows zero `Users`/`Authenticated Users`/`Everyone` ACEs on `.env` and MediNest starts cleanly; FAIL if secrets are world-readable or service fails to start.
* **Evidence to Collect:** Redacted `.env` key list + full `icacls` output + `MediNestServer` restart verification.
* **Risk if Failed:** Staff or malware running under a standard Windows login can read PostgreSQL credentials or overwrite backups.

---

### Test 7 — Local / Isolated LAN Access & Firewall Configuration
* **Stage Scope:** Stage 1 (`127.0.0.1` Host-Only or `0.0.0.0` Isolated LAN HTTP Port `3000`), Stage 2 & Stage 3 (HTTPS Port `443`, Port `3000` Blocked on LAN)
* **Prerequisites:**
  * Host-only local testing: `BIND_HOST=127.0.0.1` (no inbound LAN firewall rule required; disable TCP `3000` rule if unused).
  * Isolated LAN or Stage 2/3 testing: Host NIC connected to wired Gigabit Ethernet with static IPv4 or router MAC-DHCP reservation; network profile set to **Private** (`Set-NetConnectionProfile -NetworkCategory Private`).
  * **Public Internet Prohibition:** Never forward ports `3000`, `443`, or `5432` on routers/WAN interfaces, and never attach `Allow` rules to the `Public` Windows Firewall profile.
* **Exact Steps:**
  1. Verify Windows Firewall rules cleanly across PS 5.1 and PS 7 (port `5432` must **never** be opened to LAN or Public; `Public` profile must have zero MediNest `Allow` rules):
     ```powershell
     Get-NetFirewallRule -DisplayName "MediNest*" |
       Where-Object { $_.Enabled.ToString() -eq 'True' } |
       ForEach-Object {
         $pf = $_ | Get-NetFirewallPortFilter
         $af = $_ | Get-NetFirewallAddressFilter
         [PSCustomObject]@{
           Name = $_.DisplayName; Profile = $_.Profile; Action = $_.Action;
           LocalPort = $pf.LocalPort; RemoteAddress = ($af.RemoteAddress -join ',')
         }
       }

     # Confirm no inbound allow rule opens PostgreSQL 5432
     Get-NetFirewallRule -Direction Inbound -Action Allow |
       Where-Object { $_.Enabled.ToString() -eq 'True' } |
       Get-NetFirewallPortFilter |
       Where-Object { $_.LocalPort -eq '5432' }
     ```
  2. **Host-Only Local Testing (`BIND_HOST=127.0.0.1`):** Disable the TCP `3000` LAN rule (`Disable-NetFirewallRule -DisplayName "MediNest LAN Server (TCP 3000)" -ErrorAction SilentlyContinue`) and verify `Invoke-RestMethod http://127.0.0.1:3000/api/health` succeeds while LAN probes to `<SERVER-LAN-IP>:3000` fail.
  3. **Stage 2 & Stage 3 Mandatory Firewall Cutover (Disable direct LAN HTTP 3000, allow Private/LocalSubnet HTTPS 443):**
     ```powershell
     Disable-NetFirewallRule -DisplayName "MediNest LAN Server (TCP 3000)" -ErrorAction SilentlyContinue
     if (-not (Get-NetFirewallRule -DisplayName "MediNest HTTPS Server (TCP 443)" -ErrorAction SilentlyContinue)) {
       New-NetFirewallRule -DisplayName "MediNest HTTPS Server (TCP 443)" `
         -Direction Inbound -Protocol TCP -LocalPort 443 -Profile Private -RemoteAddress LocalSubnet -Action Allow
     }
     ```
  4. From a Counter PC on the isolated LAN (when testing LAN access):
     - **Stage 1 Isolated LAN (`BIND_HOST=0.0.0.0`):** Confirm `http://<SERVER-LAN-IP>:3000/api/health` returns HTTP `200`, and `Test-NetConnection <SERVER-LAN-IP> -Port 5432` reports `TcpTestSucceeded : False`.
     - **Stage 2/3 Pilot & Prod:** Confirm `https://<SERVER-LAN-HOST>/api/health` returns HTTP `200` with trusted cert, `Test-NetConnection <SERVER-LAN-IP> -Port 3000` reports `False`, and `Test-NetConnection <SERVER-LAN-IP> -Port 5432` reports `False`.
* **Expected Result:** Host-only testing accepts loopback `127.0.0.1:3000` only; isolated LAN testing exposes only `3000` on `Private`/`LocalSubnet`; Stage 2/3 exposes only `443` on `Private`/`LocalSubnet`; port `5432` is unreachable from all counter PCs; zero `Public` or internet exposure exists.
* **Pass/Fail Criteria:** PASS if authorized endpoint responds and `5432` (plus `3000` in host-only / Stage 2/3) fails remote TCP test; FAIL if `5432` is reachable or `Public`/internet exposure exists.
* **Evidence to Collect:** Firewall table output + `Test-NetConnection` results.
* **Risk if Failed:** Direct DB attacks from LAN, `Public` hotspot exposure, public internet exposure, or `X-Forwarded-*` spoofing bypassing TLS proxy.

---

### Test 8 — Authentication, RBAC & Multi-User Testing
* **Stage Scope:** Stage 1, Stage 2, Stage 3
* **Prerequisites:** Test 4 & Test 7 PASS.
* **Exact Steps:**
  1. Log in as seeded `admin` (`Admin@123`), `manager` (`Manager@123`), and `cashier` (`Cashier@123`); confirm `must_change_password` forces immediate password rotation before granting operational API access (`server/auth.ts:334-340`).
  2. **Stage 2/3 Cookie Security Check:** Inspect `/api/auth/login` response headers over HTTPS and confirm `Set-Cookie: medinest_session=...; HttpOnly; SameSite=Lax; Secure` (`server/pgBootstrap.ts:153-159`).
  3. Trigger 5 wrong-password login attempts against a test account from a Counter PC; verify account/IP lockout (`429`, 15 min) and confirm audit log records `FAILED_LOGIN` with the Counter PC's real LAN IP (`server/auth.ts:43-45`).
  4. Verify `cashier` receives HTTP `403` on restricted endpoints (`GET /api/reports/profit` / profit fields redacted, `GET /api/admin/backups`, `POST /api/admin/users`) and cannot override RBAC via direct HTTP requests.
  5. Test simultaneous sessions across `COUNTER-1` (`cashier`), `COUNTER-2` (second cashier user), and `ADMIN-PC` (`admin`); verify `F5` browser refresh preserves each session and `medinest_counter_code`.
* **Expected Result:** Password rotation enforced; `Secure` + `HttpOnly` cookie attributes present under HTTPS; `429` lockout & RBAC `403` enforced server-side; multi-user concurrent logins remain isolated.
* **Pass/Fail Criteria:** PASS if all auth, cookie, lockout, and RBAC checks behave as expected; FAIL if any restricted endpoint returns data to `cashier` or Stage 2/3 cookie lacks `Secure`.
* **Evidence to Collect:** Browser DevTools `Set-Cookie` screenshot, `429`/`403` screenshots, and multi-terminal login screenshots.
* **Risk if Failed:** Session hijacking on LAN, privilege escalation, or brute-force login vulnerability.

---

### Test 9 — Inventory, Batch, FEFO & Stock Reconciliation
* **Stage Scope:** Stage 1 (synthetic data), Stage 2 (pilot test items/catalog)
* **Prerequisites:** Test 8 PASS; logged in as `admin` or `manager`.
* **Exact Steps:**
  1. Verify seeded FEFO batches for `Napa Extend` (`MED-0001`: `NEX-26A` expiring in `+42 days`, `NEX-26B` in `+420 days`) and expired batch blocking for `Seclo 20` (`MED-0005`: `SCL-09X` expired `-15 days` vs. `SCL-204` `+290 days`) (`server/seed.ts:278-281, 365-368`).
  2. Sell `1 Box` (`120 Tablets`) + `3 Strips` (`36 Tablets` = `156 Tablets`) of `Napa Extend` at POS without manual batch override; confirm FEFO depletes `NEX-26A` (`144 -> 0`) first and draws the remaining `12 Tablets` from `NEX-26B` (`360 -> 348`).
  3. Attempt to sell `Seclo 20` expired batch `SCL-09X`; confirm POS/server blocks expired stock.
  4. Test manual override (`pos.manual_batch` permission required) with explicit override reason; confirm `sale_batch_allocations.is_manual_override = true` is logged.
  5. Run Inventory Ledger Reconciliation (**Inventory / Admin**) and confirm `healthy: true, discrepancyCount: 0`.
* **Expected Result:** Exact base-unit conversions (`Strip = 12`, `Box = 120`), strict FEFO allocation, expired batch rejection, and `0` ledger discrepancies.
* **Pass/Fail Criteria:** PASS if batch quantities match exact mathematical sums and reconciliation reports `healthy: true`; FAIL on any stock drift or expired-batch sale.
* **Evidence to Collect:** Batch movement history screenshot + Ledger Reconciliation result.
* **Risk if Failed:** Dispensing expired medicines or silent stock/COGS corruption.

---

### Test 10 — Purchase, Sales, Returns & Financial Reconciliation
* **Stage Scope:** Stage 1, Stage 2 (parallel verification)
* **Prerequisites:** Test 9 PASS.
* **Exact Steps:**
  1. Open independent cash drawers on `COUNTER-1` (`5000.00`) and `COUNTER-2` (`2500.00`).
  2. Create and receive a purchase invoice from `SUP-001` with partial cash payment + supplier due; confirm batch creation and supplier `current_balance` update.
  3. Complete concurrent POS sales on `COUNTER-1` (cash + line/invoice discount) and `COUNTER-2` (customer credit sale to `CUST-001` within `5000.00` credit limit).
  4. Double-click / retry an in-flight POS submission (or replay same `Idempotency-Key` with identical payload); verify **only one** invoice is created (`server/routes.ts:145-209`).
  5. Process a `RESTOCK_SELLABLE` sales return and a supplier purchase return; record an operational expense; close both `COUNTER-1` and `COUNTER-2` drawers and verify `expected_cash`, `actual_cash`, `variance`, and Profit/COGS reports match exact decimal arithmetic (`decimal.js`).
* **Expected Result:** Multi-counter cash drawers never cross-contaminate; idempotency blocks duplicate invoices; AR/AP, COGS, stock ledger, and drawer totals reconcile to the exact cent/paisa.
* **Pass/Fail Criteria:** PASS if zero duplicate invoices and 100% financial/stock parity; FAIL on any rounding mismatch or drawer collision.
* **Evidence to Collect:** Invoice numbers, counter cash closing summaries, and exported Excel report reconciliation sheet.
* **Risk if Failed:** Double billing, miscounted cash drawers, or inaccurate supplier/customer balances.

---

### Test 11 — Backup Scheduling, Verification & Isolated Restore Drill *(BitLocker Deferred to Stage 2/3)*
* **Stage Scope:** Stage 1 (Local backup, replication test & `medinest_restore_test` drill), Stage 2 & Stage 3 (+ BitLocker & secondary-PC key recovery)
* **Prerequisites:** Tests 1–6 PASS; `C:\ProgramData\MediNest\backups` writable by service account; local test destination folder (e.g., `C:\MediNestTestOffsite`) or USB drive (`E:\`) for Stage 1, or BitLocker-encrypted drive/NAS for Stage 2/3.
* **Exact Steps:**
  1. Trigger a **Manual Verified Backup** via **Admin -> Verified PostgreSQL Backups -> Create Verified Backup Now**; verify `.dump` file on disk, `pg_restore TOC verified`, and SHA-256 checksum logged in `backup_records`.
  2. Run off-site replication script (`tools\windows-backup-offsite.ps1`) to a local test folder (Stage 1) or encrypted USB/NAS (Stage 2/3), and test disconnected-drive error handling:
     ```powershell
     $offsiteDest = "C:\MediNestTestOffsite" # Stage 1 local drill (use encrypted E:\MediNestOffsiteBackups in Stage 2/3)
     powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\MediNest\tools\windows-backup-offsite.ps1" `
       -SourceDir "C:\ProgramData\MediNest\backups" -DestinationDir $offsiteDest -RetainCount 30
     Get-Content "C:\ProgramData\MediNest\logs\offsite-backup.log" -Tail 15
     ```
  3. **Isolated Restore Drill (Targets ONLY `medinest_restore_test` — Never Drops/Modifies Live `medinest`):**
     - Pick the verified `.dump` archive and verify SHA-256 against `.dump.sha256` and TOC via `pg_restore.exe --list`.
     - Execute `DROP DATABASE` and `CREATE DATABASE` in **separate `psql.exe` invocations** (never inside a single transaction block / multi-statement `-c`), guarded explicitly so `medinest` can never be targeted:
       ```powershell
       $RestoreDb = "medinest_restore_test"
       if ($RestoreDb -ne "medinest_restore_test") { throw "Safety abort: restore drill must target ONLY medinest_restore_test" }

       $pgSec  = Read-Host "Enter postgres superuser password" -AsSecureString
       $appSec = Read-Host "Enter medinest_app password" -AsSecureString

       # Step A & B: Separate psql invocations to drop and recreate ONLY medinest_restore_test
       $env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $pgSec).Password
       try {
         & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
           -c "DROP DATABASE IF EXISTS medinest_restore_test;"
         & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
           -c "CREATE DATABASE medinest_restore_test OWNER medinest_app ENCODING 'UTF8';"
       } finally {
         Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
       }

       # Step C: Restore into medinest_restore_test ONLY and verify row counts
       $env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $appSec).Password
       try {
         $latestDump = (Get-ChildItem "$offsiteDest\*.dump" | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).FullName
         if (-not $latestDump) { throw "No .dump file found in $offsiteDest" }
         & "C:\Program Files\PostgreSQL\15\bin\pg_restore.exe" --clean --if-exists --no-owner --no-privileges --exit-on-error --single-transaction `
           -h 127.0.0.1 -p 5432 -U medinest_app -d medinest_restore_test $latestDump
         & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U medinest_app -d medinest_restore_test `
           -c "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM medicines) AS medicines, (SELECT COUNT(*) FROM batches) AS batches, (SELECT COUNT(*) FROM sales) AS sales, (SELECT COUNT(*) FROM audit_logs) AS audit_logs;"
       } finally {
         Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
       }

       # Step D: Clean up isolated test DB (separate psql invocation; leaves live medinest untouched)
       $env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $pgSec).Password
       try {
         & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
           -c "DROP DATABASE IF EXISTS medinest_restore_test;"
       } finally {
         Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
       }
       ```
  4. Verify `AUTO_DAILY` scheduled backup execution (`AUTO_BACKUP_ENABLED=true`, `AUTO_BACKUP_HOUR=2` or morning startup catch-up).
  5. **Confidentiality / BitLocker & Secondary-PC Recovery Drill (Deferred to Stage 2/3 Real-Data Gate):**
     - In Stage 2/3 only: verify supported OS + BitLocker (`Get-BitLockerVolume -MountPoint C:`), enable **BitLocker To Go** (`manage-bde -on E: -RecoveryPassword`) across `>= 2` rotated USB drives (or SMBv3 + volume encryption on NAS), archive 48-digit Recovery Passwords in two offline locations, and unlock the USB drive on a secondary Windows PC using the 48-digit Recovery Password before restoring to `medinest_restore_test`.
* **Expected Result:** Verified `.dump` + `.sha256` produced and replicated; disconnected drive produces explicit error without harming primary backups; isolated `medinest_restore_test` restore matches live source row counts while live `medinest` remains untouched. *(Stage 2/3 additionally verifies BitLocker & secondary-PC key recovery.)*
* **Pass/Fail Criteria:** PASS in Stage 1 if backup, off-site copy, and isolated `medinest_restore_test` restore succeed cleanly without touching live `medinest`; Stage 2/3 additionally fails if BitLocker/recovery drill is incomplete.
* **Evidence to Collect:** `offsite-backup.log`, `.sha256` verification, and `medinest_restore_test` row counts (+ `Get-BitLockerVolume` and secondary-PC recovery evidence in Stage 2/3).
* **Risk if Failed:** Unrecoverable data loss on disk failure, broken restore workflow, or breach of pharmacy/patient confidentiality on stolen media in Stage 2/3.

---

### Test 12 — Audit Log Integrity *(Off-Server Anchoring Deferred to Stage 2/3)*
* **Stage Scope:** Stage 1 (internal chain + tamper negative test), Stage 2 & Stage 3 (live chain + daily external anchor)
* **Prerequisites:** Tests 8–11 PASS; logged in as `admin`.
* **Exact Steps:**
  1. Run **Verify Audit Chain** in Admin (`verifyAuditChain()` in `server/audit.ts:133-223`) and confirm `valid: true`.
  2. **Stage 1 Negative Tamper Test (Synthetic DB Only):** Inside a rolled-back or isolated test copy, alter one `audit_logs.reason` field via `psql` and confirm `verifyAuditChain()` detects `valid: false` at the exact tampered `seq`, then restore clean state.
  3. **Stage 2/3 Independent External Anchoring *(Deferred in Stage 1)*:**
     - Limitation: `verifyAuditChain()` uses an unkeyed SHA-256 chain (`server/audit.ts:22-61`) proving **internal consistency only**, and `exportAuditLogsExcelBuffer()` (`server/audit.ts:292-293`) caps exports at **`500`** rows (`server/audit.ts:272`).
     - In Stage 2/3, record a daily off-server **Audit Anchor** (`date_utc`, `max_seq`, `max_entry_hash`, `dump_filename`, `dump_sha256`) alongside the rotated off-site backup:
       ```powershell
       $appSec = Read-Host "Enter medinest_app password" -AsSecureString
       $env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $appSec).Password
       try {
         & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -h 127.0.0.1 -p 5432 -U medinest_app -d medinest -Atc `
           "SELECT COALESCE(MAX(seq),0) || ',' || COALESCE((SELECT entry_hash FROM audit_logs ORDER BY seq DESC LIMIT 1),'GENESIS') FROM audit_logs;"
       } finally {
         Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
       }
       ```
     - During weekly/monthly review, verify live `audit_logs WHERE seq = <anchored_max_seq>` still matches the off-server anchor's `entry_hash`.
* **Expected Result:** `verifyAuditChain()` returns `valid: true` and detects synthetic row mutation in Stage 1 *(Stage 2/3 additionally validates external anchor parity)*.
* **Pass/Fail Criteria:** PASS in Stage 1 if chain verification and tamper test pass (Stage 2/3 additionally requires off-server anchor match).
* **Evidence to Collect:** Audit verification screenshot (+ off-server anchor log entry in Stage 2/3).
* **Risk if Failed:** Silent alteration or truncation of financial/inventory audit history.

---

### Test 13 — Barcode Scanner Testing *(Deferred to Stage 2/3 On-Site Hardware)*
* **Stage Scope:** **Deferred in Stage 1 Local Testing**; required in **Stage 2** (Pilot on-site hardware) & **Stage 3** (Every counter terminal).
* **Prerequisites:** Physical USB HID barcode scanner connected to Counter PC, configured for **US QWERTY** layout with trailing **`Enter` / `CR` suffix** (`src/pages/PosPage.tsx`).
* **Exact Steps:**
  1. Open POS page on Counter PC, press `F2`, and confirm cursor focuses the search bar (`aria-label="Search medicine by brand, generic, code, barcode, or strength"`).
  2. Scan valid seeded barcode labels (`8901001000011`..`8901001000073`) or printed pilot labels + `Enter`; verify single-item auto-append (`qty = 1`) and search input reset.
  3. Perform 5 rapid consecutive scans; verify zero dropped digits or merged barcodes.
  4. Scan an unknown barcode and a zero-stock medicine barcode; verify inline error messages without mutating cart.
* **Expected Result:** Every scan matches accurately, handles rapid scans cleanly, and rejects unknown/zero-stock scans safely.
* **Pass/Fail Criteria:** PASS if 100% of scans resolve accurately on physical USB scanner; FAIL if `Enter` suffix missing, digits dropped, or keyboard locale scrambles characters.
* **Evidence to Collect:** Completed POS test invoice + physical scanner model/settings record.
* **Risk if Failed:** Wrong medicine billed or slow checkout queues at counters.

---

### Test 14 — Thermal / A5 Receipt Printer Testing *(Deferred to Stage 2/3 On-Site Hardware)*
* **Stage Scope:** **Deferred in Stage 1 Local Testing**; required in **Stage 2** (Pilot on-site hardware) & **Stage 3** (Production printers).
* **Prerequisites:** Physical 80mm thermal receipt printer or A5/A4 laser printer installed with Windows driver; Chromium/Edge print headers/footers disabled and margins/paper size matched (`src/components/ReceiptPrintModal.tsx`, `src/index.css`). *(Note: MediNest supports browser printing for `A5`, `80mm Thermal`, and `A4`—not raw ESC/POS commands and not 58mm paper.)*
* **Exact Steps:**
  1. Print a completed multi-line invoice (including discount, due/paid split, English + UTF-8 product names, and pharmacy license/footer) in the target store format (`80mm Thermal` or `A5`).
  2. Inspect physical paper alignment, line wrapping, font legibility, and currency symbol (`৳` or configured currency).
  3. Confirm printing does **not** trigger a duplicate sale in **Sales History**.
* **Expected Result:** Cleanly aligned receipt within printable bounds, crisp text, exact totals, and single invoice record.
* **Pass/Fail Criteria:** PASS if physical printout is legible, unclipped, and matches DB invoice; FAIL if lines clip off 80mm paper or fonts render garbled.
* **Evidence to Collect:** Photo/scan of physical printed receipt alongside matching invoice screenshot.
* **Risk if Failed:** Unreadable patient receipts or wasted paper/reprints at peak counter hours.

---

### Test 15 — Windows Restart & Automatic Service Recovery
* **Stage Scope:** Stage 1 (Lab), Stage 2 (Pre-announced maintenance window only after all POS sales/drawers are saved)
* **Prerequisites:** Tests 1–8 PASS; open POS invoices closed; all users notified.
* **Exact Steps:**
  1. Confirm `MediNestServer` (`Auto`, `DependOnService postgresql*`) and PostgreSQL 15 (`Automatic`) are running, then initiate a graceful host reboot:
     ```powershell
     Restart-Computer -Confirm
     ```
  2. After Windows boots back to the lock/login screen (do **not** manually start any service or Node command), query status from PowerShell or verify from a Counter PC:
     ```powershell
     Get-Service -Name MediNestServer, postgresql* | Format-Table Name, Status, StartType
     sc.exe qc MediNestServer
     Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 10
     ```
  3. Log in from a Counter PC and confirm pre-reboot invoices, batches, open cash drawers, and audit entries remain intact.
* **Expected Result:** PostgreSQL 15 starts first, SCM starts `MediNestServer` automatically via `DependOnService`, `/api/health` returns `ok: true`, and zero manual terminal steps are required.
* **Pass/Fail Criteria:** PASS if both services reach `Running` automatically after reboot and data persists; FAIL if `MediNestServer` stays stopped or fails startup race against PostgreSQL.
* **Evidence to Collect:** Post-reboot `Get-Service`, `sc.exe qc MediNestServer`, `/api/health` response, and POS UI confirmation.
* **Risk if Failed:** Pharmacy cannot reopen after overnight power outages or Windows Updates without IT support.

---

### Test 16 — Data Persistence After Unexpected Shutdown
* **Stage Scope:** **Stage 1 Isolated Laboratory ONLY** for `taskkill` simulation; **Stage 3 Production uses UPS battery-hold & graceful-shutdown readiness audit ONLY (prohibited from live `taskkill`).**
* **Prerequisites:** Stage 1 Lab host with a verified pre-test backup taken immediately prior (Test 11).
* **Exact Steps (Stage 1 Lab Simulation):**
  1. Record a known committed sale invoice number and audit `MAX(seq)` while `MediNestServer` is running.
  2. Locate **only** MediNest's specific `MediNestServer` PID and PostgreSQL 15 service PID (`Win32_Service`, never broad `/IM postgres.exe`) and simulate hard termination:
     ```powershell
     # STAGE 1 LABORATORY ONLY — never run on live pilot/production data
     $pgSvc = @(Get-Service -Name "postgresql*15*" -ErrorAction SilentlyContinue) | Select-Object -First 1
     if (-not $pgSvc) { throw "PostgreSQL 15 service not found" }
     $pgPid = (Get-CimInstance Win32_Service -Filter "Name='$($pgSvc.Name)'").ProcessId
     $mnPid = (Get-CimInstance Win32_Service -Filter "Name='MediNestServer'").ProcessId
     if ($pgPid -le 0 -or $mnPid -le 0) { throw "Expected running MediNestServer and PostgreSQL PIDs" }

     taskkill /F /PID $mnPid /T
     taskkill /F /PID $pgPid /T
     ```
  3. Restart PostgreSQL 15 and `MediNestServer`, probe `/api/health`, check PostgreSQL logs for clean WAL crash recovery, and run **Verify Audit Chain** (`Test 12`) + **Inventory Ledger Reconciliation** (`Test 9`).
* **Expected Result:** PostgreSQL WAL replays cleanly; all previously committed sales, batches, and cash sessions remain intact; Audit Chain = `VALID` and Ledger Reconciliation = `HEALTHY`.
* **Pass/Fail Criteria:** PASS if zero committed data is lost and both integrity checks pass; FAIL if DB fails to start or ledger/audit discrepancies appear.
* **Evidence to Collect:** Pre/post invoice & `MAX(seq)` comparison, PostgreSQL WAL recovery log excerpt, and Audit/Ledger verification outputs.
* **Risk if Failed:** Power loss without UPS could corrupt un-flushed state or lose recent transactions.

---

## Final Deployment Readiness Verdict

| Stage | Current Status | Readiness Verdict & Blocking Requirements |
| --- | --- | --- |
| **Linux Container Baseline** | Audited (Unmodified Source) | Codebase architecture (PostgreSQL 15, Node.js 22 + Express + TypeScript, React/Vite) is verified in the Linux sandbox only. Target Windows hardware execution remains **`0 / 16`**. |
| **Stage 1 — Local / Isolated Lab Testing** | **READY TO BEGIN** | Ready for local execution on a 64-bit Windows 10 or Windows 11 PC (Home/Pro) or Windows Server using **synthetic/seeded data only** (`BIND_HOST=127.0.0.1` host-only, or `0.0.0.0` on isolated lab LAN; public internet exposure prohibited). Covers Tests 1–12, 15, and 16 (`Test 5B-2`, physical scanner/printer `13–14`, BitLocker, and TLS deferred to Stage 2/3). |
| **Stage 2 — Controlled Real-Data Pilot** | **HOLD / CONDITIONAL (BLOCKED)** | **Out of scope for initial local testing; do not enter real pharmacy data** until: (1) Stage 1 local checks pass, (2) host runs an approved supported OS (**Windows 11 Pro**, supported **Windows Server**, or documented LTSC/active ESU exception—ordinary Windows 10 Pro 22H2 is rejected), (3) HTTPS TLS reverse proxy on port `443` (`BIND_HOST=127.0.0.1`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`, TCP `3000` blocked on LAN) is active, (4) BitLocker + BitLocker To Go with offline recovery key custody are enabled, (5) daily off-server audit anchoring is active, and (6) on-site USB scanner (Test 13), printer (Test 14), and multi-counter workflows are tested. |
| **Stage 3 — Production Go-Live** | **NOT READY (`NO-GO`)** | **`0 / 16` Windows target tests executed.** Production cutover and online hosting are out of scope for current local testing and remain blocked until full Stage 1 + Stage 2 sign-off on an approved supported OS, BitLocker key-recovery drill, isolated off-site `pg_restore` drill, reboot recovery (Test 15), and UPS readiness verification are documented. |
