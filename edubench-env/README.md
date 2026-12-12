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
