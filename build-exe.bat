@echo off
chcp 65001 >nul
title Compilation de DiscordVoiceOverlay.exe
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 ou plus est necessaire pour compiler : https://nodejs.org
  pause
  exit /b
)
if not exist dist mkdir dist
echo [1/5] Preparation du programme...
node --experimental-sea-config sea-config.json
if errorlevel 1 goto err
echo [2/5] Copie de node.exe...
node -e "require('fs').copyFileSync(process.execPath, 'dist/DiscordVoiceOverlay.exe')"
if errorlevel 1 goto err
echo [3/5] Icone et nom (outil rcedit, telecharge via npm)...
call npm install --no-save --no-package-lock rcedit@4
node_modules\rcedit\bin\rcedit-x64.exe dist\DiscordVoiceOverlay.exe --set-icon public\icon.ico --set-version-string FileDescription "Discord Voice Overlay" --set-version-string ProductName "Discord Voice Overlay"
if errorlevel 1 goto err
echo [4/5] Assemblage (outil officiel "postject" de Node.js)...
call npx --yes postject dist\DiscordVoiceOverlay.exe NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
if errorlevel 1 goto err
echo [5/5] Suppression de la fenetre console...
node scripts\patch-subsystem.js dist\DiscordVoiceOverlay.exe
if errorlevel 1 goto err
del sea-prep.blob
echo.
echo Termine : dist\DiscordVoiceOverlay.exe
pause
exit /b
:err
echo.
echo La compilation a echoue. Verifie que Node.js est en version 22 ou plus (node -v).
pause
