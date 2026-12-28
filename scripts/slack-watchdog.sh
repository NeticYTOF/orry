#!/bin/bash
# Slack-connection watchdog for Orry.
# The bot can be alive and deaf at once: bun keeps running after its Socket Mode
# websocket goes away (seen 2026-12-28, five hours of silence). run.sh only restarts
# on exit and keeper.sh only checks the tmux session exists, so nothing recovers.
# This checks for an established connection to Slack and kills the process after two
# consecutive misses, which lets run.sh start it again. Silent when healthy.
set -u
pid=$(pgrep -f '^/usr/local/bin/bun index.ts$' | head -1)
[ -z "$pid" ] && exit 0
state=/home/aarav/.orry-slack-watchdog-miss
conn=$(ss -tnp 2>/dev/null | grep "pid=$pid," | grep -c ESTAB)
if [ "${conn:-0}" -gt 0 ]; then
  rm -f "$state"
  exit 0
fi
misses=$(cat "$state" 2>/dev/null || echo 0)
misses=$((misses + 1))
if [ "$misses" -ge 2 ]; then
  echo "[$(date -Is)] slack watchdog: no established Slack connection on $misses consecutive checks; killing $pid for a restart" >> /home/aarav/apps/orry/orry.log
  rm -f "$state"
  kill -9 "$pid"
else
  echo "$misses" > "$state"
fi
exit 0
