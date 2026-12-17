# Run and resume inference

## Sub-features

- Run single-choice, multiple-choice, image, linked variant, and shuffled trials.
- Allow up to three inferences per trial: one answer attempt plus two repair rounds.
- Repair a missing tool call, rejected labels, a truncated answer, or a transient provider error.
- Fail the trial as completed-without-submission only after the third inference.
- Restore work after a process interruption and skip persisted trials.
- Refuse to resume when a protocol input changed.
- Fall back to plain output when `--tui` has no interactive terminal.

## How to get to it (user POV)

Run `<edubench> run --dataset <file> --provider <id> --model <id> --agent-dir <config-directory> --out <output-directory>`. Repeat with `--resume <run-directory>` to continue the saved run. The CLI prints `Run directory <path>` for both. `<edubench>` is the platform entry defined in the skill's Launch section.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs live`. The driver waits for the first trial row in `trials.jsonl` and for the next request to reach provider A, then kills its own CLI process group. `resume.stdout.txt` must print `Planned trials 10, pending 9, already complete 1`. Compare `interrupted-trials.json` against the final `trials.jsonl`, and confirm the preserved `sessions/<trialId>.jsonl` is byte-identical across the kill and the resume.

A finished run has ten unique `trialKey` values, ten distinct native sessions, and one assistant message per recorded turn. `live-wire.json` proves the request count and the forwarded PNG bytes on both models. Model A answers correctly on its first inference, so every model A trial records `turns: 1`, `firstTurnCompliant: false` (it writes the derivation first), and `repaired: false`. Model B's image trial calls an unavailable `bash`, gets a tool error, and answers on the next turn, so it records `turns: 2`, `repaired: true`, and `repairKind: "wrong_tool"`. Its report shows `formatComplianceRate 1` against `firstTurnComplianceRate 0.9`.

Model B also runs with `--tui` and piped stdio. Its `model-b.stderr.txt` must contain `Live view requires an interactive terminal. Using plain output.`, and the run still completes.

## Gotchas

A request interrupted before its result was persisted is retried on resume, so the fixture holds that request open until the driver releases it. The stale lock is reclaimed after 10 s (`stale: 10_000`), and `--resume` retries the lock once per second for up to 12 s.

The third inference is sent with `tool_choice: "required"` so a model that keeps reasoning or answers in text still submits its own labels. A `length` repair also drops the truncated attempt from the request context, keeping the model's question and the repair instruction; without that, the model's own text fills the window and the retry is clamped to a few tokens. A trial that reaches three inferences without a valid submission is recorded as completed with `formatCompliant: false` and no score; `effectiveSubmissionRate` is the metric that exposes it.

The live view itself needs a real terminal, `stdin` and `stdout` both TTYs with `TERM` not `dumb`. This checkout has no tmux on Windows, so the pane-level journey is unverified here; the piped fallback above is what a headless run can prove.
