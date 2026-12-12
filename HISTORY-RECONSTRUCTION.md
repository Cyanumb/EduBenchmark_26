# How this history was produced

The Pi work was **not** under version control while it happened: the checkout was a plain source archive with no `.git`, and no agent transcript exists for 2026-11-20 through 2026-11-27. The commits between the import and the packaging step were therefore rebuilt from evidence afterwards, not recovered from a repository.

## What each commit is based on

| Commit | Date | Basis |
| --- | --- | --- |
| `Import Pi 1.6.0 source checkout` | 2026-11-20 18:44:20 | Upstream tag `v1.6.0` = `faac585884ae2c013a6b1400f3e9e77f10b34bac`; 4774 files byte-identical, the two `pi-test.*` scripts carry the archive tool's CRLF. See `evidence/upstream-import.md` |
| `Scaffold packages/edubench and agent verify skills` | 2026-11-20 23:52:46 | Latest mtime among the files it introduces (`packages/edubench/src/pi-adapter/runner.ts`); first verify run at 22:19. See `evidence/mtime-manifest.txt` |
| `Lock dependencies and complete the edubench package manifest` | 2026-11-21 00:24:46 | `package-lock.json` and `package.json` mtimes 00:21, `run-and-resume.md` 00:24 |
| `Add live view for benchmark runs` | 2026-11-21 12:12:18 | `live-view.ts` mtime; run directory `live-view-20261121` at 12:14 |
| `Implement three-layer metrics, report, store and CLI` | 2026-11-23 14:15:30 | mtimes 11:13-14:15; artifacts `dataset-audit` 11:06 and `clean-delivery` 11:48; the `packages/edubench` in the 2026-11-23 team pack is byte-identical (`evidence/team-pack-2026-11-23.md`) |
| `Update agent rules and domain docs` | 2026-11-27 16:29:34 | `docs/agents/domain.md` mtime |
| `Add benchmark environment and packaging` | 2026-12-12 19:10:47 | Written directly, not reconstructed |
| `Add history and evidence notes` | 2026-12-13 | Written directly, not reconstructed |

## What the reconstruction does and does not prove

- Author and committer dates are the evidence timestamps above, not the times a commit was actually created. They are recoverable and checkable, but the commit objects themselves were made on 2026-12-12/13.
- Each commit carries the **final** content of the files that first appeared in that window; a file edited several times only left its last version behind, so intermediate states are unrecoverable.
- Only the tip is the state that ran the benchmark. Intermediate commits are not guaranteed to build, type-check or pass tests.
- The contemporaneous evidence behind the dates is in `evidence/`: per-file mtimes, the seven verification-run directories, and the 2026-11-23 team-pack snapshot.

## Why the dates are not monotonic across the whole log

The Pi checkout started on 2026-11-20, the question-pack commits start on 2026-11-28. The Pi history therefore sits on top of commit `c24a761` (2026-11-30) while carrying earlier dates, so the log shows one jump back to 2026-11-20 when scrolling past the import commit. Making it monotonic would mean moving the import after 2026-11-30, which would contradict the evidence.
