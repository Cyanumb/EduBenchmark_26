#!/bin/bash
W=/Users/elecore/ClassExp/shixun/midResearch/work/monitor
LOG=$W/heartbeat.log
fails=0
while true; do
  ts=$(date '+%F %T')
  a=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:8000/v1/models 2>/dev/null)
  b=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:8001/v1/models 2>/dev/null)
  out=$(ssh -o BatchMode=yes -o ConnectTimeout=15 edubench-colab 'nvidia-smi --query-gpu=memory.used,utilization.gpu,temperature.gpu --format=csv,noheader' 2>&1)
  if echo "$out" | grep -q "MiB"; then
    fails=0
    echo "[$ts] OK gpu=$(echo $out) api8000=$a api8001=$b" >> "$LOG"
  else
    fails=$((fails+1))
    echo "[$ts] SSHFAIL($fails) $(echo "$out" | tail -1)" >> "$LOG"
    [ "$fails" -ge 3 ] && echo "[$ts] ALERT session-unreachable" >> "$LOG"
  fi
  sleep 60
done
