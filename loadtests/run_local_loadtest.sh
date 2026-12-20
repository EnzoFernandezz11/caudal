#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
K6_SCRIPT="$ROOT_DIR/loadtests/k6_caudal.js"

PROFILE="${PROFILE:-realistic}"
WORKERS="${WORKERS:-1}"
MODE="${MODE:-real-warm}"
PORT="${PORT:-18000}"
MOCK_PORT="${MOCK_PORT:-18099}"
ENABLE_WRITES="${ENABLE_WRITES:-1}"
if [[ "$PROFILE" == "capacity" ]]; then
  MAX_RPS="${MAX_RPS:-600}"
else
  MAX_RPS="${MAX_RPS:-50}"
fi
SUMMARY_OUT="${SUMMARY_OUT:-}"

if ! command -v k6 >/dev/null 2>&1; then
  echo "Error: k6 no está instalado." >&2
  exit 1
fi
if [[ ! -x "$BACKEND_DIR/.venv/bin/uvicorn" ]]; then
  echo "Error: no se encontró $BACKEND_DIR/.venv/bin/uvicorn" >&2
  exit 1
fi

TMP_DB="$(mktemp /tmp/caudal_loadtest_XXXXXX.db)"
UVICORN_LOG="$(mktemp /tmp/caudal_loadtest_uvicorn_XXXXXX.log)"
MOCK_LOG="$(mktemp /tmp/caudal_loadtest_mock_XXXXXX.log)"
UVICORN_PID=""
MOCK_PID=""

cleanup() {
  trap - EXIT INT TERM
  if [[ -n "$UVICORN_PID" ]]; then
    kill "$UVICORN_PID" 2>/dev/null || true
    wait "$UVICORN_PID" 2>/dev/null || true
  fi
  if [[ -n "$MOCK_PID" ]]; then
    kill "$MOCK_PID" 2>/dev/null || true
    wait "$MOCK_PID" 2>/dev/null || true
  fi
  rm -f "$TMP_DB" "${TMP_DB}-shm" "${TMP_DB}-wal" "$UVICORN_LOG" "$MOCK_LOG"
}
trap cleanup EXIT INT TERM

if [[ "$MODE" == "mock" ]]; then
  echo "Iniciando mock_sources_server en 127.0.0.1:${MOCK_PORT}..."
  (
    cd "$BACKEND_DIR"
    exec .venv/bin/python scripts/mock_sources_server.py --host 127.0.0.1 --port "$MOCK_PORT" >"$MOCK_LOG" 2>&1
  ) &
  MOCK_PID=$!

  mock_ready=0
  for _ in $(seq 1 40); do
    if curl -sf "http://127.0.0.1:${MOCK_PORT}/_sim/state" >/dev/null 2>&1; then
      mock_ready=1
      break
    fi
    sleep 0.25
  done
  if [[ "$mock_ready" -ne 1 ]]; then
    echo "Error: mock_sources_server no respondió." >&2
    cat "$MOCK_LOG" >&2 || true
    exit 1
  fi

  eval "$("$BACKEND_DIR/.venv/bin/python" "$BACKEND_DIR/scripts/mock_sources_server.py" --host 127.0.0.1 --port "$MOCK_PORT" --print-env)"
elif [[ "$MODE" != "real-warm" ]]; then
  echo "Error: MODE inválido '$MODE' (usa 'real-warm' o 'mock')." >&2
  exit 1
fi

echo "Iniciando uvicorn aislado en 127.0.0.1:${PORT} (workers=${WORKERS}, mode=${MODE})..."
(
  cd "$BACKEND_DIR"
  export RIOS_DB_PATH="$TMP_DB"
  export RIOS_TRUST_PROXY=1
  exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$PORT" --workers "$WORKERS" --log-level warning >"$UVICORN_LOG" 2>&1
) &
UVICORN_PID=$!

health_ok=0
for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    health_ok=1
    break
  fi
  sleep 0.25
done
if [[ "$health_ok" -ne 1 ]]; then
  echo "Error: uvicorn no respondió en /health." >&2
  cat "$UVICORN_LOG" >&2 || true
  exit 1
fi

echo "Calentando caché en todos los workers (${WORKERS})..."
warmup_deadline=$((SECONDS + 45))
consecutive_fast=0
needed_fast=$((WORKERS * 2))
while [[ "$SECONDS" -lt "$warmup_deadline" ]]; do
  elapsed="$(curl -s -o /dev/null -w "%{http_code} %{time_total}" --max-time 20 "http://127.0.0.1:${PORT}/api/v1/rivers" || echo "000 20.0")"
  code="${elapsed%% *}"
  tsec="${elapsed##* }"
  is_fast="$(python3 -c "print(1 if '$code' == '200' and float('$tsec') < 0.5 else 0)")"
  if [[ "$is_fast" == "1" ]]; then
    consecutive_fast=$((consecutive_fast + 1))
    if [[ "$consecutive_fast" -ge "$needed_fast" ]]; then
      break
    fi
  else
    consecutive_fast=0
  fi
  sleep 0.3
done

if [[ "$consecutive_fast" -lt "$needed_fast" ]]; then
  echo "Advertencia: el warmup no alcanzó $needed_fast respuestas rápidas seguidas en 45s (consecutive_fast=$consecutive_fast)." >&2
fi

echo "Verificando estado de fuente 'Alertas SMN'..."
smn_info="$(curl -s --max-time 30 "http://127.0.0.1:${PORT}/api/v1/rivers" | python3 -c '
import json, sys
try:
    rivers = json.load(sys.stdin).get("rivers") or []
    items = (rivers[0].get("sources_status") or []) if rivers else []
    entry = next((i for i in items if i.get("name") == "Alertas SMN"), None)
    status = entry.get("status", "missing") if isinstance(entry, dict) else "missing"
    print(f"{status}\t{json.dumps(entry, ensure_ascii=False)}")
except Exception as exc:
    print(f"error:{exc.__class__.__name__}\tnull")
' || echo -e "error\tnull")"
smn_status="${smn_info%%$'\t'*}"
smn_entry="${smn_info#*$'\t'}"
echo "Alertas SMN (first river): ${smn_entry}"
if [[ "$smn_status" != "live" ]]; then
  echo "" >&2
  echo "################################################################" >&2
  echo "WARNING: 'Alertas SMN' = '${smn_status}' (no 'live')." >&2
  echo "WARNING: los resultados serán IRREALMENTE rápidos (ej. 7 ms vs 130 ms)." >&2
  echo "WARNING: no compares estos números con corridas con SMN live." >&2
  echo "################################################################" >&2
  echo "" >&2
fi

echo "Ejecutando k6 (PROFILE=${PROFILE}, ENABLE_WRITES=${ENABLE_WRITES}, MAX_RPS=${MAX_RPS})..."
K6_ARGS=(
  run
  -e "BASE_URL=http://127.0.0.1:${PORT}"
  -e "PROFILE=${PROFILE}"
  -e "ENABLE_WRITES=${ENABLE_WRITES}"
  -e "MAX_RPS=${MAX_RPS}"
)
if [[ -n "$SUMMARY_OUT" ]]; then
  mkdir -p "$(dirname "$SUMMARY_OUT")"
  K6_ARGS+=(--summary-export "$SUMMARY_OUT")
fi
K6_ARGS+=("$K6_SCRIPT")

set +e
k6 "${K6_ARGS[@]}"
k6_rc=$?
set -e

if [[ "$k6_rc" -ne 0 && "$k6_rc" -ne 99 ]]; then
  echo "k6 terminó con error inesperado (exit=$k6_rc)." >&2
  cat "$UVICORN_LOG" >&2 || true
  exit "$k6_rc"
fi

echo "Prueba finalizada (k6 exit=${k6_rc})."
