$ErrorActionPreference = "Stop"

$Repo = "legeling/skylines-map-kit"
$Asset = "smp-windows-x64.zip"
$InstallDir = if ($env:SMP_INSTALL_DIR) { $env:SMP_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "SkylinesMapKit\bin" }
$Url = "https://github.com/$Repo/releases/latest/download/$Asset"

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("smp-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

try {
  $ZipPath = Join-Path $TempDir $Asset
  Write-Host "Downloading $Url ..."
  Invoke-WebRequest -Uri $Url -OutFile $ZipPath

  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Expand-Archive -Path $ZipPath -DestinationPath $InstallDir -Force

  $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not $UserPath) { $UserPath = "" }
  $Entries = $UserPath -split ";" | Where-Object { $_ -ne "" }
  if ($Entries -notcontains $InstallDir) {
    $NewPath = ($Entries + $InstallDir) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
    $env:Path = "$InstallDir;$env:Path"
  }

  Write-Host "Installed smp.exe -> $(Join-Path $InstallDir 'smp.exe')"
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TempDir
}
