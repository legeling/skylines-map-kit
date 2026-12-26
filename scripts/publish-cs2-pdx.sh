#!/usr/bin/env bash
set -euo pipefail

# 在 macOS / Linux 上通过 SSH 远程调用 Windows 端官方 ModPublisher.exe，
# 一键原地推送《都市：天际线 II》Paradox Mods 新版本或元信息更新（ModId 173664）。
#
# 用法：
#   ./scripts/publish-cs2-pdx.sh [NewVersion|Update] [SSH主机(默认 win)] [DLL路径]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

COMMAND="${1:-NewVersion}"
SSH_HOST="${2:-${SMP_PDX_SSH_HOST:-win}}"
DLL_INPUT="${3:-}"
REPO_SLUG="legeling/skylines-map-kit"
PROPS_DIR="${REPO_ROOT}/mods/cs2-companion/Properties"
CONFIG_XML="${PROPS_DIR}/PublishConfiguration.xml"

if [ "${COMMAND}" != "NewVersion" ] && [ "${COMMAND}" != "Update" ] && [ "${COMMAND}" != "Publish" ]; then
  echo "[ERROR] 不支持的命令：${COMMAND}（仅支持 NewVersion / Update / Publish）" >&2
  exit 1
fi

if [ ! -f "${CONFIG_XML}" ]; then
  echo "[ERROR] 未找到配置文件：${CONFIG_XML}" >&2
  exit 1
fi

STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/smp-cs2-pdx.XXXXXX")"
cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

mkdir -p "${STAGING_DIR}/Properties/Screenshots" "${STAGING_DIR}/content"
cp "${CONFIG_XML}" "${STAGING_DIR}/Properties/PublishConfiguration.xml"
cp "${PROPS_DIR}/Thumbnail.png" "${STAGING_DIR}/Properties/Thumbnail.png"
cp "${PROPS_DIR}/Screenshots/"*.png "${STAGING_DIR}/Properties/Screenshots/"

if [ "${COMMAND}" != "Update" ]; then
  if [ -n "${DLL_INPUT}" ]; then
    FOUND_DLL="${DLL_INPUT}"
  else
    ZIP_PATH="${STAGING_DIR}/SkylinesMapPlanner-CS2-Mod.zip"
    ZIP_URL="https://github.com/${REPO_SLUG}/releases/latest/download/SkylinesMapPlanner-CS2-Mod.zip"
    echo "正在从 GitHub Releases 最新正式版下载 CS2 Mod：${ZIP_URL}"
    curl -fsSL "${ZIP_URL}" -o "${ZIP_PATH}"
    # Windows Compress-Archive 会写反斜杠。只读取指定文件流，不把 ZIP 路径直接展开到磁盘。
    unzip -tq "${ZIP_PATH}"
    PREFIX="SkylinesMapPlanner?"
    if unzip -Z1 "${ZIP_PATH}" | grep -Fxq 'SkylinesMapPlanner.dll'; then
      PREFIX=""
    fi
    for ext in dll mjs css; do
      name="SkylinesMapPlanner.${ext}"
      unzip -p "${ZIP_PATH}" "${PREFIX}${name}" > "${STAGING_DIR}/${name}"
    done
    FOUND_DLL="${STAGING_DIR}/SkylinesMapPlanner.dll"
  fi

  # 模块和样式必须与同一次构建的 DLL 一起发布，避免旧版 ZIP 或单 DLL 覆盖线上正常包。
  if [ ! -s "${FOUND_DLL}" ]; then
    echo "[ERROR] 未找到 CS2 DLL" >&2
    exit 1
  fi
  cp "${FOUND_DLL}" "${STAGING_DIR}/content/SkylinesMapPlanner.dll"
  for ext in mjs css; do
    sidecar="$(dirname "${FOUND_DLL}")/SkylinesMapPlanner.${ext}"
    if [ ! -s "${sidecar}" ]; then
      echo "[ERROR] CS2 UI 文件缺失：${sidecar}" >&2
      exit 1
    fi
    cp "${sidecar}" "${STAGING_DIR}/content/"
  done
  VERSION="$(sed -n 's/.*<ModVersion Value="\([^"]*\)".*/\1/p' "${CONFIG_XML}")"
  MODULE="${STAGING_DIR}/content/SkylinesMapPlanner.mjs"
  grep -Fxq ' * Id: SkylinesMapPlanner' "${MODULE}"
  grep -Fxq " * Version: ${VERSION}" "${MODULE}" || {
    echo "[ERROR] CS2 UI 与发布清单版本不一致" >&2
    exit 1
  }
fi

TAR_PATH="${STAGING_DIR}/stage.tar.gz"
COPYFILE_DISABLE=1 tar --exclude='._*' -czf "${TAR_PATH}" -C "${STAGING_DIR}" Properties content

echo "正在同步到 ${SSH_HOST} 并执行 ModPublisher.exe ${COMMAND} ..."
base64 < "${TAR_PATH}" | fold -w 76 | ssh "${SSH_HOST}" 'findstr "^" > "%TEMP%\smp-cs2-pdx-cli.tar.gz.b64"'

ENC="$(sed "s/__CMD__/${COMMAND}/g" <<'POWERSHELL' | iconv -f utf-8 -t utf-16le | base64 | tr -d '\n'
$ErrorActionPreference = "Stop"
$dir = Join-Path $env:TEMP "smp-cs2-pdx-cli"
if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$b64 = [IO.File]::ReadAllText("$env:TEMP\smp-cs2-pdx-cli.tar.gz.b64")
$tarPath = Join-Path $env:TEMP "smp-cs2-pdx-cli.tar.gz"
[IO.File]::WriteAllBytes($tarPath, [Convert]::FromBase64String($b64))
tar -xzf $tarPath -C $dir
if ($LASTEXITCODE) { throw "Invalid staging archive." }

$candidates = @(
  "E:\SteamLibrary\steamapps\common\Cities Skylines II\Cities2_Data\Content\Game\.ModdingToolchain\ModPublisher\ModPublisher.exe",
  "C:\Tools\CS2-ModPublisher\ModPublisher.exe"
)
$pub = $null
foreach ($c in $candidates) {
  if (Test-Path $c) { $pub = $c; break }
}
if (-not $pub) { throw "ModPublisher.exe not found on target Windows host." }

Set-Location $dir
$env:DOTNET_ROLL_FORWARD = "LatestMajor"
$xmlPath = Join-Path $dir "Properties\PublishConfiguration.xml"
$contentDir = Join-Path $dir "content"
if ("__CMD__" -eq "Update") {
  & $pub Update $xmlPath -c $contentDir -v
} else {
  $version = ([xml](Get-Content -LiteralPath $xmlPath -Raw -Encoding UTF8)).Publish.ModVersion.Value
  $dll = Join-Path $contentDir "SkylinesMapPlanner.dll"
  if ([Reflection.AssemblyName]::GetAssemblyName($dll).Version.ToString(3) -ne $version) {
    throw "DLL version does not match PublishConfiguration.xml."
  }
  & $pub __CMD__ $xmlPath -c $contentDir -v
}
exit $LASTEXITCODE
POWERSHELL
)"

ssh "${SSH_HOST}" "powershell -NoProfile -EncodedCommand ${ENC}"
echo "[OK] CS2 Paradox Mods 更新完成：https://mods.paradoxplaza.com/mods/173664/Windows"
