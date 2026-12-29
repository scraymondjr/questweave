#!/bin/bash
# Starts the hub. With TUNNEL_TOKEN it is reached only through a Cloudflare Tunnel, so nobody
# can go round Cloudflare or forge the caller's address. If either process ends, so does the container.
set -u
HOST=:: # IPv4 and IPv6; Fly's private network is IPv6 only
trap 'kill $(jobs -p) 2>/dev/null; wait; exit 0' TERM INT
if [ -n "${TUNNEL_TOKEN:-}" ]; then
  HOST=127.0.0.1
  cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" run &
fi
env -u TUNNEL_TOKEN bun src/app/hub-main.ts --data /data --quests kyc,citizen-doge --sign-up scraymondjr/questweave \
  --host "$HOST" --port "$PORT" --public-url "$PUBLIC_URL" ${CALLER_HEADER:+--caller-header "$CALLER_HEADER"} &
wait -n
code=$?
kill $(jobs -p) 2>/dev/null
wait
exit "$code"
