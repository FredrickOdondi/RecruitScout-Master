# RecruitScout server agent: the extension running in Chromium on a virtual
# screen, so the scraping queue runs on the server instead of a laptop.
#
# Build from the repository root:
#   docker build -f docker/agent/Dockerfile -t recruitscout-agent .
# Run (see docker/agent/README.md for every option):
#   docker run -d --name agent --shm-size=1g -e AGENT_NAME=server-1 \
#     -v recruitscout-agent-profile:/data recruitscout-agent

# ── Stage 1: build the extension ─────────────────────────────────────────────
FROM node:20-bookworm-slim AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# .env is not copied into the build (.dockerignore), so the keys the extension
# bakes in at build time come in as build arguments
ARG VITE_PLUNK_SECRET_KEY=""
ARG VITE_PLUNK_PUBLIC_KEY=""
ENV VITE_PLUNK_SECRET_KEY=$VITE_PLUNK_SECRET_KEY \
    VITE_PLUNK_PUBLIC_KEY=$VITE_PLUNK_PUBLIC_KEY
RUN npm run build

# ── Stage 2: Chromium + Xvfb ─────────────────────────────────────────────────
FROM debian:bookworm-slim

# Debian's Chromium still accepts --load-extension (branded Google Chrome
# dropped it in version 137)
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      chromium \
      xvfb \
      x11vnc \
      tini \
      ca-certificates \
      fonts-liberation \
      fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 1000 agent \
 && mkdir -p /data \
 && chown agent:agent /data

COPY --from=builder --chown=agent:agent /app/dist /ext
COPY --chmod=755 docker/agent/start.sh /usr/local/bin/start-agent

USER agent
ENV DISPLAY=:99

# Chromium profile: account cookies, Cloudflare clearance and extension storage
VOLUME /data

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/start-agent"]
