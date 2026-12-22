param([string]$GameDir = $env:CS2_DIR)
$ErrorActionPreference = 'Stop'
if ($GameDir) {
    $env:CS2_DIR = (Resolve-Path -LiteralPath $GameDir).Path
}
if (-not $env:CSII_TOOLPATH) {
    $env:CSII_TOOLPATH = [Environment]::GetEnvironmentVariable('CSII_TOOLPATH', 'User')
}
$dotnet = 'dotnet'
$userDotnet = Join-Path $env:USERPROFILE '.dotnet\dotnet.exe'
if (Test-Path -LiteralPath $userDotnet -PathType Leaf) {
    $dotnet = $userDotnet
}
$install = Join-Path $env:USERPROFILE 'AppData\LocalLow\Colossal Order\Cities Skylines II\Mods\SkylinesMapPlanner'
if (-not (Test-Path -LiteralPath $install -PathType Container)) {
    New-Item -ItemType Directory -Path $install -Force | Out-Null
}
$project = Join-Path $PSScriptRoot 'SkylinesMapPlanner.CS2.csproj'
& $dotnet build $project -c Release
if ($LASTEXITCODE -ne 0) {
    throw 'Companion build failed. Check CSII_TOOLPATH or CS2_DIR.'
}
$dll = Join-Path $install 'SkylinesMapPlanner.dll'
if (Test-Path -LiteralPath $dll -PathType Leaf) {
    Write-Output $dll
}
