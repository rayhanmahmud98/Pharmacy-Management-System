# MediNest — Phase 7: Windows Server Deployment & Controlled Pharmacy Pilot Runbook

This runbook translates MediNest's verified codebase into an on-site Windows deployment, multi-counter LAN validation, hardware checklist, staff onboarding guide, and supervised pilot plan.

> **Important**: Only items tested against actual target Windows PCs, USB scanners, and physical thermal/laser printers should be checked off during on-site cutover. Automated software tests on Linux do not validate physical Windows hardware. See [`docs/WINDOWS_DEPLOYMENT_CHECKLIST.md`](./WINDOWS_DEPLOYMENT_CHECKLIST.md) for the step-by-step 16-area, 3-stage validation checklist (currently **`0 / 16` Windows tests executed**, with Stage 2/3 HTTPS TLS, BitLocker encryption-at-rest, and off-server audit-anchor gates).

---

## 1. Final Windows Server & Client Architecture

- **Central Server PC (Windows 10/11 Pro or Windows Server 2019/2022 64-bit)**:
  - Runs **PostgreSQL 15+** (loopback `127.0.0.1:5432`, `scram-sha-256`)
  - Runs **MediNest Node.js v22 LTS (`node server.ts`)** via **NSSM** Windows Service `MediNestServer` (`0.0.0.0:3000`) serving both REST `/api/*` and Vite production bundle (`dist/`)
  - Stores persistent backups/uploads under `PHARMACY_DATA_DIR=C:\ProgramData\MediNest`
- **Client Counter / Workstation PCs (`COUNTER-1`, `COUNTER-2`, `COUNTER-3`, `ADMIN-PC`, `INVENTORY-PC`)**:
  - Connect **only** via browser (`Chrome` / `Edge`) to `http://<SERVER-LAN-IP>:3000`
  - **Never** install PostgreSQL clients or expose TCP port `5432` to client PCs

### Verified Supported Path Mapping (Code-Verified in `server/db.ts` & `tools/windows-install-service.ps1`)
| Directory / File | Controlled By | Purpose |
| --- | --- | --- |
| `C:\MediNest\` | NSSM `AppDirectory` | Application source, `package.json`, `server.ts`, built `dist/`, `tools\` |
| `C:\MediNest\.env` | `dotenv/config` | Production environment secrets & PG credentials (excluded from Git via `.gitignore`) |
| `C:\ProgramData\MediNest\` | `PHARMACY_DATA_DIR` | Persistent root outside app install folder |
| `C:\ProgramData\MediNest\backups\` | `BACKUP_DIR` (`db.ts`) | Verified `pg_dump` `.dump` archives |
| `C:\ProgramData\MediNest\uploads\` | `UPLOAD_DIR` (`db.ts`) | Transient `.xlsx` import staging |
| `C:\ProgramData\MediNest\logs\` | NSSM `AppStdout` / `AppStderr` | Auto-rotated 10 MB service logs + `offsite-backup.log` |
| `C:\Program Files\PostgreSQL\15\data\` | PostgreSQL Windows Service | Central relational database cluster |

> Note: MediNest maps `backups` and `uploads` directly inside `PHARMACY_DATA_DIR` (`server/db.ts:22-23`), while NSSM writes service logs to `$DataDir\logs`. Keep all app files in `C:\MediNest` and all runtime/backup data in `C:\ProgramData\MediNest`.

---

## 2. Server PC Hardware Specifications

| Component | Minimum Recommended (2 Counters + Admin) | Preferred Configuration (3+ Counters, High Volume) |
| --- | --- | --- |
| **OS** | Windows 10 Pro / 11 Pro (64-bit, updated) | Windows 11 Pro or Windows Server 2022 Standard (64-bit) |
| **CPU** | Intel Core i3 (12th Gen+) or AMD Ryzen 3 (5000+) | Intel Core i5 (12th Gen+) / Xeon / Ryzen 5 (6+ cores) |
| **RAM** | 8 GB DDR4 | 16 GB DDR4/DDR5 |
| **Storage** | 256 GB NVMe SSD (≥ 30 GB free) | 512 GB NVMe SSD (or RAID-1 mirror) + USB 3.0 external backup drive / NAS |
| **Network** | 1 Gbps wired Ethernet (Cat6 to router/switch) | 1 Gbps wired Ethernet (static IP / MAC DHCP reservation) |
| **Power** | 650VA Offline/Line-Interactive UPS | 1000VA+ Online/Line-Interactive UPS with ≥ 15 min runtime |

**Dedicated Server Hygiene Rule**: Do not use the MediNest server PC for gaming, torrenting, unverified downloads, personal web browsing, or unapproved USB drives. Unrelated software increases malware risk, steals RAM/disk I/O from PostgreSQL WAL commits, and risks unplanned reboots during active billing.

---

## 3. Windows Server Preparation & NSSM Setup

1. Apply all pending **Windows Updates** and pause forced daytime auto-restarts (configure Active Hours).
2. Create/verify a password-protected **Administrator** account for installation and daily standard accounts for staff.
3. Set Power Options to **High Performance** and disable **Sleep / Hibernate** (`Turn off hard disk: Never`, `Put computer to sleep: Never`).
4. Install **Node.js v22.18+ LTS** (64-bit MSI, e.g. `v22.23.x`) so `node server.ts` executes TypeScript natively, and verify `node -v`.
5. Install **PostgreSQL 15 or 16** (include **Command Line Tools** so `pg_dump.exe` and `pg_restore.exe` exist).
6. Download **NSSM (`nssm.exe` win64)** from `https://nssm.cc`, place it in `C:\Tools\nssm\nssm.exe`, and add `C:\Tools\nssm` to System `PATH`. Verify with `nssm version`.
7. Create least-privilege PostgreSQL user & database (`psql -U postgres`):
   ```sql
   CREATE ROLE medinest_app WITH LOGIN PASSWORD 'STRONG_UNIQUE_PASSWORD';
   CREATE DATABASE medinest OWNER medinest_app ENCODING 'UTF8';
   ```
   Verify `postgresql.conf` keeps `listen_addresses = 'localhost'` and `pg_hba.conf` uses `scram-sha-256`.
8. Copy application to `C:\MediNest`, copy `.env.example` to `C:\MediNest\.env` (set `NODE_ENV=production`, `PORT=3000`, `PGUSER=medinest_app`, `PGPASSWORD=...`, `PHARMACY_DATA_DIR=C:\ProgramData\MediNest`), and run:
   ```powershell
   npm install
   npm run build
   ```
9. Register the Windows Service and Private/LocalSubnet Firewall rule as Administrator:
   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\MediNest\tools\windows-install-service.ps1
   ```
   - Confirm `Get-Service MediNestServer, postgresql*` shows both `Running`.
   - Confirm `Invoke-RestMethod http://127.0.0.1:3000/api/health` returns `{"ok":true,...}`.

### Firewall Verification & Rollback
- Verify only TCP `3000` (`Private` + `LocalSubnet`) is open and `5432` is NOT exposed:
  ```powershell
  Get-NetFirewallRule -DisplayName "MediNest*" | Get-NetFirewallPortFilter
  Get-NetFirewallRule -Enabled True | Get-NetFirewallPortFilter | Where-Object { $_.LocalPort -eq 5432 }
  ```
- **Rollback**:
  ```powershell
  nssm stop MediNestServer
  nssm remove MediNestServer confirm
  Remove-NetFirewallRule -DisplayName "MediNest LAN Server (TCP 3000)"
  ```

---

## 4. LAN & Multi-Counter Verification Checklist

Determine actual host LAN IP (`ipconfig`, e.g., `192.168.x.x`) and bind a MAC DHCP reservation or Windows static IPv4. **Do not hardcode example IPs.**

- [ ] Host LAN IP confirmed static (`ipconfig` shows valid RFC1918 IPv4, NOT `169.254.x.x`)
- [ ] `http://<SERVER-IP>:3000/api/health` returns `{"ok":true}` from Counter 1, Counter 2, Counter 3, Admin PC
- [ ] Counter PC cannot connect directly to `<SERVER-IP>:5432` (`Test-NetConnection <SERVER-IP> -Port 5432` -> `TcpTestSucceeded : False`)
- [ ] Counter 1 browser set to `COUNTER-1`, Counter 2 to `COUNTER-2`, Counter 3 to `COUNTER-3`
- [ ] Browser refresh (`F5`) preserves active user session cookie and `medinest_counter_code`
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

## 7. Off-Site Backup & Disaster Verification Checklist

- Schedule daily execution of `tools\windows-backup-offsite.ps1` via Windows Task Scheduler (e.g. `23:30` daily) to external USB drive (`E:\MediNestOffsiteBackups`) or NAS share:
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\MediNest\tools\windows-backup-offsite.ps1" -SourceDir "C:\ProgramData\MediNest\backups" -DestinationDir "E:\MediNestOffsiteBackups" -RetainCount 30
  ```
- [ ] Manual backup via **Admin -> Verified Backups** succeeds (`.dump` created + `pg_restore TOC verified` + SHA-256 recorded)
- [ ] Off-site replication script copies `.dump` + `.sha256` sidecar cleanly and logs to `C:\ProgramData\MediNest\logs\offsite-backup.log`
- [ ] Disconnected USB drive test throws explicit clear error in `offsite-backup.log` without touching primary backups
- [ ] Low-disk test / check confirms free-space guard blocks partial copy
- [ ] Isolated test-database restore (`medinest_restore_test`, **never** live `medinest`) restores exact medicine, batch, stock, sales, purchase, payment, cash session, and audit-chain counts

---

## 8. Staff Onboarding & Least-Privilege Role Matrix

| Role | Recommended Modules | Restricted / Never Grant |
| --- | --- | --- |
| **POS Cashier** | POS Billing, Own/Assigned Counter Cash Drawer Open & Close, Sales History (view/print) | Cost/Profit Reports (`reports.profit`), User/Role Admin, Backup/Restore, Stock Write-Offs |
| **Inventory Operator / Manager** | Medicines, Units/Barcodes, Purchases & Receive, Inventory & Expiry/Quarantine, Reports (non-admin) | User/Permission Admin (`admin.users`, `admin.permissions`), Backup Restore |
| **Pharmacy Manager** | Purchases, Inventory, Returns, Finance/Cash Sessions (incl. force close), All Reports | Database Backup Restore (`admin.backup`), Role Permission Edits (unless owner) |
| **Super Admin (Owner)** | Full Administration, User Management, Audit Log Verification, Verified Backups & Restores | Use a separate personal Cashier account for routine counter billing |

**Daily Operator Essentials**:
1. Change default seeded `admin` password on first login; issue personal accounts to every cashier/operator (never share passwords).
2. Always select and verify the terminal's **Counter ID** (`COUNTER-1`, `COUNTER-2`, `COUNTER-3`) and open the drawer before cash sales.
3. Click **Save/Complete** once on slow Wi-Fi; if the network drops, retry on the same screen (idempotency prevents double invoices).
4. Count physical drawer cash at shift end and record any actual variance reason transparently.

---

## 9. Five-Stage Controlled Pharmacy Pilot Plan

Do **not** shut down the pharmacy's existing register/ledger during early pilot stages.

- **Stage A — Installation Validation**: Verify Windows host, PostgreSQL service, `MediNestServer` service, firewall (`3000` Private only, `5432` closed), LAN PCs, USB scanner, and 80mm/A5 printer.
- **Stage B — User Validation**: Log in all 4 staff roles (`admin`, `manager`, `cashier`, `inventory`), enforce password changes, verify `403` restrictions on cashier terminals.
- **Stage C — Parallel Controlled Transaction Validation**: Run test purchases, batch expiry checks, multi-counter sales, returns, expenses, party dues, and independent counter closes.
- **Stage D — Daily End-of-Day Reconciliation (3–7 Days)**: Compare MediNest daily totals (gross sales, discounts, returns, cash vs MFS/bank, expenses, counter expected cash, batch stock levels) against parallel register totals at close of each day.
- **Stage E — Recovery Validation**: Test planned backup -> isolated restore verification, Windows host reboot recovery, LAN cable disconnect/reconnect during checkout, and off-site USB copy before final go-live sign-off.

---

## 10. Pilot Issue Tracker Template

Log every single anomaly immediately during pilot (never dismiss a one-time transaction discrepancy):

| Issue ID | Date | Module | Description & Repro Steps | Expected vs Actual | Severity (`P0`-`P3`) | User/Data Impact | Root Cause & Fix | Retest Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| *PILOT-001* | *YYYY-MM-DD* | *POS / Print / LAN* | *Steps to reproduce* | *Expected vs observed* | *P0/P1/P2/P3* | *Affected data/users* | *Fix applied* | *PASS/FAIL* |

- **P0**: Data loss, stock/financial mismatch, security exposure (halt cutover immediately)
- **P1**: Major workflow blocked or incorrect receipt/stock calculation
- **P2**: Workflow defect with clean workaround
- **P3**: Minor UI/copy/usability issue

---

## 11. Final Pilot Acceptance Criteria Checklist

Pilot cannot advance to `PRODUCTION CANDIDATE` until **every item** is physically verified on-site:

- **Server**: `[ ]` Windows install complete · `[ ]` PostgreSQL persistent · `[ ]` `MediNestServer` NSSM auto-start · `[ ]` Reboot recovery · `[ ]` Logs rotating · `[ ]` `/api/health` 200 OK
- **LAN**: `[ ]` Static server IP · `[ ]` Counters 1–3, Admin, Inventory PCs connected · `[ ]` Port 5432 blocked from clients
- **POS & Finance**: `[ ]` Barcode scanner tested · `[ ]` Concurrent multi-counter sales · `[ ]` FEFO & returns · `[ ]` Counter cash opening, expenses, closing & variance match manual count
- **Hardware**: `[ ]` Physical USB scanner · `[ ]` Physical printer (`80mm`/`A5`/`A4`) · `[ ]` English & Bengali text · `[ ]` Long names & multi-item receipts
- **Recovery & Security**: `[ ]` Server & DB restarts · `[ ]` Network drop reconnect · `[ ]` Off-site backup & isolated restore verified · `[ ]` Least-privilege RBAC · `[ ]` Private firewall only
- **Operation**: `[ ]` Staff trained · `[ ]` Daily reconciliation zero unexplained stock/cash mismatch · `[ ]` All P0/P1 issues closed
