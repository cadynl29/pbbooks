@echo off
REM Pixel Bloom Books - run on this computer.
REM The three CEO lines are only used the very first time, to create your CEO account.
REM Change the password below before the first start, then change it again inside the app.
set CEO_NAME=Gilbert Allotey
set CEO_USERNAME=gilbert
set CEO_PASSWORD=change-this-password
set PORT=3000
cd /d "%~dp0"
node --disable-warning=ExperimentalWarning server.js
pause
