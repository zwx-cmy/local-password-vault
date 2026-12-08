@echo off
chcp 65001 >nul
title Install MSVC Build Tools for Password Vault APK
echo Launching installer script...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0INSTALL-BUILD-TOOLS.ps1"
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Script exited with code %ERRORLEVEL%. Please send this window to the assistant.
  pause
)
