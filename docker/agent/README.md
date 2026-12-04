# Server agent

Runs the RecruitScout extension in Chromium on a virtual screen, so the
scraping queue runs on a server instead of a laptop. To the queue, the
dashboard and MCP it is one more agent, under the name you give it.

## On the VPS

`scripts/deploy-agent.sh` builds and starts it. The VPS cron
(`scripts/autodeploy.sh`, every 5 minutes) runs it after each pull of `main`,
and so does the GitHub deploy workflow. Settings are in
`~/recruitscout-agent.env`, created on the first run with
`AGENT_NAME=server-1`:

```sh
AGENT_NAME=server-1
# Optional:
# AGENT_ENABLED=false                  # stop it and keep it stopped
# AGENT_START_POLLING=false            # start with polling off; turn it on from the dashboard
# PROXY_SERVER=http://host:port        # residential/ISP proxy (no user:password in this flag)
# REQUEUE_AFTER_MINUTES=60             # finished/failed tasks go back to pending this long after they end (0 = off, min 5)
# MAX_TABS=3                           # most tabs Chromium keeps open; the oldest extras are closed
# AGENT_LANG=it-IT
# VNC_PASSWORD=...                     # watch the browser: ssh -L 5900:127.0.0.1:5900 <vps>
# CHROMIUM_NO_SANDBOX=1                # only if Chromium will not start without it
```

The file is read when the container is created. After editing it, run
`docker rm -f recruitscout-agent`; the next cron run starts it again with the
new settings (or run `scripts/deploy-agent.sh` yourself).

## What it does on start

- Names the agent `AGENT_NAME` and uses the stored Indeed accounts.
- Turns queue polling on the first time only; a stop from the dashboard holds
  across restarts.
- Skips Google Sheets sync (no Google sign-in on the server); the jobs are in
  Supabase.
- Keeps the Chromium profile in the `recruitscout-agent-profile` volume.

## Run it locally

```sh
docker build -f docker/agent/Dockerfile -t recruitscout-agent .
docker run --rm --shm-size=1g -e AGENT_NAME=local-test -e AGENT_START_POLLING=false recruitscout-agent
```
