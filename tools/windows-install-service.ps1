<#
.SYNOPSIS
  Registers and configures MediNest as a persistent Windows Service via NSSM
  with PostgreSQL dependency ordering, rotating stdout/stderr logs, auto-restart,
  graceful shutdown, and a Private/LocalSubnet Windows Defender Firewall rule.

.DESCRIPTION
  Run this script as Administrator on the Windows Server / host PC after:
    1. PostgreSQL 15+ is installed and initialized (with Command Line Tools).
    2. .env is configured in the MediNest installation directory.
    3. npm install && npm run build have completed.
    4. NSSM (nssm.exe) is available in PATH or passed via -NssmPath.

  Rollback:
    nssm stop MediNestServer
    nssm remove MediNestServer confirm
    Remove-NetFirewallRule -DisplayName "MediNest LAN Server (TCP 3000)"
#>

[CmdletBinding()]
param(
  [string]$AppDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [string]$ServiceName = "MediNestServer",
  [string]$PgServiceName = "",
  [string]$NodePath = "",
  [string]$NssmPath = "nssm.exe",
  [int]$Port = 3000,
  [string]$DataDir = "C:\ProgramData\MediNest"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-StepLog {
  param([string]$Message, [string]$Color = "Cyan")
  $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
  Write-Host "[$ts] $Message" -ForegroundColor $Color
}

# 1. Verify Administrator privileges
$currentPrincipal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Please run PowerShell as Administrator to install the Windows Service and Firewall rule."
}

# 2. Verify build artifacts and .env (never overwrite existing .env or database)
$serverEntry = Join-Path $AppDir "server.ts"
$distEntry = Join-Path $AppDir "dist\index.html"
$envFile = Join-Path $AppDir ".env"

if (-not (Test-Path $serverEntry)) {
  throw "Could not find server.ts in $AppDir"
}
if (-not (Test-Path $distEntry)) {
  throw "Production frontend build missing ($distEntry). Run 'npm run build' first."
}
if (-not (Test-Path $envFile)) {
  throw "Missing .env file in $AppDir. Copy .env.example to .env and configure PostgreSQL credentials first."
}

# 3. Resolve Node.js v22+ and NSSM
if ([string]::IsNullOrWhiteSpace($NodePath)) {
  $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($nodeCmd) {
    $NodePath = $nodeCmd.Source
  } elseif (Test-Path "C:\Program Files\nodejs\node.exe") {
    $NodePath = "C:\Program Files\nodejs\node.exe"
  } else {
    throw "Could not locate node.exe. Install Node.js 22.18+ LTS or pass -NodePath."
  }
}
$nodeVerRaw = (& $NodePath -v).Trim()
if ($nodeVerRaw -match '^v(\d+)\.(\d+)\.') {
  $nodeMajor = [int]$Matches[1]
  $nodeMinor = [int]$Matches[2]
  if ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 18)) {
    Write-Warning "Detected Node.js $nodeVerRaw. Upgrade to Node.js v22.18+ LTS so 'node server.ts' executes TypeScript natively without flags."
  }
}
Write-StepLog "Using Node.js runtime: $NodePath ($nodeVerRaw)"

$nssmCmd = Get-Command $NssmPath -ErrorAction SilentlyContinue
if (-not $nssmCmd) {
  throw "Could not locate NSSM ($NssmPath). Download NSSM (https://nssm.cc), extract win64\nssm.exe to C:\Tools\nssm\, and add it to PATH or pass -NssmPath."
}
$ResolvedNssm = $nssmCmd.Source
Write-StepLog "Using NSSM: $ResolvedNssm"

# 4. Verify PostgreSQL service & pg_dump / pg_restore availability
if ([string]::IsNullOrWhiteSpace($PgServiceName)) {
  $pgSvc = Get-Service -Name "postgresql*" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($pgSvc) {
    $PgServiceName = $pgSvc.Name
    Write-StepLog "Detected PostgreSQL Windows Service: $PgServiceName"
  } else {
    Write-Warning "No postgresql* Windows service detected automatically. Ensure PostgreSQL 15+ is installed before production start."
  }
}

$pgDumpCmd = Get-Command pg_dump.exe -ErrorAction SilentlyContinue
if (-not $pgDumpCmd) {
  $pgCandidates = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\pg_dump.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending
  if ($pgCandidates) {
    Write-StepLog "Detected pg_dump at $($pgCandidates[0].FullName)"
  } else {
    Write-Warning "pg_dump.exe not found in PATH or C:\Program Files\PostgreSQL\*\bin. Set PG_BIN_DIR in .env so Admin Backups work."
  }
}

# 5. Prepare persistent data, backup, upload, and log directories
$LogDir = Join-Path $DataDir "logs"
$BackupDir = Join-Path $DataDir "backups"
$UploadDir = Join-Path $DataDir "uploads"
foreach ($dir in @($DataDir, $LogDir, $BackupDir, $UploadDir)) {
  if (-not (Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Write-StepLog "Created directory: $dir"
  }
}

$envRaw = Get-Content -Path $envFile -Raw
if ($envRaw -notmatch "(?m)^PHARMACY_DATA_DIR=") {
  Write-Warning ".env does not explicitly define PHARMACY_DATA_DIR. Set PHARMACY_DATA_DIR=$DataDir in .env to persist backups outside the app folder."
}

# 6. Install or reconfigure NSSM service cleanly (idempotent)
$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing) {
  Write-StepLog "Stopping existing $ServiceName service before updating configuration..." "Yellow"
  if ($existing.Status -ne "Stopped") {
    & $ResolvedNssm stop $ServiceName | Out-Null
    Start-Sleep -Seconds 2
  }
  & $ResolvedNssm set $ServiceName Application $NodePath | Out-Null
  & $ResolvedNssm set $ServiceName AppParameters "`"$serverEntry`"" | Out-Null
} else {
  Write-StepLog "Installing new Windows service $ServiceName..."
  & $ResolvedNssm install $ServiceName $NodePath "`"$serverEntry`"" | Out-Null
}

& $ResolvedNssm set $ServiceName DisplayName "MediNest Pharmacy Management Server" | Out-Null
& $ResolvedNssm set $ServiceName Description "MediNest POS, Inventory & Accounting Server (PostgreSQL-backed)" | Out-Null
& $ResolvedNssm set $ServiceName AppDirectory $AppDir | Out-Null
& $ResolvedNssm set $ServiceName Start SERVICE_AUTO_START | Out-Null
& $ResolvedNssm set $ServiceName AppEnvironmentExtra "NODE_ENV=production" "PORT=$Port" | Out-Null
& $ResolvedNssm set $ServiceName AppRestartDelay 5000 | Out-Null
& $ResolvedNssm set $ServiceName AppThrottle 1500 | Out-Null
& $ResolvedNssm set $ServiceName AppExit Default Restart | Out-Null
& $ResolvedNssm set $ServiceName AppStopMethodConsole 5000 | Out-Null
& $ResolvedNssm set $ServiceName AppKillProcessTree 1 | Out-Null

# Log capture and 10 MB rotation
& $ResolvedNssm set $ServiceName AppStdout (Join-Path $LogDir "medinest-stdout.log") | Out-Null
& $ResolvedNssm set $ServiceName AppStderr (Join-Path $LogDir "medinest-stderr.log") | Out-Null
& $ResolvedNssm set $ServiceName AppRotateFiles 1 | Out-Null
& $ResolvedNssm set $ServiceName AppRotateOnline 1 | Out-Null
& $ResolvedNssm set $ServiceName AppRotateBytes 10485760 | Out-Null

if (-not [string]::IsNullOrWhiteSpace($PgServiceName)) {
  & $ResolvedNssm set $ServiceName DependOnService $PgServiceName | Out-Null
}

# 7. Configure Private-profile + LocalSubnet Windows Defender Firewall rule for TCP port (keep 5432 closed)
$RuleName = "MediNest LAN Server (TCP $Port)"
$existingRule = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if (-not $existingRule) {
  New-NetFirewallRule `
    -DisplayName $RuleName `
    -Direction Inbound `
    -Protocol TCP `
    -LocalPort $Port `
    -Profile Private `
    -RemoteAddress LocalSubnet `
    -Action Allow `
    -Description "Allows counter terminals on the Private local subnet to access MediNest HTTP server." | Out-Null
  Write-StepLog "Created Private/LocalSubnet firewall rule: $RuleName" "Green"
} else {
  Write-StepLog "Firewall rule already exists (not duplicated): $RuleName"
}

# 8. Start service and run local health probe
Write-StepLog "Starting service $ServiceName..."
& $ResolvedNssm start $ServiceName | Out-Null
Start-Sleep -Seconds 3

$healthUrl = "http://127.0.0.1:$Port/api/health"
try {
  $resp = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 10
  Write-StepLog "Health check OK: $($resp | ConvertTo-Json -Compress)" "Green"
} catch {
  Write-Warning "Service started, but $healthUrl did not respond immediately. Check $LogDir\medinest-stderr.log."
}
