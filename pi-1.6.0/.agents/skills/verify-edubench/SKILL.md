---
name: verify-edubench
description: Verify the EduBench CLI against an isolated OpenAI-compatible model fixture. Use for dataset validation, interrupted runs and resume, report regeneration, model comparison, thinking levels, or concurrency claims that need evidence from the real CLI.
---

# Verify EduBench

Drive the real EduBench CLI. The driver starts its own loopback model provider, so a proof needs no GPU, no model weights, and no external network.

Run every command from the Pi source root, the directory that holds `pi-test.sh`. Require Node 22.19 or later.

The CLI entry, referred to below as `<edubench>`:

```text
POSIX    ./packages/edubench/bin/edubench
Windows  node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts
```

Windows cannot exec the POSIX launcher, so both lines reach the same `packages/edubench/src/cli.ts`. The driver picks the right one per platform and records the argv it used.

## Launch

```bash
node .agents/skills/verify-edubench/scripts/verify.mjs live
```

Install workspace dependencies once per checkout with `npm ci --ignore-scripts`. The fixture writes its own `models.json`, so `npm run hydrate:model-data` stays out of this path.

Ready means the console printed `fixture | Bound to private loopback ports with synthetic credentials.` At that line both providers listen on OS-assigned loopback ports and each fixture's model config is on disk. A failure before it is a launch defect, and the assertion prints that command's stderr and exit code.

The driver waits up to 10 s for the CLI to print `Run directory` and up to 10 s more for the first trial row to appear. Each command gets a 30 s ceiling, after which the driver kills it.

## Doctor

```bash
node .agents/skills/verify-edubench/scripts/verify.mjs doctor
```

Require `PASS | EduBench doctor` and exit code 0. The doctor refuses a Node older than 22.19, runs `--help` through the launch entry, and asserts that `validate`, `run`, `report`, and `compare` are advertised. It writes nothing. Run it first whenever a drive looks wrong.

## Drive

| Mode | What it drives |
| --- | --- |
| `live` | Validate plus quarantine, an owned run stopped mid-request, resume, a second model, report regeneration, and compare. |
| `perf` | Concurrency 1 against 4 on 40 trials, five paired runs, fixed 50 ms provider delay. |
| `all` | Both journeys. |

Add `--out <new-directory>` to place evidence elsewhere. The parent directory must already exist and the target must not. The default is a fresh `.artifacts/verify-edubench/run-<id>` per run, and each run gets its own scratch home, so two drives do not collide.

Read [features/README.md](features/README.md) before substituting a dataset or calling the CLI by hand. A drive is done when the script prints `PASS | EduBench <mode>` and exits 0.

## Evidence

The driver writes every receipt next to the run it describes.

- `commands.jsonl` holds one row per CLI command with `args`, `code`, `signal`, `stdout`, `stderr`, and `milliseconds`. `<label>.stdout.txt` and `<label>.stderr.txt` repeat the streams.
- `<evidence>/model-a/run-*/` and `model-b/run-*/` hold the run directories: `trials.jsonl`, `sessions/<trialId>.jsonl`, `report.json`, `report.md`, `protocol.json`, `dataset-source.json`, `dataset-assets/`, and `quarantine.jsonl`.
- `live-wire.json` holds the provider requests the fixture recorded. `interrupted-trials.json`, `comparison.md`, `throughput-results.json`, and `throughput-wire.json` hold the mode-specific reasoning.
- `fixture.json`, `problem.png`, and `validation/quarantine.jsonl` hold the inputs.

Proof standards:

- Use documented flags only. The driver mocks exactly one boundary, the provider's `POST /v1/chat/completions`, which is where every real model sits too.
- Claim only what a receipt shows. An exit code, a `PASS` line, or a console message on its own proves nothing.
- Check the visible state against the side effect. Rows in `trials.jsonl`, files in `sessions/`, report bytes, and the provider request count are the evidence. A trial that claims a submission needs its `sessions/<trialId>.jsonl` and its wire request.
- Read `report --run-dir` and `compare` as no-inference commands, and prove it by the unchanged provider request count rather than by their output.
- For concurrency, the claim is the wire interval, first full request body to last initial response write. Each pair must reach 2.0x and the median 2.5x. Wall time also carries Node startup and report writes, which is why it reads lower. Four drives on this checkout on 2026-11-27 ranged from 3.44x to 3.63x median wire against 1.68x to 1.76x median wall. Report which interval you measured.

## Cleanup

The driver removes its scratch home and temp directories, closes the providers it started, and kills only its own subprocess groups. On Windows it targets its own PID with `taskkill /pid <pid> /t /f`; elsewhere it sends `SIGKILL` to the process group it created. It never matches on process name.

Evidence survives the teardown. After a drive, read `cleanup.json` and confirm both fields, `scratchRemoved` naming the deleted temp directory and `providersClosed` counting the fixtures. Then open the proof files listed above. A cleanup that removes the proof fails the drive.

For a manual CLI attempt that hung, kill the exact PID you started and delete only the scratch you created. Leave `.artifacts/verify-edubench/run-*` intact.

## Helpers

- [scripts/verify.mjs](scripts/verify.mjs) owns the fixture lifecycle and the evidence tree. Invoke it as `node .agents/skills/verify-edubench/scripts/verify.mjs <doctor|live|perf|all> [--out <new-directory>]`. It reruns safely, because each run either creates a new evidence directory or writes into the one you name.
