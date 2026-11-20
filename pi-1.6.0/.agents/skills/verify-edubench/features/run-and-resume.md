# Run and resume inference

## Sub-features

- Run single-choice, multiple-choice, image, and linked variant trials.
- Restore work after a process interruption and skip persisted trials.
- Refuse to resume when protocol inputs change.
- Monitor active and completed trials in an interactive terminal.

## How to get to it (user POV)

Run `./packages/edubench/bin/edubench run --dataset <file> --provider <provider> --model <model> --agent-dir <config-directory> --out <output-directory>`. Repeat with `--resume <run-directory>` to continue the saved run.

Add `--tui` in a terminal to monitor either run.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs live`. The driver waits for the first trial to appear in `trials.jsonl` and the next request to reach model A, then sends SIGKILL to that verification subprocess group. Check `resume.stdout.txt` for nine pending and one completed trial before resume. Inspect `interrupted-trials.json`, the final `trials.jsonl` and the matching `sessions/*.jsonl` files. The first persisted trial and transcript must survive unchanged. Each run should end with ten unique trial keys and ten distinct native sessions.

Use `live-wire.json` to confirm every completed trial used one request and forwarded the fixture PNG bytes where applicable. Model B attempts one unavailable bash call, which Pi records as a tool error and EduBench scores as noncompliant. Repeating resume with the same protocol sends no model request. Changing the shuffle seeds fails before inference.

For the live view, launch the CLI with `--tui` in a private tmux session with a delayed local fixture. Capture the pane while trials are active and after results reach the journal. Send `e` to find a persisted error and use the arrow keys to inspect a different row. Resize the window and confirm progress and the controls remain visible. Send `q` before completion and verify the remaining trials are written. In a separate run, interrupt with `Ctrl+C` and confirm the terminal is restored and persisted results can be resumed.

## Gotchas

A request interrupted before its result was persisted can be retried on resume. The fixture deliberately waits while that request is in flight. Allow the stale run lock to expire after the interruption.
