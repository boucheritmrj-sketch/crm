@echo off
setlocal EnableExtensions
title CRM - demarrage
cd /d "%~dp0"

echo.
echo  === CRM : demarrage local ===
echo.

where docker >nul 2>&1
if errorlevel 1 (
  echo  [ERREUR] Docker n'est pas installe.
  echo  Installez Docker Desktop : https://www.docker.com/products/docker-desktop/
  echo  puis relancez ce fichier.
  pause
  exit /b 1
)

docker info >nul 2>&1
if errorlevel 1 (
  echo  [ERREUR] Docker Desktop n'est pas lance.
  echo  Ouvrez Docker Desktop, attendez qu'il indique "Engine running", puis relancez ce fichier.
  pause
  exit /b 1
)

if not exist ".env" (
  echo  Premiere installation : creation du fichier .env avec des secrets aleatoires...
  powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$r = [System.Security.Cryptography.RandomNumberGenerator]::Create();" ^
    "function S([int]$n){ $b = New-Object byte[] $n; $r.GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) };" ^
    "$t = Get-Content -Raw -Encoding UTF8 '.env.example';" ^
    "$pass = S 8;" ^
    "$t = $t -replace 'ADMIN_PASS=A_GENERER', ('ADMIN_PASS=' + $pass) -replace 'API_KEY=A_GENERER', ('API_KEY=' + (S 24)) -replace 'SECRET_KEY=A_GENERER', ('SECRET_KEY=' + (S 32)) -replace 'PG_PASSWORD=A_GENERER', ('PG_PASSWORD=' + (S 16));" ^
    "[System.IO.File]::WriteAllText((Join-Path (Get-Location) '.env'), $t, (New-Object System.Text.UTF8Encoding($false)));"
  if errorlevel 1 (
    echo  [ERREUR] Impossible de creer le fichier .env.
    pause
    exit /b 1
  )
  echo  Fichier .env cree.
  echo.
)

echo  Construction et lancement des conteneurs (la premiere fois : quelques minutes)...
docker compose up -d --build
if errorlevel 1 (
  echo.
  echo  [ERREUR] Le lancement a echoue. Voir les messages ci-dessus.
  pause
  exit /b 1
)

set "PORT=3000"
for /f "tokens=1,* delims==" %%a in ('findstr /b "CRM_PORT=" .env') do set "PORT=%%b"

echo.
echo  Attente du demarrage du CRM...
set /a N=0
:attente
set /a N+=1
powershell -NoProfile -Command "try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 'http://localhost:%PORT%/health').StatusCode } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 goto pret
if %N% GEQ 60 goto lent
timeout /t 2 /nobreak >nul
goto attente

:lent
echo  Le CRM met du temps a demarrer. Consultez les journaux avec : docker compose logs crm
pause
exit /b 1

:pret
echo.
echo  ============================================================
echo   CRM pret : http://localhost:%PORT%
echo.
for /f "tokens=1,* delims==" %%a in ('findstr /b "ADMIN_USER=" .env') do echo   Identifiant  : %%b
for /f "tokens=1,* delims==" %%a in ('findstr /b "ADMIN_PASS=" .env') do echo   Mot de passe : %%b
echo.
echo   Ces identifiants sont dans le fichier .env de ce dossier.
echo   Pour arreter le CRM : double-cliquez sur arreter.bat
echo  ============================================================
echo.
start "" "http://localhost:%PORT%"
pause
