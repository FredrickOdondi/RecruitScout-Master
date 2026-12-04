# Server agent

Runs the RecruitScout extension in Chromium on a virtual screen, so the
scraping queue runs on a server instead of a laptop. To the queue, the
dashboard and MCP it is one more agent, under the name you give it.

## Turn it on (VPS)

The deploy workflow builds and starts the agent only on a server that has
`~/recruitscout-agent.env`. Create it, then redeploy (push to `main` or run
the workflow by hand):

```sh
AGENT_NAME=server-1
# Optional:
# AGENT_START_POLLING=false            # start with polling off; turn it on from the dashboard
# PROXY_SERVER=http://host:port        # residential/ISP proxy (no user:password in this flag)
# AGENT_LANG=it-IT
# VNC_PASSWORD=...                     # watch the browser: ssh -L 5900:127.0.0.1:5900 <vps>
# CHROMIUM_NO_SANDBOX=1                # only if Chromium will not start without it
```

To stop it: `docker rm -f recruitscout-agent`, and delete the env file so the
next deploy does not start it again.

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
