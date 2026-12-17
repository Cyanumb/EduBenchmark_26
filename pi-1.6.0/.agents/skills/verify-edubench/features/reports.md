# Regenerate and compare reports

## Sub-features

- Rebuild `report.json` and `report.md` from a saved run.
- Report final format compliance, first-turn compliance, effective submission, and repair attribution side by side.
- Compare two runs across accuracy, usage, and robustness.
- Allow a protocol difference deliberately with `--allow-protocol-mismatch`.

## How to get to it (user POV)

Run `<edubench> report --run-dir <run-directory>` or `<edubench> compare --base <base-run> --target <target-run>`. `<edubench>` is the platform entry defined in the skill's Launch section.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs live`. The driver deletes its own `report.json` and `report.md`, runs `report`, and byte-compares both regenerated files against the saved copies. `comparison.md` holds the comparison, which reports `Overall accuracy` 100.00% against 0.00%, a delta of -100.00 pp, and `Baseline model fixture/fixture-a. Candidate model fixture/fixture-b`.

The saved `report.md` must contain `Layer 1`, `Layer 2`, `Layer 3`, `Trial coverage`, `Dataset quarantine`, and `Run protocol`. Layer 3 must carry the four rates and the repair-kind table. `live-wire.json` and `commands.jsonl` must show the provider request count unchanged across both commands, which is how you prove neither one inferred anything.

## Gotchas

`compare` prints Markdown to stdout and writes no file, so keep the captured stdout. It reads both reports without taking a run lock, while `report` takes one and waits on a run that still holds it. Incompatible protocols throw `Incompatible benchmark protocols (...)` unless you pass `--allow-protocol-mismatch`, which records the allowed differences in the output.

`firstTurnComplianceRate` counts only trials answered on one inference with no visible answer text and a single submission. A model that writes its derivation in the reply scores 0% there while `formatComplianceRate` and `effectiveSubmissionRate` stay at 100%. Read the three rates together.
