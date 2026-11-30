@echo off
setlocal DisableDelayedExpansion
set "BYYXT_SHORTCUT_DIR=%~dp0"
set "BYYXT_SHORTCUT_NAME=%~n0"
if not "%~1"=="" goto launch
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $desktop=[Environment]::GetFolderPath('DesktopDirectory'); if (-not $desktop) { exit 1 }; $link=Join-Path $desktop ($env:BYYXT_SHORTCUT_NAME+'.lnk'); if (Test-Path -LiteralPath $link) { exit 0 }; $shell=New-Object -ComObject WScript.Shell; $shortcut=$shell.CreateShortcut($link); $shortcut.TargetPath=Join-Path $env:BYYXT_SHORTCUT_DIR 'start.bat'; $shortcut.WorkingDirectory=$env:BYYXT_SHORTCUT_DIR; $shortcut.IconLocation=(Join-Path $env:BYYXT_SHORTCUT_DIR 'tools\launch.ico')+',0'; $shortcut.Save()"
if errorlevel 1 echo [byyxt] Desktop shortcut could not be created. Starting anyway.
:launch
"%~dp0start.bat" %*
