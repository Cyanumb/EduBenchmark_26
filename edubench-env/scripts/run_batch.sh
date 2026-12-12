#!/bin/bash
set -u
PACK=/Users/elecore/ClassExp/shixun/midResearch/pack/EduBench-Team-Pack-2026-11-23-variants
WORK=/Users/elecore/ClassExp/shixun/midResearch/work
MARKET=${1:?model key}; PROVIDER=${2:?provider}; MODEL=${3:?model id}
CONC=${4:-12}; THINK=${5:-off}; TAG=${6:-01-full}
DATASET="$PACK/题库/questions.jsonl"
OUT="$WORK/runs/$MARKET/$TAG"
AGENT="$WORK/agent-dirs/$MARKET"
LOG="$WORK/logs/$MARKET-$TAG.log"
cd "$PACK/pi-1.6.0" || exit 1
: > "$LOG"
for attempt in $(seq 1 12); do
  # wait until the model API is reachable before starting an attempt
  for i in $(seq 1 120); do
    c=$(curl -s -m 3 -o /dev/null -w "%{http_code}" "$( [ "$MARKET" = "sensenova" -o "$MARKET" = "sensenova-high" ] && echo http://127.0.0.1:8000 || echo http://127.0.0.1:8001 )/v1/models")
    [ "$c" = "200" ] && break
    echo "[$(date '+%F %T')] waiting for api ($c)" >> "$LOG"
    sleep 15
  done
  RUN=$(ls -d "$OUT"/run-* 2>/dev/null | head -1)
  if [ -z "$RUN" ]; then
    echo "[$(date '+%F %T')] attempt $attempt: start fresh" >> "$LOG"
    ./packages/edubench/bin/edubench run --dataset "$DATASET" --provider "$PROVIDER" --model "$MODEL" \
      --agent-dir "$AGENT" --no-shuffle --thinking "$THINK" --concurrency "$CONC" --out "$OUT" >> "$LOG" 2>&1
  else
    echo "[$(date '+%F %T')] attempt $attempt: resume $RUN" >> "$LOG"
    ./packages/edubench/bin/edubench run --dataset "$DATASET" --provider "$PROVIDER" --model "$MODEL" \
      --agent-dir "$AGENT" --concurrency "$CONC" --resume "$RUN" >> "$LOG" 2>&1
  fi
  RC=$?
  RUN=$(ls -d "$OUT"/run-* 2>/dev/null | head -1)
  if [ -z "$RUN" ]; then echo "[$(date '+%F %T')] no run dir, rc=$RC" >> "$LOG"; sleep 30; continue; fi
  DONE=$(python3 -c "
import json,sys
try:
  r=json.load(open('$RUN/report.json'))['coverage']
  print('1' if r.get('complete') else '0', r)
except Exception as e: print('0', 'no-report', e)
")
  echo "[$(date '+%F %T')] rc=$RC coverage=$DONE" >> "$LOG"
  case "$DONE" in 1\ *) echo "COMPLETE $RUN" >> "$LOG"; exit 0;; esac
  sleep 20
done
echo "GAVEUP" >> "$LOG"; exit 1
