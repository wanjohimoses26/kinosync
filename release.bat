@echo off
setlocal enabledelayedexpansion
set VERSION=%1
if "%VERSION%"=="" (
  echo Usage: release.bat 1.0.1
  exit /b 2
)
python tools\bump_release.py %VERSION% || exit /b 1
npm --prefix web run build || exit /b 1
cargo test || exit /b 1
git add Cargo.toml Cargo.lock web\package.json CHANGELOG.md
git commit -m "Release v%VERSION%" || exit /b 1
git tag -a "v%VERSION%" -m "v%VERSION%" || exit /b 1
git push origin main "v%VERSION%" || exit /b 1
echo Pushed v%VERSION%. GitHub Actions will build and publish the release!
