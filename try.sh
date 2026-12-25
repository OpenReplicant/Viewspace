#!/bin/sh
# Try Viewspace: the desktop with a test MCP server (one view) and its web page (one web UI), sign-in off, at
# http://127.0.0.1:8100/. Needs Go, and Caddy: a `caddy` on PATH, else Podman or Docker (Caddy's image).
# Ports, if taken: VIEWSPACE_PORT (8100), VIEWSPACE_SANDBOX_PORT (8101), TRY_SERVER_PORT (8102), TRY_WEB_PORT (8103).
# Ctrl-C stops it and removes what it made.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
port=${VIEWSPACE_PORT:-8100} sandbox=${VIEWSPACE_SANDBOX_PORT:-8101}
server=${TRY_SERVER_PORT:-8102} web=${TRY_WEB_PORT:-8103}
gen=$(mktemp -d) server_pid= caddy_pid=
stop() {
  [ -z "$caddy_pid" ] || kill "$caddy_pid" 2>/dev/null || true
  [ -z "$server_pid" ] || kill "$server_pid" 2>/dev/null || true
  wait
  rm -rf "$gen"
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# what a composition gives the desktop (README): four files, and config.json
cat > "$gen/config.json" <<JSON
{"sandboxOrigin": "http://127.0.0.1:$sandbox", "open": [{"app": "page", "width": 1}]}
JSON
cp "$here/web/servers.json" "$gen/"
echo "[{\"name\": \"page\", \"title\": \"Test page\", \"url\": \"http://127.0.0.1:$web/\"}]" > "$gen/apps.json"
echo "import mcp fixture 127.0.0.1:$server" > "$gen/servers.caddy"
echo "import app page $web 127.0.0.1:$server" > "$gen/apps.caddy"

(cd "$here" && go build -o "$gen/fixture" ./cmd/viewspace-fixture)
"$gen/fixture" -listen "127.0.0.1:$server" &
server_pid=$!

export VIEWSPACE_SIGNIN=off VIEWSPACE_PORT="$port" VIEWSPACE_SANDBOX_PORT="$sandbox"
export VIEWSPACE_FRAME_SRC="http://127.0.0.1:$web"
if command -v caddy >/dev/null; then
  VIEWSPACE_WEB="$here/web" VIEWSPACE_GEN="$gen" VIEWSPACE_CADDY="$here/caddy" \
    caddy run --config "$here/Caddyfile" --adapter caddyfile &
else
  engine=$(command -v podman || command -v docker) || { echo "try.sh: needs caddy, podman or docker" >&2; exit 1; }
  # --network host: it reaches the test server on loopback (Docker Desktop: turn on host networking in its settings)
  "$engine" run --rm --network host \
    -e VIEWSPACE_SIGNIN -e VIEWSPACE_PORT -e VIEWSPACE_SANDBOX_PORT -e VIEWSPACE_FRAME_SRC \
    -v "$here/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$here/web:/srv/web:ro" \
    -v "$gen:/srv/gen:ro" -v "$here/caddy:/srv/caddy:ro" docker.io/library/caddy:2.11.9-alpine &
fi
caddy_pid=$!
printf '\n  Viewspace: http://127.0.0.1:%s/   (Ctrl-C stops it)\n\n' "$port"
wait "$caddy_pid"
