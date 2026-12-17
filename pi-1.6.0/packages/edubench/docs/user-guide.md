# EduBench 用户手册

EduBench 用 Pi 批量评测高考数学选择题。一次跑批可以评估模型的作答准确率、输出用量，以及换选项顺序或换题目变体后的表现。

## 第一次使用

打开终端，进入含有 `pi-test.sh` 的 `pi-1.6.0` 目录。需要 Node.js 22.19 或更新版本。首次在新副本运行时，先安装依赖并准备 Pi 模型目录。

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
```

在 macOS 或 Linux 上设置命令路径和题集。下面的例子使用当前工作区附带的模拟题。

```sh
EDUBENCH=./packages/edubench/bin/edubench
DATASET="../高考数据集_JSON模板/questions.examples.jsonl"
OUT=./edubench-results

"$EDUBENCH" validate --dataset "$DATASET" --out "$OUT/validation"
```

Windows 上，从同一个目录执行 `node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts`，后接相同的子命令和参数。

样例预期显示 `Valid choice questions 2` 和 `Quarantined records 3`。校验将被隔离的记录和原因写入 `edubench-results/validation/quarantine.jsonl`。零道有效题时，校验返回退出码 `1`。

还没接入模型时，可以用本地模型桩体验跑批、续跑和报告，不需要模型账户。[本地验证命令](agent-guide.md#用本地模型桩验证)

## 准备自己的题集与模型

题集使用 UTF-8 的 JSON 或 JSONL。每题填写唯一的 `id`、`question_type`、`question`、`choices` 和 `answers`。省略 `schema_version` 时，CLI 按 `1.0.0` 读取。单选题使用 `single_choice`，答案数组里放一个选项键。多选题使用 `multiple_choice`，放入全部正确选项的键。

如果题库分开提供模型输入和答案键，优先使用同时包含题目、答案和图片元数据的 `questions.jsonl`。EduBench 用其中的 `answers` 自动判分。发给模型的是题干、选项及其附件。

题目有图片时，在 `img_url` 或 `metadata.assets` 中填相对于题集文件的路径。支持 PNG、JPEG、WebP 和 GIF。用 `metadata.extensions.variant_of` 填原题的 `id` 来关联变体。想在报告按知识点分组时，填 `metadata.content.knowledge_points`。[题集格式与样例](../../../../高考数据集_JSON模板/README.md)

模型需要支持工具调用。带图题还需要模型支持图像输入。EduBench 使用 Pi 的认证配置和模型 ID。默认配置目录是 `~/.pi/agent`，可以用 `PI_CODING_AGENT_DIR` 或 `--agent-dir` 指定单独的配置目录。

- 已在 Pi 中配置的模型。使用它的提供方 ID 和完整模型 ID。
- 本地 OpenAI 兼容服务。在配置目录的 `models.json` 里设置提供方、`baseUrl` 和模型。
- llama.cpp 路由服务。设置 `LLAMA_BASE_URL` 并使用 `--provider llama.cpp`。服务要求密钥时，由环境变量 `LLAMA_API_KEY` 提供。

[Pi 提供方配置](../../coding-agent/docs/providers.md) · [Pi 模型配置](../../coding-agent/docs/models-configuration.md)

## 跑批并观察进度

把下面两个变量替换为你已经配置的提供方 ID 和模型 ID，再执行命令。

```sh
PROVIDER="your-provider-id"
MODEL="your-model-id"

"$EDUBENCH" run --dataset "$DATASET" \
	--provider "$PROVIDER" --model "$MODEL" \
	--concurrency 2 --out "$OUT" --tui
```

省略 `--concurrency` 时串行运行，省略 `--thinking` 时请求 `off`。模型实际使用的思考级别写入 `protocol.json`。

默认使用两个洗牌种子 `101,202`。每道原题产生一次原始试次和每个种子的一次洗牌试次。每道变体题产生一次变体试次。上面的两道有效样例都是原题，因此会计划六次试次。每次试次最多三轮推理：一轮作答加两轮修复；未调工具、标签非法、输出截断或瞬态服务错误时，会在同一会话里追加修复消息，第三轮请求带 `tool_choice: "required"`，输出截断时还会扩大下一轮预算并把被截断的上一轮从请求上下文移除。使用计费服务前，可先按这个规则估算跑批规模。

用 `--no-shuffle` 关闭选项洗牌。含有原选项排列的整题截图适合用这个模式做原题评测。需要测选项顺序鲁棒性时，使用选项已拆开的题集。一次运行选择 `--no-shuffle` 或 `--shuffle-seeds`。

命令会打印 `Run directory`。开启 `--tui` 时，也可以在界面的 `Run` 一栏看到本次目录。

| 界面操作 | 结果 |
| --- | --- |
| 看 `Progress`、`Running` 和 `Pending` | 看到已记录结果、正在运行和等待中的试次。已记录结果包含失败试次，进度条代表跑批进度。 |
| 按 ↑ 或 ↓ | 选择一条正在运行或近期已结束的试次，查看详情。 |
| 按 `e` | 在近期结果与近期错误之间切换。 |
| 按 `q` | 关闭界面，批次继续。 |
| 按 `Ctrl+C` | 中断批次。已经写入日志的结果可用于续跑。 |

省略 `--tui` 会使用普通输出。重定向输入或输出时，程序也会回退到普通输出。

## 测评原题和变式

使用交付包的纯文本合并题集。校验时保留 `Linked variant pairs` 和隔离记录数。

```sh
PAIR_DATASET="../题库/questions_text_only_with_variants.jsonl"
"$EDUBENCH" validate --dataset "$PAIR_DATASET" --variant-pairs --out "$OUT/variant-validation"
"$EDUBENCH" run --dataset "$PAIR_DATASET" --variant-pairs \
	--provider "$PROVIDER" --model "$MODEL" --concurrency 2 --out "$OUT" --tui
```

200 对题共安排 400 次推理。每对原题和变式各用原选项顺序独立作答一次。`--variant-pairs` 与 `--shuffle-seeds` 互斥。查看 `report.json` 的 `layer3.variantRobustness`，先确认 `matchedPairs`，再读 `originalAccuracy`、`variantAccuracy` 和 `scoreDelta`。差值为已完成配对中原题正确率减变式正确率。

## 续跑

将 `RUN_DIR` 设为原命令打印的真实目录，再传入原题集、提供方和模型。

```sh
RUN_DIR="./edubench-results/run-ABC123"

"$EDUBENCH" run --dataset "$DATASET" \
	--provider "$PROVIDER" --model "$MODEL" \
	--resume "$RUN_DIR" --concurrency 2 --tui
```

续跑跳过已完成的试次，对失败或缺失的试次重新请求。沿用原来的题集、图片、有效模型配置和运行环境。省略思考级别、洗牌和配对参数时，使用原批次值。并发数可以调整。出现 `Run protocol hash mismatch` 时，核对原批次的 `protocol.json`。有意更改评测配置时，启动新批次。

## 读报告和比较

打开批次目录里的 `report.md`。先读 `Trial coverage`，再看准确率。整体准确率使用已完成的原题。洗牌和变体章节比较两边都已完成的配对。试次在三次推理内没有合法提交时记为已完成、得分为零；正文里有推导不会直接判零分，只会让 `firstTurnCompliant` 为 false。未上报的推理 token 显示为不可用。

思考效率章节分别给出平均输入与输出之和、平均输出 Token，以及服务端明确上报的推理 Token。可见推理文本的字符数是单列指标。Layer 3 并列给出最终格式合规率、首轮合规率、有效提交率、修复试次数与修复原因分布；每个试次记录 `turns`、`firstTurnCompliant`、`repaired`、`repairKind`，用量是多轮累加值。

| 文件 | 用途 |
| --- | --- |
| `report.md`、`report.json` | 阅读或程序分析评测结果。 |
| `trials.jsonl` | 查单次结果、用量和错误。 |
| `quarantine.jsonl` | 查哪些题被隔离以及具体原因。 |
| `protocol.json`、`dataset-source.json`、`dataset-assets/` | 保留批次配置、题集快照和图片。 |
| `sessions/` | 查有原始会话的试次，可用 Pi 导出 HTML。 |

要打开某次原始会话，从 `trials.jsonl` 找到该条记录的 `trialId`，再将它填入下方命令。

```sh
TRIAL_ID="your-trial-id"
./pi-test.sh --offline --export "$RUN_DIR/sessions/$TRIAL_ID.jsonl" "$OUT/session.html"
```

批次结束后，可以重建报告。比较两个批次时，差值方向是候选减基准。准确率差值以百分点表示。

```sh
"$EDUBENCH" report --run-dir "$RUN_DIR"

BASE_RUN="$RUN_DIR"
TARGET_RUN="./edubench-results/run-XYZ456"
"$EDUBENCH" compare --base "$BASE_RUN" --target "$TARGET_RUN"
```

将 `TARGET_RUN` 换成真实的候选批次目录。若提示协议不兼容，先核对题集、运行环境和洗牌种子。两份报告覆盖不同试次时，先补齐覆盖再解释分数差异。[Agent 执行指南](agent-guide.md)
