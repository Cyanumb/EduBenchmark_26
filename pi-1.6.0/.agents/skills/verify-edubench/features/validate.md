# Validate a dataset

## Sub-features

- Read choice questions and resolve referenced images.
- Save unsupported records and return failure when no valid choice questions remain.

## How to get to it (user POV)

Run `./packages/edubench/bin/edubench validate --dataset <file.jsonl-or-json> --out <output-directory>`.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs live`. Check `validate.stdout.txt` for four accepted choice questions and one quarantined fill-blank question. Check `validation/quarantine.jsonl` for `fill` with reason `unsupported_question_type`. Check `commands.jsonl` for the exit status of `validate-empty`, which uses only the fill-blank question and should exit with 1.

## Gotchas

Asset paths resolve relative to the dataset file. Count and inspect quarantine entries even when validation exits successfully.
