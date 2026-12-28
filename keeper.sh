#!/bin/bash
# orry keeper - modelled on ~/apps/nectic/keeper.sh (NOT in crontab yet)
cd /home/aarav/apps/orry || exit 0
[ -f .env ] || exit 0
if ! tmux has-session -t orry 2>/dev/null; then
  # ulimit -c 0: a bun abort wrote a ~600MB core each time and filled the 40G home to 94%.
  tmux new-session -d -s orry "ulimit -c 0; exec /home/aarav/apps/orry/run.sh"
fi
