# EduBench 自循环 Plan 执行报告（Phase 1–4）

> 目标：按 `edubench-self-loop-plan.md` 完成「底座改造 → smoke-16 探测 → 单模型诊断修复 → 验收交付」闭环。
> 本报告所有结论都指向可重跑的命令与落盘证据；受 llama.cpp 服务端能力限制的项单列第 7 节。

## 1. 总览

| 阶段 | 状态 | 关键证据 |
| --- | --- | --- |
| Phase 1 底座改造 | 完成 | `npm run check` exit 0；edubench 测试 65 passed / 1 skipped；`verify.mjs live` PASS（2026-11-28 12:05） |
| Phase 2 smoke-16 与基础设施 | 完成 | `edubench-env/config/smoke-16.jsonl`（16 题，validate 16/0；运行时复制到题库目录）+ manifest；4 份 models.json；serve/smoke/audit/report 脚本 |
| Phase 3 四模型 smoke 循环 | 8 个模型×模式组合中 4 个通过门禁，4 个的缺口与根因见第 7 节 | `edubench-env/runs/smoke/<model>/<thinking>/run-*/report.json`、`edubench-env/reports/smoke-16-summary.md` |
| Phase 4 验收交付 | 本文件 | 配置包 `edubench-env/reports/smoke-deployment-manifest.json`；smoke 对比 `edubench-env/reports/smoke-16-summary.md` |

## 2. Phase 1：底座改造

改在 `pi-1.6.0/packages/edubench` 与 `pi-1.6.0/.agents/skills/verify-edubench`。代码改动即本 PR 的 commit；以下为文件级变更清单（行数见第 8 节）。

行为契约（改后）：

1. `submit_answer` 只接受 `selected_choices`，`additionalProperties: false`；`reasoning_summary` 彻底移除。
2. System Prompt 允许先推理（有思考通道时在通道内，否则在正文写简短推导），最后调用一次 `submit_answer`，且只填选项字母。
3. 非 `submit_answer` 工具只返回 `{block: true, reason}`，不 terminate，给模型纠错机会；重复提交仅在已有合法提交后拒绝。
4. 试次最多 3 次推理（1 次作答 + 2 次修复）。修复覆盖：未调工具、非法标签、`length` 截断、瞬态 `error`。
5. `length` 修复会成倍扩大该次请求的输出预算，并把被截断的上一轮从请求上下文中移除（否则钳到 1 token）。
6. 第 3 次推理强制 `tool_choice: "required"`；若此前连续 `length`，该次请求同时把 `chat_template_kwargs.enable_thinking` 置为 false（只影响该次请求）。
7. 记分只看最终合法提交；正文有可见文本不再一票否决，只影响 `firstTurnCompliant`。
8. 多轮 token 与思考字符累加进 `usage`；`turns` 记录实际推理次数。
9. Layer 3 并列输出 `formatComplianceRate`（最终合法提交/已完成）、`firstTurnComplianceRate`（首轮干净提交/已完成）、`effectiveSubmissionRate`（合法提交/计划）、`repairedCount`、`repairKinds`。

门禁证据（2026-11-28，最终基线）：

```text
npm run check                     -> CHECK_EXIT=0（Windows 上 TMP/TEMP 需指向可写目录，见第 7 节）
edubench vitest（4 个文件）        -> 65 passed | 1 skipped（Windows symlink 用例）
verify.mjs live                   -> PASS | EduBench live（本地证据目录 .artifacts/verify-edubench/）
```

## 3. Phase 3：smoke-16 结果

判据（Plan §4.1）：`coverage.complete === true`、`errored === 0`、`effectiveSubmissionRate === 1.0`，并逐模型检查图片载荷与思考可观测性。

| 模型 | 模式 | 完成/计划 | errored | 有效提交率 | 首轮合规率 | 修复数 | 修复归因 | 准确率 | 门禁 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| qwen3.5-4b | off | 16/16 | 0 | **100%** | 0% | 2 | no_tool_call 1、length 1 | 87.5% | PASS |
| qwen3.5-4b | high | 16/16 | 0 | **100%** | 6.3% | 4 | no_tool_call 1、length 3 | 100% | PASS |
| lfm3-vl-2b | off | 16/16 | 0 | **100%** | 93.8% | 1 | no_tool_call 1 | 56.3% | PASS |
| lfm3-vl-2b | high | 16/16 | 0 | **100%** | 31.3% | 11 | no_tool_call 10、length 1 | 81.3% | PASS |
| qwen3.5-2b | off | 16/16 | 0 | 75.0% | 0% | 11 | no_tool_call 9、length 6 | 50.0% | FAIL |
| qwen3.5-2b | high | 16/16 | 0 | 75.0% | 0% | 8 | no_tool_call 4、length 8 | 62.5% | FAIL |
| minicpm-v-4.7-1b | off | 16/16 | 0 | 81.3% | 0% | 12 | no_tool_call 12、length 3 | 18.8% | FAIL |
| minicpm-v-4.7-1b | high | 16/16 | 0 | 87.5% | 0% | 13 | no_tool_call 12、invalid_choice_labels 1、length 2 | 12.5% | FAIL |

判读：

1. **4B 与 LFM3 两种模式全部通过**：16/16 完成、0 错误、有效提交 100%。4B 的修复集中在 length（思考占满预算），LFM3-off 只需 1 次修复、首轮合规 93.8%，是本轮协议遵循最好的组合。
2. **2B 两种模式均 75%**：4 个丢失试次全部是图片题（1 图 ×2、2 图、12 图）。同一批题中另外 3 个图片题通过，说明不是题目本身不可解，而是图片请求下无法强制工具调用（见 7.1），模型写完推导就停。
3. **MiniCPM 两种模式 81%/88%**：失败集中在「不调用工具或把选项全文当标签」，且 high 模式 `cotCharLength` 全为 0，说明该模型的思考内容没有被服务端拆分到独立通道（见 7.3）。修复轮能把一部分拉回合法提交，但无法稳定纠正。
4. **首轮合规率在 off 模式普遍为 0%** 是协议设计的直接结果：off 模式允许在正文写简短推导，因此 `firstTurnCompliant` 按定义为 false；它与 100% 的有效提交率并列，恰好说明「正文有推导」不再等于丢分。
5. 八次运行的 `coverage.complete` 均为 true、`errored` 均为 0，修复归因合计为 no_tool_call 61、length 24、invalid_choice_labels 1。
6. **图片载荷**（Plan §4.1 第 3 条）四个模型已逐一在线上取证：记录代理捕获到真实 `image_url` 数据，4B 1 张/13,770 字节、2B 3 张/41,310 字节（三次请求）、MiniCPM 2 张/27,540 字节、LFM3 1 张/13,770 字节，均为 `image/png`。证据汇总见 `edubench-env/reports/smoke-evidence/image-proofs.json`，原始抓包日志留在本地运行目录。


### 3.1 补充判分（把丢失试次的答案读出来）

主表是工具协议口径。为了回答“模型自己到底会不会答”，对四个失败组合里因未调工具而丢掉的试次做了一次补充判分，规则固定、不猜：

1. 模型确实调了 `submit_answer` 但参数填成选项原文或 `A. 选项` 时，做确定性映射；单选题映射后不是恰好一个标签就不算作答。
2. 否则把同一道题（图片照带）重新问一次，关闭思考，只接受模型自己写的一行 `FINAL_ANSWER: ["A"]`。
3. 没有这一行就记未作答，按 0 分计。不从推理正文里正则找答案。

| 模型 | 模式 | 原准确率 | 丢失试次 | 补回 | 补回且正确 | 补充判分准确率 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| qwen3.5-2b | off | 50.0% | 4 | 4 | 3 | **68.8%** |
| qwen3.5-2b | high | 62.5% | 4 | 3 | 2 | **75.0%** |
| minicpm-v-4.7-1b | off | 18.8% | 3 | 2 | 2 | **31.3%** |
| minicpm-v-4.7-1b | high | 12.5% | 2 | 2 | 2 | **25.0%** |
| qwen3.5-4b / lfm3-vl-2b | 两种模式 | 不变 | 0 | 0 | 0 | 不变 |

结论：2B 的图片题不是不会，而是被服务端的工具调用限制挡在门外；MiniCPM 也确实知道一部分答案，只是在统一工具协议下表达不出来。补充判分只回答“模型知识”，不替代工具协议口径，两列要分开读。逐模型汇总见 `edubench-env/reports/rescue-results.json` 与 `rescue-scoring.md`；逐题原始回复留在本地 run 目录的 `rescue.json`（未随仓库提交）。



## 4. Phase 4：配置包

- 逐模型 Pi 配置：`edubench-env/config/agent-dirs/<model>/models.json`（同一 provider、同一 API、同一采样参数；`contextWindow` 与 llama.cpp 运行时按模型区分，见第 7 节）。
- 部署清单：`edubench-env/reports/smoke-deployment-manifest.json`，含权重文件、SHA256、llama.cpp 启动命令、`/props` 探测结果、每个模型两种思考模式的 smoke 摘要。
- 启动/停止/探活：`edubench-env/scripts/smoke/serve.ps1`；跑批驱动：`edubench-env/scripts/smoke/smoke.ps1`；单 run 审计：`edubench-env/scripts/smoke/audit-run.mjs`；报告与补充判分脚本同目录，用法见 `edubench-env/scripts/smoke/README.md`。

## 5. 下一阶段全量评测命令

Windows（本机节点入口）：

```powershell
cd pi-1.6.0
node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts run `
  --dataset ../data/高考数学题库/questions.jsonl --provider local-llamacpp --model qwen3.5-4b `
  --agent-dir ../edubench-env/config/agent-dirs/qwen3.5-4b `
  --thinking high --concurrency 1 --out ../results/qwen3.5-4b/01-full
```

批次口径：`01-full` 用 `data/高考数学题库/questions.jsonl`（1993 题，默认两个洗牌种子）；`02-shuffle` 同题集、不同 `--shuffle-seeds`；`03-variants` 用 `data/高考数学题库/questions_text_only_with_variants.jsonl --variant-pairs`（400 试次）。全程 `--concurrency 1`（8 GB 显存单槽）。

Linux / Colab（同一 OpenAI 兼容后端，vLLM 或 SGLang）：

```bash
./packages/edubench/bin/edubench run \
  --dataset ../data/高考数学题库/questions.jsonl --provider <provider> --model <model-id> \
  --agent-dir <agent-dir> --thinking high --concurrency 4 --out <run-parent>
```

## 6. 证据索引

| 内容 | 路径 |
| --- | --- |
| 探测集与清单 | `edubench-env/config/smoke-16.jsonl`、`edubench-env/config/smoke-16.manifest.json` |
| 生成器 | `edubench-env/scripts/smoke/make-smoke16.mjs` |
| 逐模型 run | 本地 `edubench-env/runs/smoke/<model>/<thinking>/run-*`（未随仓库提交） |
| smoke 汇总 | `edubench-env/reports/smoke-16-summary.md`、`edubench-env/reports/smoke-16-metrics.json` |
| 服务端证据 | 本地 `edubench-env/logs/smoke/`（未提交） |
| 图片载荷记录 | `edubench-env/reports/smoke-evidence/image-proofs.json`（原始 `wire.jsonl` 留在本地运行目录） |
| 协议探针 | `edubench-env/reports/smoke-evidence/llamacpp-tool-choice.md`、`minicpm-protocol-probe.md`、`lfm3-runtime.md` |

## 7. 偏差、限制与如实披露

1. **llama.cpp b11669 的多模态 tool_choice 缺陷（服务端级）**：请求 message content 为数组（含图片，甚至纯文本数组）时，`tool_choice: "required"` 不生效。纯字符串文本题正常。已实测 b12088 行为相同，升级不解决。证据：`edubench-env/reports/smoke-evidence/llamacpp-tool-choice.md`。影响：图片题的末轮强制调用无效，模型若坚持只写文本，该试次会以「无提交」结束（2B 的 4 个试次即此）。
2. **LFM3 需要 b12088 运行时**：b11669 不认识 `lfm3` 架构（`unknown model architecture: 'lfm3'`，mmproj 也加载失败）。同一组权重在 b12088 上可正常加载并跑完两种模式（复制 b11669 的 cublas/cudart DLL 到 b12088 目录后 CUDA 生效）。因此 Qwen 2B/4B、MiniCPM 用 b11669，LFM3 用 b12088，属逐模型运行时差异。证据：`edubench-env/reports/smoke-evidence/lfm3-runtime.md`。
3. **MiniCPM 思考通道不可观测**：high 模式 16 个试次 `cotCharLength` 全为 0，尽管 `--reasoning-format deepseek` 已开启；其模板/模型未把推理拆到 `reasoning_content`。按 Plan §4.1 第 4 条，这一项必须如实披露而不是算作通过。
4. **小模型上下文调整**：`qwen3.5-2b`、`minicpm-v-4.7-1b`、`lfm3-vl-2b` 用 49152；`qwen3.5-4b` 保持 32768（Plan 基线）。这是接入层差异，用于给修复轮留出输出空间；协议中记录实际值。
5. **`maxTokens` 统一 12288**：Plan 建议非思考 8192、思考 12288–16384。同一份 models.json 服务两种模式，故取 12288，由修复轮扩预算覆盖截断。
6. **MiniCPM-V 4.7 1B**：工具调用能被解析，但模型常把选项全文填入 `selected_choices`，或只写正文不调用；统一 Prompt 下无法稳定纠正。见 `edubench-env/reports/smoke-evidence/minicpm-protocol-probe.md`。
7. **提交范围**：原始 run 目录、session 与模型权重未纳入仓库（体积与既有惯例一致）；本仓库只提交代码、配置、脚本与报告。权重的 Hugging Face 仓库、文件名与 SHA256 记录在 `edubench-env/reports/smoke-deployment-manifest.json`，放置路径见 `edubench-env/scripts/smoke/README.md`。
8. **TMP 重定向**：Windows 上本机系统 Temp 目录拒绝 esbuild 写 `.js`，`npm run check` 的 browser-smoke 需把 `TMP`/`TEMP` 指向可写目录；与本改动无关。
9. **TUI**：本机无 tmux，`--tui` 的真实界面未验证；`verify.mjs live` 只覆盖管道下的降级输出。

## 8. 变更文件清单

| 文件 | 行数 | 作用 |
| --- | ---: | --- |
| `packages/edubench/src/domain/types.ts` | 106 | `MAX_TRIAL_TURNS`、`RepairKind`、新试次字段、去掉 `reasoning_summary` |
| `packages/edubench/src/domain/metrics.ts` | 416 | 双轨合规、修复归因、有效提交率 |
| `packages/edubench/src/domain/report.ts` | 372 | Layer 3 渲染与比较指标 |
| `packages/edubench/src/pi-adapter/extension.ts` | 100 | 工具 schema、Prompt、block 语义、reasoning token 累加 |
| `packages/edubench/src/pi-adapter/protocol.ts` | 75 | `maxTurns: 3` |
| `packages/edubench/src/pi-adapter/runner.ts` | 287 | 三轮修复、扩预算、上下文压缩、末轮强制、用量累加 |
| `packages/edubench/src/store.ts` | 386 | 协议/试次 schema 与解码 |
| `packages/edubench/test/runner.test.ts` | 369 | 修复与强制调用的行为用例 |
| `packages/edubench/test/metrics.test.ts` | 340 | 新指标断言 |
| `packages/edubench/test/cli.test.ts` | 414 | 跨平台入口、错误重试与覆盖 |
| `packages/edubench/test/provider-fixture.ts` | 178 | `finishReason`、`tool_choice`/`chat_template_kwargs`、上下文与 budget |
| `.agents/skills/verify-edubench/SKILL.md` | 51 | 驱动说明与门禁 |
| `.agents/skills/verify-edubench/scripts/verify.mjs` | 412 | 跨平台驱动、修复语义断言 |
| `.agents/skills/verify-edubench/features/*.md` | — | 验证地图（含 thinking、reports、run-and-resume） |
