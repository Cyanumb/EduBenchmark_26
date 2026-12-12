#!/bin/bash
W=/Users/elecore/ClassExp/shixun/midResearch/work
LOG=$W/monitor/deadline.log
deadline=$(python3 -c "
import datetime
now=datetime.datetime.now()
d=now.replace(hour=7,minute=30,second=0,microsecond=0)
if d<=now: d+=datetime.timedelta(days=1)
print(int(d.timestamp()))")
echo "[$(date '+%F %T')] deadline set to $(date -r $deadline '+%F %T')" >> "$LOG"
while true; do
  now=$(date +%s)
  if [ "$now" -ge "$deadline" ]; then
    echo "[$(date '+%F %T')] DEADLINE reached, stopping runs" >> "$LOG"
    pkill -f "run_batch.sh sensenova-high"; pkill -f "cli.ts run"
    break
  fi
  sleep 60
done
