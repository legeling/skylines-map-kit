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
# 官方工具链与本地构建的部署规则不同，最终均验证三个同级文件。
foreach ($extension in 'dll', 'mjs', 'css') {
    $name = "SkylinesMapPlanner.$extension"
    $installed = Join-Path $install $name
    # DLL 由构建目标部署，避免覆盖官方工具链已后处理的版本。
    if ($extension -ne 'dll') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot "UI\$name") -Destination $installed -Force
    }
    if (-not (Test-Path -LiteralPath $installed -PathType Leaf)) {
        throw "Missing CS2 Mod file: $installed"
    }
    Write-Output $installed
}
