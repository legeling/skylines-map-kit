#!/usr/bin/env sh
set -eu

REPO="legeling/skylines-map-kit"
INSTALL_DIR="${SMP_INSTALL_DIR:-$HOME/.local/lib/skylines-map-kit}"
BIN_DIR="${SMP_BIN_DIR:-$HOME/.local/bin}"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "${OS}:${ARCH}" in
  Darwin:arm64)
    ASSET="smp-macos-arm64.tar.gz"
    ;;
  Linux:x86_64)
    ASSET="smp-linux-x64.tar.gz"
    ;;
  *)
    echo "Unsupported platform for prebuilt binary: ${OS}/${ARCH}" >&2
    echo "Fallback: install via Node.js 22+ -> pnpm add -g github:${REPO}" >&2
    exit 1
    ;;
esac

URL="https://github.com/${REPO}/releases/latest/download/${ASSET}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading ${URL} ..."
curl -fsSL "$URL" -o "${TMP_DIR}/${ASSET}"

mkdir -p "$INSTALL_DIR" "$BIN_DIR"
rm -rf "${INSTALL_DIR:?}/smp" "${INSTALL_DIR:?}/skia.node"
tar -xzf "${TMP_DIR}/${ASSET}" -C "$INSTALL_DIR"
chmod +x "${INSTALL_DIR}/smp"
ln -sf "${INSTALL_DIR}/smp" "${BIN_DIR}/smp"

echo "Installed smp -> ${BIN_DIR}/smp"
case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo "Add ${BIN_DIR} to your PATH, e.g.:"
    echo "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac
