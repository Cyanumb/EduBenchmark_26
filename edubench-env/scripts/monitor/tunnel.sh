#!/bin/bash
LOG=/Users/elecore/ClassExp/shixun/midResearch/work/monitor/tunnel.log
PIDF=/Users/elecore/ClassExp/shixun/midResearch/work/monitor/tunnel.pid
while true; do
  if ! curl -sf -m 3 http://127.0.0.1:8000/v1/models >/dev/null 2>&1; then
    [ -f "$PIDF" ] && kill "$(cat $PIDF)" 2>/dev/null
    ssh -N -o BatchMode=yes -o ServerAliveInterval=10 -o ServerAliveCountMax=3 \
        -o ExitOnForwardFailure=yes \
        -L 8000:127.0.0.1:8000 -L 8001:127.0.0.1:8001 edubench-colab >>"$LOG" 2>&1 &
    echo $! > "$PIDF"
    echo "[$(date '+%F %T')] restart forward pid=$(cat $PIDF)" >> "$LOG"
    sleep 8
  fi
  sleep 10
done
