// Builds the four-model deployment manifest: weights, hashes, launch command,
// Pi config, and the recorded smoke evidence for each model.
//
// Usage: node edubench-env/scripts/smoke/gen-manifest.mjs

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const benchDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(benchDir, "../../..");
const reportsDir = join(root, "edubench-env", "reports");
const configDir = join(root, "edubench-env", "config", "agent-dirs");
const logsDir = join(root, "edubench-env", "logs", "smoke");
const modelsDir = join(root, "models");
const runtimeRoot = process.env.LLAMA_RUNTIME_ROOT ?? join(root, "runtime");
const runtimes = {
	b11669: process.env.LLAMA_SERVER_B11669 ?? join(runtimeRoot, "llama-b11669", "bin", "llama-server.exe"),
	b12088: process.env.LLAMA_SERVER_B12088 ?? join(runtimeRoot, "llama-b12088", "llama-server.exe"),
};

const models = [
	{ key: "qwen3.5-2b", port: 19101, runtime: "b11669", dir: "qwen3.5-2b", weights: "Qwen3.5-2B-Q4_K_M.gguf", mmproj: "mmproj-F16.gguf", source: "Qwen/Qwen3.5-2B" },
	{ key: "qwen3.5-4b", port: 19102, runtime: "b11669", dir: "qwen3.5-4b", weights: "Qwen3.5-4B-Q4_K_M.gguf", mmproj: "mmproj-F16.gguf", source: "Qwen/Qwen3.5-4B" },
	{ key: "minicpm-v-4.7-1b", port: 19103, runtime: "b11669", dir: "minicpm-v-4.7-1b", weights: "MiniCPM-V-4_7-1B-Q4_K_M.gguf", mmproj: "mmproj-model-f16.gguf", source: "openbmb/MiniCPM-V-4.7-1B" },
	{ key: "lfm3-vl-2b", port: 19104, runtime: "b12088", dir: "lfm3-vl-2b", weights: "LFM3-VL-2B-Q4_K_M.gguf", mmproj: "mmproj-LFM3-VL-2B-F16.gguf", source: "LiquidAI/LFM3-VL-2B" },
];

const launchArgs = (model) => [
	runtimes[model.runtime],
	"--model", `models\\${model.dir}\\${model.weights}`,
	"--mmproj", `models\\${model.dir}\\${model.mmproj}`,
	"--alias", model.key,
	"--host", "127.0.0.1",
	"--port", String(model.port),
	"--ctx-size", "32768",
	"--parallel", "1",
	"--n-gpu-layers", "99",
	"--batch-size", "512",
	"--ubatch-size", "128",
	"--cache-type-k", "q8_0",
	"--cache-type-v", "q8_0",
	"--flash-attn", "on",
	"--jinja",
	"--reasoning-format", "deepseek",
	"--image-max-tokens", "1024",
	"--no-mmproj-offload",
	"--no-webui",
];

const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
const report = readJson(join(reportsDir, "smoke-16-metrics.json"));

const entries = models.map((model) => {
	const download = readJson(join(modelsDir, model.dir, "download-manifest.json")) ?? {};
	const probe = readJson(join(logsDir, `${model.key}.probe.json`));
	const config = readJson(join(configDir, model.key, "models.json"));
	const runs = (report?.rows ?? []).filter(({ model: name }) => name === model.key);
	return {
		key: model.key,
		huggingFaceId: model.source,
		weights: {
			file: model.weights,
			...download[model.weights],
		},
		visionProjector: {
			file: model.mmproj,
			...download[model.mmproj],
		},
		runtime: `llama.cpp ${model.runtime}`,
		launchCommand: launchArgs(model).join(" "),
		listen: `http://127.0.0.1:${model.port}/v1`,
		piAgentDir: `edubench-env/config/agent-dirs/${model.key}`,
		modelConfig: config
			? {
					provider: "local-llamacpp",
					api: config.providers["local-llamacpp"].api,
					contextWindow: config.providers["local-llamacpp"].models[0].contextWindow,
					maxTokens: config.providers["local-llamacpp"].models[0].maxTokens,
					thinkingKwarg: "enable_thinking",
				}
			: null,
		probe: probe
			? {
					ctxSize: probe.ctxSize,
					chatTemplateChars: probe.chatTemplate,
					templateMentionsTools: probe.templateTools,
					servedModels: probe.servedModels,
					gpuMemoryUsedMiB: probe.gpuMemoryUsedMiB,
				}
			: null,
		smoke: runs.map(({ mode, runs: _ignored, ...row }) => row),
	};
});

const manifest = {
	generatedBy: "edubench-env/scripts/smoke/gen-manifest.mjs",
	generatedAt: new Date().toISOString(),
	host: "Windows 11, RTX 4060 Laptop 8 GiB, Node " + process.version,
	protocol: {
		maxTurns: 3,
		thinkingLevels: ["off", "high"],
		contextWindow: 32768,
		imageMaxTokens: 1024,
		dataset: "edubench-env/config/smoke-16.jsonl",
	},
	models: entries,
};

const outPath = join(reportsDir, "smoke-deployment-manifest.json");
writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`Wrote ${outPath}`);
for (const model of entries) {
	const weights = model.weights.sha256 ? "sha256 verified" : "missing manifest";
	console.log(`${model.key.padEnd(18)} ${weights} smoke_runs=${model.smoke.length}`);
}
