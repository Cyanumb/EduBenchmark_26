#!/bin/bash
W=/Users/elecore/ClassExp/shixun/midResearch/work
A=$W/archive
mkdir -p "$A"
while true; do
  ts=$(date '+%Y%m%d-%H%M%S')
  d="$A/$ts"; mkdir -p "$d"
  for p in $W/runs/*/*/run-*/trials.jsonl; do
    [ -f "$p" ] || continue
    tag=$(echo "$p" | sed "s|$W/runs/||; s|/run-.*||; s|/|_|g")
    cp "$p" "$d/$tag.trials.jsonl" 2>/dev/null
    rp="$(dirname "$p")/report.json"
    [ -f "$rp" ] && cp "$rp" "$d/$tag.report.json" 2>/dev/null
  done
  cp -f $W/logs/*.log "$d/" 2>/dev/null
  ls -1dt "$A"/*/ | tail -n +41 | xargs -I{} rm -rf {} 2>/dev/null
  sleep 120
done
