#!/usr/bin/env bash
# KinoSync One-Line Installer for Linux & macOS
# Usage: curl -fsSL https://github.com/wanjohimoses26/kinosync/releases/latest/download/install.sh | bash
set -euo pipefail

REPO="${KINOSYNC_REPO:-wanjohimoses26/kinosync}"
INSTALL_DIR="${HOME}/.kinosync"
BIN_DIR="${HOME}/.local/bin"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "${OS}/${ARCH}" in
  Linux/x86_64|Linux/amd64)   ASSET="kinosync-linux-x86_64" ;;
  Linux/aarch64|Linux/arm64)  ASSET="kinosync-linux-aarch64" ;;
  Darwin/arm64|Darwin/aarch64) ASSET="kinosync-macos-aarch64" ;;
  Darwin/x86_64)              ASSET="kinosync-macos-x86_64" ;;
  *)
    echo "Unsupported platform: ${OS}/${ARCH}" >&2
    exit 1
    ;;
esac

BASE_URL="https://github.com/${REPO}/releases/latest/download"
mkdir -p "${INSTALL_DIR}" "${BIN_DIR}"

TMP_BIN="$(mktemp "${INSTALL_DIR}/kinosync.XXXXXX")"
TMP_SHA="$(mktemp "${INSTALL_DIR}/kinosync.sha.XXXXXX")"
trap 'rm -f "${TMP_BIN}" "${TMP_SHA}"' EXIT

echo "-> Downloading KinoSync (${ASSET}) from ${REPO}..."
curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_BIN}"
curl -fsSL "${BASE_URL}/${ASSET}.sha256" -o "${TMP_SHA}"

echo "-> Verifying SHA-256 checksum..."
EXPECTED="$(awk '{print $1}' "${TMP_SHA}" | tr '[:upper:]' '[:lower:]')"
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${TMP_BIN}" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
else
  ACTUAL="$(shasum -a 256 "${TMP_BIN}" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
fi

if [[ "${EXPECTED}" != "${ACTUAL}" ]]; then
  echo "ERROR: SHA-256 checksum mismatch!" >&2
  echo "  Expected: ${EXPECTED}" >&2
  echo "  Actual:   ${ACTUAL}" >&2
  exit 1
fi

chmod +x "${TMP_BIN}"
echo "-> Running self-test..."
"${TMP_BIN}" --self-test

mv "${TMP_BIN}" "${INSTALL_DIR}/kinosync"
"${INSTALL_DIR}/kinosync" --install

# Ensure ~/.local/bin is in PATH for future shells
if [[ ":${PATH}:" != *":${BIN_DIR}:"* ]]; then
  for rc in "${HOME}/.bashrc" "${HOME}/.zshrc"; do
    if [[ -f "${rc}" ]] && ! grep -q '\.local/bin' "${rc}"; then
      printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "${rc}"
    fi
  done
  export PATH="${BIN_DIR}:${PATH}"
fi

echo ""
echo "KinoSync installed successfully!"
echo "  Launch Desktop GUI : kinosync   (or watchparty)"
echo "  Terminal CLI mode  : kinosync --cli"
echo "  Check for updates  : kinosync update"
echo "  Uninstall cleanly  : kinosync --uninstall"
echo ""

# Launch immediately if attached to a desktop session and not in CI
if [[ -z "${KINOSYNC_NO_LAUNCH:-}" ]] && { [[ -n "${WAYLAND_DISPLAY:-}" ]] || [[ -n "${DISPLAY:-}" ]] || [[ "${OS}" == "Darwin" ]]; }; then
  mkdir -p "${INSTALL_DIR}/logs"
  LOG_FILE="${INSTALL_DIR}/logs/launch.log"
  nohup "${INSTALL_DIR}/kinosync" >"${LOG_FILE}" 2>&1 &
  LAUNCH_PID=$!
  echo "Launching KinoSync Control Center (PID ${LAUNCH_PID})..."
  sleep 1.5
  if ! kill -0 "${LAUNCH_PID}" 2>/dev/null; then
    echo "Notice: Background launch exited early. Log (${LOG_FILE}):" >&2
    cat "${LOG_FILE}" >&2 || true
    echo "Try running in terminal: kinosync --cli" >&2
  fi
fi
