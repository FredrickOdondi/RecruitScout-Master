#!/bin/sh
# Starts a RecruitScout server agent: a virtual screen, optionally VNC on it,
# then Chromium with the extension loaded. Chromium is the main process, so
# when it exits the container exits and Docker's restart policy brings it back.
set -eu

: "${AGENT_NAME:?Set AGENT_NAME: the name this agent has in the dashboard and the queue}"
case "$AGENT_NAME" in
  *[!A-Za-z0-9._-]*)
    echo "AGENT_NAME may only contain letters, digits, '.', '-' and '_'." >&2
    exit 1 ;;
esac

START_POLLING="${AGENT_START_POLLING:-true}"
case "$START_POLLING" in
  true|false) ;;
  *) echo "AGENT_START_POLLING must be true or false." >&2; exit 1 ;;
esac

SCREEN="${SCREEN_SIZE:-1366x768}"
PROFILE_DIR=/data/profile
mkdir -p "$PROFILE_DIR"

# Every container gets a new hostname, so Chromium would take the profile for
# one still open on another computer and refuse to start
rm -f "$PROFILE_DIR"/SingletonLock "$PROFILE_DIR"/SingletonCookie "$PROFILE_DIR"/SingletonSocket

# Read by src/background/server-agent.ts
printf '{"agentName":"%s","startPolling":%s}\n' "$AGENT_NAME" "$START_POLLING" > /ext/server-agent.json

# Virtual screen. A real (non-headless) window looks like a normal browser to
# Cloudflare; headless Chrome announces itself as HeadlessChrome.
rm -f /tmp/.X99-lock
Xvfb :99 -screen 0 "${SCREEN}x24" -nolisten tcp &
i=0
while [ ! -e /tmp/.X11-unix/X99 ]; do
  i=$((i + 1))
  if [ "$i" -gt 100 ]; then echo "Xvfb did not start." >&2; exit 1; fi
  sleep 0.1
done

# Optional: watch the browser over VNC. Only when a password is set; publish
# the port on 127.0.0.1 and reach it through an SSH tunnel.
if [ -n "${VNC_PASSWORD:-}" ]; then
  x11vnc -storepasswd "$VNC_PASSWORD" "$HOME/.vncpass" >/dev/null 2>&1
  x11vnc -display :99 -forever -shared -rfbport 5900 -rfbauth "$HOME/.vncpass" -quiet -bg -o "$HOME/x11vnc.log"
fi

WIDTH="${SCREEN%x*}"
HEIGHT="${SCREEN#*x}"

set -- \
  --user-data-dir="$PROFILE_DIR" \
  --load-extension=/ext \
  --disable-extensions-except=/ext \
  --disable-features=DisableLoadExtensionCommandLineSwitch \
  --no-first-run \
  --no-default-browser-check \
  --disable-dev-shm-usage \
  --password-store=basic \
  --window-position=0,0 \
  --window-size="$WIDTH,$HEIGHT" \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --disable-background-timer-throttling

if [ -n "${PROXY_SERVER:-}" ]; then
  set -- "$@" --proxy-server="$PROXY_SERVER"
fi
if [ -n "${AGENT_LANG:-}" ]; then
  set -- "$@" --lang="$AGENT_LANG"
fi
# Docker's default seccomp profile blocks the user namespaces Chromium's
# sandbox needs; set CHROMIUM_NO_SANDBOX=1 when the container is not given them
if [ "${CHROMIUM_NO_SANDBOX:-0}" = "1" ]; then
  set -- "$@" --no-sandbox
fi

echo "Starting RecruitScout agent \"$AGENT_NAME\" (polling on first start: $START_POLLING)"
exec chromium "$@" about:blank
