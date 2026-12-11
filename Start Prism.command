#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "=========================================="
echo "          Starting Prism Photo Manager    "
echo "=========================================="

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js not found in PATH."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
fi

if [ ! -f ".next/BUILD_ID" ] || [ -n "$(find app components public -newer .next/BUILD_ID -print -quit 2>/dev/null)" ]; then
  echo "Building production app..."
  npm run build
fi

open_browser() {
  local url="http://localhost:3000"
  for _ in {1..30}; do
    if curl -s -o /dev/null "$url" >/dev/null 2>&1; then
      open "$url"
      break
    fi
    sleep 1
  done
}

open_browser &

echo "Serving Prism (low-RAM production mode) at http://localhost:3000"
echo "Press Ctrl+C or close this Terminal window to stop Prism."
exec npm run start
