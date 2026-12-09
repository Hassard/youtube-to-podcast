# syntax=docker/dockerfile:1.7
#
# sermon-cli image for running `sermon-cli auto` on a schedule (cron,
# Kubernetes CronJob, ...). Build from this directory:
#
#   docker build -t sermon-cli .
#   docker buildx build --platform linux/amd64 -t <registry>/sermon-cli:<tag> --push .
#
# .dockerignore limits the build context.

ARG NODE_IMAGE=node:22-bookworm-slim

# ── Build: install deps, generate Prisma client, compile TypeScript ─────────
FROM ${NODE_IMAGE} AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/sermon-cli
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma/schema.prisma ./prisma/schema.prisma
COPY tsconfig.json ./
COPY src ./src
RUN npx prisma generate \
 && npx tsc \
 && npm prune --omit=dev

# yt-dlp needs a JavaScript runtime for YouTube's player challenges.
FROM denoland/deno:bin-2.9.5 AS deno

# ── Runtime ─────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE}
ARG CLAUDE_CODE_VERSION=2.1.325
ARG YT_DLP_VERSION=2026.08.19
ARG YT_DLP_SHA256=1fa6733c37ea6fb51c99ad8fe785e7b7e5f3246c9b980230329d4fb72ed8d4d6

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 openssl ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*

# Claude Code CLI, driven headlessly with `claude -p` (subscription auth via
# CLAUDE_CODE_OAUTH_TOKEN). Pinned to the version the flags were tested on.
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && npm cache clean --force

COPY --from=deno /deno /usr/local/bin/deno

# yt-dlp lives in a directory the runtime user owns so `yt-dlp -U` can
# replace it at startup.
ADD --checksum=sha256:${YT_DLP_SHA256} \
    https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/yt-dlp /opt/yt-dlp/yt-dlp
RUN chmod 0755 /opt/yt-dlp/yt-dlp && chown -R node:node /opt/yt-dlp

WORKDIR /app/sermon-cli
COPY --from=build --chown=node:node /app/sermon-cli/package.json ./
COPY --from=build --chown=node:node /app/sermon-cli/node_modules ./node_modules
COPY --from=build --chown=node:node /app/sermon-cli/dist ./dist
COPY --chmod=0755 sermon-entrypoint.sh /usr/local/bin/sermon-entrypoint.sh

# TZ matters (override with `docker run -e TZ=...`): the pipeline parses "YYYY-MM-DD HH:MM:SS" sermon dates as
# local time, and the entrypoint uses it to spot the final scheduled run.
ENV NODE_ENV=production \
    TZ=Europe/London \
    PATH=/opt/yt-dlp:$PATH \
    HOME=/home/node \
    DISABLE_AUTOUPDATER=1 \
    SERMON_CACHE_DIR=/tmp/sermon-cache

# The node image's non-root user; the Claude CLI writes config under $HOME.
USER node
ENTRYPOINT ["sermon-entrypoint.sh"]
