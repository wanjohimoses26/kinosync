# KinoSync One-Line Installer for Windows (PowerShell)
# Usage: irm https://github.com/wanjohimoses26/kinosync/releases/latest/download/install.ps1 | iex
$ErrorActionPreference = "Stop"

$Repo = if ($env:KINOSYNC_REPO) { $env:KINOSYNC_REPO } else { "wanjohimoses26/kinosync" }
$Asset = "kinosync-windows-x86_64.exe"
$BaseUrl = "https://github.com/$Repo/releases/latest/download"

$InstallDir = Join-Path $env:LOCALAPPDATA "KinoSync"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$TmpExe = Join-Path $InstallDir "KinoSync.download.exe"
$TmpSha = Join-Path $InstallDir "KinoSync.sha256"
$FinalExe = Join-Path $InstallDir "KinoSync.exe"
$AliasCmd = Join-Path $InstallDir "watchparty.cmd"

Write-Host "-> Downloading KinoSync ($Asset) from $Repo..."
Invoke-WebRequest -Uri "$BaseUrl/$Asset" -OutFile $TmpExe
Invoke-WebRequest -Uri "$BaseUrl/$Asset.sha256" -OutFile $TmpSha

Write-Host "-> Verifying SHA-256 checksum..."
$Expected = (Get-Content $TmpSha -Raw).Trim().Split(" ")[0].ToLower()
$Actual = (Get-FileHash -Path $TmpExe -Algorithm SHA256).Hash.ToLower()
if ($Expected -ne $Actual) {
    Remove-Item -Force $TmpExe, $TmpSha -ErrorAction SilentlyContinue
    throw "SHA-256 checksum mismatch! Expected $Expected, got $Actual"
}

Write-Host "-> Running self-test..."
& $TmpExe --self-test | Out-Null

if (Test-Path $FinalExe) {
    $OldExe = Join-Path $InstallDir "KinoSync.old.exe"
    Remove-Item -Force $OldExe -ErrorAction SilentlyContinue
    Rename-Item -Path $FinalExe -NewName "KinoSync.old.exe"
}
Move-Item -Force $TmpExe $FinalExe
Remove-Item -Force $TmpSha -ErrorAction SilentlyContinue

# Create watchparty CLI alias
"@echo off`r`n`"$FinalExe`" %*" | Set-Content -Path $AliasCmd -Encoding ASCII
"@echo off`r`n`"$FinalExe`" %*" | Set-Content -Path (Join-Path $InstallDir "kinosync.cmd") -Encoding ASCII

# Add to User PATH cleanly
$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($UserPath -split ";" | Where-Object { $_ -eq $InstallDir })) {
    [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
}

# Create Start Menu Shortcut for non-technical users
try {
    $StartMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\KinoSync.lnk"
    $WshShell = New-Object -ComObject WScript.Shell
    $Shortcut = $WshShell.CreateShortcut($StartMenu)
    $Shortcut.TargetPath = $FinalExe
    $Shortcut.WorkingDirectory = $InstallDir
    $Shortcut.Description = "KinoSync — Virtual Screening Room & Local Movie Sync"
    $Shortcut.Save()
} catch {
    Write-Host "Note: Could not create Start Menu shortcut automatically."
}

Write-Host ""
Write-Host "KinoSync installed successfully!" -ForegroundColor Green
Write-Host "  Open from Start Menu or run: kinosync  (or watchparty)"
if (-not $env:KINOSYNC_NO_LAUNCH) {
    Start-Process -FilePath $FinalExe
}
