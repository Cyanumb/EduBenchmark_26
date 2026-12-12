#!/bin/bash
# 在 Colab 上启动 Gemma 4 12B (vLLM)。用法：bash serve_gemma.sh
export PATH=/content/venv-vllm/bin:/usr/local/cuda/bin:$PATH
export HF_HOME=/content/hf
pkill -f "vllm.entrypoints" 2>/dev/null
sleep 5
setsid nohup /content/venv-vllm/bin/vllm serve google/gemma-4-12B-it-qat-w4a16-ct \
  --served-model-name gemma-4-12b-it \
  --host 0.0.0.0 --port 8001 \
  --max-model-len 16384 \
  --gpu-memory-utilization 0.90 \
  --enable-auto-tool-choice \
  --tool-call-parser gemma4 \
  --reasoning-parser gemma4 \
  --limit-mm-per-prompt image=1 \
  --trust-remote-code \
  > /content/logs/gemma.log 2>&1 < /dev/null &
echo "launched pid=$!"
