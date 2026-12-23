#!/usr/bin/env bash
set -euo pipefail

# 使用 Valve 官方 steamcmd 在 macOS / Linux 直接原地更新《城市：天际线》Steam 创意工坊模组。
# 用法：
#   ./scripts/publish-cs1-workshop.sh <Steam登录账号> [DLL路径] [更新说明]
#   ./scripts/publish-cs1-workshop.sh --dry-run [DLL路径]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

WORKSHOP_APP_ID="255710"
WORKSHOP_ITEM_ID="3861079348"
REPO_SLUG="legeling/skylines-map-kit"
PREVIEW_FILE="${REPO_ROOT}/mods/cs1-companion/PreviewImage.png"
DEFAULT_CHANGENOTE="v1.0.1: 32x32 zero-GC spatial index + frustum culling + altitude LOD (99.8%+ fewer draw segments), automatic ZH/EN localization, unified v1.0.1 version tag, duplicate-install guard, and 1:1 Workshop cover."

DRY_RUN="0"
if [ "${1:-}" = "--dry-run" ]; then
  DRY_RUN="1"
  shift
fi

STEAM_USER="${1:-${STEAM_USER:-}}"
DLL_INPUT="${2:-}"
CHANGENOTE="${3:-${SMP_WORKSHOP_CHANGENOTE:-${DEFAULT_CHANGENOTE}}}"

if ! command -v steamcmd >/dev/null 2>&1; then
  echo "[ERROR] 未找到 steamcmd。请先安装：" >&2
  echo "  macOS: brew install --cask steamcmd" >&2
  exit 1
fi

if [ ! -f "${PREVIEW_FILE}" ]; then
  echo "[ERROR] 缺少 1:1 封面图：${PREVIEW_FILE}" >&2
  exit 1
fi

STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/smp-cs1-workshop.XXXXXX")"
cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

CONTENT_DIR="${STAGING_DIR}/content"
mkdir -p "${CONTENT_DIR}"

if [ -n "${DLL_INPUT}" ]; then
  if [ ! -f "${DLL_INPUT}" ]; then
    echo "[ERROR] 指定的 DLL 不存在：${DLL_INPUT}" >&2
    exit 1
  fi
  cp "${DLL_INPUT}" "${CONTENT_DIR}/SkylinesMapPlanner.dll"
  SOURCE_LABEL="local (${DLL_INPUT})"
else
  ZIP_PATH="${STAGING_DIR}/SkylinesMapPlanner-CS1-Mod.zip"
  ZIP_URL="https://github.com/${REPO_SLUG}/releases/latest/download/SkylinesMapPlanner-CS1-Mod.zip"
  echo "正在从 GitHub Releases 最新正式版下载 CS1 Mod：${ZIP_URL}"
  curl -fsSL "${ZIP_URL}" -o "${ZIP_PATH}"
  unzip -oq "${ZIP_PATH}" -d "${STAGING_DIR}/unzipped"
  FOUND_DLL="$(find "${STAGING_DIR}/unzipped" -name 'SkylinesMapPlanner.dll' | head -n 1)"
  if [ -z "${FOUND_DLL}" ] || [ ! -f "${FOUND_DLL}" ]; then
    echo "[ERROR] 压缩包中未找到 SkylinesMapPlanner.dll" >&2
    exit 1
  fi
  cp "${FOUND_DLL}" "${CONTENT_DIR}/SkylinesMapPlanner.dll"
  SOURCE_LABEL="GitHub Releases latest"
fi

# 转义 VDF 字符串中的反斜杠与双引号。
ESCAPED_NOTE="$(printf '%s' "${CHANGENOTE}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
VDF_PATH="${STAGING_DIR}/workshop.vdf"

cat <<EOF > "${VDF_PATH}"
"workshopitem"
{
	"appid"		"${WORKSHOP_APP_ID}"
	"publishedfileid"		"${WORKSHOP_ITEM_ID}"
	"contentfolder"		"${CONTENT_DIR}"
	"previewfile"		"${PREVIEW_FILE}"
	"changenote"		"${ESCAPED_NOTE}"
}
EOF

DLL_SIZE="$(wc -c < "${CONTENT_DIR}/SkylinesMapPlanner.dll" | tr -d ' ')"
DLL_HASH="$(shasum -a 256 "${CONTENT_DIR}/SkylinesMapPlanner.dll" | awk '{print $1}')"

echo "=== CS1 Steam 创意工坊更新清单 ==="
echo "  AppID:   ${WORKSHOP_APP_ID}"
echo "  ItemID:  ${WORKSHOP_ITEM_ID}"
echo "  来源:    ${SOURCE_LABEL}"
echo "  DLL:     ${DLL_SIZE} bytes (SHA-256: ${DLL_HASH})"
echo "  封面:    ${PREVIEW_FILE}"
echo "  VDF:     ${VDF_PATH}"

if [ "${DRY_RUN}" = "1" ]; then
  echo "--- 生成的 workshop.vdf ---"
  cat "${VDF_PATH}"
  echo "[DRY-RUN OK] 已校验全部待上传文件，未触发 Steam 登录与上传。"
  exit 0
fi

if [ -z "${STEAM_USER}" ]; then
  read -r -p "请输入你的 Steam 登录账号（登录名，非显示昵称）: " STEAM_USER
fi

if [ -z "${STEAM_USER}" ]; then
  echo "[ERROR] Steam 登录账号不能为空。" >&2
  exit 1
fi

echo "正在启动 steamcmd 推送更新（首次登录请按提示完成密码与 Steam 手机令牌确认）..."
steamcmd +login "${STEAM_USER}" +workshop_build_item "${VDF_PATH}" +quit

echo ""
echo "[OK] 创意工坊条目已原地更新：https://steamcommunity.com/sharedfiles/filedetails/?id=${WORKSHOP_ITEM_ID}"
