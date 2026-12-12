#!/bin/bash
W=/Users/elecore/ClassExp/shixun/midResearch/work
LOG=$W/monitor/stall.log
prev=-1; same=0
while true; do
  n=$(python3 - <<'PY'
import json,glob,os
W='/Users/elecore/ClassExp/shixun/midResearch/work'
n=0
for p in glob.glob(W+'/runs/*/*/run-*/trials.jsonl'):
    if '.lock' in p: continue
    try:
        for l in open(p):
            if '"status": "completed"' in l or '"status":"completed"' in l: n+=1
    except Exception: pass
print(n)
PY
)
  if [ "$n" = "$prev" ]; then same=$((same+1)); else same=0; fi
  proc=$(pgrep -f "cli.ts run" | wc -l | tr -d ' ')
  echo "[$(date '+%F %T')] completed=$n unchanged=${same}x5min run_proc=$proc" >> "$LOG"
  if [ "$same" -ge 2 ] && [ "$proc" = "0" ]; then
    echo "[$(date '+%F %T')] ALERT stall: no progress and no run process" >> "$LOG"
  fi
  prev=$n
  sleep 300
done
