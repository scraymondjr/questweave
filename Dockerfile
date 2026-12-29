# The hub as one container. Needs a volume at /data and PUBLIC_URL, its own https address.
FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY src ./src
COPY snapshots ./snapshots
COPY PROTOCOL.md ./
COPY docs/API.md docs/NODE-TRUST.md docs/
COPY docs/images/node-trust.svg docs/images/
COPY deploy ./deploy
# Used only when TUNNEL_TOKEN is set.
COPY --from=cloudflare/cloudflared:2026.12.2@sha256:1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4 /usr/local/bin/cloudflared /usr/local/bin/
ENV PORT=8080
# CALLER_HEADER names the header in which the host's proxy gives the caller's address, such as Fly-Client-IP.
# Set it only if that proxy is the only way in. Without it all callers share one request limit.
CMD ["deploy/start.sh"]
