// Writes one Pi model config per plan model, all pointing at a local llama-server.
// The four configs share every compatibility flag, so a protocol difference between
// models can only come from the model itself.
//
// Usage: node edubench-env/scripts/smoke/gen-configs.mjs

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));

export const models = [
	{ key: "qwen3.5-2b", id: "qwen3.5-2b", port: 19101, ctx: 49152, dir: "qwen3.5-2b", weights: "Qwen3.5-2B-Q4_K_M.gguf", mmproj: "mmproj-F16.gguf" },
	{ key: "qwen3.5-4b", id: "qwen3.5-4b", port: 19102, ctx: 32768, dir: "qwen3.5-4b", weights: "Qwen3.5-4B-Q4_K_M.gguf", mmproj: "mmproj-F16.gguf" },
	{
		key: "minicpm-v-4.7-1b",
		id: "minicpm-v-4.7-1b",
		port: 19103,
		ctx: 49152,
		dir: "minicpm-v-4.7-1b",
		weights: "MiniCPM-V-4_7-1B-Q4_K_M.gguf",
		mmproj: "mmproj-model-f16.gguf",
	},
	{ key: "lfm3-vl-2b", id: "lfm3-vl-2b", port: 19104, ctx: 49152, dir: "lfm3-vl-2b", weights: "LFM3-VL-2B-Q4_K_M.gguf", mmproj: "mmproj-LFM3-VL-2B-F16.gguf" },
];

const compat = {
	supportsStore: false,
	supportsDeveloperRole: false,
	supportsReasoningEffort: false,
	supportsUsageInStreaming: true,
	supportsStrictMode: false,
	maxTokensField: "max_tokens",
	requiresThinkingAsText: false,
	supportsFinishReason: true,
	promptCacheKeyMode: "disabled",
	supportsLongCacheRetention: false,
};

const config = (model) => ({
	$schema: "https://pi.dev/schemas/models.schema.json",
	providers: {
		"local-llamacpp": {
			name: `Local llama.cpp (127.0.0.1:${model.port})`,
			baseUrl: `http://127.0.0.1:${model.port}/v1`,
			api: "openai-completions",
			apiKey: "local",
			authHeader: true,
			compat,
			models: [
				{
					id: model.id,
					name: `${model.key} (llama.cpp, Q4_K_M)`,
					input: ["text", "image"],
					reasoning: true,
					contextWindow: model.ctx,
					maxTokens: 12288,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					samplingParams: { temperature: 0.2, top_p: 0.95, top_k: 40, min_p: 0.05 },
					compat: {
						thinkingFormat: "chat-template",
						chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" } },
					},
				},
			],
		},
	},
});

const target = process.argv[2];
const selected = target ? models.filter(({ key }) => key === target) : models;
if (selected.length === 0) throw new Error(`Unknown model: ${target}`);
for (const model of selected) {
	const dir = join(scriptDir, "..", "..", "config", "agent-dirs", model.key);
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "models.json"), JSON.stringify(config(model), null, 2) + "\n");
	console.log(`Wrote ${resolve(join(dir, "models.json"))}`);
}
