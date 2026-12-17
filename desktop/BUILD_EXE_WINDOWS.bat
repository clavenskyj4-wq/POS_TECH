@echo off
setlocal enabledelayedexpansion
title Generateur d'Installateur Windows - POS_TECH (.exe)

echo ============================================================
echo   POS_TECH Desktop - Construction de l'Installateur (.exe)
echo ============================================================
echo.

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo [ERREUR] Node.js n'est pas installe sur ce PC.
  echo Telechargez Node.js LTS sur https://nodejs.org puis relancez ce script.
  pause
  exit /b 1
)

echo [1/4] Installation des dependances de l'application...
call npm install
if errorlevel 1 (
  echo [ERREUR] Echec npm install a la racine.
  pause
  exit /b 1
)

echo [2/4] Compilation de l'interface POS_TECH Desktop (hors ligne)...
call npm run build:desktop
if errorlevel 1 (
  echo [ERREUR] Echec de compilation desktop.
  pause
  exit /b 1
)

echo [3/4] Installation des outils Electron Builder...
cd /d "%~dp0"
call npm install
if errorlevel 1 (
  echo [ERREUR] Echec npm install dans desktop/.
  pause
  exit /b 1
)

echo [4/4] Generation de l'installateur Windows NSIS (.exe 32/64 bits)...
call npm run dist:win
if errorlevel 1 (
  echo [ERREUR] Echec lors de la creation du fichier .exe.
  pause
  exit /b 1
)

echo.
echo ============================================================
echo   SUCCES ! Installateur Windows genere dans :
echo   desktop\dist-exe\POS_TECH_Setup_1.0.0.exe
echo ============================================================
explorer "%~dp0dist-exe"
pause
