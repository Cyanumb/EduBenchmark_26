# smoke-16 local loop (llama.cpp)

Scripts that produced the 2026-11-27 smoke-16 results for four models on a Windows laptop (RTX 4060 8 GiB) with local llama.cpp servers. They are archived as runnable tooling; raw run directories, sessions, and model weights are not committed.

## Expected layout

```text
<repo-root>/
  pi-1.6.0/                                  # this checkout
  EduBench_Math.zip                          # committed dataset archive
  data/高考数学题库/                          # unzip EduBench_Math.zip -d data
  models/<model-key>/<weights>.gguf          # downloaded weights (layout below)
  runtime/llama-b11669/bin/llama-server.exe  # or set LLAMA_SERVER_B11669
  runtime/llama-b12088/llama-server.exe      # or set LLAMA_SERVER_B12088
  edubench-env/
    config/agent-dirs/<model-key>/models.json
    scripts/smoke/                           # this directory
    reports/                                 # committed results and evidence
    runs/, logs/                             # local artifacts, gitignored
```

`serve.ps1` resolves the repo root from its own location and reads `LLAMA_RUNTIME_ROOT` (default `<repo>/runtime`), `LLAMA_SERVER_B11669`, and `LLAMA_SERVER_B12088`. Model files are expected under `<repo>/models/<dir>/`.

## Models and servers

| Key | Port | ctx | maxTokens | llama.cpp | Weights dir / files | Hugging Face repo |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `qwen3.5-2b` | 19101 | 49152 | 12288 | b11669 | `qwen3.5-2b/Qwen3.5-2B-Q4_K_M.gguf` + `mmproj-F16.gguf` | `unsloth/Qwen3.5-2B-GGUF` |
| `qwen3.5-4b` | 19102 | 32768 | 12288 | b11669 | `qwen3.5-4b/Qwen3.5-4B-Q4_K_M.gguf` + `mmproj-F16.gguf` | `unsloth/Qwen3.5-4B-GGUF` |
| `minicpm-v-4.7-1b` | 19103 | 49152 | 12288 | b11669 | `minicpm-v-4.7-1b/MiniCPM-V-4_7-1B-Q4_K_M.gguf` + `mmproj-model-f16.gguf` | `openbmb/MiniCPM-V-4.7-1B-gguf` |
| `lfm3-vl-2b` | 19104 | 49152 | 12288 | b12088 | `lfm3-vl-2b/LFM3-VL-2B-Q4_K_M.gguf` + `mmproj-LFM3-VL-2B-F16.gguf` | `LiquidAI/LFM3-VL-2B-GGUF` |

SHA256 values and the exact launch commands are in `edubench-env/reports/smoke-deployment-manifest.json`. LFM3 does not load on b11669 (`unknown model architecture: 'lfm3'`). b12088 needs the CUDA runtime DLLs from the b11669 build (`cublas64_12.dll`, `cublasLt64_12.dll`, `cudart64_12.dll`) copied beside `llama-server.exe`.

## Run one smoke

```powershell
cd <repo-root>/pi-1.6.0
npm ci --ignore-scripts
npm run hydrate:model-data

# extract the bank and copy the probe set next to questions.jsonl so image paths resolve
cd <repo-root>
unzip EduBench_Math.zip -d data
Copy-Item edubench-env/config/smoke-16.jsonl data/高考数学题库/smoke-16.jsonl

node edubench-env/scripts/smoke/gen-configs.mjs

pwsh -NoProfile -File edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking off
pwsh -NoProfile -File edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking high
```

`smoke.ps1` starts the model server, calls `/props`, runs the real CLI against `data/高考数学题库/smoke-16.jsonl` with `--no-shuffle --concurrency 1`, prints the `check-report.mjs` gate, and stops the server. Run directories land in `edubench-env/runs/smoke/<model>/<thinking>/run-*`; server and probe logs land in `edubench-env/logs/smoke/`. `-Resume` continues the newest run in that directory.

## Scripts

| File | Purpose |
| --- | --- |
| `gen-configs.mjs` | Writes the four `edubench-env/config/agent-dirs/<model>/models.json` files |
| `serve.ps1` | Starts, stops, probes (`/props`, `/v1/models`), or reports status of one llama-server; kills only its recorded PID |
| `smoke.ps1` | Drives one model + thinking level, runs the exit gate, appends to `smoke-results.jsonl` |
| `check-report.mjs` | Gate summary from a `report.json` (complete coverage, 0 errored/missing, effective submission 100%) |
| `audit-run.mjs` | Per-run invariants and thinking/turn statistics |
| `build-report.mjs` | Regenerates `edubench-env/reports/smoke-16-summary.md` and `smoke-16-metrics.json` from local runs |
| `gen-manifest.mjs` | Regenerates `smoke-deployment-manifest.json` from weights manifests, probes, and metrics |
| `recording-proxy.mjs` | Recording forward proxy used for the image-payload proof |
| `image-proof.ps1` | Runs one image question through `recording-proxy.mjs`, counts `image_url` parts and bytes |
| `make-image-probe.mjs` | Copies one smoke-16 question into a one-line dataset for the image proof |
| `make-smoke16.mjs` | Rebuilds `smoke-16.jsonl` and its manifest from the bank (`--bank`, `--check`) |
| `rescue-score.mjs` | Supplementary scoring of trials that lost their tool submission (see below) |
| `rescue-summary.mjs` | Aggregates `rescue.json` across runs into `reports/rescue-scoring.md` / `rescue-results.json` |

## Supplementary scoring

`rescue-score.mjs` reads one run directory and its saved sessions. It never scans free prose:

1. `normalized-tool`: the model did call `submit_answer` with option text or `A. text`; each entry is mapped to a label deterministically. A single-choice question with anything other than exactly one label is not a usable answer.
2. `text-protocol`: otherwise the same question (images included) is asked once more with thinking off, and only a single line `FINAL_ANSWER: ["A"]` is accepted.
3. Anything else is recorded as unanswered and scored 0.

It imports the grader and system prompt from `pi-1.6.0`, so run it from the Pi root with the source resolver:

```powershell
cd <repo-root>/pi-1.6.0
node --import ./packages/coding-agent/src/experimental/source-resolver.ts ../edubench-env/scripts/smoke/rescue-score.mjs `
  --run ../edubench-env/runs/smoke/qwen3.5-2b/off/run-XXXXXX --base-url http://127.0.0.1:19101 --max-tokens 16384
```

Start the model server first (`serve.ps1 -Model <model> -Action start`). Then `node edubench-env/scripts/smoke/rescue-summary.mjs` refreshes the aggregate.

## Known limits (from the 2026-11-27 runs)

- llama.cpp b11669 and b12088 both ignore `tool_choice: "required"` when a message `content` is an array instead of a plain string (any image question, and even text-only arrays). Image questions can only rely on a voluntary tool call; `edubench-env/reports/smoke-evidence/llamacpp-tool-choice.md` has the probe.
- MiniCPM-V 4.7 1B parses the tool call but fills `selected_choices` with option text, or writes prose without calling. Its reasoning channel is not separated (`cotCharLength` is 0 in high mode).
- Small models use a 49k context to leave room for repair turns; Qwen3.5-4B stays at 32k. `maxTokens` is 12288 for both thinking modes; a `length` repair doubles the next request's budget and drops the truncated turn from the request context.
