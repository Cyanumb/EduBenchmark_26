# Regenerate and compare reports

## Sub-features

- Rebuild saved Markdown and JSON reports.
- Compare two compatible runs across accuracy, usage, and robustness.

## How to get to it (user POV)

Run `./packages/edubench/bin/edubench report --run-dir <run-directory>` or `./packages/edubench/bin/edubench compare --base <base-run> --target <target-run>`.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs live`. The driver deletes its own saved outputs, runs `report`, and checks that both regenerated files match the original bytes. Inspect the comparison in `comparison.md`. The fixtures produce 100% and 0% base accuracy and a candidate delta of -100 percentage points. Model A reports reasoning tokens. Model B leaves that value unavailable. Cross-check the output against both saved reports and verify that neither command contacted a provider.

## Gotchas

`compare` prints Markdown to stdout. Retain the two run directories along with the comparison. Incomplete runs and incompatible protocols can affect whether a comparison is meaningful.
