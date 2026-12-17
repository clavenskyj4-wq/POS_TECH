@echo off
setlocal enabledelayedexpansion
title Generateur d'Installateur Windows - POS_TECH (.exe)

echo ============================================================
echo   POS_TECH Desktop - Construction de l'Installateur (.exe)
echo ============================================================
echo.

REM Force IPv4 en priorite pour eviter les coupures reseau (ECONNRESET) sous Windows
set NODE_OPTIONS=--dns-result-order=ipv4first

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo [ERREUR] Node.js n'est pas installe sur ce PC.
  echo Telechargez Node.js LTS sur https://nodejs.org puis relancez ce script.
  pause
  exit /b 1
)

if /i "%~1"=="--rebuild" goto DO_FULL_BUILD
if exist "desktop\app-dist\index.html" (
  echo [1/4] Bundle desktop precompile detecte ^(desktop\app-dist^) - etape racine ignoree.
  echo [2/4] Interface desktop prete pour l'empaquetage.
  goto INSTALL_ELECTRON
)

:DO_FULL_BUILD
echo [1/4] Installation des dependances de l'application...
call npm install --legacy-peer-deps --no-audit --no-fund --maxsockets=3 --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
if errorlevel 1 (
  echo [ERREUR] Echec lors de l'installation des dependances a la racine.
  echo Verifiez votre connexion Internet puis relancez BUILD_EXE_WINDOWS.bat.
  pause
  exit /b 1
)

echo [2/4] Compilation de l'interface POS_TECH Desktop...
call npm run build:desktop
if errorlevel 1 (
  echo [ERREUR] Echec de compilation desktop.
  pause
  exit /b 1
)

:INSTALL_ELECTRON
echo [3/4] Installation d'Electron et Electron Builder...
cd /d "%~dp0"

REM Nettoyage non bloquant d'anciens dossiers temporaires
for /d %%D in (_old_nm_*) do rmdir /s /q "%%D" >nul 2>nul

if exist "node_modules" (
  if not exist "node_modules\.bin\electron-builder.cmd" (
    echo Nettoyage d'un ancien dossier node_modules incomplet...
    rmdir /s /q "node_modules" >nul 2>nul
    if exist "node_modules" (
      ren "node_modules" "_old_nm_%RANDOM%" >nul 2>nul
    )
  )
)

REM Installation avec --ignore-scripts pour eviter que npm ne supprime tout node_modules (EPERM) si Electron subit ECONNRESET
if not exist "node_modules\.bin\electron-builder.cmd" (
  call npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund --maxsockets=3 --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
  if errorlevel 1 (
    echo.
    echo [AVERTISSEMENT] Installation npm interrompue. Nouvelle tentative...
    timeout /t 3 /nobreak >nul
    call npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund --maxsockets=2 --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
  )
)

if not exist "node_modules\.bin\electron-builder.cmd" (
  echo.
  echo [ERREUR] Impossible d'installer Electron Builder via npm.
  echo Verifiez votre connexion Internet / antivirus puis relancez ce script.
  pause
  exit /b 1
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo Telechargement du binaire Electron...
  call node "node_modules\electron\install.js"
  if not exist "node_modules\electron\dist\electron.exe" (
    echo.
    echo [AVERTISSEMENT] Telechargement GitHub interrompu ^(ECONNRESET^). Bascule sur le miroir de secours...
    set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
    set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
    timeout /t 2 /nobreak >nul
    call node "node_modules\electron\install.js"
  )
  if not exist "node_modules\electron\dist\electron.exe" (
    echo Nouvelle tentative via miroir alternatif...
    set ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/
    timeout /t 2 /nobreak >nul
    call node "node_modules\electron\install.js"
  )
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo.
  echo [ERREUR] Impossible de telecharger le binaire Electron ^(ECONNRESET^).
  echo Verifiez votre connexion Internet / pare-feu / antivirus puis relancez ce script.
  pause
  exit /b 1
)

echo [4/4] Generation de l'installateur Windows NSIS ^(.exe 32/64 bits^)...
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npm run dist:win
if errorlevel 1 (
  echo.
  echo [AVERTISSEMENT] Telechargement des outils NSIS/Electron interrompu. Nouvelle tentative avec miroir de secours...
  set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
  set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
  timeout /t 3 /nobreak >nul
  call npm run dist:win
  if errorlevel 1 (
    echo [ERREUR] Echec lors de la creation du fichier .exe.
    pause
    exit /b 1
  )
)

echo.
echo ============================================================
echo   SUCCES ! Installateur Windows genere dans :
echo   desktop\dist-exe\POS_TECH_Setup_1.0.0.exe
echo ============================================================
explorer "%~dp0dist-exe"
pause
