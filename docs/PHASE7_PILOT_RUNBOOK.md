# MediNest — Phase 7: Windows Server Deployment & Controlled Pharmacy Pilot Runbook

This runbook translates MediNest's verified codebase into an on-site Windows deployment, multi-counter LAN validation, hardware checklist, staff onboarding guide, and supervised pilot plan.

> **Validation Status (`0 / 16` Windows Tests Executed):** Only items tested against actual target Windows PCs, TLS reverse proxies, BitLocker drives, USB scanners, and physical thermal/laser printers may be checked off during validation. Automated software tests on Linux do **not** validate physical Windows hardware or OS behavior, and **MediNest is NOT ready for production cutover (`Stage 3: NO-GO`)**.
>
> See [`docs/WINDOWS_DEPLOYMENT_CHECKLIST.md`](./WINDOWS_DEPLOYMENT_CHECKLIST.md) for the full 16-area test procedures (note: **Test 5B-2** remains **deferred** pending manual end-to-end validation in an isolated Windows 10/11 VM) and [`docs/DEPLOYMENT_AND_RECOVERY.md`](./DEPLOYMENT_AND_RECOVERY.md) for backup and recovery procedures.

---

## 1. Deployment Security Stages & Windows Architecture

### Three Deployment Security Stages (Aligned with `WINDOWS_DEPLOYMENT_CHECKLIST.md`)
Do not confuse the **three Deployment Security Stages** (security & data-handling boundaries) with the **five Operational Pilot Stages (`A`–`E`)** in Section 9:

| Deployment Security Stage | Data Classification | Network & TLS Mode | Current Readiness |
| --- | --- | --- | --- |
| **Stage 1 — Isolated Laboratory / Local Testing** | **Synthetic / seeded test data only** (no real patient or pharmacy records) | `BIND_HOST=127.0.0.1` for host-only testing, or `0.0.0.0` **only** for isolated local LAN access (`TRUST_PROXY=false`, `COOKIE_SECURE=false`; public internet prohibited) | **READY TO BEGIN** (`0 / 16` Windows tests executed) |
| **Stage 2 — Controlled Real-Data Pilot** | Live parallel pharmacy records alongside existing ledger | **Mandatory HTTPS via trusted local TLS reverse proxy** (`TCP 443` Private/LocalSubnet; Node bound to `BIND_HOST=127.0.0.1`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`; TCP `3000` LAN access **blocked**; public internet prohibited) | **HOLD / CONDITIONAL (BLOCKED)** |
| **Stage 3 — Production Go-Live** | Sole authoritative pharmacy ledger & POS | **Mandatory HTTPS (`TCP 443`) + BitLocker + Off-Site Encrypted Backups + Daily External Audit Anchor + Rotated Credentials** | **NO-GO (NOT READY)** |

> **Critical Transport & Scope Policy:** Stage 1 covers **local synthetic-data testing only** (authentication, RBAC, inventory, FEFO, POS, finance, returns, audit integrity, local backup/`medinest_restore_test` restore, service recovery `5A`/`5B-1`, and reboot recovery `Test 15`). Physical USB barcode scanners, receipt printers, and production controls are **deferred to Stage 2/3**. Direct HTTP LAN access is **never acceptable** for real-data pilot (`Stage 2`) or production (`Stage 3`), and **public internet exposure is strictly prohibited across all stages**.

### Central Server & Client Topology

* **Central Server PC (Stage 1: Any 64-bit Windows 10/11 or Windows Server; Stage 2/3: Windows 11 Pro or currently supported Windows Server 64-bit):**
  * **Stage 1 Local Compatibility vs. Stage 2/3 Production OS Policy:** For **Stage 1 isolated synthetic-data testing**, any 64-bit Windows 10 or Windows 11 PC (Home/Pro) or Windows Server running Node.js v22.18+ LTS and PostgreSQL 15 is sufficient without BitLocker or Pro-edition requirements. For **Stage 2 (real-data pilot)** and **Stage 3 (production)**, Windows 10 version 22H2 (EOL October 14, 2025) is **not** approved; require **Windows 11 Pro** or a currently supported **Windows Server** (`2022`/`2025`), unless a specifically eligible **Windows 10 LTSC** or active **Extended Security Updates (ESU)** arrangement is verified and documented (edition, version/build, and support/ESU validity).
  * Runs **PostgreSQL 15+** bound strictly to loopback (`127.0.0.1:5432`, `scram-sha-256` authentication).
  * Runs **MediNest Node.js v22 LTS (`node server.ts`)** via **NSSM** Windows Service `MediNestServer`, serving REST `/api/*` and the Vite production bundle (`dist/`).
  * **Stage 2 & Stage 3 Mandatory TLS Reverse Proxy (Caddy, Nginx, or IIS ARR):**
    * Listens on **TCP `443` (HTTPS)** for `Private` / `LocalSubnet` counter PCs and proxies upstream to `http://127.0.0.1:3000` (`BIND_HOST=127.0.0.1`).
    * Must **overwrite and sanitize** incoming `X-Forwarded-For` (setting the true TCP peer IP) and `X-Forwarded-Proto` (setting `https`) on every request so LAN clients cannot spoof rate-limit IPs or scheme headers when `TRUST_PROXY=true` (`server.ts:147`, `server/auth.ts:43-45`).
    * Must present a certificate issued by the pharmacy's internal CA with **Subject Alternative Name (SAN)** entries matching the exact LAN hostname and/or static LAN IP used by Counter PCs.
    * Direct LAN access to **TCP `3000` must be blocked** at Windows Defender Firewall during Stage 2 and Stage 3 so clients cannot bypass TLS or forge forwarded headers.
  * Stores persistent backups, restore staging, and uploads under `PHARMACY_DATA_DIR=C:\ProgramData\MediNest`.
* **Client Counter / Workstation PCs (`COUNTER-1`, `COUNTER-2`, `COUNTER-3`, `ADMIN-PC`, `INVENTORY-PC`):**
  * **Stage 1 Lab (Synthetic Only):** Connect via browser to `http://<LAB-SERVER-IP>:3000`.
  * **Stage 2 & Stage 3 (Real Data):** Install and trust the internal CA root certificate in the Windows Trusted Root Certification Authorities store, then connect **only** via `https://<SERVER-LAN-HOST-OR-IP>` (`Chrome` / `Edge`) with zero TLS/SAN warnings.
  * **Never** install PostgreSQL clients on counter PCs or expose TCP port `5432` to the LAN.

### Verified Supported Path Mapping (Code-Verified in `server/db.ts` & `tools/windows-install-service.ps1`)
| Directory / File | Controlled By | Purpose |
| --- | --- | --- |
| `C:\MediNest\` | NSSM `AppDirectory` | Application source, `package.json`, `package-lock.json`, `server.ts`, built `dist/`, `tools\` |
| `C:\MediNest\.env` | `dotenv/config` | Environment secrets & PostgreSQL credentials (excluded from Git via `.gitignore`; ACL-restricted) |
| `C:\ProgramData\MediNest\` | `PHARMACY_DATA_DIR` | Persistent root outside app install folder |
| `C:\ProgramData\MediNest\backups\` | `BACKUP_DIR` (`server/db.ts`) | Verified `pg_dump` `.dump` archives |
| `C:\ProgramData\MediNest\restore-staging\` | `RESTORE_STAGING_DIR` (`server/db.ts`) | Transient SHA-256 verified restore staging |
| `C:\ProgramData\MediNest\uploads\` | `UPLOAD_DIR` (`server/db.ts`) | Transient `.xlsx` import staging |
| `C:\ProgramData\MediNest\logs\` | NSSM `AppStdout` / `AppStderr` | Auto-rotated 10 MB service logs + `offsite-backup.log` |
| `C:\Program Files\PostgreSQL\15\data\` | PostgreSQL Windows Service | Central relational database cluster |

> Note: MediNest maps `backups`, `restore-staging`, and `uploads` inside `PHARMACY_DATA_DIR` (`server/db.ts:22-24`), while NSSM writes service logs to `$DataDir\logs`. Keep all app files in `C:\MediNest` and all runtime/backup data in `C:\ProgramData\MediNest`.

---

## 2. Server PC Hardware Specifications

| Component | Minimum Recommended (2 Counters + Admin) | Preferred Configuration (3+ Counters, High Volume) |
| --- | --- | --- |
| **OS** | **Stage 2/3:** **Windows 11 Pro** or currently supported **Windows Server** (64-bit, TPM 2.0 + BitLocker). **Stage 1 local testing:** any 64-bit Windows 10/11 or Windows Server | **Windows 11 Pro** or **Windows Server 2022 / 2025** Standard (64-bit, TPM 2.0 + BitLocker) |
| **CPU** | Intel Core i3 (12th Gen+) or AMD Ryzen 3 (5000+) | Intel Core i5 (12th Gen+) / Xeon / Ryzen 5 (6+ cores) |
| **RAM** | 8 GB DDR4 | 16 GB DDR4/DDR5 |
| **Storage** | 256 GB NVMe SSD (≥ 30 GB free) | 512 GB NVMe SSD (or RAID-1 mirror) + ≥ 2 rotated BitLocker To Go USB 3.0 drives / encrypted NAS |
| **Network** | 1 Gbps wired Ethernet (Cat6 to router/switch) | 1 Gbps wired Ethernet (static IP / MAC DHCP reservation) |
| **Power** | 650VA Offline/Line-Interactive UPS | 1000VA+ Online/Line-Interactive UPS with ≥ 15 min runtime |

> **Windows OS Support & BitLocker Edition Policy:** BitLocker and Windows 11 Pro / supported Windows Server OS requirements apply to **Stage 2 real-data pilot** and **Stage 3 production** (ordinary Windows 10 Pro 22H2 reached EOL October 14, 2025 and is not approved for Stage 2/3 unless verified **LTSC** or active **ESU** validity is documented; Windows **Home** editions lack BitLocker). For **Stage 1 isolated local testing with synthetic data**, any 64-bit Windows 10 or Windows 11 PC is acceptable without BitLocker.

**Dedicated Server Hygiene Rule**: Do not use the MediNest server PC for gaming, torrenting, unverified downloads, personal web browsing, or unapproved USB drives. Unrelated software increases malware risk, steals RAM/disk I/O from PostgreSQL WAL commits, and risks unplanned reboots during active billing.

---

## 3. Windows Server Preparation, PostgreSQL, NSSM & Rollback

### A. Host, PostgreSQL 15 & Application Installation
1. Apply all pending **Windows Updates** and pause forced daytime auto-restarts (configure Active Hours).
2. Create/verify a password-protected **Administrator** account for installation and non-admin standard Windows accounts for staff. Verify **BitLocker** readiness (`Pro`/`Enterprise`/`Server` + TPM 2.0) before Stage 2.
3. Set Power Options to **High Performance** and disable **Sleep / Hibernate** (`Turn off hard disk: Never`, `Put computer to sleep: Never`).
4. Install **Node.js v22.18+ LTS** (64-bit MSI, e.g. `v22.23.x`) so `node server.ts` executes TypeScript natively, and verify `node -v`.
5. Install **PostgreSQL 15** (or 16; keep **Command Line Tools** checked so `pg_dump.exe`, `pg_restore.exe`, and `psql.exe` exist). Confirm `postgresql.conf` keeps `listen_addresses = 'localhost'` on port `5432` and `pg_hba.conf` enforces `scram-sha-256`.
6. Download **NSSM (`nssm.exe` win64)** from `https://nssm.cc`, place it in `C:\Tools\nssm\nssm.exe`, and add `C:\Tools\nssm` to System `PATH`. Verify with `nssm version`.
7. **Create Least-Privilege PostgreSQL Role & Database (Separate Invocations, No CLI Passwords):**
   * Run `CREATE ROLE` and `CREATE DATABASE` in **separate** `psql` invocations (`CREATE DATABASE` cannot execute inside a multi-statement transaction block).
   * Create `medinest_app` as a **non-superuser** (`NOSUPERUSER NOCREATEDB NOCREATEROLE`) and assign its password interactively via `\password` so no secret appears in command-line arguments, shell history, or SQL logs:
     ```powershell
     # Invocation 1: Create non-superuser application role (prompts interactively for postgres password)
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d postgres `
       -c "CREATE ROLE medinest_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;"

     # Invocation 2: Set role password securely via masked interactive prompt
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d postgres
     # Inside psql prompt:
     #   \password medinest_app
     #   \q

     # Invocation 3 (MUST be separate): Create medinest database owned by medinest_app
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d postgres `
       -c "CREATE DATABASE medinest OWNER medinest_app ENCODING 'UTF8';"

     # Verify rolsuper = f and database ownership
     & "C:\Program Files\PostgreSQL\15\bin\psql.exe" -h 127.0.0.1 -p 5432 -U medinest_app -d medinest `
       -c "SELECT current_user, current_database(), rolsuper FROM pg_roles WHERE rolname = current_user;"
     ```
8. Copy the repository to `C:\MediNest`, copy `.env.example` to `C:\MediNest\.env` (insert secrets directly into the ACL-protected `.env` file; never embed real credentials in scripts or docs), configure stage-appropriate network flags:
   * **Common Keys (All Stages):** `PORT=3000`, `NODE_ENV=production`, `PGHOST=127.0.0.1`, `PGPORT=5432`, `PGDATABASE=medinest`, `PGUSER=medinest_app`, `PGPASSWORD=<configured-secret>`, `PGSSL=disable`, `PGPOOL_MAX=20`, `PG_CONNECT_RETRIES=6`, `PHARMACY_DATA_DIR=C:\ProgramData\MediNest`, `AUTO_BACKUP_ENABLED=true`, `AUTO_BACKUP_HOUR=2`, `MIN_BACKUP_FREE_BYTES=33554432`.
   * **Stage 1 Local Testing (Synthetic Data Only):** `BIND_HOST=127.0.0.1` for host-only testing (or `BIND_HOST=0.0.0.0` **only** when isolated local LAN access is required), `TRUST_PROXY=false`, `COOKIE_SECURE=false`. Never expose to the public internet.
   * **Stage 2 Pilot & Stage 3 Production (Mandatory HTTPS TLS Reverse Proxy):** `BIND_HOST=127.0.0.1`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`.
   Then install deterministic dependencies from `package-lock.json` using `npm ci` and build the production frontend:
   ```powershell
   Set-Location C:\MediNest
   npm ci
   npm run build
   ```
9. Register the Windows Service and base Private/LocalSubnet Firewall rule as Administrator:
   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\MediNest\tools\windows-install-service.ps1
   ```
   * **Stage 2 / Stage 3 Cutover:** Immediately after configuring the local TLS reverse proxy on port `443`, disable the direct port `3000` LAN rule (`Disable-NetFirewallRule -DisplayName "MediNest LAN Server (TCP 3000)"`) and allow only TCP `443` (`-Profile Private -RemoteAddress LocalSubnet`), matching `BIND_HOST=127.0.0.1`.
   * Confirm `Get-Service MediNestServer, postgresql*` shows both `Running`.
   * Confirm `Invoke-RestMethod http://127.0.0.1:3000/api/health` returns `{"ok":true,...}` locally (and `https://<SERVER-LAN-HOST>/api/health` in Stage 2/3).
   * Harden `.env` and `C:\ProgramData\MediNest` NTFS ACLs (`icacls`) per **Test 6** in `docs/WINDOWS_DEPLOYMENT_CHECKLIST.md`.

### B. Firewall Verification & Safe Service Rollback Procedure
* **Firewall Verification (PS 5.1 & PS 7 Compatible):**
  ```powershell
  Get-NetFirewallRule -DisplayName "MediNest*" |
    Where-Object { $_.Enabled.ToString() -eq 'True' } |
    Get-NetFirewallPortFilter
  # Must return empty (port 5432 never exposed to LAN):
  Get-NetFirewallRule -Direction Inbound -Action Allow |
    Where-Object { $_.Enabled.ToString() -eq 'True' } |
    Get-NetFirewallPortFilter | Where-Object { $_.LocalPort -eq '5432' }
  ```
* **Safe Rollback Procedure (Preserves Database, Backups & Secrets):**
  1. **Pre-Rollback Gate (Required):** Schedule an approved maintenance window, ensure all active POS transactions are completed, close open cash drawers, confirm no backup/restore is running, and capture a verified pre-rollback backup (`Admin -> Verified Backups`).
  2. **Remove Service & Firewall Wrapper Only (Do NOT Delete Data):**
     ```powershell
     nssm stop MediNestServer
     nssm remove MediNestServer confirm
     Remove-NetFirewallRule -DisplayName "MediNest LAN Server (TCP 3000)" -ErrorAction SilentlyContinue
     Remove-NetFirewallRule -DisplayName "MediNest HTTPS Server (TCP 443)" -ErrorAction SilentlyContinue
     ```
  3. **Verify Data & Secrets Preservation:** Removing the `MediNestServer` NSSM wrapper and firewall rule **does NOT delete** the PostgreSQL `medinest` database, `PHARMACY_DATA_DIR` (`C:\ProgramData\MediNest`), `.dump` backup archives, service logs, or `C:\MediNest\.env`. Confirm preservation before making further host changes:
     ```powershell
     Get-Service -Name "postgresql*15*"
     Test-Path "C:\MediNest\.env"
     Get-ChildItem "C:\ProgramData\MediNest\backups" -Filter "*.dump" | Select-Object Name, Length, LastWriteTime
     ```
     **Never** run `DROP DATABASE medinest` or delete `C:\ProgramData\MediNest` or `C:\MediNest\.env` as part of a service rollback.

---

## 4. LAN & Multi-Counter Verification Checklist (`0 / 16` Executed)

Determine actual host LAN IP (`ipconfig`, e.g., `192.168.x.x`) and bind a MAC DHCP reservation or Windows static IPv4. **Do not hardcode example IPs.**

- [ ] Host LAN IP confirmed static (`ipconfig` shows valid RFC1918 IPv4 on `Private` network profile, NOT `169.254.x.x`)
- [ ] **Stage 1 Lab Only (Synthetic Data):** `http://<SERVER-IP>:3000/api/health` returns `{"ok":true}` from lab counter browsers
- [ ] **Stage 2/3 Real Data Gate:** Local TLS reverse proxy on port `443` active (`BIND_HOST=127.0.0.1`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`), SAN matches server hostname/IP, internal CA trusted on all Counter PCs, and `https://<SERVER-HOST>/api/health` returns `{"ok":true}` without browser warnings
- [ ] **Stage 2/3 Direct Port 3000 Block:** `Test-NetConnection <SERVER-IP> -Port 3000` from Counter PCs returns `TcpTestSucceeded : False`
- [ ] Counter PC cannot connect directly to `<SERVER-IP>:5432` (`Test-NetConnection <SERVER-IP> -Port 5432` -> `TcpTestSucceeded : False`)
- [ ] Counter 1 browser set to `COUNTER-1`, Counter 2 to `COUNTER-2`, Counter 3 to `COUNTER-3`
- [ ] Browser refresh (`F5`) preserves active user session cookie (`HttpOnly`, `SameSite=Lax`, plus `Secure` in Stage 2/3) and `medinest_counter_code`
- [ ] Simultaneous open cash sessions verified for `COUNTER-1`, `COUNTER-2`, `COUNTER-3`, with independent sales, expenses, and shift closes

---

## 5. Barcode Scanner Compatibility & Field Checklist

**Code-Verified Behavior (`src/pages/PosPage.tsx`)**:
- USB HID keyboard-emulation scanners are supported natively without extra drivers.
- Pressing `F2` focuses the POS search input (`aria-label="Search medicine by brand, generic, code, barcode, or strength"`).
- Scanning a barcode + scanner `Enter` suffix checks **exact** case-insensitive match on `barcode` or `medicine_code`:
  - Matched with active sellable stock: immediately appends line to cart (`quantity = 1`) and clears search input for the next scan.
  - Unknown barcode/code: blocks action cleanly and displays an inline error (`No medicine matched scanned barcode/code "..."`).
  - Zero active stock: displays `${brand_name} has no active sellable stock`.
- **Scanner Configuration Requirement**: Ensure the USB scanner is programmed to append a trailing **`Enter` / `CR` suffix** (`\r` / `\n`) and uses **US QWERTY** keyboard layout matching Windows input language.

**On-Site Scanner Test Checklist** (Mark PASS only after testing physical USB scanner):
- [ ] USB scanner recognized as HID keyboard
- [ ] `F2` / click focuses POS search box cleanly
- [ ] Single scan + `Enter` adds exact medicine & unit at FEFO batch
- [ ] 5 rapid consecutive scans append lines accurately without dropped characters
- [ ] Duplicate scan adds/increments accurately without corrupting totals
- [ ] Unknown barcode shows clear inline error without adding wrong medicine
- [ ] Complete checkout, print receipt, and confirm exact DB invoice lines

---

## 6. Receipt Printer Compatibility & Field Checklist

**Code-Verified Printing Capabilities (`src/components/ReceiptPrintModal.tsx`, `src/index.css`)**:
- MediNest uses **standard browser printing** (`window.print()` via Chromium/Edge print dialog), supporting standard Windows printer drivers.
- Built-in print templates:
  1. **`A5` Standard (`148 × 210 mm`, default)**
  2. **`80mm Thermal` (`320 px` content width, dynamic `@page { size: 80mm auto; margin: 2mm; }`)**
  3. **`A4` Invoice**
- **Not Supported**: Direct raw ESC/POS USB/serial commands (no silent raw thermal daemon) and dedicated **58mm** thermal paper layout (only 80mm thermal, A5, and A4 are implemented).

**On-Site Printer Test Checklist** (Mark PASS only after physical test print):
- [ ] Thermal (80mm) or A5/A4 printer installed in Windows Printers & Scanners
- [ ] Chrome/Edge print dialog disables headers/footers and selects matching paper size (`80mm` roll or `A5`)
- [ ] English & Bengali store/medicine characters render cleanly with UTF-8 system fonts
- [ ] Long medicine names wrap cleanly without clipping prices or totals
- [ ] Discounts, paid amount, due balance, payment breakdown, and pharmacy footer align cleanly
- [ ] Clicking Print once does NOT duplicate the sale invoice in database

---

## 7. Off-Site Backup, Encryption Confidentiality, Audit Anchors & Restore Checklist

* **Integrity vs. Confidentiality Clarification:**
  * `pg_dump --format=custom` produces **unencrypted** archives, and `.sha256` sidecars (`tools/windows-backup-offsite.ps1`) + `backup_records.sha256` provide **integrity verification only** (detecting bit-rot, truncation, or copy errors). They do **not** encrypt data.
  * **Encryption confidentiality is mandatory before Stage 2 real-data entry:**
    1. **Host Volume Encryption:** Enable **BitLocker** on the server's OS and data volumes (`Get-BitLockerVolume`) before entering real pharmacy data.
    2. **Removable USB Drives (`>= 2` Rotated Drives):** Enable **BitLocker To Go** (`manage-bde -on E: -RecoveryPassword`) on rotated external USB drives. **Never treat a permanently connected USB drive as an independent off-site backup**—at least one encrypted drive must be physically disconnected and stored off-site after daily sync.
    3. **Offline Recovery-Key Custody:** Store each **48-digit BitLocker Recovery Password** offline in **at least two independent secure locations** (e.g., pharmacy owner's locked safe + encrypted offline password vault/escrow). Never store recovery keys on the MediNest server PC.
    4. **NAS Alternative (If UNC Share Is Used):** Host BitLocker does not encrypt data over SMB or at rest on a NAS. When replicating to a NAS, require **SMBv3 transport encryption** (`EncryptData`), **NAS volume-level encryption**, and immutable/version-protected (`WORM`) retention snapshots.
* **Daily Off-Site Replication & External Audit Anchoring:**
  * Schedule daily execution of `tools\windows-backup-offsite.ps1` via Windows Task Scheduler (e.g. `23:30` daily) to the rotated encrypted USB drive (`E:\MediNestOffsiteBackups`) or encrypted NAS share:
    ```powershell
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\MediNest\tools\windows-backup-offsite.ps1" -SourceDir "C:\ProgramData\MediNest\backups" -DestinationDir "E:\MediNestOffsiteBackups" -RetainCount 30
    ```
  * **Independent Daily Audit Anchor (Stage 2/3 Required):** Because MediNest's `verifyAuditChain()` uses an unkeyed SHA-256 chain (`server/audit.ts:22-61`) that proves internal chain consistency only (and `exportAuditLogsExcelBuffer` clamps exports at `500` rows, `server/audit.ts:272, 293`), record an immutable or version-protected off-server daily anchor (`date_utc`, `max_seq`, `max_entry_hash`, `dump_filename`, `dump_sha256`) alongside the rotated off-site backup so privileged DB rewrites or tail truncation remain detectable.

**Checklist (Mark PASS only after physical target verification):**
- [ ] BitLocker active on host OS/data volume prior to Stage 2 real-data entry
- [ ] BitLocker To Go active on `>= 2` rotated off-site USB drives (or SMBv3 + volume encryption verified on NAS), with 48-digit Recovery Passwords archived in two independent offline locations
- [ ] Manual backup via **Admin -> Verified Backups** succeeds (`.dump` created + `pg_restore TOC verified` + SHA-256 recorded)
- [ ] Off-site replication script copies `.dump` + `.sha256` sidecar cleanly and logs to `C:\ProgramData\MediNest\logs\offsite-backup.log`
- [ ] Disconnected USB drive test throws explicit clear error in `offsite-backup.log` without touching primary backups
- [ ] Low-disk check confirms free-space guard blocks partial copy
- [ ] **Secondary-PC Recovery & Isolated Restore Drill:** Encrypted USB drive unlocked on a **secondary PC** using the 48-digit Recovery Password, `.sha256` verified, and archive restored to isolated `medinest_restore_test` (**never** live `medinest`) with exact medicine, batch, stock, sales, purchase, payment, cash session, and audit-chain counts + external audit-anchor parity

---

## 8. Staff Onboarding, Credential Rotation & Least-Privilege Role Matrix

| Role | Recommended Modules | Restricted / Never Grant |
| --- | --- | --- |
| **POS Cashier** | POS Billing, Own/Assigned Counter Cash Drawer Open & Close, Sales History (view/print) | Cost/Profit Reports (`reports.profit`), User/Role Admin, Backup/Restore, Stock Write-Offs |
| **Inventory Operator / Manager** | Medicines, Units/Barcodes, Purchases & Receive, Inventory & Expiry/Quarantine, Reports (non-admin) | User/Permission Admin (`admin.users`, `admin.permissions`), Backup Restore |
| **Pharmacy Manager** | Purchases, Inventory, Returns, Finance/Cash Sessions (incl. force close), All Reports | Database Backup Restore (`admin.backup`), Role Permission Edits (unless owner) |
| **Super Admin (Owner)** | Full Administration, User Management, Audit Log Verification, Verified Backups & Restores | Use a separate personal Cashier account for routine counter billing |

**Credential Security & Daily Operator Policy:**
1. **Default Credential Policy Across Stages:**
   * **Stage 1 (Lab):** Default seeded credentials (`admin`, `manager`, `cashier` in `server/seed.ts:144-160`) may be used strictly for isolated synthetic testing (`must_change_password = TRUE` enforces first-login rotation).
   * **Stage 2 Gate (Before Real Data):** **Every** known default password (`admin`, `manager`, `cashier`) must be rotated before entering any real pharmacy data.
   * **Stage 3 Gate (Production Go-Live):** **Zero** known default credentials may remain usable (confirm default passwords fail authentication and unused seeded demo accounts are disabled or renamed with strong unique passwords).
2. **Individual Accountability:** Create personal user accounts for every cashier, pharmacist, and manager; **shared cashier credentials are strictly prohibited** so every sale, discount, return, and cash-drawer action traces unambiguously to one operator in `audit_logs`.
3. **Counter & Idempotency Discipline:** Always select and verify the terminal's **Counter ID** (`COUNTER-1`, `COUNTER-2`, `COUNTER-3`) and open the drawer before cash sales. Click **Save/Complete** once on slow Wi-Fi; if the network drops, retry on the same screen (`Idempotency-Key` prevents double invoices). Count physical drawer cash at shift end and record any variance reason transparently.

---

## 9. Five-Stage Operational Pilot Plan (`A`–`E`) & Mapping to Deployment Security Stages

Do **not** shut down the pharmacy's existing register/ledger during the pilot (`Stage 2` / Operational Pilot Stages `A`–`E`).

| Operational Pilot Stage | Mapping to Security Stages | Activities & Entry/Exit Controls |
| --- | --- | --- |
| **Stage A — Installation Validation** | Completes **Stage 1 Lab**, then prepares **Stage 2 Host** | Verify supported host OS (**Windows 11 Pro** or supported **Windows Server**, or documented active LTSC/ESU exception—never ordinary Windows 10 Pro), PostgreSQL 15 (`127.0.0.1:5432`, `medinest_app` non-superuser), `MediNestServer` NSSM auto-start (`Test 5A`, `Test 5B-1`; *Test 5B-2 deferred*), TLS reverse proxy (`443`), direct port `3000` LAN block, BitLocker + BitLocker To Go, Counter PCs, USB scanner, and 80mm/A5 printer. |
| **Stage B — User & Credential Validation** | **Stage 2 Gate** | Rotate all default seeded credentials (`admin`, `manager`, `cashier`), issue individual personal staff accounts across all roles (no shared cashier logins), verify `403` restrictions on cashier terminals, and verify `Secure` HTTPS cookies. |
| **Stage C — Parallel Controlled Transaction Validation** | **Stage 2 Execution** | Run parallel purchases, batch FEFO/expiry checks, multi-counter sales, returns, expenses, party dues, and independent counter closes without retiring the pharmacy's existing billing register. |
| **Stage D — Daily End-of-Day Reconciliation (3–7 Days)** | **Stage 2 Execution** | Continue parallel operation for **3–7 consecutive days**; reconcile MediNest daily totals (gross sales, discounts, returns, cash vs. MFS/bank, expenses, counter expected cash, batch stock levels) against the existing pharmacy ledger at every shift close. |
| **Stage E — Recovery & Audit Validation** | **Stage 2 Exit Gate -> Stage 3 Review** | Execute manual backup -> encrypted off-site rotation -> secondary-PC BitLocker recovery drill -> isolated `medinest_restore_test` restore, daily off-server audit-anchor verification, Windows host reboot recovery (`Test 15`), and LAN disconnect/reconnect checkout verification. *(Do not run Stage 1 `taskkill` fault injection against live pilot data.)* |

---

## 10. Pilot Issue Tracker Template

Log every single anomaly immediately during pilot (never dismiss a one-time transaction discrepancy):

| Issue ID | Date | Module | Description & Repro Steps | Expected vs Actual | Severity (`P0`-`P3`) | User/Data Impact | Root Cause & Fix | Retest Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| *PILOT-001* | *YYYY-MM-DD* | *POS / Print / LAN* | *Steps to reproduce* | *Expected vs observed* | *P0/P1/P2/P3* | *Affected data/users* | *Fix applied* | *PASS/FAIL* |

- **P0**: Data loss, stock/financial mismatch, security/plaintext-HTTP exposure (halt pilot/cutover immediately)
- **P1**: Major workflow blocked or incorrect receipt/stock calculation
- **P2**: Workflow defect with clean workaround
- **P3**: Minor UI/copy/usability issue

---

## 11. Final Pilot Acceptance Criteria & Readiness Verdict (`0 / 16` Windows Executed)

MediNest **is NOT production-ready** (`Stage 3: NO-GO`) and cannot advance past `Stage 2` until **every item** below is physically verified and signed off with evidence on target pharmacy hardware:

- **Server & Service**: `[ ]` Supported OS verified (**Windows 11 Pro** or currently supported **Windows Server**; or documented eligible LTSC/active ESU exception—ordinary Windows 10 Pro 22H2 rejected) + PostgreSQL 15 (`medinest_app` non-superuser, loopback `127.0.0.1:5432`) · `[ ]` `npm ci` + `npm run build` · `[ ]` `MediNestServer` NSSM auto-start (`Test 5A` & `Test 5B-1`; *Test 5B-2 deferred*) · `[ ]` Reboot recovery (`Test 15`) · `[ ]` Logs rotating · `[ ]` `/api/health` 200 OK
- **Network & HTTPS**: `[ ]` Static server LAN IP · `[ ]` TLS reverse proxy on port `443` with SAN cert + internal CA trusted on all Counter PCs · `[ ]` `BIND_HOST=127.0.0.1`, `TRUST_PROXY=true` (with `X-Forwarded-*` sanitized by proxy), `COOKIE_SECURE=true` · `[ ]` Direct TCP `3000` and `5432` blocked from Counter PCs · `[ ]` Counters 1–3, Admin, Inventory PCs connected
- **Credentials & RBAC**: `[ ]` All default seeded credentials rotated (`0` default passwords usable) · `[ ]` Individual personal accounts issued (no shared cashier logins) · `[ ]` Least-privilege RBAC (`403` verified) & `.env` ACL hardened
- **Encryption, Backup & Audit**: `[ ]` Host BitLocker enabled prior to Stage 2 · `[ ]` BitLocker To Go on `>= 2` rotated USB drives (or SMBv3 + NAS encryption) · `[ ]` Offline 48-digit recovery keys in 2 independent secure locations · `[ ]` Secondary-PC BitLocker recovery drill passed · `[ ]` Off-site isolated restore (`medinest_restore_test`) passed · `[ ]` Daily off-server external audit anchor matches live `audit_logs` + `verifyAuditChain()` valid
- **POS, Finance & Hardware**: `[ ]` Physical USB barcode scanner tested · `[ ]` Physical printer (`80mm Thermal` / `A5` / `A4` via browser print dialog; no raw ESC/POS or 58mm) · `[ ]` English & Bengali text + long names wrap cleanly · `[ ]` Concurrent multi-counter sales, FEFO, returns, and cash drawer closings verified
- **Parallel Pilot Operation**: `[ ]` Staff trained · `[ ]` **3–7 day parallel ledger pilot** completed with zero unexplained daily cash, stock, or invoice mismatches vs. existing pharmacy ledger · `[ ]` All P0/P1 issues closed

### Final Deployment Readiness Summary
* **Stage 1 — Isolated Laboratory:** **READY TO BEGIN** *(synthetic data only; optional Windows 10 compatibility testing permitted; `Test 5B-2` deferred; `0 / 16` Windows tests executed)*.
* **Stage 2 — Controlled Real-Data Pilot:** **HOLD / BLOCKED** *(pending Stage 1 completion, supported OS verification [`Windows 11 Pro` / supported `Windows Server` / documented LTSC or active ESU], HTTPS TLS reverse proxy + port `3000` LAN block, BitLocker + BitLocker To Go, default credential rotation, external audit anchor, and on-site hardware setup)*.
* **Stage 3 — Production Go-Live:** **NO-GO (NOT PRODUCTION-READY)** *(`0 / 16` Windows tests executed on target hardware)*.
