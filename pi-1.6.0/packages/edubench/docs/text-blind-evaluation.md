# 文字题库盲评链路（text-v1）

本包保留原有 Pi 选项题评测命令（`validate` / `run` / `report` / `compare`）作为旧功能回归路径；正式文字题库盲评使用新增的独立入口：

- `edubench text-run`：盲推理执行器（只读盲题，不读取 gold，不评分，不显示正确率）
- `edubench score`：无模型、无网络的独立离线评分与 Predictions 导出
- `edubench compare-predictions`：两份 Predictions 的共同有效样本比较

合同冻结依据见工作区 `docs/phase1_spec_review.md` 与 `docs/phase1_predictions.schema.json`（`text-predictions-v1`、`fill-width-trim-v1`、`text-recover-v1`）。

## 1. 盲测输入与 Gold 隔离

盲题输入严格只允许 7 个字段：`id, school_stage, grade, subject, question_type, question, choices`。任何 `answers`、`answer_text`、未知字段、重复/缺失 ID、非法题型或选项结构都会直接报错退出，报错不回显题目/答案原文。`--split test` 额外强制：

- 恰好 10,000 条；单选 9,587、多选 147、填空 266；
- 可通过 `--expected-dataset-sha256 <sha256>` 绑定正式盲题文件指纹（当前正式盲题字节 SHA-256 为 `3a2ff50eb1b8de82c2a52da4b919bbf0009293a3c77ba8e06ea15c7d198221a8`）。

`text-run` 没有任何 gold 参数或路径；不计算 gold 哈希、不在线判分、不输出正确率，也不存在实时正确率界面。`score` 与 `compare-predictions` 只离线读取 scoring 配置、gold 与 Predictions JSON，不发起网络请求。

## 2. 命令示例

以下示例在 `pi-1.6.0/` 下执行（Windows 使用 `node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts ...`，或直接使用 POSIX 启动器 `packages/edubench/bin/edubench`）：

```sh
# Thinking Off 正式盲评（先冻结模型、提示词、预算、评分规则；不得缩小范围）
packages/edubench/bin/edubench text-run \
  --blind ../data/blind/test_blind.json --no-shuffle --split test \
  --expected-dataset-sha256 3a2ff50eb1b8de82c2a52da4b919bbf0009293a3c77ba8e06ea15c7d198221a8 \
  --model qwen3.5-2b --model-version "Qwen3.5-2B-Q4_K_M:<gguf-sha256>" \
  --base-url http://127.0.0.1:19101/v1 --thinking off \
  --max-tokens 12288 --temperature 0.2 --top-p 0.95 --top-k 40 --min-p 0.05 \
  --output-dir ../runs --concurrency 1 --timeout-ms 600000 --retry-backoff-ms 200 \
  --backend-build b11669-620d2225c

# Thinking High（仅 thinking 切换；其余冻结参数与 Off 一致）
packages/edubench/bin/edubench text-run ... --thinking high --output-dir ../runs

# 中断续跑（不重置每题 3 次物理请求预算，只调度未终结任务）
packages/edubench/bin/edubench text-run --no-shuffle \
  --resume ../runs/run-<run_id> --concurrency 2

# 独立离线评分与 Predictions 导出（无模型、无网络）
packages/edubench/bin/edubench score \
  --run-dir ../runs/run-<run_id> \
  --gold ../data/gold/test_gold.json \
  --out-dir ../predictions

# 共同有效样本比较（High − Off，输出 JSON 与 Markdown）
packages/edubench/bin/edubench compare-predictions \
  --base ../predictions/Predictions_<model>_<off_run_id>.json \
  --target ../predictions/Predictions_<model>_<high_run_id>.json \
  --blind ../data/blind/test_blind.json --out ../predictions/comparison.json
```

`text-run` 显式要求 `--no-shuffle`；未知选项（`--shuffle-seeds`、`--variant-pairs`、`--limit`、`--gold` 等）直接拒绝。`--api-key-env` 默认读取 `LLAMA_API_KEY`；密钥不进入日志、事件、快照或输出。`--server-props <json>` 可把服务端 `/props` 脱敏补丁随快照留存。

## 3. 运行时行为

### 3.1 请求与 Thinking 开关

- 直接 HTTP `POST {base_url}/chat/completions`，`stream: false`，禁用任何 SDK 隐式重试；
- 每个请求显式携带 `chat_template_kwargs.enable_thinking`：`off → false`，`high → true`；R0、R2、R3、T 重试全部保持同一模式；
- `max_tokens` 冻结，不因截断翻倍、不缩减、不关闭思考；`temperature/top_p/top_k/min_p` 冻结并进入协议哈希；
- `seed` 按 `sha256("sha256-id-v1:" + id)` 取前 4 字节无符号整数，同一题在 Off/High、修复、重推、传输重试中保持一致；
- 请求体（不含鉴权头）与完整响应对象（`content`、`reasoning_content`、`tool_calls`、`finish_reason`、`usage`、原始字段）逐次写入 `events.jsonl`。

### 3.2 分层恢复与兜底（`text-recover-v1`）

| 阶段 | 行为 |
|---|---|
| R0/R1 | 接受冻结提示词末行 `FINAL_ANSWER: [...]`、合法 JSON 数组/包装对象、`submit_answer({prediction:[...]})`（兼容 `selected_choices` 仅限选择题）。R1 定向宽窄+ASCII 大小写选项键匹配、compact 多键分词、唯一选项全文/`A. 文本` 匹配；多处声明等价合并，冲突拒收。`reasoning_content` 与 `content` 分存，仅当正文/工具无提交且思考通道出现完整唯一冻结终答标记时按 `r1_reasoning_marker` 标源恢复。 |
| R2 | 最多 1 次格式修复。仅当存在明确但缺包装的答案片段（如 `答案：A、C`、`答案：1/2`、伪数组 `FINAL_ANSWER: [A, C]`）时触发；只发送片段与目标格式，不带题目、选项或评分反馈。修复结果必须与原值、原顺序机械一致；改值/增删/改序/歧义一律拒绝。 |
| R3 | 最多 1 次重推理。仅限输出截断且无完整终答，或 `finish_reason=tool_calls` 但协议丢失提交；发送原盲题与冻结兜底提示，保持同模式、同预算、同采样与同 seed；R3 后只再走 R1，不递归。答错、明确弃答、冲突、单选多键、越界键绝不触发 R3。 |
| T | 仅传输/限流/5xx/408/(200 坏响应包) 触发同参数同 seed 退避重试；4xx 参数错误作为协议/配置故障中止整批，不记为模型异常。全题硬上限 3 次物理请求（R0、R2、R3、T 共用）；续跑不重置预算。 |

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
| `protocol.json` | 不可变协议字段 + `protocol_hash`（不含 base_url/concurrency；页面地址与并发可续跑调整）。 |
| `blind-source.json` | 盲题原始字节快照，哈希等于 `dataset_sha256`。 |
| `snapshot.json` | 脱敏配置、冻结提示词/工具模板、当前代码 commit、Node/平台、后端构建、数据指纹。 |
| `events.jsonl` | 追加式事件日志：`request_intent`（先落意图再发请求）→ `request_result`（完整响应或错误）→ `recovery_decision` → `terminal`。 |
| `terminals.json` | 原子替换的终态索引（与事件日志冲突/不一致即拒绝启动）。 |

目录锁使用 `proper-lockfile`，防止同目录并发写入。续跑：

- 校验 protocol 哈希、提示词/工具指纹、盲题快照哈希、CLI 传入的模型/模式/解码/预算/超时/退避/后端构建是否一致；
- 只修复最后一行未完成的 JSONL 尾行；中段损坏、冲突终态、异轮 run_id、未知 ID、哈希不符均立即停止；
- 已终态（包括失败异常）直接跳过，不反复续跑刷异常；
- 已落请求结果但未写终态：离线重放确定性状态机补写终态，不重发请求；
- 已落请求意图但无结果：记录 `interrupted` 结果并消耗一次预算，再按剩余预算决定是否 T 重试（不会无痕重发或重置预算）。

## 5. 离线评分与 Predictions

- 填空题规则 `fill-width-trim-v1`：仅对双方做 `U+FF01..U+FF5E → ASCII`、`U+3000 → 空格`，再 `trim()`；保留内部空白、大小写、标点、上标、圈号、度数与 LaTeX；禁止全串 NFKC。按 `answers[]` 顺序逐空比较，多空全对才 1 分；`answer_text` 不参与评分。
- 数学扩展配置接口：默认 `math.mode="off"`；传入 `exact_rational`/`tolerance` 等未实现模式直接拒绝，不会静默降级。规则配置、实现与适用范围联合哈希写入 `config.scoring_config_sha256` 与 `ScoringAudit_*.json`。
- `score` 先核对 gold 与盲题 ID 全集、重复、题型和选项键合法性；gold 缺失/冲突/非法键属于评测故障，不写 Predictions。
- 导出前执行结构校验（严格四键行、ID 原序一一对应、类型/组计数、宏平均）与独立逐题重算；任何不一致不落盘。
- `Predictions_<model_id>_<run_id>.json` 严格符合 `docs/phase1_predictions.schema.json`；JSON 内比率不人为舍入（命令行展示保留 6 位）。
- `ScoringAudit_<model_id>_<run_id>.json` 记录 gold 指纹、评分规则/哈希、封卷时间与 Predictions 文件哈希。

## 6. 测试与验证命令

```sh
cd pi-1.6.0/packages/edubench
node ../../node_modules/vitest/dist/cli.js --run \
  test/text-blind.test.ts test/text-recovery.test.ts test/text-scoring.test.ts \
  test/text-run.test.ts test/text-cli.test.ts \
  test/domain.test.ts test/metrics.test.ts test/runner.test.ts test/cli.test.ts
```

新增测试覆盖：严格 7 字段/假答案/缺失重复 ID 拒绝、官方 test 清单 10,000 题约束、宽度/上标/圈号、多空顺序与重复、五类异常与优先级、宏平均与总体区别、零分母 `null`、交集缺题型、结构/语义篡改拒绝、假 gold 哨兵隔离、错答不重试、5 选项单选、多选漏/多/混选、R1 工具/文字/冲突/推理隔离、R2 片段隔离与改值拒收、R3 截断/协议丢失与禁止触发场景、429/超时/坏响应包/4xx 致命、3 次硬预算、崩溃重放/未决意图/尾行修复/幂等续跑/损坏日志拒绝、并发池与请求字段留痕。
