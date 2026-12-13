# Evidence

这些是开发当时留在机器上的旁证，不是补做的 git 记录。文件系统 mtime、验证脚本的输出目录、以及一份 2026-11-23 的团队快照，都不是事后能"提交"出来的东西。

| 文件 | 内容 |
| --- | --- |
| `mtime-manifest.txt` | 相对 v1.6.0 新增或改动的 51 个文件的秒级 mtime，范围 2026-11-20 22:17:37 → 2026-11-27 16:29:34 |
| `artifacts-timeline.md` | `pi-1.6.0/.artifacts/` 下 7 个验证/审计输出目录的时间、文件数、用途 |
| `team-pack-2026-11-23.md` | 2026-11-23 团队快照里的 `packages/edubench` 与最终版逐文件哈希一致（26 个文件，聚合 sha256 相同） |
| `upstream-import.md` | 起点是官方 tag `v1.6.0` 的说明与核对方式 |

## 怎么核对

`mtime-manifest.txt` 里的时间来自 `stat`，可以用当前 checkout 复算：

```sh
stat -f "%Sm %N" -t "%Y-%m-%d %H:%M:%S" packages/edubench/src/domain/grader.ts
# 2026-11-20 23:28:04  packages/edubench/src/domain/grader.ts
```

`artifacts-timeline.md` 里的目录若还在本地 checkout 中，直接 `ls -lT` 即可；它们被 `.gitignore` 排除，所以不随仓库分发，日期靠清单记录。

`team-pack-2026-11-23.md` 里的哈希可用 `git log` 里 `26f2e1d`（metrics/CLI 那次提交）的树复算：该提交之后 `packages/edubench` 再没被改过。
