# EduBench Agent 执行与验证指南

用本指南执行、续跑或审查 EduBench 批次。用户操作和报告解读见[用户手册](user-guide.md)。所有示例命令从含有 `pi-test.sh` 的 Pi 源码根目录执行。

## 定位任务和输入

1. 用 `./packages/edubench/bin/edubench --help` 核对当前入口。使用 Node.js 22.19 或更新版本。
2. 确认这次任务是验证程序、运行真实评测、恢复已有批次，还是从已有产物生成报告。验证程序时，使用本地模型桩。真实评测使用用户指定的题集、提供方、模型 ID 和授权的配置目录。
3. 批次开始前记下题集路径、模型 ID、输出父目录、种子、思考级别和并发数。续跑时从已有 `protocol.json` 读取基准信息，保留原题集文件及其图片。
4. 用真实 CLI 执行 `validate`，保留有效和隔离记录数。若得到零有效题，依据 `quarantine.jsonl` 汇报原因，结束这次数据输入的跑批尝试。

## 驱动实际命令

多数 Agent shell 使用普通输出。捕获命令、stdout、stderr 和退出码。保留 `Run directory` 指向的实际子目录，后续读取和续跑都使用这个子目录。

| 意图 | 真实入口 |
| --- | --- |
| 校验 | `edubench validate --dataset <file> --out <validation-dir>` |
| 新跑批 | `edubench run --dataset <file> --provider <id> --model <model-id> --out <parent-dir>` |
| 测原题和变式 | 对同一合并题集先执行 `validate --variant-pairs`，再执行 `run --variant-pairs`。使用原选项顺序。 |
| 续跑 | `edubench run --dataset <same-file> --provider <same-id> --model <same-model> --resume <run-dir>` |
| 重建报告 | `edubench report --run-dir <run-dir>` |
| 比较 | `edubench compare --base <baseline-run> --target <candidate-run>` |

表中 `edubench` 指 `./packages/edubench/bin/edubench`，尖括号表示需要替换的参数。Windows 使用用户手册的 Node 入口。

### 运行中如何观察

- 保留运行进程的句柄。需要监看时，轮询这个句柄，并读取同一个批次的 `trials.jsonl`。用完整 JSONL 行里的 `trialKey` 识别试次，末尾尚未写完的半行等下次再读。失败试次成功重试时，程序会重写日志中的旧结果，重新打开文件即可看到当前状态。
- 显式需要验证 TUI 时，用私有 tmux 会话启动 `run --tui`。等待 `EduBench LIVE` 和活动试次出现。截取按键前后的窗格。验证方向键改变选中项、`e` 切换错误视图、`q` 关闭界面后继续写日志。另起一轮验证 `Ctrl+C`、终端恢复和续跑。
- 同一批次内，进度条按写入日志的结果推进。`Completed` 和 `Errors` 是两个计数。结束后检查报告里的 `coverage`。

### 中断或失败后如何继续

- 先确认原跑批进程已结束。若还有活跃进程，继续观察同一个句柄。若退出留下旧锁，续跑会等待锁过期。
- 使用同一题集、图片和有效模型配置重新执行 `--resume`。省略种子、思考级别和配对选项时，沿用已保存值。协议不匹配时，记录 CLI 错误并核对配置。需要比较新配置时，从新批次开始。
- 将续跑前后已完成行按 `trialKey` 对齐。已完成行应保持一致。失败行可以被新结果替代。最终日志中试次键应唯一。

## 用本地模型桩验证

从 Pi 根目录执行。

```sh
node .agents/skills/verify-edubench/scripts/verify.mjs doctor
node .agents/skills/verify-edubench/scripts/verify.mjs live
```

`doctor` 检查 Node 版本（≥22.19），并通过真实启动脚本检查帮助命令。`live` 在独立配置下启动回环模型桩，执行校验、中断、续跑、报告重建和模型比较。脚本会终止自己启动的测试批次，然后验证续跑。需要性能验收时执行 `perf`，需要两类验证都跑时执行 `all`。

默认将证据写入 `.artifacts/verify-edubench/run-*`。如需指定位置，传 `--out <new-directory>`，其父目录须存在。按[项目验证技能](../../../.agents/skills/verify-edubench/SKILL.md)的验收步骤检查 `commands.jsonl`、相应 stdout 和 stderr 日志、模型桩请求记录及 `cleanup.json`。TUI 验收还要按[交互验证步骤](../../../.agents/skills/verify-edubench/features/run-and-resume.md)单独驱动终端。

## 判定完成并交付证据

| 证据 | 判定 |
| --- | --- |
| CLI 退出码与 `report.json` 的 `coverage` | 跑批完整时退出码为 `0` 且 `coverage.complete` 为真。失败或缺失时报告对应计数。格式不合规的回答属于已完成试次，得分为零。 |
| `trials.jsonl` 和 `sessions/` | 检查日志中的唯一 `trialKey`、结果和错误。若有 `sessions/<trialId>.jsonl`，用它核对模型消息。试次在请求前失败时，可能没有原生会话。每轮修复都会增加 `turns` 并追加一条 assistant 消息；`repaired` 表示最终有效提交来自修复轮。 |
| `report --run-dir` | 批次结束后从已有快照与日志重建。验证重建一致性时，用模型桩生成的独立批次做逐字节对照。 |
| `compare` | 保留基准与候选双方的报告和比较 stdout。先核对覆盖，再解释候选减基准。请求明确需要查看不兼容批次时，使用 `--allow-protocol-mismatch` 并披露差异字段。 |
| `layer3.variantRobustness` | 对交付题集核对 200 条 `base` 和 200 条 `variant` 试次。两边都完成的配对计入 `matchedPairs` 和 `scoreDelta`。 |

Layer 3 同时给出 `formatComplianceRate`、`firstTurnComplianceRate`、`effectiveSubmissionRate`、`repairedCount` 与 `repairKinds`。汇报时把首轮合规率与有效提交率分开说明，并注明修复轮次。

退出码 `1` 也可能来自参数、认证或协议校验。先查 stderr，再根据目录和日志判断是否已经开始推理。

交付时写出命令、退出状态、批次目录、覆盖数与报告路径。若跑过 TUI，附原始窗格记录、截图或录屏，并说明使用的模型桩或真实服务。`usage.reportedReasoningTokens: null` 表示服务端未提供推理 token 数，汇报时保留这个区别。
