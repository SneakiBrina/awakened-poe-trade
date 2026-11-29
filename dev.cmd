@echo off
rem Runs dev.ps1 without needing PowerShell script execution to be enabled.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev.ps1" %*
