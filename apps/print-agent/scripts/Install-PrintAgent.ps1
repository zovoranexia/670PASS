<#
.SYNOPSIS
    Installs the 670PASS Print Agent (Windows service + tray monitor) on this PC.

.DESCRIPTION
    Run from the extracted package in an ELEVATED PowerShell. Idempotent: running it again upgrades the
    files in place and keeps the existing pairing, calibration and queued reports.

.PARAMETER ServerUrl      https://address of the 670PASS server (needed together with -PairingCode).
.PARAMETER PairingCode    One-time code from Backoffice > Print > Agents > Pair new print station.
.PARAMETER TrustCertificate  Path to the server's certificate (.pem/.crt/.cer) to add to the machine's Trusted Root store (private CA / self-signed servers).
.PARAMETER CertificatePin Alternative to -TrustCertificate: pin the server certificate by SHA-256 (hex, colons allowed).
.PARAMETER Driver         WindowsSpooler (default), HidFargo, Evolis, Zebra or File (dry run, no printer).
.PARAMETER PrinterName    Exact Windows printer name; default = the default printer.
.PARAMETER NoTray         Do not install the tray monitor / its start-up entry.

.EXAMPLE
    .\Install-PrintAgent.ps1 -ServerUrl https://670pass.ministry.local -PairingCode ABCD-EFGH-JKMN -TrustCertificate .\fullchain.pem -PrinterName 'Fargo DTC4500e'
.EXAMPLE
    .\Install-PrintAgent.ps1 -WhatIf     # show what would happen, change nothing
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string] $InstallDir = (Join-Path $env:ProgramFiles '670PASS\PrintAgent'),
    [string] $ServerUrl,
    [string] $PairingCode,
    [string] $TrustCertificate,
    [string] $CertificatePin,
    [ValidateSet('WindowsSpooler', 'HidFargo', 'Evolis', 'Zebra', 'File')]
    [string] $Driver = 'WindowsSpooler',
    [string] $PrinterName,
    [switch] $NoTray
)

$ErrorActionPreference = 'Stop'
$ServiceName = '670PASS Print Agent'
$DataDir = Join-Path $env:ProgramData '670PASS\agent'
$package = $PSScriptRoot
$serviceExe = Join-Path $InstallDir 'service\Pass670.PrintAgent.Service.exe'
$trayExe = Join-Path $InstallDir 'tray\Pass670.PrintAgent.Tray.exe'

function Test-Administrator {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Step([string] $message) { Write-Host "== $message" -ForegroundColor Cyan }

if (-not (Test-Administrator) -and -not $WhatIfPreference) {
    throw 'Run this script from an elevated PowerShell (Run as administrator).'
}
if ([bool]$ServerUrl -ne [bool]$PairingCode) { throw '-ServerUrl and -PairingCode must be given together.' }
if ($ServerUrl -and $ServerUrl -notmatch '^https?://') { throw '-ServerUrl must start with https:// (or http:// on a test network).' }
if (-not (Test-Path (Join-Path $package 'service\Pass670.PrintAgent.Service.exe'))) {
    throw "Package files not found next to this script ($package). Run it from the extracted package folder."
}

# ── 1. stop what is running ──────────────────────────────────────────────────
Step 'Stopping the running agent (if any)'
$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing -and $existing.Status -ne 'Stopped' -and $PSCmdlet.ShouldProcess($ServiceName, 'Stop service')) {
    Stop-Service -Name $ServiceName -Force
    $existing.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
}
if ($PSCmdlet.ShouldProcess('Pass670.PrintAgent.Tray', 'Stop tray processes')) {
    Get-Process -Name 'Pass670.PrintAgent.Tray' -ErrorAction SilentlyContinue | Stop-Process -Force
}

# ── 2. files ─────────────────────────────────────────────────────────────────
Step "Copying files to $InstallDir"
if ($PSCmdlet.ShouldProcess($InstallDir, 'Copy service and tray files')) {
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Copy-Item (Join-Path $package 'service') $InstallDir -Recurse -Force
    if (-not $NoTray) { Copy-Item (Join-Path $package 'tray') $InstallDir -Recurse -Force }
    foreach ($f in 'VERSION', 'README.md', 'Uninstall-PrintAgent.ps1') {
        if (Test-Path (Join-Path $package $f)) { Copy-Item (Join-Path $package $f) $InstallDir -Force }
    }
}

# ── 3. data directory: only SYSTEM and Administrators ────────────────────────
# state.json holds the agent token protected with DPAPI *machine* scope, which any local process could
# decrypt if it could read the file. Lock the folder down.
Step "Preparing $DataDir (restricted to SYSTEM and Administrators)"
if ($PSCmdlet.ShouldProcess($DataDir, 'Create and restrict')) {
    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
    & icacls.exe $DataDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'icacls failed to restrict the data folder.' }
}

# ── 4. certificate trust ─────────────────────────────────────────────────────
if ($TrustCertificate) {
    Step 'Trusting the server certificate (LocalMachine\Root)'
    if (-not (Test-Path $TrustCertificate)) { throw "Certificate file not found: $TrustCertificate" }
    if ($PSCmdlet.ShouldProcess($TrustCertificate, 'Import into Trusted Root Certification Authorities')) {
        Import-Certificate -FilePath $TrustCertificate -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
    }
}

# ── 5. configuration overrides (survive upgrades) ────────────────────────────
$agentSettings = [ordered]@{ Driver = $Driver }
if ($PrinterName) { $agentSettings['PrinterName'] = $PrinterName }
if ($CertificatePin) { $agentSettings['CertificateSha256Pin'] = $CertificatePin }
$localConfig = Join-Path $DataDir 'appsettings.local.json'
if ($PSBoundParameters.ContainsKey('Driver') -or $PrinterName -or $CertificatePin -or -not (Test-Path $localConfig)) {
    Step "Writing $localConfig"
    if ($PSCmdlet.ShouldProcess($localConfig, 'Write agent settings')) {
        $current = @{}
        if (Test-Path $localConfig) {
            $json = Get-Content $localConfig -Raw | ConvertFrom-Json
            if ($json.Agent) { $json.Agent.PSObject.Properties | ForEach-Object { $current[$_.Name] = $_.Value } }
        }
        foreach ($key in $agentSettings.Keys) { $current[$key] = $agentSettings[$key] }
        (@{ Agent = $current } | ConvertTo-Json -Depth 5) | Set-Content -Path $localConfig -Encoding UTF8
    }
}

# ── 6. service ───────────────────────────────────────────────────────────────
Step 'Registering the Windows service'
if (-not $existing) {
    if ($PSCmdlet.ShouldProcess($ServiceName, 'Create service (LocalSystem, automatic start)')) {
        New-Service -Name $ServiceName -BinaryPathName "`"$serviceExe`"" -DisplayName $ServiceName `
            -Description 'Connects the card printer to the 670PASS server and prints approved cards.' `
            -StartupType Automatic | Out-Null
    }
} elseif ($PSCmdlet.ShouldProcess($ServiceName, 'Update binary path')) {
    & sc.exe config $ServiceName binPath= "`"$serviceExe`"" start= auto | Out-Null
}
if ($PSCmdlet.ShouldProcess($ServiceName, 'Configure restart on failure')) {
    & sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/5000/restart/30000 | Out-Null
    & sc.exe failureflag $ServiceName 1 | Out-Null
    if (-not [System.Diagnostics.EventLog]::SourceExists($ServiceName)) {
        New-EventLog -LogName Application -Source $ServiceName
    }
}

# ── 7. tray start-up ─────────────────────────────────────────────────────────
if (-not $NoTray) {
    Step 'Registering the tray monitor for every user at logon'
    if ($PSCmdlet.ShouldProcess('HKLM Run', 'Add 670PASS Print Agent Tray')) {
        Set-ItemProperty -Path 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name '670PASS Print Agent Tray' -Value "`"$trayExe`""
    }
}

# ── 8. pairing + start ───────────────────────────────────────────────────────
if ($ServerUrl) {
    Step 'Pairing with the server'
    if ($PSCmdlet.ShouldProcess($ServerUrl, 'Pair this agent')) {
        & $serviceExe pair --server $ServerUrl --code $PairingCode
        if ($LASTEXITCODE -ne 0) { throw 'Pairing failed (see message above). The service was installed; pair again from the tray or with: Pass670.PrintAgent.Service.exe pair --server <url> --code <code>' }
    }
}
Step 'Starting the service'
if ($PSCmdlet.ShouldProcess($ServiceName, 'Start service')) {
    Start-Service -Name $ServiceName
    (Get-Service -Name $ServiceName).WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
    Start-Sleep -Seconds 3
    & $serviceExe status
    if (-not $NoTray -and (Test-Path $trayExe)) { Start-Process -FilePath $trayExe }
}

Write-Host ''
Write-Host '670PASS Print Agent installed.' -ForegroundColor Green
if (-not $ServerUrl) {
    Write-Host 'Not paired yet: Backoffice > Print > Agents > Pair new print station, then tray icon > Pair with server... (run the tray as administrator).'
}
