#!/bin/bash
W=/Users/elecore/ClassExp/shixun/midResearch/work
RUN=$(ls -d $W/runs/sensenova/01-full/run-* 2>/dev/null | head -1)
echo "== $(date '+%F %T') =="
if [ -n "$RUN" ]; then
  python3 - "$RUN" <<'PY'
import json,sys,os
run=sys.argv[1]; p=os.path.join(run,'trials.jsonl')
rows=[]
if os.path.exists(p):
    for line in open(p,encoding='utf-8'):
        line=line.strip()
        if not line.endswith('}'): continue
        try: rows.append(json.loads(line))
        except: pass
seen={}
for r in rows: seen[r.get('trialKey')]=r
vals=list(seen.values())
comp=[r for r in vals if r.get('status')=='completed']
err=[r for r in vals if r.get('status')=='error']
fc=[r for r in comp if r.get('formatCompliant') is False]
print(f"trials={len(vals)} completed={len(comp)} error={len(err)} formatFail={len(fc)} score1={sum(1 for r in comp if r.get('score')==1)}")
if err: print("last_error:",err[-1].get('error'))
PY
else echo "no run dir"; fi
echo "--- gpu/api ---"; tail -1 $W/monitor/heartbeat.log
echo "--- vllm install ---"; ssh -o BatchMode=yes -o ConnectTimeout=10 edubench-colab 'tail -c 300 /content/logs_vllm.log' 2>/dev/null | tail -4
