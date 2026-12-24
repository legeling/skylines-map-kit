$ErrorActionPreference = "Stop"

$Repo = "legeling/skylines-map-kit"
$ModFolder = "SkylinesMapPlanner"
$Cs1WorkshopAppId = "255710"
$Cs1WorkshopItemId = "3861079348"
$Cs2ParadoxModId = "173664"
$TargetGame = if ($env:SMP_MOD_GAME) { $env:SMP_MOD_GAME.ToLowerInvariant() } else { "auto" }
$IsUninstall = $env:SMP_MOD_UNINSTALL -eq "1" -or $env:SMP_MOD_UNINSTALL -eq "true"
$ForceLocal = $env:SMP_MOD_FORCE -eq "1" -or $env:SMP_MOD_FORCE -eq "true"

$Cs1UserDir = Join-Path $env:LOCALAPPDATA "Colossal Order\Cities_Skylines"
$Cs1ModsRoot = Join-Path $Cs1UserDir "Addons\Mods"
$Cs2UserDir = Join-Path $env:USERPROFILE "AppData\LocalLow\Colossal Order\Cities Skylines II"
$Cs2ModsRoot = Join-Path $Cs2UserDir "Mods"

function Find-Cs1WorkshopDll {
  $Roots = @()
  $RegSteam = (Get-ItemProperty -Path "HKCU:\Software\Valve\Steam" -ErrorAction SilentlyContinue).SteamPath
  if ($RegSteam) { $Roots += ($RegSteam -replace "/", "\") }
  $DefaultSteam = Join-Path ${env:ProgramFiles(x86)} "Steam"
  if ($DefaultSteam -and (Test-Path $DefaultSteam)) { $Roots += $DefaultSteam }

  $AllRoots = @($Roots)
  foreach ($Root in ($Roots | Select-Object -Unique)) {
    $Vdf = Join-Path $Root "steamapps\libraryfolders.vdf"
    if (Test-Path $Vdf) {
      $Matches = [regex]::Matches((Get-Content $Vdf -Raw), '"path"\s+"([^"]+)"')
      foreach ($Match in $Matches) {
        $AllRoots += ($Match.Groups[1].Value -replace "\\\\", "\")
      }
    }
  }

  foreach ($Lib in ($AllRoots | Select-Object -Unique)) {
    $Candidate = Join-Path $Lib "steamapps\workshop\content\$Cs1WorkshopAppId\$Cs1WorkshopItemId\SkylinesMapPlanner.dll"
    if (Test-Path $Candidate) { return $Candidate }
  }
  return $null
}

function Find-Cs2ParadoxModDll {
  $CacheModsRoot = Join-Path $Cs2UserDir ".cache\Mods"
  if (-not (Test-Path $CacheModsRoot)) { return $null }
  foreach ($Sub in @("pdx_mods", "mods_subscribed")) {
    $SubRoot = Join-Path $CacheModsRoot $Sub
    if (-not (Test-Path $SubRoot)) { continue }
    $Dirs = Get-ChildItem -LiteralPath $SubRoot -Directory -ErrorAction SilentlyContinue | Where-Object {
      $_.Name -eq $Cs2ParadoxModId -or $_.Name.StartsWith("${Cs2ParadoxModId}_")
    }
    foreach ($Dir in $Dirs) {
      $Candidate = Join-Path $Dir.FullName "SkylinesMapPlanner.dll"
      if (Test-Path $Candidate) { return $Candidate }
    }
  }
  return $null
}

function Resolve-Targets {
  if ($TargetGame -eq "cs1") { return @("cs1") }
  if ($TargetGame -eq "cs2") { return @("cs2") }
  if ($TargetGame -eq "all") { return @("cs1", "cs2") }

  $Detected = @()
  if (Test-Path $Cs1UserDir) { $Detected += "cs1" }
  if (Test-Path $Cs2UserDir) { $Detected += "cs2" }
  if ($Detected.Count -gt 0) { return $Detected }

  # 两代用户目录都未创建时默认两代均预装。
  return @("cs1", "cs2")
}

function Install-SingleMod {
  param([string]$Game)

  if ($Game -eq "cs1") {
    $Asset = "SkylinesMapPlanner-CS1-Mod.zip"
    $ModsRoot = $Cs1ModsRoot
    $Label = "CS1 (Cities: Skylines)"
  } else {
    $Asset = "SkylinesMapPlanner-CS2-Mod.zip"
    $ModsRoot = $Cs2ModsRoot
    $Label = "CS2 (Cities: Skylines II)"
  }

  $TargetDir = Join-Path $ModsRoot $ModFolder

  if ($IsUninstall) {
    if (Test-Path $TargetDir) {
      Remove-Item -Recurse -Force $TargetDir
      Write-Host "[OK] Uninstalled $Label mod from $TargetDir" -ForegroundColor Green
    } else {
      Write-Host "[SKIP] $Label mod not installed at $TargetDir"
    }
    return
  }

  if ($Game -eq "cs1" -and -not $ForceLocal) {
    $WorkshopDll = Find-Cs1WorkshopDll
    if ($WorkshopDll) {
      Write-Host "[SKIP] CS1 Steam Workshop subscription detected ($WorkshopDll)." -ForegroundColor Yellow
      Write-Host "       Steam manages updates automatically; skipping local copy to avoid duplicate loading." -ForegroundColor Yellow
      if (Test-Path $TargetDir) {
        Write-Host "       Duplicate local folder also exists at $TargetDir." -ForegroundColor Yellow
        Write-Host '       Run: $env:SMP_MOD_GAME="cs1"; $env:SMP_MOD_UNINSTALL="1"; irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex' -ForegroundColor Yellow
      }
      return
    }
  }

  if ($Game -eq "cs2" -and -not $ForceLocal) {
    $PdxDll = Find-Cs2ParadoxModDll
    if ($PdxDll) {
      Write-Host "[SKIP] CS2 Paradox Mods subscription detected ($PdxDll)." -ForegroundColor Yellow
      Write-Host "       Paradox Mods manages updates automatically; a local copy would override it." -ForegroundColor Yellow
      if (Test-Path $TargetDir) {
        Write-Host "       Duplicate local folder also exists at $TargetDir." -ForegroundColor Yellow
        Write-Host '       Run: $env:SMP_MOD_GAME="cs2"; $env:SMP_MOD_UNINSTALL="1"; irm https://raw.githubusercontent.com/legeling/skylines-map-kit/main/scripts/install-mods.ps1 | iex' -ForegroundColor Yellow
      }
      return
    }
  }

  $Url = "https://github.com/$Repo/releases/latest/download/$Asset"
  $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("smp-mod-" + [System.Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

  try {
    $ZipPath = Join-Path $TempDir $Asset
    Write-Host "Downloading Skylines Map Planner Mod ($Label) from $Url ..."
    Invoke-WebRequest -Uri $Url -OutFile $ZipPath

    $Unpacked = Join-Path $TempDir 'package'
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $Unpacked -Force
    $Package = Join-Path $Unpacked $ModFolder
    $Extensions = @('dll')
    if ($Game -eq 'cs2') {
      $Extensions = @('mjs', 'css', 'dll')
    }
    foreach ($Extension in $Extensions) {
      $File = Join-Path $Package "$ModFolder.$Extension"
      if (-not (Test-Path -LiteralPath $File -PathType Leaf) -or (Get-Item -LiteralPath $File).Length -eq 0) {
        throw "Incomplete Mod package: $File"
      }
    }
    New-Item -ItemType Directory -Force -Path $ModsRoot | Out-Null
    Copy-Item -LiteralPath $Package -Destination $ModsRoot -Recurse -Force

    Write-Host "[OK] Installed Skylines Map Planner Mod ($Label) -> $TargetDir" -ForegroundColor Green
  } finally {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TempDir
  }
}

$Targets = Resolve-Targets
foreach ($Game in $Targets) {
  Install-SingleMod -Game $Game
}

if (-not $IsUninstall) {
  Write-Host ""
  Write-Host "Done! Next steps:" -ForegroundColor Cyan
  if ($Targets -contains "cs1") {
    Write-Host "  - CS1: Launch game -> Content Manager -> Mods -> enable '天际线规划器 (Skylines Map Planner)', then click '规划图' at bottom-right."
  }
  if ($Targets -contains "cs2") {
    Write-Host "  - CS2: Load a city and click the top-left compass. Use Esc -> Options -> Skylines Map Planner for workspace and hotkeys."
  }
  Write-Host "  - Website: https://skylines.lingxiaotian.com"
}
