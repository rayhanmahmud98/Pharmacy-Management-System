<#
.SYNOPSIS
  Replicates verified MediNest PostgreSQL backup archives (.dump) to an off-site
  external USB drive or local network share with drive/space checks, SHA-256 verification,
  logging, and pruning.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\MediNest\tools\windows-backup-offsite.ps1" -SourceDir "C:\ProgramData\MediNest\backups" -DestinationDir "D:\MediNestOffsiteBackups" -RetainCount 30
#>

[CmdletBinding()]
param(
  [string]$SourceDir = "C:\ProgramData\MediNest\backups",
  [Parameter(Mandatory = $true)]
  [string]$DestinationDir,
  [int]$RetainCount = 30,
  [string]$LogFile = "C:\ProgramData\MediNest\logs\offsite-backup.log"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-BackupLog {
  param([string]$Message, [string]$Level = "INFO")
  $line = "[{0}] [{1}] {2}" -f (Get-Date).ToString("yyyy-MM-dd HH:mm:ss"), $Level, $Message
  Write-Host $line
  if (-not [string]::IsNullOrWhiteSpace($LogFile)) {
    $logParent = Split-Path -Path $LogFile -Parent
    if ($logParent -and -not (Test-Path $logParent)) {
      New-Item -ItemType Directory -Path $logParent -Force | Out-Null
    }
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
  }
}

try {
  if (-not (Test-Path $SourceDir)) {
    throw "Source backup directory does not exist: $SourceDir"
  }

  # Verify destination root drive or UNC share is reachable before attempting copy
  $destRoot = [System.IO.Path]::GetPathRoot($DestinationDir)
  if ($destRoot -and -not (Test-Path $destRoot)) {
    throw "Off-site backup drive or network share is disconnected/unavailable: $destRoot (Destination: $DestinationDir)"
  }

  if (-not (Test-Path $DestinationDir)) {
    New-Item -ItemType Directory -Path $DestinationDir -Force | Out-Null
    Write-BackupLog "Created off-site directory: $DestinationDir"
  }

  $dumps = @(Get-ChildItem -Path $SourceDir -Filter "*.dump" -File | Sort-Object LastWriteTimeUtc -Descending)
  if ($dumps.Count -eq 0) {
    Write-BackupLog "No .dump backup files found in $SourceDir."
    exit 0
  }

  $copied = 0
  $verified = 0

  foreach ($file in $dumps) {
    $destFile = Join-Path $DestinationDir $file.Name
    $srcHash = (Get-FileHash -Path $file.FullName -Algorithm SHA256).Hash

    $needsCopy = $true
    if (Test-Path $destFile) {
      $destHash = (Get-FileHash -Path $destFile -Algorithm SHA256).Hash
      if ($destHash -eq $srcHash) {
        $needsCopy = $false
      }
    }

    if ($needsCopy) {
      # Check free disk space on local/mapped drive before writing .tmp archive
      if ($destRoot -and $destRoot -match "^[A-Za-z]:\\$") {
        $driveInfo = New-Object System.IO.DriveInfo($destRoot)
        $requiredBytes = $file.Length + (50 * 1024 * 1024)
        if ($driveInfo.AvailableFreeSpace -lt $requiredBytes) {
          throw "Insufficient free disk space on $destRoot. Available: $([math]::Round($driveInfo.AvailableFreeSpace / 1MB, 1)) MB, Required: $([math]::Round($requiredBytes / 1MB, 1)) MB."
        }
      }

      $tmpDest = "$destFile.tmp"
      Copy-Item -Path $file.FullName -Destination $tmpDest -Force
      $tmpHash = (Get-FileHash -Path $tmpDest -Algorithm SHA256).Hash
      if ($tmpHash -ne $srcHash) {
        Remove-Item -Path $tmpDest -Force -ErrorAction SilentlyContinue
        throw "SHA-256 verification failed while copying $($file.Name) to off-site destination."
      }
      Move-Item -Path $tmpDest -Destination $destFile -Force
      Set-Content -Path "$destFile.sha256" -Value "$srcHash  $($file.Name)" -Encoding ASCII
      $copied++
      Write-BackupLog "Copied and SHA-256 verified: $($file.Name) ($($file.Length) bytes)"
    }
    $verified++
  }

  # Prune older off-site archives beyond RetainCount
  if ($RetainCount -gt 0) {
    $offsiteDumps = @(Get-ChildItem -Path $DestinationDir -Filter "*.dump" -File | Sort-Object LastWriteTimeUtc -Descending)
    if ($offsiteDumps.Count -gt $RetainCount) {
      $toRemove = $offsiteDumps | Select-Object -Skip $RetainCount
      foreach ($old in $toRemove) {
        Remove-Item -Path $old.FullName -Force -ErrorAction SilentlyContinue
        Remove-Item -Path "$($old.FullName).sha256" -Force -ErrorAction SilentlyContinue
      }
    }
  }

  Write-BackupLog "Off-site backup sync complete. Verified: $verified, Newly copied: $copied, Destination: $DestinationDir"
} catch {
  Write-BackupLog $_.Exception.Message "ERROR"
  throw
}
