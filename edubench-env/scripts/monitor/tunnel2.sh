#!/bin/bash
LOG=/Users/elecore/ClassExp/shixun/midResearch/work/monitor/tunnel.log
while true; do
  if ! curl -sf -m 5 http://127.0.0.1:8001/v1/models >/dev/null 2>&1 && \
     ! curl -sf -m 5 http://127.0.0.1:8000/v1/models >/dev/null 2>&1; then
    echo "[$(date '+%F %T')] rebuild tunnel" >> "$LOG"
    pkill -f "ssh -N -L 8000" 2>/dev/null
    ssh -O exit edubench-colab >/dev/null 2>&1
    pkill -f "colab ssh --proxy-mode" 2>/dev/null
    rm -f ~/.ssh/cm-edubench-* 2>/dev/null
    sleep 3
    ssh -o BatchMode=yes -o ConnectTimeout=30 edubench-colab 'true' >/dev/null 2>&1
    ssh -f -N -L 8000:127.0.0.1:8000 -L 8001:127.0.0.1:8001 edubench-colab >/dev/null 2>&1
    sleep 5
    echo "[$(date '+%F %T')] after rebuild 8000=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8000/v1/models) 8001=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8001/v1/models)" >> "$LOG"
  fi
  sleep 15
done
