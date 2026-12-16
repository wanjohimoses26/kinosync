#!/usr/bin/env bash
# One-command release script. Usage: ./release.sh 1.0.1
# Add notes under "## [Unreleased]" in CHANGELOG.md first.
set -euo pipefail

version="${1:-}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Usage: ./release.sh 1.0.1" >&2; exit 2; }
[[ "$(git rev-parse --abbrev-ref HEAD)" == "main" ]] || { echo "Switch to main branch first." >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo "Commit or stash your changes first." >&2; exit 1; }

python3 tools/bump_release.py "$version"
npm --prefix web run build
cargo test

git add Cargo.toml Cargo.lock web/package.json CHANGELOG.md
git commit -m "Release v${version}"
git tag -a "v${version}" -m "v${version}"
git push origin main "v${version}"

echo "Pushed v${version}. GitHub Actions will build Linux/macOS/Windows binaries, checksums, and publish the release!"
