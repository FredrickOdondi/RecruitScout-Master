#!/bin/bash
# Builds and starts the server scraping agent (docker/agent) for the code
# checked out here. Run by scripts/autodeploy.sh on every cron tick and by the
# GitHub deploy workflow; safe to run often:
#   - rebuilds only when the commit changed since the last build attempt
#     (a failing build is not retried every tick)
#   - starts the container when it is missing, so after editing
#     ~/recruitscout-agent.env, `docker rm -f recruitscout-agent` is enough
#   - AGENT_ENABLED=false in the env file keeps it stopped
set -u
cd "$(dirname "$0")/.." || exit 1

ENV_FILE="$HOME/recruitscout-agent.env"
BUILT_FILE="$HOME/.recruitscout-agent-commit"
NAME=recruitscout-agent

# One run at a time: the build outlasts the 5-minute cron interval
exec 9>"$HOME/.recruitscout-agent.lock"
flock -n 9 || exit 0

[ -f "$ENV_FILE" ] || printf 'AGENT_NAME=server-1\n' > "$ENV_FILE"

if grep -qs '^AGENT_ENABLED=false' "$ENV_FILE"; then
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  exit 0
fi

HEAD=$(git rev-parse HEAD)
if [ "$(cat "$BUILT_FILE" 2>/dev/null)" != "$HEAD" ]; then
  echo "[$(date)] Building server agent for $HEAD..."
  echo "$HEAD" > "$BUILT_FILE"
  PLUNK_KEY=$(grep -s '^VITE_PLUNK_SECRET_KEY=' .env | cut -d= -f2- | tr -d '"' || true)
  if ! docker build -q -f docker/agent/Dockerfile --build-arg VITE_PLUNK_SECRET_KEY="$PLUNK_KEY" -t "$NAME" .; then
    echo "[$(date)] Server agent build failed for $HEAD; the running agent (if any) is unchanged."
    exit 1
  fi
  docker rm -f "$NAME" >/dev/null 2>&1 || true
fi

if [ -z "$(docker ps -aq -f "name=^${NAME}$")" ]; then
  docker run -d --name "$NAME" --restart unless-stopped \
    --env-file "$ENV_FILE" \
    --shm-size=1g --memory=2g \
    --log-opt max-size=20m --log-opt max-file=3 \
    -p 127.0.0.1:5900:5900 \
    -v recruitscout-agent-profile:/data \
    "$NAME" >/dev/null \
    && echo "[$(date)] Server agent started."
fi
