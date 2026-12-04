# Server agent

Runs the RecruitScout extension in Chromium on a virtual screen, so the
scraping queue runs on a server instead of a laptop. To the queue, the
dashboard and MCP it is one more agent, under the name you give it.

## On the VPS

Every deploy (push to `main`) builds and restarts the agent next to the
dashboard. Its settings are in `~/recruitscout-agent.env`, which the first
deploy creates with `AGENT_NAME=server-1`. Edit it, then redeploy (the file
is read when the container is created, so a plain restart does not pick it up):

```sh
AGENT_NAME=server-1
# Optional:
# AGENT_ENABLED=false                  # keep the agent stopped on deploys
# AGENT_START_POLLING=false            # start with polling off; turn it on from the dashboard
# PROXY_SERVER=http://host:port        # residential/ISP proxy (no user:password in this flag)
# AGENT_LANG=it-IT
# VNC_PASSWORD=...                     # watch the browser: ssh -L 5900:127.0.0.1:5900 <vps>
# CHROMIUM_NO_SANDBOX=1                # only if Chromium will not start without it
```

To stop it now: `docker rm -f recruitscout-agent`, and set
`AGENT_ENABLED=false` so the next deploy does not start it again.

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
