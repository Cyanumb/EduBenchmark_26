# Measure concurrency

## Sub-features

- Limit concurrent inferences with `--concurrency` on a new run or a resume.
- Keep one identity, one result, and one session per planned trial.

## How to get to it (user POV)

Use `<edubench> run --concurrency 4` with the usual dataset and model flags. `<edubench>` is the platform entry defined in the skill's Launch section.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs perf`. Each run evaluates 40 trials with a 50 ms response delay. The driver alternates which concurrency level goes first across five pairs. It checks every score, 40 provider requests, 40 distinct trial keys, 40 distinct sessions, and complete report coverage in each run.

Read `throughput-results.json` for the raw pairs. Require a median wire ratio of at least 2.5x and every pair at or above 2.0x. Four drives on 2026-11-27 ranged from 3.44x to 3.63x median wire with pairs from 3.07x to 4.13x, and 1.68x to 1.76x median wall.

## Gotchas

State the interval you measured. The wire interval runs from the first full request body to the last initial response write. Wall time also carries Node startup, setup, and the final report write, which is why wall reads near 1.7x while wire reads near 3.5x. Both come from `throughput-results.json`, and neither one alone proves the concurrency limit.
