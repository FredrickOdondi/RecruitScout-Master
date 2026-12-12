#!/bin/bash
# Deploys main on the VPS. Run by cron every 5 minutes:
#   */5 * * * * ~/RecruitScout-Master/scripts/autodeploy.sh >> /var/log/autodeploy.log 2>&1
#   - pulls main when GitHub has new commits
#   - rebuilds the dashboard when the checked-out commit differs from the one it
#     was last built from, so code pulled by hand gets deployed too
#     (a failing build is not retried every tick)
#   - then hands over to deploy-agent.sh for the server scraping agent

# Navigate to the project directory on the server
cd ~/RecruitScout-Master || exit

# Fetch remote changes from GitHub silently
git fetch origin main >/dev/null 2>&1

if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
    echo "[$(date)] New code detected. Pulling..."
    git pull origin main
fi

BUILT_FILE="$HOME/.recruitscout-dashboard-commit"
HEAD=$(git rev-parse HEAD)

if [ "$(cat "$BUILT_FILE" 2>/dev/null)" != "$HEAD" ]; then
    (
        # One build at a time: a build can outlast the 5-minute cron interval
        flock -n 9 || exit 0

        echo "[$(date)] Building dashboard for $HEAD..."
        echo "$HEAD" > "$BUILT_FILE"

        # Build first, so a failed build leaves the running dashboard alone
        if ! docker build -t recruitscout-dashboard .; then
            echo "[$(date)] Dashboard build failed for $HEAD; the running dashboard is unchanged."
            exit 1
        fi

        # Stop and remove the existing container (ignore error if it doesn't exist)
        docker rm -f dashboard || true

        # Start the new container
        docker run -d -p 80:80 --name dashboard --restart unless-stopped recruitscout-dashboard

        echo "[$(date)] Deployment successful."
    ) 9>"$HOME/.recruitscout-dashboard.lock"
fi

# Server scraping agent: rebuilt when the commit changed, restarted if missing
"$HOME/RecruitScout-Master/scripts/deploy-agent.sh"
