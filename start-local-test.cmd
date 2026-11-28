@echo off
rem Starts the local TEST copy of Refay Management at http://localhost:4000 (its own database: refay_test).
rem Close this window to stop it. Your development database (bidxact_db) is never touched.
cd /d "%~dp0"
title Refay Management - local test
npm run start:localtest
pause
