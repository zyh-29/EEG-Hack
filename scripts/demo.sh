#!/usr/bin/env bash
# Start Recall for a live demo (macOS): backend + HTTPS website, kept awake,
# models loaded and pages compiled before you present. Ctrl+C stops both.
#
#   scripts/demo.sh
#
# Connect the Mac and the phones to the same hotspot BEFORE running this: the
# HTTPS certificate is made for the Mac's address at start. Restart it if the
# network changes.
set -uo pipefail
set -m # each background job gets its own process group, so Ctrl+C stops all of it

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="$(mktemp -d "${TMPDIR:-/tmp}/recall-demo.XXXXXX")"
BACK="" FRONT=""

stop() {
  trap - EXIT INT TERM
  echo; echo "Stopping Recall..."
  [ -n "$FRONT" ] && kill -- "-$FRONT" 2>/dev/null
  [ -n "$BACK" ] && kill -- "-$BACK" 2>/dev/null
  wait 2>/dev/null
}
trap stop EXIT
trap 'exit 130' INT TERM

fail() { echo "ERROR: $1" >&2; [ -n "${2:-}" ] && tail -15 "$2" >&2; exit 1; }

for port in 8000 3000; do
  lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1 && fail "port $port is in use; stop the other Recall server first."
done

IP="$(ipconfig getifaddr en0 2>/dev/null || true)"
[ -n "$IP" ] || fail "no Wi-Fi address. Connect to the hotspot first."

start_backend() {
  # Keep-alive longer than the website's proxy: otherwise it now and then reuses a
  # connection the backend just closed, and that request fails.
  (cd "$ROOT/backend" && exec caffeinate -dis .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --timeout-keep-alive 75) >>"$LOGS/backend.log" 2>&1 &
  BACK=$!
}
start_frontend() {
  (cd "$ROOT/frontend" && exec npm run dev:phone) >>"$LOGS/frontend.log" 2>&1 &
  FRONT=$!
}

echo "Starting the backend (loading models)..."
start_backend
ready=""
for _ in $(seq 1 180); do
  kill -0 "$BACK" 2>/dev/null || fail "the backend stopped." "$LOGS/backend.log"
  health="$(curl -s -m 2 http://127.0.0.1:8000/api/health || true)"
  case "$health" in *'"vision_status":"error"'*) fail "the detector failed to load." "$LOGS/backend.log" ;; esac
  case "$health" in *'"vision_status":"ready"'*)
    case "$health" in *'"item_recognition":"ready"'*) ready=1; break ;; esac ;;
  esac
  sleep 1
done
[ -n "$ready" ] || fail "models not ready after 3 minutes." "$LOGS/backend.log"
echo "  Models ready."

echo "Starting the website..."
start_frontend
up=""
for _ in $(seq 1 60); do
  kill -0 "$FRONT" 2>/dev/null || fail "the website stopped." "$LOGS/frontend.log"
  curl -sk -m 30 -o /dev/null https://127.0.0.1:3000/ && { up=1; break; }
  sleep 1
done
[ -n "$up" ] || fail "the website did not start." "$LOGS/frontend.log"
for page in "" account privacy signup station cameras inventory space memories items search journey plan more; do # compile now, not on stage
  code="$(curl -sk -m 60 -o /dev/null -w '%{http_code}' "https://127.0.0.1:3000/$page")"
  [ "$code" = 200 ] || fail "page /$page answered $code." "$LOGS/frontend.log"
done
[ "$(curl -sk -m 10 -o /dev/null -w '%{http_code}' "https://$IP:3000/api/health")" = 200 ] \
  || fail "the website can't reach the backend." "$LOGS/frontend.log"

cat <<MSG

  Recall is ready.

    This Mac:  https://localhost:3000
    Phones:    https://$IP:3000/station   (accept the certificate warning once)
               or scan the code at https://localhost:3000/cameras

  If a phone can't open it, the Wi-Fi is blocking devices from each other:
  use a hotspot, then run this again.
  Logs: $LOGS
  Leave this window open. Ctrl+C stops Recall.

MSG

# Keep the show running: a server that stops is started again. The open pages and
# the camera phones reconnect on their own.
restarts=0
while [ "$restarts" -le 5 ]; do
  sleep 3
  for which in backend website; do
    if [ "$which" = backend ]; then pid="$BACK"; else pid="$FRONT"; fi
    kill -0 "$pid" 2>/dev/null && continue
    restarts=$((restarts + 1))
    echo "$(date +%H:%M:%S) The $which stopped. Starting it again (about 15 seconds)..."
    kill -- "-$pid" 2>/dev/null # anything it left behind would hold the port
    sleep 1
    if [ "$which" = backend ]; then start_backend; else start_frontend; fi
  done
  now="$(ipconfig getifaddr en0 2>/dev/null || true)"
  if [ "$now" != "$IP" ]; then
    echo "WARNING: the Mac's address changed ($IP -> ${now:-none}). Rejoin the hotspot and run this again."
    IP="$now"
  fi
done
fail "the servers keep stopping." "$LOGS/backend.log"
