# Phase 3 smoke report (smoke-16)

> Run directories under `edubench-env/runs/smoke/` are local artifacts and are not committed. Regenerate this file with `node edubench-env/scripts/smoke/build-report.mjs`.

Per the plan: exit gate is complete coverage, 0 errored, and an effective submission rate of 100%.
Repair rounds are allowed; the repair column attributes where they were needed.

| Model | Thinking | Planned | Completed | Errored | Effective submission | First-turn compliance | Repaired | Repair kinds | Accuracy | Max output tokens | Gate |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| qwen3.5-2b | off | 16 | 16 | 0 | 75.0% | 0.0% | 11 | no_tool_call:9 length:6 | 50.0% | 98966 | FAIL |
| qwen3.5-2b | high | 16 | 16 | 0 | 75.0% | 0.0% | 8 | no_tool_call:4 length:8 | 62.5% | 98968 | FAIL |
| qwen3.5-4b | off | 16 | 16 | 0 | 100.0% | 0.0% | 2 | no_tool_call:1 length:1 | 87.5% | 9361 | PASS |
| qwen3.5-4b | high | 16 | 16 | 0 | 100.0% | 6.3% | 4 | no_tool_call:1 length:3 | 100.0% | 31951 | PASS |
| minicpm-v-4.7-1b | off | 16 | 16 | 0 | 81.3% | 0.0% | 12 | no_tool_call:12 length:3 | 18.8% | 14650 | FAIL |
| minicpm-v-4.7-1b | high | 16 | 16 | 0 | 87.5% | 0.0% | 13 | no_tool_call:12 invalid_choice_labels:1 length:2 | 12.5% | 12366 | FAIL |
| lfm3-vl-2b | off | 16 | 16 | 0 | 100.0% | 93.8% | 1 | no_tool_call:1 | 56.3% | 3976 | PASS |
| lfm3-vl-2b | high | 16 | 16 | 0 | 100.0% | 31.3% | 11 | no_tool_call:10 length:1 | 81.3% | 17974 | PASS |

First-turn compliance counts only trials answered on one inference with no visible answer text and one submission.
With thinking off the benchmark prompt invites a short derivation in the reply, so a 0% first-turn rate with a 100% effective submission rate means repair worked, not that answers were lost.

## Per-model evidence

### qwen3.5-2b

- Config: edubench-env/config/agent-dirs/qwen3.5-2b/models.json
- Runs: `off` edubench-env/runs/smoke/qwen3.5-2b/off/run-KDK4s4; `high` edubench-env/runs/smoke/qwen3.5-2b/high/run-V3DR2k
- Context: 49152 tokens; template mentions tools: true
- Turn histogram: off {"1":1,"2":9,"3":6}; high {"1":4,"2":2,"3":10}
- Thinking evidence: off cotCharCoverage 0.0%, reportedReasoningTrials 0/16; high cotCharCoverage 100.0%, reportedReasoningTrials 0/16

### qwen3.5-4b

- Config: edubench-env/config/agent-dirs/qwen3.5-4b/models.json
- Runs: `off` edubench-env/runs/smoke/qwen3.5-4b/off/run-2nxFnv; `high` edubench-env/runs/smoke/qwen3.5-4b/high/run-apCudm
- Context: 32768 tokens; template mentions tools: true
- Turn histogram: off {"1":14,"2":1,"3":1}; high {"1":12,"2":1,"3":3}
- Thinking evidence: off cotCharCoverage 0.0%, reportedReasoningTrials 0/16; high cotCharCoverage 100.0%, reportedReasoningTrials 0/16

### minicpm-v-4.7-1b

- Config: edubench-env/config/agent-dirs/minicpm-v-4.7-1b/models.json
- Runs: `off` edubench-env/runs/smoke/minicpm-v-4.7-1b/off/run-XzwGJt; `high` edubench-env/runs/smoke/minicpm-v-4.7-1b/high/run-jcZrGJ
- Context: 49152 tokens; template mentions tools: true
- Turn histogram: off {"1":1,"2":9,"3":6}; high {"1":1,"2":13,"3":2}
- Thinking evidence: off cotCharCoverage 0.0%, reportedReasoningTrials 0/16; high cotCharCoverage 0.0%, reportedReasoningTrials 0/16

### lfm3-vl-2b

- Config: edubench-env/config/agent-dirs/lfm3-vl-2b/models.json
- Runs: `off` edubench-env/runs/smoke/lfm3-vl-2b/off/run-JPzKsR; `high` edubench-env/runs/smoke/lfm3-vl-2b/high/run-yCJ5yg
- Context: unknown tokens; template mentions tools: null
- Turn histogram: off {"1":15,"2":1}; high {"1":5,"2":10,"3":1}
- Thinking evidence: off cotCharCoverage 0.0%, reportedReasoningTrials 0/16; high cotCharCoverage 100.0%, reportedReasoningTrials 0/16

## Reproduction commands

```powershell
cd <repo-root>
node edubench-env/scripts/smoke/gen-configs.mjs
pwsh edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking off
pwsh edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking high
node edubench-env/scripts/smoke/audit-run.mjs edubench-env/runs/smoke/qwen3.5-4b/off/run-XXXXXX
```

## Full-eval commands for the next phase

```powershell
# Windows node entry, per model and batch
cd pi-1.6.0
node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts run `
  --dataset ../data/高考数学题库/questions.jsonl --provider local-llamacpp --model <model-id> `
  --agent-dir ../edubench-env/config/agent-dirs/<model-key> `
  --thinking <off|high> --concurrency 1 --out ../results/<model-key>/01-full
```

```bash
# Linux / Colab entry with vLLM or SGLang behind the same OpenAI-compatible API
./packages/edubench/bin/edubench run \
  --dataset ../data/高考数学题库/questions.jsonl --provider <provider> --model <model-id> \
  --agent-dir <agent-dir> --thinking <off|high> --concurrency 4 --out <run-parent>
```

