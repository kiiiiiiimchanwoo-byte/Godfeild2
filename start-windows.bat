@echo off
chcp 65001 >nul
title CHAOS FIELD Server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [!] Node.js가 설치되어 있지 않습니다.
  echo     https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요.
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo 처음 실행입니다. 필요한 파일을 설치합니다... ^(1분 정도 걸릴 수 있어요^)
  call npm install --omit=dev
  if errorlevel 1 (
    echo [!] 설치에 실패했습니다. 인터넷 연결을 확인하세요.
    pause
    exit /b 1
  )
)

echo.
echo  * Windows 방화벽 창이 뜨면 "개인 네트워크" 에 체크하고 [액세스 허용] 을 누르세요.
echo    (그래야 같은 와이파이 친구가 접속할 수 있습니다)
set OPEN_BROWSER=1
node server/index.js
pause
