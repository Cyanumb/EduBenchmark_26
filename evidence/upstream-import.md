# Upstream import

这个 checkout 不是从零写的，起点是官方仓库的 tag：

- 仓库：`earendil-works/pi`
- tag：`v1.6.0`
- commit：`faac585884ae2c013a6b1400f3e9e77f10b34bac`（2026-11-20 11:44 +0100，即北京时间 18:44）
- 解包时间：2026-11-20 18:44，与 tag 的发布时间同刻

核对方式：把 tag 的 4776 个文件与本地逐字节比较。

| 结果 | 数量 |
| --- | --- |
| 与 tag 完全一致 | 4774 |
| 仅行尾不同（解包工具写入 CRLF） | 2（`pi-test.bat`、`pi-test.ps1`） |

之后本地只改了 3 个上游文件：`tsconfig.json`（加 `@earendil-works/pi-edubench` 路径映射）、`package-lock.json`（首次 `npm install`）、`AGENTS.md`（11-27 的规则更新），其余全部改动都是新增 `packages/edubench` 与 `.agents/skills/verify-{pi,edubench}`。

复算：

```sh
git ls-tree -r v1.6.0 --format='%(objectname) %(path)' > v160.txt   # 在 earendil-works/pi 里
# 与 checkout 里 4776 个文件的 git hash-object 逐一比较
```
