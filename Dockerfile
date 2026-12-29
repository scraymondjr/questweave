# The hub as one container. Needs a volume at /data and PUBLIC_URL, its own https address.
FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY src ./src
COPY snapshots ./snapshots
COPY PROTOCOL.md ./
ENV PORT=8080
# CALLER_HEADER names the header in which the host's proxy gives the caller's address, such as Fly-Client-IP.
# Set it only if that proxy is the only way in. Without it all callers share one request limit.
CMD exec bun src/app/hub-main.ts --data /data --quests kyc,citizen-doge --sign-up scraymondjr/questweave --host 0.0.0.0 --port "$PORT" --public-url "$PUBLIC_URL" ${CALLER_HEADER:+--caller-header "$CALLER_HEADER"}
