---
name: verify-edubench
description: Verify the EduBench CLI against isolated OpenAI-compatible model fixtures. Use for dataset validation, interrupted runs, report regeneration, model comparisons, or concurrency checks that require evidence from the real CLI.
---

# Verify EduBench

Use the checkout's `./packages/edubench/bin/edubench`. Read the [feature map](features/README.md) to pick the verification journey.

## Launch

Run from the Pi source root. Use Node 22.19 or later. Install the workspace dependencies with `npm ci --ignore-scripts` and hydrate Pi's model data with `npm run hydrate:model-data` if they are missing.

```bash
node .agents/skills/verify-edubench/scripts/verify.mjs live
```

EduBench starts one process per command. The verification script creates a scratch home and a model config for each disposable fixture. It binds the models to OS-assigned ports on `127.0.0.1`. The script prints `fixture | Bound to private loopback ports` when both are listening and their configurations are in place. If your sandbox denies loopback binding, request permission for this isolated verification run through the host.

## Doctor

```bash
node .agents/skills/verify-edubench/scripts/verify.mjs doctor
```

Require `PASS | EduBench doctor`. The doctor checks `--help` through the actual shell launcher in a scratch environment. For live or performance checks the driver repeats the doctor and confirms readiness through the fixture bind and the first recorded request.

## Drive

| Mode | What it drives |
| --- | --- |
| `live` | Validate the input and its quarantine, stop an owned run mid-request, resume, run a second model, regenerate reports and compare. |
| `perf` | Compare concurrency 1 and 4 on 40 trials, five paired runs with a fixed 50 ms model-fixture delay. |
| `all` | Run both journeys. |

Each mode accepts `--out <new-directory>` to put evidence in a chosen directory. The parent directory must exist. The default evidence path is `.artifacts/verify-edubench/run-*` under the checkout. Read the feature entry before substituting a local dataset or picking individual CLI commands.

## Evidence

Record the real CLI command, stdout, stderr, exit status, and persistent effects. The driver saves them in `commands.jsonl` and command-specific text logs. Inspect `trials.jsonl`, native Pi sessions, reports, and recorded HTTP request bodies. Use the request log to show which operations called the mock provider and which completed without inference. The driver supplies synthetic datasets and mocks only the provider HTTP boundary. Use your terminal recorder for requested screenshots or video, and keep those files alongside the run receipts.

## Cleanup

The driver tears down the loopback fixtures, kills only its own outstanding subprocess groups, and removes its temporary home and model configs. It preserves evidence in the selected output directory. After a successful drive, check `cleanup.json` and verify that the named evidence remains readable.

## Helpers

- [scripts/verify.mjs](scripts/verify.mjs) runs the real CLI and owns the fixture lifecycle. Invoke it with `node .agents/skills/verify-edubench/scripts/verify.mjs <doctor|live|perf|all>`.
