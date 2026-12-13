# EduBenchmark_26

高考数学选择题评测环境的完整快照：题库、定制版 Pi 执行框架、以及在 Colab L4 上跑完的三组评测的配置与记录。

## 仓库内容

| 路径 | 内容 |
| --- | --- |
| `EduBench_Math.zip` | 高考数学题库（1993 题）与评分键，附 `.sha256` |
| `pi-1.6.0/` | 定制版 Pi 源码（monorepo `pi-monorepo`，全部包版本 1.6.0），含自研 `packages/edubench` |
| `edubench-env/` | 评测环境：模型配置、适配补丁、监控与续跑脚本、部署记录、指标汇总 |

`pi-1.6.0/` 是上游 `earendil-works/pi` 1.6.0 的功能裁剪快照，**不做升级**：`packages/edubench` 与 `packages/ai` 的模型数据都是针对本项目的定制，跟随上游升级会破坏评测基线。

这个 checkout 的开发历史按证据时间重建后记录在 `main` 的提交里（2026-11-20 起），重建方法与局限见 [`HISTORY-RECONSTRUCTION.md`](HISTORY-RECONSTRUCTION.md)，旁证见 [`evidence/`](evidence/README.md)。

## 已完成的批次

题库固定为第一批 1993 题（`01_full`），两个模型各跑 thinking off，另加一组 thinking high。

| 批次 | 覆盖 | 总体准确率 | 格式遵循率 | 备注 |
| --- | --- | --- | --- | --- |
| SenseNova-Loop-9B, thinking off | 1993/1993 | 35.42% | 78.88% | SGLang + AWQ 4bit |
| Gemma 4 12B, thinking off | 1993/1993 | 52.58% | 52.89% | vLLM；合规样本内准确率 96.3% |
| SenseNova-Loop-9B, thinking high | 1993/1993 | 77.92% | 78.98% | 同一 1993 题 |

三组 run 的 `coverage.complete` 均为 `true`，无 error 试次。明细见 [`edubench-env/reports/`](edubench-env/reports/)。

## 复现

前提：Node.js >= 22.19（实测 v22.23.2），Python 3.12+（校验脚本），一个支持 tool call 的 OpenAI 兼容推理端点。

```sh
cd pi-1.6.0
npm ci --ignore-scripts
npm run hydrate:model-data

unzip ../EduBench_Math.zip -d ../data

packages/edubench/bin/edubench validate \
  --dataset ../data/questions.jsonl --out ../results/validation

packages/edubench/bin/edubench run \
  --dataset ../data/questions.jsonl \
  --provider <provider> --model <model-id> --thinking off \
  --concurrency 4 --agent-dir <edubench-env/config/agent-dirs/...> \
  --out ../results
```

模型端点、采样参数和启动命令见 [`edubench-env/reports/deployment-manifest.json`](edubench-env/reports/deployment-manifest.json) 与 [`edubench-env/README.md`](edubench-env/README.md)。

## 已知偏差（已在报告中披露）

- Gemma 4 12B 在原始系统提示下会用纯文本写 `submit_answer(...)` 而不触发原生 `<|tool_call>` 协议，因此注入了仅允许工具调用的模板约束（`edubench-env/config/make_template.py`）。
- vLLM `gemma4` 解析器会把选项解析成 `"\"D\""`，用 `edubench-env/config/patch_parser2.py` 剥离多余引号。
- 两个模型的 `maxTokens` 不同（SenseNova 2048，Gemma 12288），跨模型比较的是各自最优配置下的结果，不是等预算对比。
