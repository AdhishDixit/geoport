#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-54321}"
TOKEN="${GEOPORT_API_TOKEN:-$(openssl rand -hex 24)}"
export GEOPORT_API_TOKEN="$TOKEN"

echo "============================================================"
echo "GeoPort Remote Bridge"
echo "Local Flask port : $PORT"
echo "Access Token     : $TOKEN"
echo "============================================================"
echo ""
echo "Paste the https://...trycloudflare.com URL shown below and"
echo "the Access Token above into GeoPort Studio -> Over Internet."
echo ""

.venv/bin/python src/main.py --port "$PORT" --no-browser &
FLASK_PID=$!
trap 'echo ""; echo "Stopping GeoPort Remote Bridge..."; kill "$FLASK_PID" 2>/dev/null || true' EXIT INT TERM

sleep 2

if command -v cloudflared >/dev/null 2>&1; then
  cloudflared tunnel --url "http://127.0.0.1:${PORT}"
elif command -v ngrok >/dev/null 2>&1; then
  ngrok http "$PORT"
else
  echo "No HTTPS tunnel CLI found (cloudflared / ngrok)."
  echo "Install Cloudflare Tunnel with:"
  echo "  brew install cloudflared"
  echo "Then re-run: ./start-remote.sh"
  echo ""
  echo "Alternatively, expose port $PORT via Tailscale Funnel:"
  echo "  tailscale funnel $PORT"
  echo ""
  echo "Flask is running locally with token protection on port $PORT (Ctrl+C to stop)."
  wait "$FLASK_PID"
fi
