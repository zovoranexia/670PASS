<#
.SYNOPSIS
    Removes the 670PASS Print Agent from this PC.

.PARAMETER RemoveData  Also delete pairing, calibration and the report outbox (%ProgramData%\670PASS\agent).
                       Reports still waiting in the outbox are LOST: make sure no card is mid-print.
.EXAMPLE
    .\Uninstall-PrintAgent.ps1 -RemoveData
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string] $InstallDir = (Join-Path $env:ProgramFiles '670PASS\PrintAgent'),
    [switch] $RemoveData
)

$ErrorActionPreference = 'Stop'
$ServiceName = '670PASS Print Agent'
$DataDir = Join-Path $env:ProgramData '670PASS\agent'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and -not $WhatIfPreference) {
    throw 'Run this script from an elevated PowerShell (Run as administrator).'
}

if ($PSCmdlet.ShouldProcess('Pass670.PrintAgent.Tray', 'Stop tray processes')) {
    Get-Process -Name 'Pass670.PrintAgent.Tray' -ErrorAction SilentlyContinue | Stop-Process -Force
}

$service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($service) {
    if ($service.Status -ne 'Stopped' -and $PSCmdlet.ShouldProcess($ServiceName, 'Stop service')) {
        Stop-Service -Name $ServiceName -Force
        $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
    }
    if ($PSCmdlet.ShouldProcess($ServiceName, 'Delete service')) { & sc.exe delete $ServiceName | Out-Null }
}

if ($PSCmdlet.ShouldProcess('HKLM Run', 'Remove tray start-up entry')) {
    Remove-ItemProperty -Path 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name '670PASS Print Agent Tray' -ErrorAction SilentlyContinue
}

if ((Test-Path $InstallDir) -and $PSCmdlet.ShouldProcess($InstallDir, 'Delete program files')) {
    Start-Sleep -Seconds 1
    Remove-Item $InstallDir -Recurse -Force
}

if ($RemoveData) {
    if ((Test-Path $DataDir) -and $PSCmdlet.ShouldProcess($DataDir, 'Delete pairing, calibration and outbox')) { Remove-Item $DataDir -Recurse -Force }
} else {
    Write-Host "Kept $DataDir (pairing, calibration, outbox). Use -RemoveData to delete it." -ForegroundColor Yellow
}

Write-Host 'The agent was removed. Delete (or revoke) the print station in the Backoffice as well.' -ForegroundColor Green
