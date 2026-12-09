#!/usr/bin/env bash
set -e

# Resolve script directory so this script can be executed from anywhere or double-clicked
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "=========================================="
echo "          Starting Prism Photo Manager    "
echo "=========================================="

# Check for Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "❌ Error: Node.js is not found in your PATH."
  echo "Please install Node.js (v18+) from https://nodejs.org/"
  exit 1
fi

# Check if node_modules exists, install if missing
if [ ! -d "node_modules" ]; then
  echo "📦 node_modules not found. Installing dependencies..."
  npm install
fi

# Function to automatically open browser once the server responds
open_browser() {
  local url="http://localhost:3000"
  for _ in {1..30}; do
    if curl -s -o /dev/null "$url" >/dev/null 2>&1; then
      echo "🚀 Prism is ready! Opening $url in browser..."
      if command -v open >/dev/null 2>&1; then
        open "$url"
      elif command -v xdg-open >/dev/null 2>&1; then
        xdg-open "$url"
      fi
      break
    fi
    sleep 1
  done
}

# Run browser launcher in the background
open_browser &

echo "✨ Starting server on http://localhost:3000..."
npm run dev
