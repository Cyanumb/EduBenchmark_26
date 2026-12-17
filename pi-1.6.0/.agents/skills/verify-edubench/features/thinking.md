# Work at a thinking level

## Sub-features

- Choose a thinking level per run with `--thinking <off|minimal|low|medium|high|xhigh|max>`.
- Save the effective level in `protocol.json`, after the model's supported levels clamp it.
- Read visible reasoning back per trial as `usage.cotCharLength` and `usage.reportedReasoningTokens`.
- Keep the run's thinking level through every repair round, raising the output budget instead.
- Aggregate thinking usage in layer 2 of `report.json`.

## How to get to it (user POV)

Run `<edubench> run --dataset <file> --provider <id> --model <id> --thinking high --agent-dir <config-directory> --out <output-directory>`. Omit `--thinking` to request `off` on a new run, and to keep the saved level on a resume. `<edubench>` is the platform entry defined in the skill's Launch section.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs live`. The driver runs model A at `--thinking high` and model B at `--thinking off` against fixtures that stream `reasoning_content`. Both runs, and their saved levels, are asserted before the driver prints `PASS`.

Check `model-a/run-*/protocol.json` for `thinkingLevel: "high"` and `model-b/run-*/protocol.json` for `"off"`. Every model A row in `trials.jsonl` must carry `usage.cotCharLength > 0` and `usage.reportedReasoningTokens: 4`. Every model B row must carry `reportedReasoningTokens: null`, because its fixture reports no reasoning usage. Cross-check against `live-wire.json`, where model A's responses carry `completion_tokens_details.reasoning_tokens` and model B's do not.

## Gotchas

Read the level from `protocol.json` instead of assuming the flag value, because the CLI stores the model-clamped level. A resume that passes a `--thinking` value with a different effective level changes the protocol hash and is rejected, so leave the flag out to continue the saved level.

The repair ladder never switches the level off. A `length` stop doubles the next request's output budget, and the last of the three inferences is constrained to a tool call. A model that spends the whole budget on reasoning can still end a trial without a submission, and `effectiveSubmissionRate` is where that shows.

`usage.cotCharLength` counts only separated thinking parts, which requires the server to split the reasoning channel (`--reasoning-format deepseek` with a template that emits it). Text a backend leaves in the answer channel lands in the assistant text instead, and that also makes the trial's first turn non-compliant.
