param([string]$GameDir = $env:CS1_DIR)
$ErrorActionPreference = 'Stop'
if ($GameDir) {
    $env:CS1_DIR = (Resolve-Path -LiteralPath $GameDir).Path
}
$dotnet = 'dotnet'
$userDotnet = Join-Path $env:USERPROFILE '.dotnet\dotnet.exe'
if (Test-Path -LiteralPath $userDotnet -PathType Leaf) {
    $dotnet = $userDotnet
}
$project = Join-Path $PSScriptRoot 'SkylinesMapPlanner.CS1.csproj'
$mods = Join-Path $env:LOCALAPPDATA 'Colossal Order\Cities_Skylines\Addons\Mods'
$install = Join-Path $mods 'SkylinesMapPlanner'
if (-not (Test-Path -LiteralPath $install -PathType Container)) {
    New-Item -ItemType Directory -Path $install -Force | Out-Null
}
& $dotnet build $project -c Release
if ($LASTEXITCODE -ne 0) {
    throw 'Build failed. Check CS1_DIR and the .NET SDK.'
}
$dll = Join-Path $install 'SkylinesMapPlanner.dll'
if (-not (Test-Path -LiteralPath $dll -PathType Leaf)) {
    throw "Installation failed at $dll"
}
Write-Output $dll
