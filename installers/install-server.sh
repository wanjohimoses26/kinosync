#!/usr/bin/env bash
set -euo pipefail

# KinoSync One-Line Remote Server / VPS Installer (24/7 Headless systemd Service)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install-server.sh | bash
# With custom domain (behind Caddy/Nginx):
#   curl -fsSL https://raw.githubusercontent.com/wanjohimoses26/kinosync/main/installers/install-server.sh | bash -s -- --public-url https://watch.yourdomain.com --no-tunnel

REPO="${KINOSYNC_REPO:-wanjohimoses26/kinosync}"
INSTALL_DIR="${HOME}/.kinosync"
BIN_PATH="${INSTALL_DIR}/kinosync"
LOCAL_BIN="${HOME}/.local/bin"

mkdir -p "${INSTALL_DIR}" "${LOCAL_BIN}"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) ASSET="kinosync-linux-x86_64" ;;
  arm64|aarch64) ASSET="kinosync-linux-aarch64" ;;
  *)
    echo "Unsupported server architecture: ${ARCH}" >&2
    exit 1
    ;;
esac

BASE_URL="https://github.com/${REPO}/releases/latest/download"
TMP_BIN="${BIN_PATH}.download"
TMP_SHA="${BIN_PATH}.sha256"

echo ""
echo "  KinoSync — Remote Server (24/7 VPS) Installer"
echo "  Downloading ${ASSET} from ${REPO}..."
curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_BIN}"

if curl -fsSL "${BASE_URL}/${ASSET}.sha256" -o "${TMP_SHA}" 2>/dev/null; then
  EXPECTED="$(awk '{print $1}' "${TMP_SHA}")"
  ACTUAL="$(sha256sum "${TMP_BIN}" | awk '{print $1}')"
  if [ -n "${EXPECTED}" ] && [ "${EXPECTED}" != "${ACTUAL}" ]; then
    echo "SHA-256 verification failed! Expected ${EXPECTED}, got ${ACTUAL}" >&2
    rm -f "${TMP_BIN}" "${TMP_SHA}"
    exit 1
  fi
  rm -f "${TMP_SHA}"
  echo "  SHA-256 verified."
fi

chmod +x "${TMP_BIN}"
mv "${TMP_BIN}" "${BIN_PATH}"

# Ensure ~/.local/bin is in PATH for future SSH logins
for rc in "${HOME}/.bashrc" "${HOME}/.zshrc" "${HOME}/.profile"; do
  if [ -f "${rc}" ] && ! grep -q '\.local/bin' "${rc}"; then
    printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "${rc}"
  fi
done
export PATH="${LOCAL_BIN}:${PATH}"

echo "  Setting up 24/7 systemd background service..."
if command -v systemctl >/dev/null 2>&1; then
  "${BIN_PATH}" service install "$@"
  sleep 4
  echo ""
  echo "  KinoSync Server is live!"
  "${BIN_PATH}" status || true
else
  "${BIN_PATH}" --install
  echo ""
  echo "  systemd not detected — start KinoSync anytime with:"
  echo "    kinosync serve $*"
fi

echo ""
echo "  Quick Server Management Commands:"
echo "    kinosync link                  # Print your live invite link"
echo "    kinosync status                # Show status, viewers & RAM"
echo "    kinosync service status        # Check 24/7 background service"
echo "    kinosync service logs -f       # Stream live server logs"
echo "    kinosync service restart       # Restart background server"
echo "    kinosync update && kinosync service restart"
echo ""
