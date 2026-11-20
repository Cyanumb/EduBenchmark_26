# EduBench feature map

| Journey | CLI entry | Proof |
| --- | --- | --- |
| [Validate a dataset](validate.md) | `validate --dataset` | Valid count, quarantine contents, and failure exit for an unsupported-only dataset. |
| [Run and resume inference](run-and-resume.md) | `run`, `run --resume` | Persistent trials, one provider request per completed trial, native Pi sessions, and no replay of saved results. |
| [Regenerate and compare reports](reports.md) | `report --run-dir`, `compare --base --target` | Byte-identical regenerated reports and the expected difference between two fixture models. |
| [Measure concurrency](concurrency.md) | `run --concurrency` | Paired throughput runs, full coverage and distinct trial and session IDs. |
