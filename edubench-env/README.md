# edubench-env

`pi-1.6.0/` 之外的全部评测环境资产：模型端点配置、适配补丁、执行与监控脚本、部署记录、指标汇总。

## 目录

| 路径 | 说明 |
| --- | --- |
| `config/agent-dirs/sensenova/` | SenseNova-Loop-9B thinking off：`models.json`（端点 `127.0.0.1:8000`，`maxTokens` 2048） |
| `config/agent-dirs/sensenova-high/` | 同模型 thinking high 配置（`maxTokens` 4096） |
| `config/agent-dirs/gemma4/` | Gemma 4 12B thinking off：端点 `127.0.0.1:8001`，`maxTokens` 12288 |
| `config/agent-dirs/gemma4-high/` | Gemma 4 12B thinking high（未执行，`maxTokens` 4096） |
| `config/patch_parser2.py` | 给 vLLM `vllm/parser/gemma4.py` 打补丁，剥离选项值外层多余 ASCII 引号 |
| `config/make_template.py` | 从模型自带 chat template 生成强约束模板 `gemma4_strict.jinja` |
| `scripts/run_batch.sh` | 评测监工：探测 API 端口 → 跑 `edubench run` → 失败按 `--resume` 重试，最多 12 轮，直到 `coverage.complete` |
| `scripts/serve_gemma.sh` | Colab 上启动 vLLM 的脚本（归档版本，见下方参数差异） |
| `scripts/summarize_off.py` | 从 `trials.jsonl` 汇总指标与失败分类 |
| `scripts/monitor/` | 隧道守护（`tunnel.sh`、`tunnel2.sh`）、错误尖峰熔断（`breaker.sh`）、卡死检测（`stall.sh`）、截止时间（`deadline.sh`）、快照归档（`archive.sh`）、心跳记录（`agent_watch.sh`、`status.sh`） |
| `reports/` | 环境巡检、部署清单、三组批次汇总、指标 JSON |

## agent-dir 与 `--agent-dir`

EduBench 通过 agent dir 读取 `auth.json` 与 `models.json`。本仓库只提交 `models.json`（`apiKey` 为占位值 `local`），运行前在本地补一份 `auth.json`：

```json
{ "openai": { "apiKey": "local" } }
```

若端点不在本机，把 `models.json` 里的 `baseUrl` 改成实际地址。

## 启动与参数

推理服务的权威启动参数在 [`reports/deployment-manifest.json`](reports/deployment-manifest.json)。归档的 `scripts/serve_gemma.sh` 是早期版本，实际跑完全部 1993 题时用的是更宽的上限：

- `--max-model-len 40960`（归档脚本 16384）
- `--limit-mm-per-prompt '{"image": 16}'`（归档脚本 `image=1`）
- 额外的 `--chat-template /content/gemma4_strict.jinja`，由 `config/make_template.py` 生成

SenseNova 走 SGLang（PR #47281，commit `c339aa229dcb2c2abf74485cc7163eb19a6a330b`），最终稳定参数为 `--context-length 32768 --mem-fraction-static 0.55`，显存 23034 MiB 的 L4 上不会再 OOM。SGLang 启动脚本未归档，命令见部署清单的 `launch` 字段。

## 未归档的项

- Colab 侧 venv 创建与依赖安装（`uv venv` + 源码编译 SGLang/vLLM）没有落盘，步骤记录在 [`reports/00-env-audit.md`](reports/00-env-audit.md)。
- `gemma4_strict.jinja` 本身没有提交，用 `python3 config/make_template.py <原模板> <输出路径>` 重新生成；注入位置必须在工具声明之前，放在之后不生效。
- 三组 batch 的 `trials.jsonl` / `sessions/*.jsonl` 体积达数百 MB，未放入本仓库；指标与失败分类见 `reports/`。

## smoke-16 本地循环（2026-11-27）

在 1993 题全量批次之外，新增一轮 16 题高信号探针（`smoke-16`）对四个模型做本地 llama.cpp 冒烟与协议适配验证；同时 `pi-1.6.0/packages/edubench` 升级为三轮修复与双轨合规指标。

| 路径 | 说明 |
| --- | --- |
| `config/smoke-16.jsonl`、`config/smoke-16.manifest.json` | 16 题探针集与选取依据（运行时复制到 `data/高考数学题库/smoke-16.jsonl`，图片相对路径才可解析） |
| `config/agent-dirs/{qwen3.5-2b,qwen3.5-4b,minicpm-v-4.7-1b,lfm3-vl-2b}/` | 四个模型的 Pi 配置（provider `local-llamacpp`，本地端口 19101–19104，maxTokens 12288） |
| `scripts/smoke/` | 本地冒烟循环、图片载荷取证、补充判分脚本；用法与目录布局见该目录 `README.md` |
| `reports/SMOKE_LOOP_REPORT.md` | Phase 1–4 执行报告：底座改造、门禁、四模型结果、偏差、全量评测命令 |
| `reports/smoke-16-summary.md`、`reports/smoke-16-metrics.json` | smoke-16 对比表：有效提交率、首轮合规率、修复归因、思考覆盖 |
| `reports/rescue-scoring.md`、`reports/rescue-results.json` | 对丢弃试次的补充判分（文本申明协议；不替代工具协议口径） |
| `reports/smoke-deployment-manifest.json` | 四个模型的权重、SHA256、启动命令、`/props` 探测与 smoke 摘要 |
| `reports/smoke-evidence/` | 协议探针记录：多模态 `tool_choice` 缺陷、MiniCPM 参数问题、LFM3 运行时要求、图片载荷汇总 |

结果摘要：Qwen3.5-4B 与 LFM3-VL-2B 两种思考模式通过门禁（16/16、有效提交 100%）；Qwen3.5-2B（75%）与 MiniCPM-V 4.7 1B（81.3% / 87.5%）的缺口分别来自 llama.cpp 在多模态请求上忽略 `tool_choice`、以及模型不遵守统一工具协议。原始 run、session 与权重不提交；脚本和报告的重新生成方式见 `scripts/smoke/README.md`。
