# Phase 0 环境巡检（Colab CLI 远程 GPU）

采集时间：2026-11-24（Asia/Shanghai）。评测执行方式：模型部署在 Colab CLI 连接的远程 L4 实例，EduBench/Pi 在本地 macOS 主机执行，经 SSH 端口转发访问推理服务（127.0.0.1:8000 / 8001）。

## 远程推理实例（Colab session `edubench`）

| 项目 | 实测值 |
| --- | --- |
| GPU | NVIDIA L4，23034 MiB 显存，驱动 580.82.07 |
| CUDA | 13.0（`nvcc` 位于 /usr/local/cuda-13.0） |
| 实例形态 | Colab GPU，L4 Standard |
| CPU | 12 vCPU |
| 内存 | 52 GiB |
| 磁盘 | overlay 236 GiB（/content 可用约 220 GiB） |
| OS | Linux 6.6.159+（Ubuntu 24.04 基础镜像）x86_64 |
| Python | 系统 3.13.16；推理 venv 使用 /usr/bin/python3.12 |
| 空载显存 | 0 MiB / 23034 MiB |
| 计费 | 1.94 compute units/hr，余额 197.57（开始评测时 200） |

## 评测主机（本地）

| 项目 | 实测值 |
| --- | --- |
| OS | macOS（Apple Silicon） |
| Node.js | v22.23.2（满足 >= 22.19） |
| EduBench | pi-1.6.0，`npm ci --ignore-scripts` 完成，`npm run check:model-data` 通过 |
| 远程接入 | SSH ControlMaster + 端口转发 8000/8001；`work/monitor/tunnel.sh` 守护转发，`work/monitor/agent_watch.sh` 记录心跳 |

## 题库校验

```text
Valid choice questions 1993
Quarantined records 0
```

（`questions.jsonl`，与交付包预期一致。）

## 推理环境

| 组件 | 版本 |
| --- | --- |
| SGLang（SenseNova Loop PR #47281） | 源码 commit c339aa229dcb2c2abf74485cc7163eb19a6a330b |
| PyTorch（SGLang venv） | 2.14.1+cu130 |
| Transformers（SGLang venv） | 5.19.0 |
| vLLM（Gemma 4） | 0.34.0 |
| PyTorch（vLLM venv） | 2.14.0+cu130 |
| HF 缓存 | /content/hf（15 GiB，含两个模型权重） |

## 与提示词假设的差异

- 提示词面向 RTX 4060 Laptop 8GB，本次实际使用 Colab L4 24GB，两模型均可单卡常驻。
- 提示词要求 3 批次 × N 模型；本次按用户指示每个模型只跑批次 1（`01-full`，1993 题），不做 shuffle 与 variants。
- 推理在 Colab，评测进程在本地，`tmp` 与 `nvidia-smi` 观测分属两处，已由 `work/monitor/` 下的心跳与状态脚本统一记录。
