#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" == "docker" ]]; then
  cd "$ROOT_DIR"
  if docker compose version >/dev/null 2>&1; then
    exec docker compose up --build
  fi
  exec docker-compose up --build
fi

BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
  trap - INT TERM EXIT
  [[ -n "$FRONTEND_PID" ]] && kill "$FRONTEND_PID" 2>/dev/null || true
  [[ -n "$BACKEND_PID" ]] && kill "$BACKEND_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

wait_for_url() {
  local url="$1"
  for _ in $(seq 1 40); do
    if python3 -c "import urllib.request; urllib.request.urlopen('$url', timeout=2)" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

echo "Iniciando backend FastAPI en http://127.0.0.1:8000 ..."
(
  cd "$ROOT_DIR/backend"
  exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
) &
BACKEND_PID=$!

echo "Iniciando frontend Next.js en http://127.0.0.1:3000 ..."
(
  cd "$ROOT_DIR/frontend"
  exec npm run dev -- --hostname 127.0.0.1 --port 3000
) &
FRONTEND_PID=$!

wait_for_url "http://127.0.0.1:8000/health" || { echo "Error: backend no respondió"; exit 1; }
wait_for_url "http://127.0.0.1:3000" || { echo "Error: frontend no respondió"; exit 1; }

echo ""
echo "Caudal Córdoba listo:"
echo "  Web:     http://127.0.0.1:3000"
echo "  API:     http://127.0.0.1:8000/docs"
echo "Presioná Ctrl+C para detener ambos servicios."

if [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://127.0.0.1:3000" >/dev/null 2>&1 &
fi

wait "$BACKEND_PID" "$FRONTEND_PID"
