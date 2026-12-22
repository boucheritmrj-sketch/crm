@echo off
setlocal
title CRM - sauvegarde
cd /d "%~dp0"
if not exist "sauvegardes" mkdir "sauvegardes"
for /f %%d in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH-mm"') do set "D=%%d"
echo  Sauvegarde de la base PostgreSQL...
docker compose exec -T db pg_dump -U crm -d crm > "sauvegardes\crm-%D%.sql"
if errorlevel 1 (
  echo  [ERREUR] Sauvegarde impossible : le CRM est-il demarre ?
  del "sauvegardes\crm-%D%.sql" >nul 2>&1
  pause
  exit /b 1
)
echo  Sauvegarde creee : sauvegardes\crm-%D%.sql
pause
