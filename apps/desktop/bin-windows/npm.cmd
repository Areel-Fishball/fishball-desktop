@echo off
rem The npm in the app, on the app's own Node. See src/tools.mjs.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%FISHBALL_NODE%" "%~dp0..\lib\npm\bin\npm-cli.js" %*
