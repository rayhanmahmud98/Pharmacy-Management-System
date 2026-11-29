# Security Summary

**Reviewed Files**: 34
**Issues Resolved**: 16

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Vulnerable Spreadsheet Dependency (`xlsx@0.18.5`) | `package.json`, `server/services/excelService.ts`, `server/services/backupService.ts`, `server/services/reportService.ts`, `server/audit.ts` | `package.json`, `server/services/excelService.ts:51` | Direct dependency `xlsx@0.18.5` had 2 unpatched high-severity upstream advisories (Prototype Pollution and ReDoS) with no fixed npm release. | High | Fixed | Removed `xlsx` completely (`package.json`, `bun.lock`, `node_modules`), migrated all `.xlsx` template, import, report export, and audit export flows to `exceljs@4.4.0`, and enforced pre-parse ZIP magic-byte, macro/ActiveX blocking, path-traversal checks, bounded DEFLATE ZIP-bomb checks, row/col limits, formula-prefix neutralization, and `Object.create(null)` prototype-safe row mapping. |
| Unauthorized Finance & Dashboard KPI Exposure | `server/auth.ts`, `server/routes.ts`, `src/pages/PosPage.tsx`, `src/pages/DashboardPage.tsx`, `src/App.tsx` | `server/auth.ts:373`, `server/routes.ts:507`, `server/routes.ts:1309` | `GET /api/finance` only checked authentication without enforcing finance permissions, and `GET /api/dashboard` exposed daily profit, drawer cash, expenses, and party dues to any logged-in user regardless of role permissions. | High | Fixed | Added `requireAnyPermission` middleware evaluating live DB permissions on `GET /api/finance` (`cash.open`, `cash.close`, `cash.force_close`, `expenses.manage`, `expenses.reverse`), filtered sensitive `GET /api/dashboard` KPIs by live effective permissions (`reports.profit`, finance, parties, sales), and guarded `PosPage` / `DashboardPage` UI rendering cleanly. |
| Authoritative Server-Side Excel Import Bypass | `server/services/backupService.ts` | `server/services/backupService.ts:1176` | `executeExcelImport` previously trusted client-supplied `errors` arrays and `duplicateMedicineId` values and skipped validation for duplicate actions before checking row fields, enabling crafted POST payloads to bypass validation, attach stock to arbitrary medicine IDs, or create invalid dates/duplicates. | High | Fixed | Rewrote `executeExcelImport` inside an advisory-locked PostgreSQL transaction (`pg_advisory_xact_lock(90421004)`) to ignore client `errors` and `duplicateMedicineId`, re-validate every field, enforce strict calendar dates, verify base-unit parity on `USE_EXISTING`, reject duplicate barcodes/codes/batches atomically, and check all row fields before applying `SKIP`. |
| Backup Path Confinement & Archive Verification | `server/services/backupService.ts` | `server/services/backupService.ts:54` | Backup restoration already enforced SHA-256 checksums, `pg_restore` TOC checks, `PRE_RESTORE` snapshots, maintenance mode, and rollback, but did not explicitly assert path confinement to `BACKUP_DIR` before opening `file_path`. | High | Fixed | Added strict canonical `resolveConfinedPathInDir` verification, `O_NOFOLLOW` staging, and timing-safe SHA-256 verification before any restore begins. |
| False Destructive Rollback & Permanent Maintenance Lock (`C-01`) | `server/services/backupService.ts` | `server/services/backupService.ts:688-765` | Pre-execution aborts (such as HTTP `409` from active external PostgreSQL sessions, staging tamper, or `onBeforePgRestore` rejection) occurred after entering maintenance mode and triggered destructive rollback against `PRE_RESTORE`, risking data loss or leaving the server permanently locked in HTTP `503`. | Critical | Fixed | Tracked `pgRestoreInvoked` right before `executePgRestoreArchive()`. Pre-execution aborts now record a clean abort audit, skip rollback, release maintenance mode cleanly, and rethrow the original `409`/validation error. |
| Wholesale Cost & COGS Exposure to Non-Profit Roles (`H-01`) | `server/services/inventoryService.ts`, `server/routes.ts`, `src/pages/InventoryPage.tsx`, `src/pages/SalesHistoryPage.tsx`, `src/types.ts` | `server/services/inventoryService.ts`, `server/routes.ts:563`, `server/routes.ts:740`, `server/routes.ts:1035` | `/api/medicines`, `/api/inventory`, `/api/sales`, `POST /api/sales`, and `POST /api/sales-returns` returned wholesale batch purchase costs and historical COGS to roles lacking `reports.profit`. | High | Fixed | Omitted cost/COGS columns at PostgreSQL `SELECT` time unless `reports.profit` is granted, stripped `totalCogs`/`totalCogsReversed` from POS responses, and gated cost/COGS UI columns behind `user.permissions['reports.profit']`. |
| Unconditional Report Queries & Cross-Domain Leaks (`H-02`) | `server/services/reportService.ts`, `server/routes.ts`, `src/pages/ReportsPage.tsx` | `server/services/reportService.ts:50`, `server/routes.ts:1480` | `/api/reports` and `/api/reports/export` queried COGS, purchases, and expenses unconditionally regardless of domain permissions. | High | Fixed | Enforced SQL-level and service-level gating across `reports.profit`, `purchases.view`, and `expenses.manage`/`expenses.reverse`: restricted domains skip DB queries entirely, redact `profitSummary` to `RESTRICTED`, omit unauthorized Excel sheets, and render safely without `NaN`. |
| Backup Concurrency, Cross-Type Retention, Orphaned `PRE_RESTORE` & Disk-Space Exhaustion (`H-03`) | `server/services/backupService.ts` | `server/services/backupService.ts:43`, `server/services/backupService.ts:440`, `server/services/backupService.ts:520`, `server/services/backupService.ts:775` | Concurrent `createVerifiedBackup` lacked an active backup mutex; retention deleted `MANUAL`/`AUTO_DAILY` backups when `PRE_RESTORE` backups accumulated; `pg_restore --clean` orphaned the newly created `PRE_RESTORE` `.dump` file on disk; disk exhaustion was not checked before staging/maintenance. | High | Fixed | Added `_backupInProgress` mutex synced with `isBackupRestoreInProgress()`, isolated retention pruning per `backup_type`, re-registered `PRE_RESTORE` and restored records inside `withMaintenanceTransaction` via `ON CONFLICT (id) DO NOTHING`, and enforced `statfsSync` disk-space pre-checks (HTTP `507`) before backup dump or restore staging. |
| Dependency Lockfile, Unused SDK, Transitive `uuid` Advisory & Production Bundle (`H-04`) | `package.json`, `package-lock.json`, `dist/` | `package.json` | Missing `package-lock.json`, unused `@google/genai` dependency, `esbuild` peer mismatch blocking `npm ci`, moderate transitive advisory on `exceljs > uuid@8.3.2`, and unbuilt `dist/` frontend output. | High | Fixed | Removed `@google/genai`, aligned `esbuild` to `^0.28.0`, added `overrides.uuid` (`^11.1.1`), generated `package-lock.json`, built production `dist/`, and verified `npm audit --omit=dev` + `npm audit` report `0` vulnerabilities. |
| Automated Daily Backup Scheduler (`H-05`) | `server/services/backupService.ts`, `server.ts`, `.env.example`, `docs/DEPLOYMENT_AND_RECOVERY.md` | `server/services/backupService.ts:1600`, `server.ts:164` | `AUTO_DAILY` backups were declared in schema and UI types without an active in-process daily backup scheduler. | High | Fixed | Added `ensureDailyAutoBackup()` and `startDailyBackupScheduler()` (`AUTO_BACKUP_ENABLED`, `AUTO_BACKUP_HOUR`) wired into server startup and graceful shutdown, creating one verified `AUTO_DAILY` archive per day with missed-window morning recovery and updated deployment docs. |
| Purchase Return Settlement Validation & Concurrency | `server/services/purchaseService.ts` | `server/services/purchaseService.ts:616` | `createPurchaseReturn` locked purchase/batch rows and tracked duplicate `purchaseLineId` return totals across lines, but did not enforce an explicit top-level `settlementType` allow-list prior to locking. | High | Fixed | Added upfront `settlementType` allow-list validation alongside `SELECT ... FOR UPDATE` row locking, duplicate-line quantity aggregation, prior-return deduction, and conditional `current_qty_base >= $1` batch stock updates. |
| Spoofable Client IP & Rate-Limit Bypass | `server.ts` / `server/auth.ts` | `server.ts:32`, `server/auth.ts:43` | Proxy forwarding headers (`X-Forwarded-For`) could be spoofed by any LAN or HTTP client if `trust proxy` was permissive, bypassing per-IP login lockout and forging audit IP records. | High | Fixed | Configured Express `trust proxy` to `false` by default (`process.env.TRUST_PROXY === 'true' ? 1 : false`) and switched `extractClientIp` to read `req.ip` / `req.socket.remoteAddress` directly. |
| Single-Drawer Cash Session Lock & Ambiguity | `server/db.ts` / `server/services/financeService.ts` | `server/db.ts:1006`, `server/services/financeService.ts:62` | A pharmacy-wide partial unique index (`uq_cash_sessions_single_open`) prevented concurrent multi-counter operation, while missing counter specificity risked attaching sales/expenses to another counter's drawer. | High | Fixed | Replaced `uq_cash_sessions_single_open` with `uq_cash_sessions_open_per_counter` on `(counter_code) WHERE status = 'OPEN'` and enforced explicit/single-drawer ambiguity checks on cash operations. |
| Shared-Payment Reversal Integrity | `server/services/salesService.ts` / `server/services/purchaseService.ts` | `server/services/salesService.ts:1030`, `server/services/purchaseService.ts:1013` | Reversing a sale or purchase linked to a multi-invoice customer/supplier payment or unconsumed advance credit could orphan allocations and corrupt AR/AP ledger balances. | High | Fixed | Blocked sale/purchase reversal whenever an active shared/multi-allocation payment is linked, requiring explicit payment reversal first; also guarded advance-credit consumption before payment reversal (`server/services/financeService.ts:667-686`). |
| Unaudited Catalog Mutations | `server/routes.ts` | `server/routes.ts:565`, `server/routes.ts:595` | Creating medicine categories or manufacturers did not emit entries to the tamper-evident hash-chained `audit_logs` table. | Medium | Fixed | Added `recordAudit` calls (`CREATE_CATEGORY` and `CREATE_MANUFACTURER`) inside `withTransaction` in `/api/categories` and `/api/manufacturers`. |
| Duplicate Reversal Replay Gap | `server/routes.ts` / `src/pages/FinancePage.tsx` | `server/routes.ts:1635`, `server/routes.ts:1744` | Reversal endpoints and UI action buttons lacked persistent idempotency key tracking and synchronous submit locking, risking duplicate double-click submissions. | Medium | Fixed | Enforced `Idempotency-Key` middleware across mutation/reversal endpoints paired with synchronous `submitLockRef` guards and persistent `useRef` keys across POS, Purchases, Sales & Returns, Parties, and Finance UI forms. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Session & Password Security | `server/auth.ts` | HttpOnly `SameSite=Lax` signed-random session tokens stored in PostgreSQL `sessions`, bcrypt password hashing, forced initial default-password rotation, and account/IP login rate limiting. |
| CSRF Defense | `server/auth.ts:267`, `server/routes.ts:102` | Global `requireCsrfProtection` middleware on `/api` enforces custom `X-Requested-With: MediNest` header or same-host `Origin` / `Referer` validation on all state-changing HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`). |
| SQL Injection Prevention | `server/db.ts`, `server/services/*` | All PostgreSQL queries use parameterized `$1, $2, ...` placeholders via the `pg` driver wrapper with strict allow-lists for backup/table names. |
| Financial & Inventory Locking | `server/services/salesService.ts`, `server/services/purchaseService.ts` | Atomic transactions with `SELECT ... FOR UPDATE` row locks on batches, parties, and cash sessions; `Decimal` math via `decimal.js` prevents floating-point drift. |
| Audit Hash Chain | `server/audit.ts` | Append-only SHA-256 hash chain (`prev_hash` -> `row_hash`) verified end-to-end by `verifyAuditChain` on both live state and restored backups. |

## PoC Verification

### 1. Malformed Spreadsheet, Macro, Path-Traversal, Prototype-Pollution & ZIP-Bomb Defense
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe Spreadsheet Parsing / ZIP Bomb / Prototype Pollution / Macro Upload |
| Impact | High |
| Affected File | `server/services/excelService.ts:51-240`, `server/routes.ts:624-650` |
| Test Scenario | Submitted legacy `.xls`, `%PDF-1.7`, generic `.zip`, `xl/vbaProject.bin`, `../../etc/passwd`, forged-size 16 MB DEFLATE ZIP bomb, >5 MB payload, and `__proto__`/`constructor` header columns |

#### How It Was Fixed
Replaced `xlsx@0.18.5` with `exceljs@4.4.0` wrapped by `validateXlsxBufferSafety` and `parseXlsxFirstSheetToRows`, enforcing upload byte caps, magic-byte inspection, ZIP central-directory & `zlib.inflateRawSync` `maxOutputLength` checks, macro/path-traversal rejection, row/col limits, and `Object.create(null)` property allow-listing.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Untrusted base64/buffer enters `/api/medicines/import/preview` (`server/routes.ts:624`) | Base64 & byte length checked before decode |
| 2 | `validateXlsxBufferSafety` (`server/services/excelService.ts:51`) checks `PK\x03\x04`, central directory, entry paths, macros, and `zlib.inflateRawSync(..., { maxOutputLength })` | Non-XLSX, `.xls`, macros, traversal, and ZIP bombs rejected |
| 3 | `parseXlsxFirstSheetToRows` (`server/services/excelService.ts:207`) skips `__proto__`/`constructor`/`prototype` headers and maps cells onto `Object.create(null)` | **Handled Safely** |

#### Conclusion
**Fix Verified** - `xlsx@0.18.5` is completely removed from the dependency tree, and untrusted spreadsheet payloads cannot trigger prototype pollution, ReDoS, macro ingestion, path traversal, or memory exhaustion.

---

### 2. Spoofed Proxy Header Rate-Limit & Audit IP Spoofing
#### Summary
| Field | Value |
|---|---|
| Issue Type | Spoofable Client IP / Rate-Limit Bypass |
| Impact | High |
| Affected File | `server.ts:32`, `server/auth.ts:43` |
| Test Scenario | `extractClientIp({ ip: '192.168.1.44', headers: { 'x-forwarded-for': '203.0.113.9' }, socket: { remoteAddress: '192.168.1.44' } })` |

#### How It Was Fixed
Express `trust proxy` defaults to `false` unless `TRUST_PROXY=true` is explicitly configured for a verified local reverse proxy, and `extractClientIp` reads `req.ip` / `req.socket.remoteAddress` without trusting raw `X-Forwarded-For` headers.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Client sends `X-Forwarded-For: 203.0.113.9` directly over LAN or localhost | Header arrives at Express app |
| 2 | `server.ts:32` evaluates `app.set('trust proxy', false)` and `server/auth.ts:43` reads `req.ip \|\| req.socket?.remoteAddress` | Header ignored |
| 3 | Integration test asserts `extractClientIp` returns `'192.168.1.44'` and not `'203.0.113.9'` | **Handled Safely** |

#### Conclusion
**Fix Verified** - LAN clients cannot rotate `X-Forwarded-For` headers to evade failed-login lockouts or falsify audit-log IP addresses.

---

### 3. Multi-Counter Concurrent Cash Session Isolation & Duplicate Lock Prevention
#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Multi-Terminal Concurrency & Duplicate Drawer Conflict |
| Impact | High |
| Affected File | `server/db.ts:1006-1007`, `server/services/financeService.ts:62-155` |
| Test Scenario | Opening `COUNTER-1` (`5000.00`) and `COUNTER-2` (`2500.00`) concurrently, then attempting a second open session on `COUNTER-1` |

#### How It Was Fixed
Dropped `uq_cash_sessions_single_open` and created `uq_cash_sessions_open_per_counter ON cash_sessions (counter_code) WHERE status = 'OPEN'`, binding cash sales, refunds, expenses, and cash closures to explicit counter drawers.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `admin` opens `COUNTER-1` and `lan_cashier2` opens `COUNTER-2` simultaneously over HTTP | Both return `201 Created` |
| 2 | Second open request targets `COUNTER-1` while `COUNTER-1` is already open | Hits pre-check & `uq_cash_sessions_open_per_counter` |
| 3 | Service throws `400/409` matching `/already OPEN for COUNTER-1/i` while `COUNTER-2` stays independent | **Handled Safely** |

#### Conclusion
**Fix Verified** - Multiple counters operate and reconcile independently while duplicate open sessions on the same counter remain blocked at both service and PostgreSQL index levels.

---

### 4. Finance Endpoint RBAC & Dashboard KPI Redaction
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Route Authorization & Financial KPI Exposure |
| Impact | High |
| Affected File | `server/auth.ts:373`, `server/routes.ts:507`, `server/routes.ts:1309` |
| Test Scenario | Direct unauthenticated request (`401`), stock-only role (`403`), live override `DENY` on an active cashier session (`403`), and `GET /api/dashboard` field inspection across restricted vs Super Admin roles |

#### How It Was Fixed
Added `requireAnyPermission` enforcing live DB permission checks on `GET /api/finance` and redacted restricted profit, cash drawer, expense, and due fields to `null` / `[]` / `0` inside `GET /api/dashboard`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Restricted user calls `GET /api/finance` directly without frontend UI | `requireAnyPermission` queries `getUserEffectivePermissions` |
| 2 | User lacks cash/expense permissions (or had overrides set to `DENY`) | Returns HTTP `403` immediately |
| 3 | Same restricted user fetches `GET /api/dashboard` | `todayGrossProfit`, `todayExpenses`, drawer cash, and party dues return `null` |

#### Conclusion
**Fix Verified** - Unauthorized roles and revoked sessions are denied `GET /api/finance` immediately and cannot read restricted financial KPIs via `GET /api/dashboard`.

---

### 5. Authoritative Server-Side Excel Import Execution
#### Summary
| Field | Value |
|---|---|
| Issue Type | Client-Side Validation Bypass via Crafted Execute Payload |
| Impact | High |
| Affected File | `server/services/backupService.ts:667` |
| Test Scenario | Direct `POST /api/medicines/import/execute` submitting forged `errors: []` with empty `brandName`, invalid calendar date `2028-02-31`, forged `duplicateMedicineId` with mismatched `baseUnit`, and duplicate barcodes in a multi-row batch |

#### How It Was Fixed
`executeExcelImport` acquires `pg_advisory_xact_lock(90421004)`, discards client-supplied `errors` and `duplicateMedicineId`, validates every field and calendar date server-side before `SKIP`, verifies authoritative duplicate matching and `base_unit_name` parity, and rolls back the entire transaction on any failure.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Forged payload passes `errors: []` and invalid/forged fields to `POST /api/medicines/import/execute` | Enters advisory-locked PostgreSQL transaction |
| 2 | Row validation evaluates all fields, calendar dates, barcodes, and authoritative duplicates | Rejects row with HTTP `400` |
| 3 | Transaction aborts cleanly | Zero partial medicines or batches persist (`rolledBackMed === undefined`) |

#### Conclusion
**Fix Verified** - Direct API callers cannot bypass spreadsheet validation rules, attach stock to arbitrary medicine IDs, or leave partial imports committed.

---

### 6. Purchase Return Duplicate-Line & Concurrency Integrity + Backup Path Confinement
#### Summary
| Field | Value |
|---|---|
| Issue Type | Duplicate-Line Over-Return / Concurrent Race / Backup Path Escape |
| Impact | High |
| Affected File | `server/services/purchaseService.ts:616`, `server/services/backupService.ts:284` |
| Test Scenario | Single return payload repeating the same `purchaseLineId` (`5 + 5 = 10 > 8` remaining), two simultaneous `Promise.allSettled` returns requesting `6` of `8` remaining units, invalid `settlementType`, and restore against a `backup_records` row pointing outside `BACKUP_DIR` |

#### How It Was Fixed
`createPurchaseReturn` validates `settlementType`, locks `purchases` and `batches` rows (`FOR UPDATE`), accumulates line return quantities in `qtyReturnedByLine` and `pendingBatchDeduction`, and enforces `WHERE current_qty_base >= $1`; `restoreFromBackup` confines `file_path` to `BACKUP_DIR` before SHA-256 and `pg_restore` verification.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Duplicate `purchaseLineId` lines total `10 > 8` remaining (or concurrent callers race on `8` remaining) | Second line/caller exceeds tracked returnable quantity or stock lock |
| 2 | Failing request throws inside `withTransaction` | Rolled back with exact `2.000000` batch stock and ledger reconciliation healthy |
| 3 | Crafted `backup_records.file_path` outside `BACKUP_DIR` passed to `restoreFromBackup` | Rejected before reading file bytes or modifying PostgreSQL |

#### Conclusion
**Fix Verified** - Duplicate lines, concurrent over-returns, invalid settlement modes, and arbitrary-path backup restores are rejected cleanly with zero ledger or audit drift.

---

### 7. Pre-Execution Restore Abort & Maintenance Mode Recovery (`C-01`)
#### Summary
| Field | Value |
|---|---|
| Issue Type | False Destructive Rollback & Permanent `503` Maintenance Lock |
| Impact | Critical |
| Affected File | `server/services/backupService.ts:688-765` |
| Test Scenario | Held an active external PostgreSQL query (`SELECT pg_sleep(3)`) while invoking `POST /api/admin/backups/:id/restore` and `restoreFromBackup(...)` |

#### How It Was Fixed
Added `pgRestoreInvoked` right before `executePgRestoreArchive()`. Any abort before `pg_restore` touches PostgreSQL logs a clean abort failure audit, skips rollback, releases maintenance mode (`setDbMaintenanceMode(false)`), and preserves post-backup live data.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `restoreFromBackup` prepares restore and enters `prepareDatabaseForExclusiveRestore()` while `pgRestoreInvoked` is still `false` | Active external PG session detected |
| 2 | Throws HTTP `409` before invoking `pg_restore` | Caught with `!pgRestoreInvoked` |
| 3 | Skips `onBeforeRollback`/`pg_restore` rollback, exits maintenance mode, returns HTTP `409`; `/api/health` returns `200` and post-backup live marker persists | **Handled Safely** |

#### Conclusion
**Fix Verified** - Pre-execution aborts never overwrite live data or leave the server trapped in HTTP `503`.

---

### 8. Wholesale Cost, COGS & Cross-Domain Report Scoping (`H-01`, `H-02`)
#### Summary
| Field | Value |
|---|---|
| Issue Type | Sensitive Cost/Profit Data Exposure Across Inventory, POS, and Reports |
| Impact | High |
| Affected File | `server/services/inventoryService.ts`, `server/services/reportService.ts`, `server/routes.ts`, `src/pages/InventoryPage.tsx`, `src/pages/SalesHistoryPage.tsx`, `src/pages/ReportsPage.tsx` |
| Test Scenario | Authenticated requests as `POS Cashier` (`h01_cashier`), `reports.view`-only user (`h02_report_only`), and `reports.view + purchases.view` user (`h02_report_purch`) against `/api/medicines`, `/api/inventory`, `/api/sales`, `/api/sales-returns`, `/api/reports`, `/api/reports/export`, plus Playwright UI rendering |

#### How It Was Fixed
Omitted cost and COGS columns directly in PostgreSQL `SELECT` lists when `reports.profit` is absent, skipped unauthorized `purchases`/`expenses` queries in `reportService.ts`, omitted unauthorized Excel sheets (`Profit_Summary`, `Purchases`, `Expenses`), and hid corresponding columns/fields cleanly in React.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Non-profit user requests `/api/medicines`, `/api/inventory`, `/api/sales`, `/api/sales-returns` | SQL omits `purchase_cost_per_base`, `cost_per_base_snapshot`, `total_cogs`, `cogs_total`, `cogs_reversed` |
| 2 | `reports.view`-only user fetches `/api/reports` & `/api/reports/export` | `purchaseRows: []`, `expensesRows: []`, `totalExpenses: 'RESTRICTED'`, restricted Excel sheets omitted |
| 3 | Playwright renders Inventory, Sales History, and Reports as Cashier, Report-only, and Admin | Restricted views hide costs/COGS cleanly with zero `NaN`s; Admin views retain full data |

#### Conclusion
**Fix Verified** - Non-profit and single-domain users cannot access wholesale costs, COGS, or restricted purchases/expenses through JSON APIs, Excel exports, or UI views.

---

### 9. Backup Concurrency Mutex, Type-Isolated Retention, `PRE_RESTORE` Tracking & Disk Pre-Checks (`H-03`, `H-05`)
#### Summary
| Field | Value |
|---|---|
| Issue Type | Concurrent `pg_dump` Collisions, Cross-Type Retention Loss, Orphaned Snapshots & Missing Daily Scheduler |
| Impact | High |
| Affected File | `server/services/backupService.ts`, `server.ts`, `.env.example`, `docs/DEPLOYMENT_AND_RECOVERY.md` |
| Test Scenario | Concurrent `Promise` collision on `createVerifiedBackup` & `restoreFromBackup`, `availableDiskBytesOverride: 1024`, retention pruning (`MANUAL` vs `AUTO_DAILY`), restoring an older `MANUAL` backup, and `ensureDailyAutoBackup()` time/toggle checks |

#### How It Was Fixed
Added `_backupInProgress` lock synchronized with `isBackupRestoreInProgress()`, pre-execution `statfsSync` free-space checks (`507`) on `BACKUP_DIR` and `RESTORE_STAGING_DIR`, per-`backup_type` retention pruning, `PRE_RESTORE` record re-upsert inside `withMaintenanceTransaction`, and `startDailyBackupScheduler()` wired into server lifecycle.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Concurrent backup or restore is invoked while `_backupInProgress` is `true` | Rejected immediately with HTTP `409` |
| 2 | Low-disk check runs prior to `pg_dump` or `restore` staging | Rejected with HTTP `507` before entering maintenance mode |
| 3 | `ensureDailyAutoBackup()` runs at scheduled hour; 3+ `MANUAL` backups prune oldest `MANUAL` without touching `AUTO_DAILY`; restoring older backup keeps `PRE_RESTORE` row in `backup_records` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Automated daily backups, concurrent mutual exclusion, retention boundaries, disk-space guards, and `PRE_RESTORE` record continuity operate deterministically.


