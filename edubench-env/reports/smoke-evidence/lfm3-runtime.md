# LFM3 needs llama.cpp build 12088; b11669 predates the lfm3 architecture
- b11669 fails: "unknown model architecture: 'lfm3'" and "Failed to load CLIP model" during mmproj load.
- b12088 (downloaded for the tool_choice experiment) loads the same GGUF and mmproj at 49152 ctx, CUDA active (~3.4 GB GPU memory) after copying cublas64_12.dll, cublasLt64_12.dll, cudart64_12.dll from the b11669 bin folder into the b12088 folder.
- Consequence: Qwen3.5-2B/4B and MiniCPM-V 4.7 1B run on b11669; LFM3-VL-2B runs on b12088. Disclosed as a per-model runtime difference.
Evidence: the local b12088 server log and the LFM3 smoke runs (not committed); the recorded summary is in `edubench-env/reports/smoke-16-metrics.json`.
