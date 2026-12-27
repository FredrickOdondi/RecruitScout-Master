#!/bin/bash
# Runs scripts/sheets-sync.mjs on the VPS. Run by cron every minute:
#   * * * * * ~/RecruitScout-Master/scripts/sheets-sync.sh >> /var/log/sheets-sync.log 2>&1
# ~/recruitscout-sheets.env (root only, never in git) holds SUPABASE_URL,
# SUPABASE_SERVICE_ROLE_KEY, GOOGLE_SA_EMAIL and GOOGLE_SA_PRIVATE_KEY.

# One run at a time, so two never add the same job
exec 9>"$HOME/.recruitscout-sheets.lock"
flock -n 9 || exit 0

exec timeout 300 docker run --rm \
    --env-file "$HOME/recruitscout-sheets.env" -e DRY_RUN -e JOBS_PER_CLIENT \
    -v "$HOME/RecruitScout-Master/scripts/sheets-sync.mjs:/sheets-sync.mjs:ro" \
    node:22-alpine node /sheets-sync.mjs
