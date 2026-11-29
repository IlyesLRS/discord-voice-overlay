@echo off
chcp 65001 >nul
title Discord Voice Overlay
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js n'est pas installe.
  echo Telecharge la version LTS sur https://nodejs.org , installe-la, puis relance ce fichier.
  start "" "https://nodejs.org"
  pause
  exit /b
)
node server.js
if errorlevel 1 pause
