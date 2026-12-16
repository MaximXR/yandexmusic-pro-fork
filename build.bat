@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo Running tests and arch_guard...
node --test tests\arch_guard.test.mjs tests\core.test.mjs
if errorlevel 1 exit /b 1

for /f "usebackq delims=" %%V in (`node -e "console.log(require('./manifest.json').version)"`) do set VERSION=%%V
if "%VERSION%"=="" exit /b 1

if not exist dist mkdir dist
set STAGE=dist\_stage
if exist "%STAGE%" rmdir /s /q "%STAGE%"
mkdir "%STAGE%"

copy /y manifest.json "%STAGE%\" >nul
copy /y sw.js "%STAGE%\" >nul
copy /y README.md "%STAGE%\" >nul
copy /y CHANGELOG.md "%STAGE%\" >nul
copy /y LICENSE "%STAGE%\" >nul

for %%D in (background content html images offscreen options shared) do (
  xcopy /e /i /y /q "%%D" "%STAGE%\%%D\" >nul
)

set OUTZIP=dist\yandexmusic-pro-fork-%VERSION%.zip
if exist "%OUTZIP%" del /f /q "%OUTZIP%"

powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem; $root = (Resolve-Path '%STAGE%').Path; $zip = [System.IO.Compression.ZipFile]::Open((Join-Path (Get-Location) '%OUTZIP%'), 'Create'); try { Get-ChildItem -Path $root -Recurse -File | ForEach-Object { $rel = $_.FullName.Substring($root.Length + 1).Replace('\', '/'); [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, 'Optimal') | Out-Null } } finally { $zip.Dispose() }"
if errorlevel 1 exit /b 1

rmdir /s /q "%STAGE%"
echo Built %OUTZIP%
