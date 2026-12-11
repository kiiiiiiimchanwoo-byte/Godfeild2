#!/bin/bash
# CHAOS FIELD 서버 실행 (macOS: 더블클릭)
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "[!] Node.js가 설치되어 있지 않습니다."
  echo "    https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요."
  read -n 1 -s -r -p "아무 키나 누르면 닫힙니다..."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "처음 실행입니다. 필요한 파일을 설치합니다... (1분 정도 걸릴 수 있어요)"
  npm install --omit=dev || { echo "[!] 설치 실패. 인터넷 연결을 확인하세요."; read -n 1 -s -r; exit 1; }
fi

echo ""
echo " * '들어오는 네트워크 연결을 허용' 창이 뜨면 [허용] 을 누르세요."
OPEN_BROWSER=1 node server/index.js
