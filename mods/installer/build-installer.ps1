param(
  [string]$Cs1Dll = "",
  [string]$Cs2Dll = ""
)

$ErrorActionPreference = "Stop"
$Project = Join-Path $PSScriptRoot "SkylinesMapPlanner.Installer.csproj"
$Props = @("-c", "Release")

if ($Cs1Dll) {
  $Props += "-p:CS1_DLL=$Cs1Dll"
}
if ($Cs2Dll) {
  $Props += "-p:CS2_DLL=$Cs2Dll"
}

dotnet build $Project @Props
