# MediNest — Windows Production Deployment, Storage, Security & Recovery Guide

This guide covers end-to-end production deployment of **MediNest** on a Windows Host PC serving multiple counter PCs on a local area network (LAN), backed by a central **PostgreSQL 15+** database. For hardware sizing, USB barcode scanner testing, receipt printer compatibility, staff onboarding, and the 5-stage controlled pharmacy pilot checklists, see [`docs/PHASE7_PILOT_RUNBOOK.md`](./PHASE7_PILOT_RUNBOOK.md). For the gated 16-area Windows validation checklist (Stages 1–3, currently `0 / 16` target Windows tests executed), see [`docs/WINDOWS_DEPLOYMENT_CHECKLIST.md`](./WINDOWS_DEPLOYMENT_CHECKLIST.md).

---

## Section A — Clean Windows Installation Guide (Step-by-Step)

1. **Confirm Host Machine Prerequisites**:
   - OS:
     - **Stage 1 Local Synthetic Testing:** Any 64-bit **Windows 10 or Windows 11** PC (Home or Pro) or **Windows Server** capable of running Node.js 22 LTS and PostgreSQL 15 suffices for local synthetic-data testing (BitLocker is not required for Stage 1 synthetic data).
     - **Stage 2 Pilot & Stage 3 Production:** Requires **Windows 11 Pro** or a currently supported **Windows Server** edition (`2022` / `2025`, 64-bit, TPM 2.0 + BitLocker-capable), connected to a UPS battery backup. *(Windows 10 version 22H2 reached end of support on October 14, 2025; ordinary Windows 10 Pro is **not** an approved real-data pilot or production host unless a specifically eligible **LTSC** edition or active **ESU** arrangement is verified and documented with its edition, version, and support/ESU validity.)*
   - Install **Node.js v22.18+ LTS** (64-bit Windows installer; `server.ts` executes natively under Node 22). Verify with `node -v`.
   - Install **PostgreSQL 15 or 16** for Windows (keep *Command Line Tools* checked so `pg_dump.exe` and `pg_restore.exe` are installed in `C:\Program Files\PostgreSQL\15\bin`).
   - Install **NSSM (Non-Sucking Service Manager)** and place `nssm.exe` in `C:\Tools\nssm\` (or on system `PATH`).
2. **Create Least-Privilege PostgreSQL Database & Role (Separate `psql` Invocations)**:
   Run `CREATE ROLE`, password assignment (`\password`), and `CREATE DATABASE` in **separate `psql` invocations** (`CREATE DATABASE` cannot execute inside a transaction block or multi-statement `psql -c` command):
   ```powershell
   # Invocation 1: Create non-superuser role (prompts interactively for postgres password)
   & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
     -c "CREATE ROLE medinest_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;"

   # Invocation 2: Assign medinest_app password securely via masked interactive prompt
   & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d postgres
   # Inside psql prompt:
   #   \password medinest_app
   #   \q

   # Invocation 3 (separate invocation): Create database owned by medinest_app
   & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -d postgres `
     -c "CREATE DATABASE medinest OWNER medinest_app ENCODING 'UTF8';"
   ```
   Verify `pg_hba.conf` uses `scram-sha-256` authentication and `postgresql.conf` keeps `listen_addresses = 'localhost'` (so PostgreSQL port `5432` stays local to the host).
3. **Prepare Persistent Data & Application Folders**:
   - Place the MediNest application in `C:\MediNest`.
   - Create persistent storage root `C:\ProgramData\MediNest` (outside `C:\MediNest` so app upgrades never touch backups or uploads).
4. **Configure `.env`**:
   Copy `.env.example` to `C:\MediNest\.env` and set:
   ```ini
   PORT=3000
   # Use 127.0.0.1 for host-only local testing (or behind local TLS proxy in Stage 2/3);
   # use 0.0.0.0 ONLY when isolated local LAN access is required during Stage 1 testing.
   BIND_HOST=127.0.0.1
   NODE_ENV=production
   COOKIE_SECURE=false
   TRUST_PROXY=false

   PGHOST=127.0.0.1
   PGPORT=5432
   PGDATABASE=medinest
   PGUSER=medinest_app
   PGPASSWORD=<set-strong-unique-password-in-ACL-protected-env>
   PGSSL=disable
   PGPOOL_MAX=20
   PG_CONNECT_RETRIES=6

   PHARMACY_DATA_DIR=C:\ProgramData\MediNest
   AUTO_BACKUP_ENABLED=true
   AUTO_BACKUP_HOUR=2
   MIN_BACKUP_FREE_BYTES=33554432
   # Optional if PostgreSQL bin is in a non-default location:
   # PG_BIN_DIR=C:\Program Files\PostgreSQL\15\bin
   ```
   > Only set `COOKIE_SECURE=true` and `TRUST_PROXY=true` if terminating HTTPS behind a trusted local reverse proxy (Caddy/Nginx/IIS). On direct HTTP LAN, keep both `false`.
5. **Install Dependencies & Build Production Frontend**:
   From `C:\MediNest` (using the committed `package-lock.json` for deterministic dependency versions):
   ```powershell
   npm ci
   npm run build
   # Optional if removing devDependencies after building on an offline target:
   # npm prune --omit=dev
   ```
6. **Verify First Startup**:
   Run a quick foreground test:
   ```powershell
   $env:NODE_ENV="production"
   npm start
   ```
   Confirm console prints `MediNest Pharmacy Management Server running on 0.0.0.0:3000` and `http://<LAN-IP>:3000`, and `http://127.0.0.1:3000/api/health` returns `{"ok":true,...}`. Press `Ctrl+C`.
7. **Configure Static LAN IP / DHCP Reservation**:
   Assign a static IPv4 address (e.g., `192.168.1.25`) to the host server via Windows Network Adapter settings or router DHCP reservation (see LAN guide below).
8. **Register Windows Service & Configure Firewall**:
   Run as Administrator:
   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\MediNest\tools\windows-install-service.ps1
   ```
   This registers `MediNestServer` via NSSM with `NODE_ENV=production`, `DependOnService postgresql-x64-*`, auto-restart (`5000 ms`), 10 MB log rotation, and a Private-profile Windows Defender Firewall rule allowing TCP port `3000`.
9. **First-Time Pharmacy Onboarding**:
   Open `http://192.168.1.25:3000` in a browser, log in with default seeded `admin` credentials (`Admin@123`), immediately set a strong new admin password (forced via `must_change_password`), and save Pharmacy Profile & printer settings (`A5` default).
10. **Connect Counter Terminals (`COUNTER-1`, `COUNTER-2`, `COUNTER-3`)**:
    Bookmark `http://192.168.1.25:3000` on each counter PC browser, select the terminal's Counter ID in POS/Finance (`COUNTER-1`, `COUNTER-2`, etc.), and open independent counter cash drawers before billing.

---

## Section B — Windows Service Management

Once installed with `tools\windows-install-service.ps1`, manage `MediNestServer` from an elevated PowerShell or Command Prompt:

- **Check service status**:
  ```powershell
  Get-Service MediNestServer, postgresql*
  nssm status MediNestServer
  ```
- **Start / Stop / Restart**:
  ```powershell
  nssm start MediNestServer
  nssm stop MediNestServer
  nssm restart MediNestServer
  ```
- **Inspect Logs**:
  - Standard output: `C:\ProgramData\MediNest\logs\medinest-stdout.log`
  - Errors / crash stack traces: `C:\ProgramData\MediNest\logs\medinest-stderr.log`
  - Live tail in PowerShell:
    ```powershell
    Get-Content C:\ProgramData\MediNest\logs\medinest-stderr.log -Tail 50 -Wait
    ```
- **Log Rotation**:
  Configured in NSSM (`AppRotateFiles=1`, `AppRotateOnline=1`, `AppRotateBytes=10485760` = 10 MB per file).

---

## Section C — Multi-PC LAN & Firewall Hardening

1. **Host-Only vs. Isolated LAN & Static IP Stability**:
   - For single-PC local testing on the host machine only, set `BIND_HOST=127.0.0.1` and access `http://127.0.0.1:3000`.
   - Set `BIND_HOST=0.0.0.0` **only** when isolated local LAN access from test counter PCs is required (Stage 1 synthetic data); assign a fixed LAN IPv4 (e.g., `192.168.1.25`) or router MAC-DHCP reservation.
   - `getLanUrls()` automatically ignores `169.254.x.x` link-local APIPA addresses and prioritizes RFC1918 LAN IPv4 addresses.
2. **Windows Defender Firewall Rules & Public Internet Prohibition**:
   - **Prohibited:** **Never** expose MediNest (`3000`/`443`) or PostgreSQL (`5432`) to the **public internet** (no router port forwarding, no WAN exposure, no `Allow` rules on the `Public` Windows Firewall profile).
   - **Stage 1 Isolated LAN HTTP (Synthetic Data Only):** Allow inbound TCP port `3000` scoped strictly to `-Profile Private -RemoteAddress LocalSubnet` (disable this rule when testing host-only `127.0.0.1` or when cutting over to Stage 2/3 HTTPS `443`).
   - **Do NOT expose PostgreSQL TCP port `5432`** to counter PCs, `Public` profiles, or external networks; keep `listen_addresses = 'localhost'`.
   - Verify active rules:
     ```powershell
     Get-NetFirewallRule -DisplayName "MediNest*" | Format-Table DisplayName, Profile, Enabled, Action
     ```
3. **Browser & Session Behavior Across Local / LAN**:
   - `express-rate-limit` / login attempt throttling uses real socket IP (`TRUST_PROXY=false`) so clients cannot spoof `X-Forwarded-For`.
   - `localStorage` stores only non-sensitive UI counter preference (`medinest_counter_code`); auth cookies are HttpOnly `SameSite=Lax`.
   - Stage 2/3 real-data pilot & production requirement: terminate HTTPS via a local Caddy/Nginx/IIS TLS reverse proxy on port `443`, set `BIND_HOST=127.0.0.1`, `COOKIE_SECURE=true`, and `TRUST_PROXY=true` in `.env`, disable direct LAN access to TCP `3000`, and restart `MediNestServer`.

---

## Section D — Storage, Disk Management & Backups

### Persistent Directory Layout (`PHARMACY_DATA_DIR = C:\ProgramData\MediNest`)
| Folder | Purpose | Typical Size / Growth |
| --- | --- | --- |
| `backups\` | Verified `pg_dump` custom archives (`.dump`) | Compact compressed dumps; auto-pruned by `backup_retention_count` (default 14, min 3) |
| `logs\` | NSSM service stdout & stderr logs | Auto-rotated at 10 MB (`AppRotateBytes=10485760`) |
| `uploads\` | Staging directory for Excel imports | Transient / small |
| PostgreSQL `data\` | Central database tables, WAL, indexes | Main DB footprint (plan ≥ 20 GB free SSD space) |

### Automated Session & Idempotency Cleanup
- `cleanupExpiredOperationalState()` runs at server startup and every 6 hours, pruning expired `sessions` (`expires_at < NOW()`) and `idempotency_keys` older than 30 days so PostgreSQL storage stays bounded cleanly over years of operation.
- All financial ledger tables (`sales`, `purchases`, `payments`, `stock_movements`, `audit_logs`) are retained permanently for regulatory and accounting integrity.

### On-Site & Off-Site Backup Strategy
1. **Verified On-Site Backups (Manual + Automated Daily)**:
   - **Automated Daily Scheduler (`AUTO_DAILY`)**: Enabled by default (`AUTO_BACKUP_ENABLED=true`, `AUTO_BACKUP_HOUR=2`). MediNest checks at startup and hourly thereafter; once the scheduled hour is reached (or immediately upon morning startup if the server was powered off overnight), it automatically creates one verified `AUTO_DAILY` `pg_dump` archive for the day.
   - **Manual On-Demand Backups (`MANUAL`)**: Triggered anytime from **Admin -> Verified PostgreSQL Backups -> Create Verified Backup Now**.
   - Every backup runs `pg_dump --format=custom --no-owner --no-privileges --schema=public`, enforces a pre-dump free disk space check (`MIN_BACKUP_FREE_BYTES`, default `32 MB` or `50%` of live DB size), validates TOC with `pg_restore --list`, stores streaming SHA-256 checksums in `backup_records`, and prunes retention independently per `backup_type` so `PRE_RESTORE` snapshots never evict `MANUAL` or `AUTO_DAILY` backups.
2. **Automated Daily Off-Site Sync (USB / NAS / Network Share)**:
   - Schedule `tools\windows-backup-offsite.ps1` once daily in Windows Task Scheduler (e.g., 23:30 after pharmacy close):
     ```powershell
     powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\MediNest\tools\windows-backup-offsite.ps1" -SourceDir "C:\ProgramData\MediNest\backups" -DestinationDir "E:\MediNestOffsiteBackups" -RetainCount 30
     ```
   - Copies `.dump` files atomically via `.tmp`, verifies SHA-256 parity on destination, writes `.sha256` sidecars, and retains the newest 30 archives off-site.
3. **Low-Disk Space Prevention**:
   - Maintain at least **20% or ≥ 10 GB free SSD space** on both `C:\` and your off-site drive.
   - Before running `pg_dump` or `pg_restore` staging, MediNest checks free filesystem bytes via `statfs` and rejects with HTTP `507` before entering maintenance mode or touching the database. Temporary dump files are cleaned up automatically and the live database stays unaffected.

---

## Section E — Failure Recovery, Restore & Simple Monitoring

### 1. Health Endpoint & Simple Monitoring
- Probe `http://127.0.0.1:3000/api/health` (unauthenticated, safe summary — exposes only `ok`, timestamp, DB connectivity boolean, and `dbLatencyMs`; returns HTTP `503` if PostgreSQL is unreachable or restoring):
  ```powershell
  Invoke-RestMethod http://127.0.0.1:3000/api/health
  ```
- Optional 5-minute Windows Task Scheduler check: alert or log if `/api/health` does not return HTTP `200`.

### 2. Failure & Recovery Scenarios
| Failure Scenario | Expected Behavior & Automatic Recovery | Operator Verification Step |
| --- | --- | --- |
| **Node.js backend crashes / `SIGKILL`** | NSSM restarts `MediNestServer` within `5s`; uncommitted PostgreSQL transactions roll back automatically; existing logged-in cookies remain valid (`sessions` stored in PG). | Check `Get-Service MediNestServer` and `medinest-stderr.log`; refresh POS browser. |
| **PostgreSQL backend disconnects / service stops** | Active DB calls fail closed with HTTP `503` JSON (`Database temporarily unavailable...`); `pg.Pool` reconnects automatically on transient backend drops (`Test 5B-1`) while `MediNestServer` stays running. Note: Because `MediNestServer` declares `DependOnService` on PostgreSQL in Windows SCM (`Test 15`), stopping the PostgreSQL Windows service via SCM stops dependent `MediNestServer` first (temporary dependency-clearing test `Test 5B-2` is deferred pending isolated VM validation). | Check `Get-Service postgresql*, MediNestServer`; run `/api/health` until `200 OK`. |
| **LAN cable / Wi-Fi drop during invoice submit** | Frontend locks submit button and preserves the exact `Idempotency-Key` until completion or form edit; retrying sends the same key and receives the original invoice (`201`/`200`) without double billing. | Click Save/Complete again once network returns; confirm only one invoice number exists. |
| **Windows Server host reboot (power outage)** | PostgreSQL starts first, followed by `MediNestServer` (`DependOnService`). Boot takes effect cleanly without manual terminal commands. | Check `/api/health` and inspect open cash sessions on Counter browsers. |
| **Browser closed or refreshed mid-shift** | Cash session remains `OPEN` on server for that `COUNTER-X`; user session cookie remains valid; simply log back in or refresh. | Verify `Counter ID` selector matches terminal and open drawer totals match. |
| **Corrupted data / operator disaster** | Restore via **Admin -> Verified PostgreSQL Backups -> Restore**. System verifies SHA-256 + `pg_restore --list`, captures a `PRE_RESTORE` dump, blocks concurrent requests (`503` maintenance lock), restores atomically (`--single-transaction`), verifies audit hash chain & inventory ledger, or auto-rolls back to `PRE_RESTORE` on failure. | Log back in and verify Audit Chain = `VALID` and Ledger Reconciliation = `HEALTHY`. |

### 3. Isolated Test Restore Drill (`medinest_restore_test`) & Disaster Restore
For **validation drills** (without risking the live `medinest` database), always create and restore into an isolated **`medinest_restore_test`** database using separate `DROP DATABASE` and `CREATE DATABASE` `psql` invocations—**never** drop or overwrite live `medinest` during a test drill.

If the server disk failed and you are restoring onto a clean Windows host:
1. Reinstall PostgreSQL 15+, then create non-superuser role `medinest_app` and empty database `medinest` in separate `psql` invocations (Section A, Step 2).
2. Verify off-site archive checksum:
   ```powershell
   Get-FileHash E:\MediNestOffsiteBackups\medinest-pg-backup-*.dump -Algorithm SHA256
   ```
   Compare against `.sha256` sidecar.
3. Verify archive TOC and restore:
   ```powershell
   pg_restore --list E:\MediNestOffsiteBackups\<file>.dump
   pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --single-transaction -h 127.0.0.1 -U medinest_app -d medinest E:\MediNestOffsiteBackups\<file>.dump
   ```
4. Start `MediNestServer` and confirm `/api/health`, **Audit Chain**, and **Inventory Reconciliation** pass cleanly.
