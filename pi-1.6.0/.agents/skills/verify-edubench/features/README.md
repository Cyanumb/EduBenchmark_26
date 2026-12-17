# EduBench feature map

| Journey | CLI entry | Proof |
| --- | --- | --- |
| [Validate a dataset](validate.md) | `validate --dataset` | Valid count, quarantine contents, and failure exit for an unsupported-only dataset. |
| [Run and resume inference](run-and-resume.md) | `run`, `run --resume` | Persistent trials, one provider request per completed trial, native Pi sessions, no replay of saved results, and the plain-output fallback for `--tui`. |
| [Work at a thinking level](thinking.md) | `run --thinking` | The saved effective level, visible reasoning per trial, and the wire usage the fixture reports. |
| [Regenerate and compare reports](reports.md) | `report --run-dir`, `compare --base --target` | Byte-identical regenerated reports and the expected difference between two fixture models. |
| [Measure concurrency](concurrency.md) | `run --concurrency` | Paired throughput runs, full coverage, and distinct trial and session IDs. |

The driver behind every journey is `node .agents/skills/verify-edubench/scripts/verify.mjs <doctor|live|perf|all>`, described in the skill's Drive section.
