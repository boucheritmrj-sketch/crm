@echo off
title CRM - arret
cd /d "%~dp0"
echo  Arret du CRM (les donnees sont conservees)...
docker compose stop
echo  CRM arrete. Pour le relancer : demarrer.bat
pause
