@echo off
setlocal EnableExtensions
rem Windows CMD wrapper that downloads and runs the vibebox / vibedos / vibeos PowerShell installer.

set "VB_H1=vibeos"
set "VB_H2=fracit"
set "VB_H3=al"
set "VB_BASE=https://%VB_H1%.%VB_H2%.%VB_H3%/vibebox"
if defined VIBEBOX_BASE_URL set "VB_BASE=%VIBEBOX_BASE_URL%"
if defined VIBEDOS_BASE_URL set "VB_BASE=%VIBEDOS_BASE_URL%"
if defined VIBEOS_BASE_URL set "VB_BASE=%VIBEOS_BASE_URL%"

set "VB_PS="
where pwsh >nul 2>nul && set "VB_PS=pwsh"
if not defined VB_PS where powershell >nul 2>nul && set "VB_PS=powershell"
if not defined VB_PS (
	echo [vibebox] error: PowerShell is required to install vibedos/vibeos on Windows. 1>&2
	exit /b 1
)

set "VB_TMP_PS1=%TEMP%\vibebox-install-%RANDOM%-%RANDOM%.ps1"
set "VB_URL=%VB_BASE%/install.ps1"

"%VB_PS%" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '%VB_URL%' -OutFile '%VB_TMP_PS1%' -UseBasicParsing"
if errorlevel 1 (
	if exist "%VB_TMP_PS1%" del /f /q "%VB_TMP_PS1%" >nul 2>nul
	echo [vibebox] error: failed to download %VB_URL% 1>&2
	exit /b 1
)

"%VB_PS%" -NoProfile -ExecutionPolicy Bypass -File "%VB_TMP_PS1%" %*
set "VB_RC=%ERRORLEVEL%"
if exist "%VB_TMP_PS1%" del /f /q "%VB_TMP_PS1%" >nul 2>nul
exit /b %VB_RC%
