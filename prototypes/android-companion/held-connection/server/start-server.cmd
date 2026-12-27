@echo off
rem Starts the measurement server in this window. Leave the window open for both nights.
rem The address and port are the ones the phone app was built with (state\pairing.properties).
cd /d "%~dp0"
for /f "tokens=1,2 delims==" %%a in (state\pairing.properties) do (
  if "%%a"=="heldconn.host" set HELDCONN_HOST=%%b
  if "%%a"=="heldconn.port" set HELDCONN_PORT=%%b
)
title Held connection test server - leave open
node server.mjs run --host %HELDCONN_HOST% --port %HELDCONN_PORT%
pause
