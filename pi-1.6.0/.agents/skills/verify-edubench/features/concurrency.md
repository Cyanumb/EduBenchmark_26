# Measure concurrency

## Sub-features

- Limit concurrent inferences with the `--concurrency` run option.
- Keep one identity, result, and session per planned trial.

## How to get to it (user POV)

Use `./packages/edubench/bin/edubench run --concurrency 4` with the usual dataset and model flags.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs perf`. Each run evaluates 40 trials with a 50 ms response delay. The driver alternates which concurrency level runs first in each of five pairs. It checks all saved scores, 40 provider requests, 40 distinct trial keys and sessions, and complete report coverage in each run. Inspect `throughput-results.json` for the raw pair timings. Require a median throughput ratio of at least 2.5× and each pair at or above 2.0×.

## Gotchas

The throughput interval starts at the first full request body and ends at the last initial response write. The subprocess wall time also includes Node startup, setup, and final report writes. Keep these measurements separate when judging the speedup.
