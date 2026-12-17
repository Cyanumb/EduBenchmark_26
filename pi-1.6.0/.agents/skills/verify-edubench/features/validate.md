# Validate a dataset

## Sub-features

- Read JSON or JSONL choice questions and resolve the images they reference.
- Quarantine unsupported records with a reason in `quarantine.jsonl`.
- Count linked original and variant pairs with `--variant-pairs`.
- Exit 1 when no valid choice question remains.

## How to get to it (user POV)

Run `<edubench> validate --dataset <file.jsonl-or-json> --out <output-directory>`, then read `<output-directory>/quarantine.jsonl`. Add `--variant-pairs` to count linked pairs. `<edubench>` is the platform entry defined in the skill's Launch section.

## Driving it with the fixture runner

Run `node .agents/skills/verify-edubench/scripts/verify.mjs live`. `validate.stdout.txt` must show `Valid choice questions 4` and `Quarantined records 1`. `validation/quarantine.jsonl` must hold `fill` with reason `unsupported_question_type`. `commands.jsonl` must record `validate-empty` with exit code 1. Read the receipts, not the console transcript.

## Gotchas

Asset paths resolve relative to the dataset file, so a copied dataset leaves its images behind and the run fails later at image load. Count the quarantine rows even when validation exits 0, since a partly unsupported dataset still runs.
