#!/usr/bin/env bash
set -euo pipefail

# 一键发布脚本（方案 A：云端 CI/CD + 本地 Mod 构建与商店推送）。
#
# 职责划分：
#   1. 本地执行：统一升级全仓库版本号、运行 TS 测试、通过 win-lan 运行 C# 测试并编译 CS1/CS2 Mod 与 Windows 安装器、
#      提交并推送 main 与 v<version> 标签、上传 Mod 产物到 GitHub Release、推送 CS2 Paradox Mods 与 CS1 Steam 创意工坊。
#   2. 云端 GitHub Actions（由 v<version> 标签自动触发）：编译三平台独立 CLI 补传至 GitHub Release、
#      通过 npm OIDC Trusted Publishing 自动发包、并自动触发官网仓库重打包 Skill 与生产部署。
#
# 用法：
#   ./scripts/release.sh <版本号，如 1.0.7> [--dry-run] [--skip-mods] [--skip-pdx] [--skip-workshop]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_SLUG="legeling/skylines-map-kit"

BUILD_SSH_HOST="${SMP_BUILD_SSH_HOST:-win-lan}"
PDX_SSH_HOST="${SMP_PDX_SSH_HOST:-win}"
STEAM_LOGIN_USER="${STEAM_USER:-646645452}"
CS1_GAME_DIR_WIN="${SMP_CS1_GAME_DIR:-C:\\Temp\\smp-v101\\game-root\\cs1}"
CS2_GAME_DIR_WIN="${SMP_CS2_GAME_DIR:-C:\\Temp\\smp-v101\\game-root\\cs2}"

if [ $# -lt 1 ]; then
  echo "用法: $0 <版本号，如 1.0.7> [--dry-run] [--skip-mods] [--skip-pdx] [--skip-workshop]" >&2
  exit 1
fi

VERSION="$1"
shift

if ! printf '%s' "${VERSION}" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "[ERROR] 版本号必须为三段语义版本（例如 1.0.7），收到：${VERSION}" >&2
  exit 1
fi

DRY_RUN="0"
SKIP_MODS="0"
SKIP_PDX="0"
SKIP_WORKSHOP="0"

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN="1"
      ;;
    --skip-mods)
      SKIP_MODS="1"
      ;;
    --skip-pdx)
      SKIP_PDX="1"
      ;;
    --skip-workshop)
      SKIP_WORKSHOP="1"
      ;;
    *)
      echo "[ERROR] 未知参数：$1" >&2
      exit 1
      ;;
  esac
  shift
done

TAG="v${VERSION}"
cd "${REPO_ROOT}"

if git rev-parse "${TAG}" >/dev/null 2>&1; then
  echo "[ERROR] 标签 ${TAG} 已存在，请使用新的版本号。" >&2
  exit 1
fi

CURRENT_VERSION="$(node -p "require('./package.json').version")"
echo "=== Skylines Map Planner 发布准备：${CURRENT_VERSION} -> ${VERSION} (dry-run=${DRY_RUN}) ==="

# 1. 统一更新所有版本号文件（DRY_RUN 模式下不修改文件）
if [ "${DRY_RUN}" = "0" ]; then
  node - "${VERSION}" <<'NODE'
const fs = require('node:fs');
const next = process.argv[2];

function replaceExact(file, pattern, replacement) {
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace(pattern, replacement);
  if (before === after) {
    throw new Error(`未在 ${file} 中匹配到版本号模式: ${pattern}`);
  }
  fs.writeFileSync(file, after, 'utf8');
}

replaceExact('package.json', /"version": "\d+\.\d+\.\d+"/, `"version": "${next}"`);
replaceExact('README.md', /releases\/tag\/v\d+\.\d+\.\d+">Release v\d+\.\d+\.\d+</g, `releases/tag/v${next}">Release v${next}<`);
replaceExact('README.en.md', /releases\/tag\/v\d+\.\d+\.\d+">Release v\d+\.\d+\.\d+</g, `releases/tag/v${next}">Release v${next}<`);
replaceExact('skills/cs1-map-planner/SKILL.md', /^version: \d+\.\d+\.\d+/m, `version: ${next}`);
replaceExact('skills/cs2-map-planner/SKILL.md', /^version: \d+\.\d+\.\d+/m, `version: ${next}`);
replaceExact('mods/Directory.Build.props', /<Version>\d+\.\d+\.\d+<\/Version>/, `<Version>${next}</Version>`);
replaceExact('mods/SkylinesMapPlanner.Core/PlannerText.cs', /FallbackVersion = "\d+\.\d+\.\d+";/, `FallbackVersion = "${next}";`);
replaceExact('mods/installer/ModInstallerCore.cs', /FallbackVersion = "\d+\.\d+\.\d+";/, `FallbackVersion = "${next}";`);
replaceExact('mods/SkylinesMapPlanner.Core.Tests/LocalizationTests.cs', /Assert\.Equal\("\d+\.\d+\.\d+", PlannerText\.ModVersion\(\)\);/, `Assert.Equal("${next}", PlannerText.ModVersion());`);
replaceExact('mods/cs2-companion/UI/SkylinesMapPlanner.mjs', / \* Version: \d+\.\d+\.\d+/, ` * Version: ${next}`);
replaceExact('mods/cs2-companion/Properties/PublishConfiguration.xml', /<ModVersion Value="\d+\.\d+\.\d+" \/>/, `<ModVersion Value="${next}" />`);
NODE

  xmllint --noout mods/cs2-companion/Properties/PublishConfiguration.xml
  echo "[OK] 已同步更新 11 处版本号为 ${VERSION} 并校验 PublishConfiguration.xml"
fi

# 2. 本地 TypeScript 校验与测试
echo "=== 运行本地 TS 校验与全量单测 ==="
pnpm lint
pnpm build
pnpm test

if [ "${DRY_RUN}" = "1" ]; then
  echo "[DRY-RUN OK] 已验证本地构建与测试，未修改文件、未构建 Mod、未推送。"
  exit 0
fi

# 3. 远程 Windows 构建机编译并测试 CS1 / CS2 Mod 与一键安装器
STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/smp-release-${VERSION}.XXXXXX")"
cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

ART_DIR="${STAGING_DIR}/artifacts"
mkdir -p "${ART_DIR}"

if [ "${SKIP_MODS}" = "0" ]; then
  echo "=== 在 ${BUILD_SSH_HOST} 运行 C# 测试并编译 CS1 / CS2 Mod 与安装器 ==="
  COPYFILE_DISABLE=1 tar --exclude='bin' --exclude='obj' --exclude='node_modules' --exclude='._*' \
    -czf "${STAGING_DIR}/mods.tar.gz" mods tests/planning-geometry.fixture.json

  REMOTE_WORK="C:\\Temp\\smp-v${VERSION}"
  cat <<PS1 > "${STAGING_DIR}/build.ps1"
\$ErrorActionPreference = "Stop"
\$work = "${REMOTE_WORK}"
if (Test-Path \$work) { Remove-Item -Recurse -Force \$work }
New-Item -ItemType Directory -Force -Path \$work, "\$work\\release", "\$work\\zip-cs1\\SkylinesMapPlanner", "\$work\\zip-cs2\\SkylinesMapPlanner" | Out-Null
tar -xzf "C:\\Temp\\smp-v${VERSION}-mods.tar.gz" -C \$work

\$mods = Join-Path \$work "mods"
dotnet test (Join-Path \$mods "SkylinesMapPlanner.Core.Tests\\SkylinesMapPlanner.Core.Tests.csproj") -c Release --nologo
if (\$LASTEXITCODE -ne 0) { throw "dotnet test failed" }

dotnet build (Join-Path \$mods "cs1-companion\\SkylinesMapPlanner.CS1.csproj") -c Release -p:CS1_DIR="${CS1_GAME_DIR_WIN}" --nologo
if (\$LASTEXITCODE -ne 0) { throw "CS1 build failed" }

dotnet build (Join-Path \$mods "cs2-companion\\SkylinesMapPlanner.CS2.csproj") -c Release -p:CS2_DIR="${CS2_GAME_DIR_WIN}" --nologo
if (\$LASTEXITCODE -ne 0) { throw "CS2 build failed" }

\$cs1Dll = Join-Path \$mods "cs1-companion\\bin\\Release\\net35\\SkylinesMapPlanner.dll"
\$cs2Dll = Join-Path \$mods "cs2-companion\\bin\\Release\\net472\\SkylinesMapPlanner.dll"
\$cs2Mjs = Join-Path \$mods "cs2-companion\\UI\\SkylinesMapPlanner.mjs"
\$cs2Css = Join-Path \$mods "cs2-companion\\UI\\SkylinesMapPlanner.css"

dotnet build (Join-Path \$mods "installer\\SkylinesMapPlanner.Installer.csproj") -c Release -p:CS1_DLL="\$cs1Dll" -p:CS2_DLL="\$cs2Dll" -p:CS2_MJS="\$cs2Mjs" -p:CS2_CSS="\$cs2Css" --nologo
if (\$LASTEXITCODE -ne 0) { throw "Installer build failed" }

\$exePath = Join-Path \$mods "installer\\bin\\Release\\net472\\SkylinesMapPlanner-Mod-Installer.exe"
Copy-Item \$cs1Dll "\$work\\zip-cs1\\SkylinesMapPlanner\\SkylinesMapPlanner.dll" -Force
Copy-Item \$cs2Dll "\$work\\zip-cs2\\SkylinesMapPlanner\\SkylinesMapPlanner.dll" -Force
Copy-Item \$cs2Mjs "\$work\\zip-cs2\\SkylinesMapPlanner\\SkylinesMapPlanner.mjs" -Force
Copy-Item \$cs2Css "\$work\\zip-cs2\\SkylinesMapPlanner\\SkylinesMapPlanner.css" -Force

Compress-Archive -Path "\$work\\zip-cs1\\SkylinesMapPlanner" -DestinationPath "\$work\\release\\SkylinesMapPlanner-CS1-Mod.zip" -Force
Compress-Archive -Path "\$work\\zip-cs2\\SkylinesMapPlanner" -DestinationPath "\$work\\release\\SkylinesMapPlanner-CS2-Mod.zip" -Force
Copy-Item \$exePath "\$work\\release\\SkylinesMapPlanner-Mod-Installer.exe" -Force
PS1

  scp "${STAGING_DIR}/mods.tar.gz" "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}-mods.tar.gz"
  scp "${STAGING_DIR}/build.ps1" "${BUILD_SSH_HOST}:C:/Temp/build-v${VERSION}.ps1"
  ssh "${BUILD_SSH_HOST}" "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Temp\\build-v${VERSION}.ps1"

  scp "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}/release/SkylinesMapPlanner-CS1-Mod.zip" "${ART_DIR}/"
  scp "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}/release/SkylinesMapPlanner-CS2-Mod.zip" "${ART_DIR}/"
  scp "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}/release/SkylinesMapPlanner-Mod-Installer.exe" "${ART_DIR}/"
  scp "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}/zip-cs1/SkylinesMapPlanner/SkylinesMapPlanner.dll" "${ART_DIR}/SkylinesMapPlanner-CS1.dll"
  scp "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}/zip-cs2/SkylinesMapPlanner/SkylinesMapPlanner.dll" "${ART_DIR}/SkylinesMapPlanner.dll"
  scp "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}/zip-cs2/SkylinesMapPlanner/SkylinesMapPlanner.mjs" "${ART_DIR}/SkylinesMapPlanner.mjs"
  scp "${BUILD_SSH_HOST}:C:/Temp/smp-v${VERSION}/zip-cs2/SkylinesMapPlanner/SkylinesMapPlanner.css" "${ART_DIR}/SkylinesMapPlanner.css"
fi

# 4. 提交版本变更、打标签并推送（触发 GitHub Actions 自动构建 CLI、发 npm 并通知官网部署）
echo "=== 提交并推送 main 与 ${TAG} ==="
git add -A
git commit -m "chore(release): bump version to ${TAG}"
git tag -a "${TAG}" -m "Skylines Map Planner ${TAG}"
git push origin main
git push origin "${TAG}"

# 5. 上传 Mod 产物至 GitHub Release（三平台 CLI 由 GitHub Actions 自动补传）
if [ "${SKIP_MODS}" = "0" ]; then
  echo "=== 创建或更新 GitHub Release ${TAG} ==="
  if gh release view "${TAG}" --repo "${REPO_SLUG}" >/dev/null 2>&1; then
    gh release upload "${TAG}" \
      "${ART_DIR}/SkylinesMapPlanner-CS1-Mod.zip" \
      "${ART_DIR}/SkylinesMapPlanner-CS2-Mod.zip" \
      "${ART_DIR}/SkylinesMapPlanner-Mod-Installer.exe" \
      --repo "${REPO_SLUG}" --clobber
  else
    gh release create "${TAG}" \
      "${ART_DIR}/SkylinesMapPlanner-CS1-Mod.zip" \
      "${ART_DIR}/SkylinesMapPlanner-CS2-Mod.zip" \
      "${ART_DIR}/SkylinesMapPlanner-Mod-Installer.exe" \
      --repo "${REPO_SLUG}" \
      --title "Skylines Map Planner ${TAG}" \
      --notes "Skylines Map Planner ${TAG} release. Standalone CLI binaries are attached automatically by GitHub Actions."
  fi

  if [ "${SKIP_PDX}" = "0" ]; then
    echo "=== 推送 CS2 Paradox Mods (${TAG}) ==="
    "${REPO_ROOT}/scripts/publish-cs2-pdx.sh" NewVersion "${PDX_SSH_HOST}" "${ART_DIR}/SkylinesMapPlanner.dll"
  fi

  if [ "${SKIP_WORKSHOP}" = "0" ]; then
    echo "=== 推送 CS1 Steam 创意工坊 (${TAG}) ==="
    if ! "${REPO_ROOT}/scripts/publish-cs1-workshop.sh" "${STEAM_LOGIN_USER}" "${ART_DIR}/SkylinesMapPlanner-CS1.dll" "${TAG} update" < /dev/null; then
      echo "[WARN] CS1 创意工坊非交互推送未完成（可能 Steam 缓存已过期），请手动交互执行：" >&2
      echo "  ./scripts/publish-cs1-workshop.sh ${STEAM_LOGIN_USER}" >&2
    fi
  fi
fi

echo ""
echo "[OK] ${TAG} 发布流程已触发完成："
echo "  - GitHub Release: https://github.com/${REPO_SLUG}/releases/tag/${TAG}"
echo "  - GitHub Actions（三平台 CLI + npm 自动发包 + 官网自动同步部署）: https://github.com/${REPO_SLUG}/actions"
