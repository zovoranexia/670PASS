<#
.SYNOPSIS
    Builds the installable 670PASS Print Agent package (self-contained, no .NET install needed on the PC).

.EXAMPLE
    .\Publish-PrintAgent.ps1 -Version 1.0.0
    # -> apps\print-agent\publish\670PASS-PrintAgent-1.0.0-win-x64.zip (+ .sha256)
#>
[CmdletBinding()]
param(
    [string] $Version = '1.0.0',
    [string] $Runtime = 'win-x64',
    [switch] $FrameworkDependent,
    [switch] $SkipTests
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot            # apps\print-agent
$publish = Join-Path $root 'publish'
$name = "670PASS-PrintAgent-$Version-$Runtime"
$stage = Join-Path $publish $name

if (-not $SkipTests) {
    Write-Host '== Running the agent test suite' -ForegroundColor Cyan
    dotnet test (Join-Path $root 'tests\Pass670.PrintAgent.Tests') --nologo -v q
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed; not publishing.' }
}

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

$selfContained = if ($FrameworkDependent) { 'false' } else { 'true' }
foreach ($project in @(@{ Name = 'Service'; Dir = 'service' }, @{ Name = 'Tray'; Dir = 'tray' })) {
    Write-Host "== Publishing $($project.Name)" -ForegroundColor Cyan
    dotnet publish (Join-Path $root "src\Pass670.PrintAgent.$($project.Name)") -c Release -r $Runtime `
        --self-contained $selfContained -p:Version=$Version -p:DebugType=None -p:DebugSymbols=false `
        -o (Join-Path $stage $project.Dir) --nologo -v q
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed for $($project.Name)" }
}

Copy-Item (Join-Path $PSScriptRoot 'Install-PrintAgent.ps1') $stage
Copy-Item (Join-Path $PSScriptRoot 'Uninstall-PrintAgent.ps1') $stage
Copy-Item (Join-Path $root 'README.md') (Join-Path $stage 'README.md')
Set-Content -Path (Join-Path $stage 'VERSION') -Value $Version -Encoding ascii

$zip = Join-Path $publish "$name.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path $stage -DestinationPath $zip -CompressionLevel Optimal
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path $zip -Leaf)" | Set-Content -Path "$zip.sha256" -Encoding ascii

Write-Host ''
Write-Host "Package: $zip" -ForegroundColor Green
Write-Host "SHA-256: $hash"
Write-Host 'Unsigned binaries trigger SmartScreen / Defender warnings: sign them with your code-signing certificate before distributing (see docs).'
