#!/bin/bash
W=/Users/elecore/ClassExp/shixun/midResearch/work
LOG=$W/monitor/breaker.log
count_errors(){
  python3 - <<'PY'
import glob
n=0
for p in glob.glob('/Users/elecore/ClassExp/shixun/midResearch/work/runs/*/*/run-*/trials.jsonl'):
    if '.lock' in p: continue
    try:
        for l in open(p):
            if '"status": "error"' in l or '"status":"error"' in l: n+=1
    except Exception: pass
print(n)
PY
}
down=0
while true; do
  a=$(count_errors); a8=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:8000/v1/models); a1=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:8001/v1/models); if [ "$a8" = "200" ] || [ "$a1" = "200" ]; then api=200; else api=000; fi
  sleep 15
  b=$(count_errors); d=$((b-a))
  [ "$api" != "200" ] && down=$((down+1)) || down=0
  echo "[$(date '+%F %T')] errors=$b d15=$d api=$api down=$down" >> "$LOG"
  if [ "$d" -ge 6 ] || [ "$down" -ge 3 ]; then
    echo "[$(date '+%F %T')] BREAKER trip d15=$d api=$api down=$down" >> "$LOG"
    pkill -f "edubench run"
    sleep 45
  fi
done
