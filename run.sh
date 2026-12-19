#!/bin/bash
# orry runner — modelled on ~/apps/nectic/run.sh
cd /home/aarav/apps/orry || exit 1
export ORRY_DB_PATH=/home/aarav/apps/orry/data/rivet.db
child=""
on_signal() {
  # Forward the stop to bun so it can drain in-flight answers instead of dying mid-reply.
  if [ -n "$child" ]; then kill -TERM "$child" 2>/dev/null; wait "$child" 2>/dev/null; fi
  exit 0
}
trap on_signal TERM HUP INT
while true; do
  echo "[$(date -Is)] orry starting" >> /home/aarav/apps/orry/orry.log
  /usr/local/bin/bun index.ts >> /home/aarav/apps/orry/orry.log 2>&1 &
  child=$!
  wait "$child"
  code=$?
  echo "[$(date -Is)] orry exited code=$code; restart in 5s" >> /home/aarav/apps/orry/orry.log
  sleep 5
done