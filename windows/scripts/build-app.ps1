# Builds PageVoice.exe and zips it. Needs the .NET 10 SDK; works on Windows, macOS and Linux (pwsh).
# Usage: pwsh windows/scripts/build-app.ps1 [output folder]   (default: windows/dist)
param([string]$OutDir = (Join-Path $PSScriptRoot '../dist'))
$ErrorActionPreference = 'Stop'

$windows = Resolve-Path (Join-Path $PSScriptRoot '..')
$project = Join-Path $windows 'src/PageVoice.App/PageVoice.App.csproj'
$version = (dotnet msbuild $project -getProperty:Version).Trim()
$stage = Join-Path $OutDir 'PageVoice'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }

dotnet publish $project -c Release -o $stage --self-contained true `
    -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:EnableCompressionInSingleFile=true -p:DebugType=none
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

Copy-Item (Join-Path $windows '../LICENSE') (Join-Path $stage 'LICENSE.txt')
$files = Get-ChildItem $stage | Select-Object -ExpandProperty Name
if (Compare-Object $files @('LICENSE.txt', 'PageVoice.exe')) { throw "Unexpected files in the build: $files" }

$zip = Join-Path $OutDir "PageVoice-$version-windows-x64.zip"
Compress-Archive -Path $stage -DestinationPath $zip -Force
Write-Host "build-app: wrote $zip"
Write-Host "build-app: SHA-256 $((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower())"
