@echo off
rem Starts the local TEST copy at http://localhost:4000 in DEVELOPMENT mode: two-step sign-in is NOT required for the platform console,
rem so you can look around. Same database as start-local-test.cmd (refay_test). Never use this mode on a real server.
cd /d "%~dp0"
title Refay Management - local test (relaxed, no two-step)
npm run start:localtest:relaxed
pause
