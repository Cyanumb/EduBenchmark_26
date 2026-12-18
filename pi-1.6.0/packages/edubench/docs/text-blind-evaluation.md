# 文字题库盲评链路（text-v1）

本包保留原有 Pi 选项题评测命令（`validate` / `run` / `report` / `compare`）作为旧功能回归路径；正式文字题库盲评使用新增的独立入口：

- `edubench text-run`：盲推理执行器（只读盲题，不读取 gold，不评分，不显示正确率）
- `edubench seal-run`：完成态封卷（绑定协议、盲题、事件日志、终态索引、原始响应摘要与代码/模型/模板/服务指纹）
- `edubench score`：无模型、无网络的独立离线评分与 Predictions 导出
- `edubench compare-predictions`：两份 Predictions 的共同有效样本比较（先核对两份 ScoringAudit）

合同冻结依据见工作区 `docs/phase1_spec_review.md` 与 `docs/phase1_predictions.schema.json`（`text-predictions-v1`、`fill-width-trim-v1`）。当前实现版本为 `text-prompt-v2` 与 `text-recover-v3`：M1 修复收紧了思考通道兜底、可见裸 JSON 终答位置、填空弃答与 R2 冲突声明；旧的 `text-prompt-v1`、`text-recover-v1` 与 `text-recover-v2` 运行记录会被 `validateProtocol` 明确拒绝，不能以新逻辑续跑。

## 1. 盲测输入与 Gold 隔离

盲题输入严格只允许 7 个字段：`id, school_stage, grade, subject, question_type, question, choices`。选项键必须是单个大写 ASCII 字母（不写死 A–D，支持 E、Z 等），`answers`/`answer_text`/`__proto__`/`constructor`/`prototype` 等保留或原型键以及任何多字符/嵌套键直接拒绝；任何 `answers`、`answer_text`、未知字段、重复/缺失 ID、非法题型或选项结构都会直接报错退出，报错不回显题目/答案原文。`--split test` 额外强制：

- 恰好 10,000 条；单选 9,587、多选 147、填空 266；
- 必须通过 `--expected-dataset-sha256 <sha256>` 绑定正式盲题文件指纹（当前正式盲题字节 SHA-256 为 `3a2ff50eb1b8de82c2a52da4b919bbf0009293a3c77ba8e06ea15c7d198221a8`）；
- 开跑与续跑都必须提供 `--model-file <gguf> --expected-model-sha256 <sha256>`、`--server-props <props.json>` 与 `--backend-build <build>`，实际重算模型文件 SHA-256、模板/服务参数哈希并核对保存协议；
- 要求 Git 工作树干净且 `code_commit` 为 40 位提交号；服务 props 必须满足 `build_info === --backend-build`、`modalities.vision === false`、`total_slots >= --concurrency`、`default_generation_settings.n_ctx >= --max-tokens`，且包含 `chat_template`；任一项缺失/不符在创建 run 或发请求前拒绝。续跑额外核对当前代码提交与保存提交一致。
- 为兼容 Dev 压测编排器，非 `test` 运行未传 `--model-file/--expected-model-sha256` 时，可从 `--model-version` 末尾 `:<64位sha256>` 记录主机已核验的权重指纹（续跑时同样要求保存指纹与版本号内嵌指纹一致）；正式 `test` 永不使用该捷径，必须实际重算模型文件 SHA-256。

`text-run` 没有任何 gold 参数或路径；不计算 gold 哈希、不在线判分、不输出正确率，也不存在实时正确率界面。`score` 与 `compare-predictions` 只离线读取 scoring 配置、gold 与 Predictions JSON，不发起网络请求。

## 2. 命令示例

以下示例在 `pi-1.6.0/` 下执行（Windows 使用 `node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts ...`，或直接使用 POSIX 启动器 `packages/edubench/bin/edubench`）：

```sh
# Thinking Off 正式盲评（先冻结模型、提示词、预算、评分规则；不得缩小范围）
packages/edubench/bin/edubench text-run \
  --blind ../data/blind/test_blind.json --no-shuffle --split test \
  --expected-dataset-sha256 3a2ff50eb1b8de82c2a52da4b919bbf0009293a3c77ba8e06ea15c7d198221a8 \
  --model qwen3.5-2b --model-version "Qwen3.5-2B-Q4_K_M:<gguf-sha256>" \
  --model-file "E:/YNU3_1/shixun/work/models/qwen3.5-2b/Qwen3.5-2B-Q4_K_M.gguf" \
  --expected-model-sha256 <gguf-sha256> \
  --base-url http://127.0.0.1:19101/v1 --thinking off \
  --max-tokens 12288 --temperature 0.2 --top-p 0.95 --top-k 40 --min-p 0.05 \
  --output-dir ../runs --concurrency 1 --timeout-ms 600000 --retry-backoff-ms 200 \
  --server-props ../runs/server-props.json --backend-build b11669-620d2225c

# Thinking High（仅 thinking 切换；其余冻结参数与 Off 一致）
packages/edubench/bin/edubench text-run ... --thinking high --output-dir ../runs

# 中断续跑（不重置每题 3 次物理请求预算，只调度未终结任务；身份与服务参数必须与保存协议一致）
packages/edubench/bin/edubench text-run --no-shuffle \
  --resume ../runs/run-<run_id> \
  --expected-dataset-sha256 3a2ff50eb1b8de82c2a52da4b919bbf0009293a3c77ba8e06ea15c7d198221a8 \
  --model-file <gguf> --expected-model-sha256 <gguf-sha256> \
  --server-props ../runs/server-props.json --backend-build b11669-620d2225c

# 终态封卷（必须在所有题项已终结并 flush 后执行；写入 seal.json 与 seal.sha256）
packages/edubench/bin/edubench seal-run --run-dir ../runs/run-<run_id>

# 独立离线评分与 Predictions 导出（无模型、无网络；正式 test 必须已封卷）
packages/edubench/bin/edubench score \
  --run-dir ../runs/run-<run_id> \
  --gold ../data/gold/test_gold.json \
  --out-dir ../predictions

# 共同有效样本比较（High − Off，输出 JSON 与 Markdown；自动发现同目录 ScoringAudit）
packages/edubench/bin/edubench compare-predictions \
  --base ../predictions/Predictions_<model>_<off_run_id>.json \
  --target ../predictions/Predictions_<model>_<high_run_id>.json \
  --blind ../data/blind/test_blind.json --out ../predictions/comparison.json
# 若文件名不是 Predictions_*.json，用 --base-audit / --target-audit 显式指定两份 ScoringAudit。
```

`text-run` 显式要求 `--no-shuffle`；未知选项（`--shuffle-seeds`、`--variant-pairs`、`--limit`、`--gold` 等）直接拒绝。`--api-key-env` 默认读取 `LLAMA_API_KEY`；密钥不进入日志、事件、快照或输出。`--server-props <json>` 只接受 llama.cpp `/props` 数组/字段白名单内的类型化结构：拒绝数组伪 props、未知/答案型/凭据字段、嵌套哨兵和非法类型，错误不回显值；在创建 run 目录或发送任何请求之前拒绝。通过后只把净化摘要（如 `chat_template_sha256`、模型文件名、参数子集）写入 `snapshot.json`，不保存原始路径、原始模板、bos/eos 或 `generation_prompt`。

## 3. 运行时行为

### 3.1 请求与 Thinking 开关

- 直接 HTTP `POST {base_url}/chat/completions`，`stream: false`，禁用任何 SDK 隐式重试；
- 每个请求显式携带 `chat_template_kwargs.enable_thinking`：`off → false`，`high → true`；R0、R2、R3、T 重试全部保持同一模式；
- `max_tokens` 冻结，不因截断翻倍、不缩减、不关闭思考；`temperature/top_p/top_k/min_p` 冻结并进入协议哈希；
- `seed` 按 `sha256("sha256-id-v1:" + id)` 取前 4 字节无符号整数，同一题在 Off/High、修复、重推、传输重试中保持一致；
- 请求体（不含鉴权头）与完整响应对象（`content`、`reasoning_content`、`tool_calls`、`finish_reason`、`usage`、原始字段）逐次写入 `events.jsonl`。

### 3.2 分层恢复与兜底（`text-recover-v3`）

| 阶段 | 行为 |
|---|---|
| R0/R1 | 接受冻结提示词末行 `FINAL_ANSWER: [...]`、合法 JSON 数组/包装对象、`submit_answer({prediction:[...]})`（兼容 `selected_choices` 仅限选择题）。收集正文内全部显式声明（冻结/通用标记、完整 JSON、工具）并等价合并，互斥声明拒绝。可见裸 JSON 只在整个内容为 JSON、末尾完整闭代码围栏或末尾连续裸 JSON 终答块时采信；带“示例/样例/引述/格式示例/草稿”等线索的前文不采信，推导中的计算数组在存在答题型 JSON 时忽略；确认语（`OK`/`已提交`）不当作单选答案；相邻的互斥裸 JSON 仍按冲突拒绝。单选无歧义伪数组 `FINAL_ANSWER: [B]` 直接按 R1 接受；多选伪数组仍需 R2。正文/工具无声明时才允许 `reasoning_content` 兜底：必须最后一条非空行是唯一完整的冻结标记、所有标记等价且无冲突、且整段推理不含示例/引用/撤回/更正/忽略等线索；否则忽略兜底（不采信中间或示例标记），标源 `r1_reasoning_marker`，且不得覆盖可见弃答或可见终答。定向宽窄+ASCII 大小写选项键匹配、compact 多键分词、唯一选项全文/`A. 文本` 匹配；显式单选字母标签优先于选项全文映射。末尾代码围栏必须匹配完整开闭对。填空在标记、JSON 或工具包装中给出 `["无法确定"]`（整值锚定弃答）统一判 `missing_prediction`，且不误伤 `不确定度` 等普通值。 |
| R2 | 可选、最多 1 次格式修复。R1 已可直接确定的完整值（如 `答案：A、C`、`答案：1/2`、`FINAL_ANSWER: ["A","C"]`、单选 `FINAL_ANSWER: [B]`）直接按 R1 接受，不再为“补格式”额外消耗请求；仅剩明确但缺合法包装的片段（如多选题伪数组 `FINAL_ANSWER: [A, C]`）进入 R2。先做基数/合法键检查：单选多键、未知键直接 `invalid_format`，不会进入 R2。只发送片段与目标格式，不带题目、选项或评分反馈；响应必须是工具调用或标记声明，并扫描所有标记/工具及额外裸 JSON 声明：全部必须等价且与原值、原顺序机械一致，多处互相矛盾、裸 JSON 与标记冲突、无标记/工具的裸 JSON 或改值/增删/改序一律拒绝。 |
| R3 | 最多 1 次重推理。仅在先收全候选并排除实质作答、明确弃答、歧义、冲突和格式错误后，确认输出技术截断（未闭合声明/无完整终答的 `length`）或 `finish_reason=tool_calls` 且缺失调用、无任何可提交内容时触发；发送原盲题与冻结兜底提示，保持同模式、同预算、同采样与同 seed；R3 后只再走 R1，不递归。答错、明确弃答、冲突、单选多键、越界键、截断前已有完整终答绝不触发 R3。填空裸值先排除弃答、工具确认语、推导提示和截断散文，不把任意短单行当答案。 |
| T | 仅传输/限流/5xx/408/(200 坏响应包) 触发同参数同 seed 退避重试；3xx 不跟随重定向，按配置故障处理；4xx 即使读取错误体失败也保持致命错误并中止整批，不记为模型异常。全题硬上限 3 次物理请求（R0、R2、R3、T 共用）；续跑不重置预算。 |

### 3.3 五类互斥终态

有合法唯一提交即有效（`valid`，正确/错误离线判分）；否则：

- `not_attempted`：应测但从未发出任何请求；
- `request_failed`：发出请求但从未获得任何可消费响应；
- `invalid_format`：可消费响应中存在明确违例候选（单选多键、未知键、嵌套数组、空白与实值混合等）；
- `parse_error`：非空作答无法定位唯一可信提交（冲突、破损声明、仅推导无结论、修复改值被拒等）；
- `missing_prediction`：空白、空数组或明确弃答。

多种失败证据优先级：`invalid_format > parse_error > missing_prediction`。已有可消费响应时，后续网络错误不会覆盖原响应证据。异常按五类原因分别计数；`attempted = N − not_attempted`。

## 4. 运行目录与增量存储

每个 run 独占创建 `<output-dir>/run-<run_id>/`（`run_id` 默认 UTC 时间戳+随机短码，可由 `--run-id` 指定）：

| 文件 | 内容 |
|---|---|
| `protocol.json` | 不可变协议字段 + `protocol_hash`；包含脱敏 `base_url`、`concurrency`、提示词/工具/恢复版本指纹与解码预算，续跑不得静默更换端点或并发。 |
| `blind-source.json` | 盲题原始字节快照，哈希等于 `dataset_sha256`。 |
| `snapshot.json` | 脱敏配置、冻结提示词/工具模板、当前代码 commit、Node/平台、后端构建、数据指纹。 |
| `events.jsonl` | 追加式事件日志：`request_intent`（先落意图再发请求）→ `request_result`（完整响应或错误）→ `recovery_decision` → `terminal`。读取端按 1 MiB 块流式逐行解析校验，不整文件读入/不整文件重写。 |
| `terminals.json` | 增量终态索引：`writeTerminal` 只追加事件并更新内存索引，每 500 个终态与最终 `flush()` 原子落盘快照；事件日志是权威来源，崩溃/缺索引时写模式打开会流式重建，只读评分/封卷要求索引完整一致。 |
| `timing.json` | CLI 执行时序记录（`text-run-timing-v1`）：同一进程 `performance.now()` 从批处理开始前到最终 `store.flush()` 后的 `wall_ms`、首请求开始/末请求结束时间与偏移、`last_request_to_flush_ms`、物理请求数、`flushed: true` 与汇总计数；续跑无物理请求时首末请求时间为 `null`。 |
| `seal.json` / `seal.sha256` | `seal-run` 生成的完成态封卷（`text-seal-v1`）：绑定 run_id、协议哈希、盲题字节指纹、盲题 ID 顺序哈希、原始协议/快照/盲题/事件/终态文件 SHA-256、原始响应摘要、计数与代码提交/模型/模板/服务参数/后端构建指纹；`seal.sha256` 为 `seal.json` 字节哈希。封卷后写入模式打开被拒绝；对 dev 运行也支持可选的封卷校验。 |

内存与长日志：读取/续跑时只为“未终结问题”保留完整事件，已终结问题的完整 `response`/`request` 负载从内存丢弃，公开 `events` 仅保留轻量摘要；运行中追加超过 8M 字符重负载阈值会压缩已终结事件；10,000 题长输出场景不会把整份日志或全部原始响应常驻内存。终态索引不再每题重写整个 `terminals.json`，避免 O(N²) 磁盘写。

目录锁使用 `proper-lockfile`，防止同目录并发写入。续跑：

- 校验 protocol 哈希、提示词/工具/恢复版本指纹、盲题快照哈希、CLI 传入的模型/模式/解码/预算/超时/退避/后端构建/`base_url`/并发是否一致；旧 v1/v2 版本日志拒绝续跑；正式 test 续跑还要求工作树干净、代码提交未变、模型文件/服务 props/模板/后端构建/盲题指纹实核一致；
- 尾行修复：完整 JSON 但缺 LF 时只追加 LF；最后一段无 LF 且 JSON 不完整时只截断该尾段（`truncate`），不重写整份日志；以 LF 结尾的非法/损坏记录不会被当作尾部忽略；中段损坏、冲突终态、异轮 run_id、未知 ID、未知事件类型、哈希不符均立即停止；
- 每个已保存意图校验 `request_sha256` 与请求体一致，并按冻结协议/提示词/seed/模式/预算重建请求体比对；拒绝终态后追加请求、终态内外题号不一致、attempt_no 不连续、终态次数/attempted 与意图数不符、所有意图必须有结果、valid 必须有响应、request_failed 不得有可消费响应、not_attempted 不得有意图；
- 已终态（包括失败异常）直接跳过，不反复续跑刷异常；
- 已落请求结果但未写终态：离线重放确定性状态机补写终态，不重发请求；状态机分开“持久化意图总数”和“本次重放已消费次数”，第三次 R0/R2/R3/T 响应或仅留意图都可离线收敛且不发第四次请求；
- 已落请求意图但无结果：记录 `interrupted` 结果并消耗一次预算，再按剩余预算决定是否 T 重试（不会无痕重发或重置预算）。

## 5. 离线评分与 Predictions

- 填空题规则 `fill-width-trim-v1`：仅对双方做 `U+FF01..U+FF5E → ASCII`、`U+3000 → 空格`，再 `trim()`；保留内部空白、大小写、标点、上标、圈号、度数与 LaTeX；禁止全串 NFKC。按 `answers[]` 顺序逐空比较，多空全对才 1 分；`answer_text` 不参与评分。
- 数学扩展配置接口：默认 `math.mode="off"`；传入 `exact_rational`/`tolerance` 等未实现模式直接拒绝，不会静默降级。规则配置、实现与适用范围联合哈希写入 `config.scoring_config_sha256` 与 `ScoringAudit_*.json`。
- `score` 先核对 gold 与盲题 ID 全集、重复、题型和选项键合法性；gold 缺失/冲突/非法键属于评测故障，不写 Predictions。默认只接受所有题项已终结的完整 run；dev 合规中间稿必须显式传 `--allow-incomplete-draft` 才将未调度项记为 `not_attempted`。**正式 `test` 运行禁止 `--allow-incomplete-draft`，且必须通过 `seal-run` 封卷、校验封卷哈希并确认 10,000 个终态后才可评分；缺少封卷或封卷被篡改直接拒绝。** dev 运行若已封卷也强制校验；未封卷运行正常评分。评分在 run 锁内以只读方式打开事件日志/终态索引，不修改证据；同一输出路径下拒绝覆盖内容不同的既有 Predictions 或不同批次的 ScoringAudit。
- 导出前执行结构校验（严格四键行、ID 原序一一对应、按盲题无 gold 校验真实选项键/基数/去重与填空非空文本、严格整数计数与有限 0..1 比率拒绝字符串/NaN/越界值、类型/组计数、宏平均）与独立逐题重算；任何不一致不落盘。`compare-predictions` 复用同一结构检查，拒收畸形选项/文本或字符串比率。
- `Predictions_<model_id>_<run_id>.json` 严格符合 `docs/phase1_predictions.schema.json`；JSON 内比率不人为舍入（命令行展示保留 6 位）。行结构仍为固定四键 `id/prediction/score/loss_reason`，不新增字段。
- `ScoringAudit_<model_id>_<run_id>.json`（`scoring-audit-v2`）记录 Predictions 文件字节哈希、gold 指纹、盲题指纹、评分规则/哈希、协议/提示词/工具/恢复版本、代码提交、模型/模板/服务参数/后端构建指纹、`seal_sha256`（未封卷 dev 为 `null`）与评分时间。
- `compare-predictions` 比较前必须加载并校验两份 `ScoringAudit`：默认由 `Predictions_*.json` 推导同目录 `ScoringAudit_*.json`，也可用 `--base-audit`/`--target-audit` 显式指定；核对 Predictions 字节哈希/文件名/模型/run/split、同一 gold 指纹、同一盲题指纹、同一评分版本/配置哈希与协议版本。任一缺失或不匹配即拒绝比较；通过后比较结果 JSON 与 Markdown 追加 `audit_binding`（两份审计、Predictions、gold 与盲题的 SHA-256），不改变 Predictions 四键结构。

## 6. 测试与验证命令

```sh
cd pi-1.6.0/packages/edubench
node ../../node_modules/vitest/dist/cli.js --run \
  test/text-blind.test.ts test/text-recovery.test.ts test/text-scoring.test.ts \
  test/text-run.test.ts test/text-cli.test.ts test/text-phase2e.test.ts \
  test/domain.test.ts test/metrics.test.ts test/runner.test.ts test/cli.test.ts
```

当前测试规模：**10 个文件、158 passed / 1 skipped**（跳过为原有 Windows 符号链接测试；Phase 2E 新增 M1 回归、封卷/协议身份/正式 Test 门槛、10,000 题合成长输出流式读取/续跑/封卷/评分容量验证与 C4 审计绑定测试）。除原有覆盖外，新增：`text-recover-v3` 推理兜底示例/撤回/尾行/冲突守卫、裸 JSON 示例与推导数组忽略、填空标记/JSON/工具弃答、单选伪数组直接 R1、R2 混合声明拒收；协议新字段与正式 test 身份缺失/旧恢复版本拒绝；封卷完整性、文件篡改拒绝、封卷后写模式拒绝、审计 `seal_sha256` 绑定；10,000 题 >20MiB 长日志流式打开内存有界（完整响应不常驻）、离线续跑 2 题、封卷与离线评分；比较强制双审计绑定及 gold/配置/盲题/预测哈希不匹配拒绝；CLI `seal-run`、续跑封卷快捷返回、时序 `timing.json` 字段。

补充验证（在 `pi-1.6.0/` 下）：

```sh
node node_modules/typescript/bin/tsc --noEmit -p packages/edubench/tsconfig.json
node scripts/check-ts-relative-imports.mjs
node scripts/biome-check.mjs
# 工作区探针
node ../docs/phase2_reviewer_probes.mjs
node ../docs/phase2d_cpu.mjs
node ../perf/bench/verify-dev-blind.mjs
```
