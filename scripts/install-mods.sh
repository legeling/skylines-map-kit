#!/usr/bin/env sh
set -eu

REPO="legeling/skylines-map-kit"
ASSET="SkylinesMapPlanner-CS1-Mod.zip"
OS="$(uname -s)"

case "${OS}" in
  Darwin)
    MODS_ROOT="${HOME}/Library/Application Support/Colossal Order/Cities_Skylines/Addons/Mods"
    ;;
  Linux)
    MODS_ROOT="${HOME}/.local/share/Colossal Order/Cities_Skylines/Addons/Mods"
    ;;
  *)
    echo "Unsupported OS for install-mods.sh: ${OS}. On Windows, use scripts/install-mods.ps1 or SkylinesMapPlanner-Mod-Installer.exe." >&2
    exit 1
    ;;
esac

TARGET_DIR="${MODS_ROOT}/SkylinesMapPlanner"

if [ "${SMP_MOD_UNINSTALL:-0}" = "1" ]; then
  rm -rf "${TARGET_DIR}"
  echo "[OK] Uninstalled Skylines Map Planner Mod (CS1) from ${TARGET_DIR}"
  exit 0
fi

URL="https://github.com/${REPO}/releases/latest/download/${ASSET}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading Skylines Map Planner Mod (CS1) from ${URL} ..."
curl -fsSL "$URL" -o "${TMP_DIR}/${ASSET}"

mkdir -p "${MODS_ROOT}"
unzip -oq "${TMP_DIR}/${ASSET}" -d "${MODS_ROOT}"

echo "[OK] Installed Skylines Map Planner Mod (CS1) -> ${TARGET_DIR}"
echo "Launch Cities: Skylines -> Content Manager -> Mods -> enable '天际线规划器 (Skylines Map Planner)'."
echo "Website: https://skylines.lingxiaotian.com"
