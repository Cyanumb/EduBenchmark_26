/** CLI handlers for the text-only blind evaluation path: text-run, score, compare-predictions. */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadBlindDataset } from "./blind.ts";
import { comparePredictionFiles, formatComparisonMarkdown } from "./compare.ts";
import { DEFAULT_SCORING_CONFIG, resolveScoringConfig } from "./fill-blank.ts";
import { runTextBatch, TextRunFatalError } from "./run.ts";
import { formatSummaryDisplay, scoreTextRun } from "./score.ts";
import { buildProtocol, createTextRun, generateRunId, loadRunFiles, RunStore, withTextRunLock } from "./storage.ts";
import type { DecodingConfig, PredictionSplit, ThinkingMode } from "./types.ts";

const stringOption = { type: "string" } as const;
const booleanOption = { type: "boolean" } as const;

function required(value: string | undefined, name: string): string {
	if (!value?.trim()) throw new Error(`Missing --${name}`);
	return value;
}

function parseIntegerOption(value: string, name: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
	if (!/^\d+$/.test(value)) throw new Error(`--${name} must be an integer from ${minimum} to ${maximum}`);
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
		throw new Error(`--${name} must be an integer from ${minimum} to ${maximum}`);
	}
	return parsed;
}

function parseNumberOption(value: string, name: string, minimum: number, maximum: number): number {
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
		throw new Error(`--${name} must be a finite number from ${minimum} to ${maximum}`);
	}
	return parsed;
}

function parseThinking(value: string): ThinkingMode {
	if (value !== "off" && value !== "high") throw new Error("--thinking must be off or high");
	return value;
}

function parseSplit(value: string): PredictionSplit {
	if (value !== "train" && value !== "dev" && value !== "test") throw new Error("--split must be train, dev or test");
	return value;
}

function sanitizeBaseUrl(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error("--base-url must be a valid URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("--base-url must use http or https");
	url.username = "";
	url.password = "";
	url.search = "";
	url.hash = "";
	return url.href.replace(/\/+$/u, "");
}

async function readJsonInput(path: string, label: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(resolve(path), "utf8")) as unknown;
	} catch {
		throw new Error(`Cannot read ${label} JSON: ${path}`);
	}
}

function buildDecoding(values: Record<string, string | boolean | undefined>): DecodingConfig {
	const maxTokens = parseIntegerOption(
		required(values["max-tokens"] as string | undefined, "max-tokens"),
		"max-tokens",
		1,
	);
	const temperature = parseNumberOption((values.temperature as string | undefined) ?? "0.2", "temperature", 0, 2);
	const topP = parseNumberOption((values["top-p"] as string | undefined) ?? "0.95", "top-p", 0, 1);
	const topK = parseIntegerOption((values["top-k"] as string | undefined) ?? "40", "top-k", 0);
	const minP = parseNumberOption((values["min-p"] as string | undefined) ?? "0.05", "min-p", 0, 1);
	return { temperature, top_p: topP, top_k: topK, min_p: minP, max_tokens: maxTokens, seed_mode: "sha256-id-v1" };
}

async function textRun(args: string[]): Promise<number> {
	const { values } = parseArgs({
		args,
		options: {
			blind: stringOption,
			split: stringOption,
			model: stringOption,
			"model-version": stringOption,
			"dataset-version": stringOption,
			"base-url": stringOption,
			thinking: stringOption,
			"output-dir": stringOption,
			"run-id": stringOption,
			concurrency: stringOption,
			"max-tokens": stringOption,
			temperature: stringOption,
			"top-p": stringOption,
			"top-k": stringOption,
			"min-p": stringOption,
			"timeout-ms": stringOption,
			"retry-backoff-ms": stringOption,
			"backend-build": stringOption,
			"api-key-env": stringOption,
			"server-props": stringOption,
			"expected-dataset-sha256": stringOption,
			"no-shuffle": booleanOption,
			resume: stringOption,
			"output-root": stringOption,
		},
	});
	if (values["no-shuffle"] !== true) {
		throw new Error(
			"text-run requires explicit --no-shuffle; shuffling, seeds, variants and subsets are not supported",
		);
	}
	const apiKeyEnv = (values["api-key-env"] as string | undefined) ?? "LLAMA_API_KEY";
	const apiKey = process.env[apiKeyEnv]?.trim() ? (process.env[apiKeyEnv] as string).trim() : null;
	const concurrencyRaw = values.concurrency as string | undefined;

	if (values.resume !== undefined) {
		const saved = await loadRunFiles(values.resume);
		if (values.split !== undefined && parseSplit(values.split) !== saved.protocol.split) {
			throw new Error("--split does not match the saved run protocol");
		}
		if (values.model !== undefined && values.model !== saved.protocol.model_id) {
			throw new Error("--model does not match the saved run protocol");
		}
		if (values["model-version"] !== undefined && values["model-version"] !== saved.protocol.model_version) {
			throw new Error("--model-version does not match the saved run protocol");
		}
		if (values["dataset-version"] !== undefined && values["dataset-version"] !== saved.protocol.dataset_version) {
			throw new Error("--dataset-version does not match the saved run protocol");
		}
		if (values.thinking !== undefined && parseThinking(values.thinking) !== saved.protocol.thinking) {
			throw new Error("--thinking does not match the saved run protocol");
		}
		if (values.blind !== undefined) {
			const blind = await loadBlindDataset(resolve(values.blind), { split: saved.protocol.split });
			if (blind.sha256 !== saved.protocol.dataset_sha256) {
				throw new Error("--blind fingerprint does not match the saved run protocol");
			}
		}
		if (
			values["expected-dataset-sha256"] !== undefined &&
			values["expected-dataset-sha256"] !== saved.protocol.dataset_sha256
		) {
			throw new Error("--expected-dataset-sha256 does not match the saved run protocol");
		}
		const decoding = buildDecoding({
			...values,
			"max-tokens": (values["max-tokens"] as string | undefined) ?? String(saved.protocol.decoding.max_tokens),
			temperature: (values.temperature as string | undefined) ?? String(saved.protocol.decoding.temperature),
			"top-p": (values["top-p"] as string | undefined) ?? String(saved.protocol.decoding.top_p),
			"top-k": (values["top-k"] as string | undefined) ?? String(saved.protocol.decoding.top_k),
			"min-p": (values["min-p"] as string | undefined) ?? String(saved.protocol.decoding.min_p),
		});
		if (JSON.stringify(decoding) !== JSON.stringify(saved.protocol.decoding)) {
			throw new Error("Decoding parameters do not match the saved run protocol");
		}
		const timeoutMs =
			values["timeout-ms"] !== undefined
				? parseIntegerOption(values["timeout-ms"] as string, "timeout-ms", 1)
				: saved.protocol.timeout_ms;
		if (timeoutMs !== saved.protocol.timeout_ms)
			throw new Error("--timeout-ms does not match the saved run protocol");
		const backoffMs =
			values["retry-backoff-ms"] !== undefined
				? parseIntegerOption(values["retry-backoff-ms"] as string, "retry-backoff-ms", 0)
				: saved.protocol.retry_backoff_ms;
		if (backoffMs !== saved.protocol.retry_backoff_ms) {
			throw new Error("--retry-backoff-ms does not match the saved run protocol");
		}
		if (values["backend-build"] !== undefined && values["backend-build"] !== saved.protocol.backend_build) {
			throw new Error("--backend-build does not match the saved run protocol");
		}
		const baseUrl = sanitizeBaseUrl((values["base-url"] as string | undefined) ?? saved.protocol.base_url);
		if (baseUrl !== saved.protocol.base_url) {
			throw new Error("--base-url does not match the saved run protocol");
		}
		const concurrency =
			concurrencyRaw !== undefined
				? parseIntegerOption(concurrencyRaw, "concurrency", 1)
				: saved.protocol.concurrency;
		if (concurrency !== saved.protocol.concurrency) {
			throw new Error("--concurrency does not match the saved run protocol");
		}
		return withTextRunLock(saved.runDir, async () => {
			const store = await RunStore.open(saved.runDir, { repairTail: true });
			console.log(`Resuming run ${saved.protocol.run_id} at ${saved.runDir}`);
			const summary = await runTextBatch(store, {
				baseUrl,
				apiKey,
				concurrency,
				onProgress: ({ completed }) => {
					if (completed % 100 === 0) {
						console.log(`Progress ${completed}/${store.blind.questions.length}`);
					}
				},
			});
			console.log(
				`Planned ${summary.planned}, terminal ${summary.completed}, pending ${summary.pending}, valid submissions ${summary.valid}, anomalies ${summary.anomalies}`,
			);
			return summary.pending === 0 ? 0 : 1;
		});
	}

	const blindPath = resolve(required(values.blind as string | undefined, "blind"));
	const split = parseSplit(required(values.split as string | undefined, "split"));
	const modelId = required(values.model as string | undefined, "model");
	const modelVersion = required(values["model-version"] as string | undefined, "model-version");
	const baseUrl = sanitizeBaseUrl(required(values["base-url"] as string | undefined, "base-url"));
	const thinking = parseThinking(required(values.thinking as string | undefined, "thinking"));
	const decoding = buildDecoding(values);
	const timeoutMs =
		values["timeout-ms"] !== undefined
			? parseIntegerOption(values["timeout-ms"] as string, "timeout-ms", 1)
			: 600_000;
	const retryBackoffMs =
		values["retry-backoff-ms"] !== undefined
			? parseIntegerOption(values["retry-backoff-ms"] as string, "retry-backoff-ms", 0)
			: 200;
	const concurrency = parseIntegerOption((concurrencyRaw as string | undefined) ?? "1", "concurrency", 1);
	const backendBuild = (values["backend-build"] as string | undefined) ?? null;
	const blind = await loadBlindDataset(blindPath, { split });
	const expectedSha = values["expected-dataset-sha256"] as string | undefined;
	if (expectedSha !== undefined) {
		if (!/^[a-f0-9]{64}$/.test(expectedSha)) throw new Error("--expected-dataset-sha256 must be a sha256 hex digest");
		if (expectedSha !== blind.sha256)
			throw new Error("Blind input fingerprint does not match --expected-dataset-sha256");
	}
	const datasetVersion =
		(values["dataset-version"] as string | undefined)?.trim() || `blind-${blind.sha256.slice(0, 12)}`;
	const runId = (values["run-id"] as string | undefined) ?? generateRunId();
	const protocol = buildProtocol({
		runId,
		split,
		modelId,
		modelVersion,
		datasetVersion,
		datasetSha256: blind.sha256,
		datasetCount: blind.questions.length,
		thinking,
		decoding,
		concurrency,
		backendBuild,
		baseUrl,
		retryBackoffMs,
		timeoutMs,
	});
	const serverProps =
		values["server-props"] !== undefined
			? await readJsonInput(values["server-props"] as string, "server-props")
			: undefined;
	const outputRoot = resolve(
		(values["output-dir"] as string | undefined) ?? (values["output-root"] as string | undefined) ?? "text-runs",
	);
	const runDir = await createTextRun({ outputRoot, protocol, blind, serverProps });
	return withTextRunLock(runDir, async () => {
		const store = await RunStore.open(runDir, { repairTail: true });
		console.log(`Run ${protocol.run_id} directory ${runDir}`);
		console.log(
			`Planned ${store.blind.questions.length}, pending ${store.blind.questions.filter((q) => !store.terminals.has(q.id)).length}, thinking ${protocol.thinking}, enable_thinking ${protocol.thinking === "high"}`,
		);
		const summary = await runTextBatch(store, {
			baseUrl,
			apiKey,
			concurrency,
			onProgress: ({ completed }) => {
				if (completed % 100 === 0) console.log(`Progress ${completed}/${store.blind.questions.length}`);
			},
		});
		console.log(
			`Planned ${summary.planned}, terminal ${summary.completed}, pending ${summary.pending}, valid submissions ${summary.valid}, anomalies ${summary.anomalies}`,
		);
		return summary.pending === 0 ? 0 : 1;
	});
}

async function score(args: string[]): Promise<number> {
	const { values } = parseArgs({
		args,
		options: {
			"run-dir": stringOption,
			gold: stringOption,
			"out-dir": stringOption,
			"scoring-config": stringOption,
			"allow-incomplete-draft": booleanOption,
		},
	});
	const scoringConfig =
		values["scoring-config"] !== undefined
			? await readJsonInput(values["scoring-config"] as string, "scoring-config")
			: DEFAULT_SCORING_CONFIG;
	// Validate the scoring config before touching the run or gold files.
	resolveScoringConfig(scoringConfig);
	const result = await scoreTextRun({
		runDir: resolve(required(values["run-dir"] as string | undefined, "run-dir")),
		goldPath: resolve(required(values.gold as string | undefined, "gold")),
		outDir: resolve((values["out-dir"] as string | undefined) ?? "predictions"),
		scoringConfig,
		allowIncomplete: values["allow-incomplete-draft"] === true,
	});
	console.log(formatSummaryDisplay(result.document));
	console.log(`Predictions ${result.predictionsPath}`);
	console.log(`Scoring audit ${result.auditPath}`);
	return 0;
}

async function comparePredictions(args: string[]): Promise<number> {
	const { values } = parseArgs({
		args,
		options: {
			base: stringOption,
			target: stringOption,
			blind: stringOption,
			out: stringOption,
			"scoring-config": stringOption,
		},
	});
	const scoringConfig =
		values["scoring-config"] !== undefined
			? await readJsonInput(values["scoring-config"] as string, "scoring-config")
			: DEFAULT_SCORING_CONFIG;
	resolveScoringConfig(scoringConfig);
	const comparison = await comparePredictionFiles({
		basePath: resolve(required(values.base as string | undefined, "base")),
		targetPath: resolve(required(values.target as string | undefined, "target")),
		blindPath: resolve(required(values.blind as string | undefined, "blind")),
		scoringConfig,
	});
	process.stdout.write(`${formatComparisonMarkdown(comparison)}\n`);
	if (values.out !== undefined) {
		const outPath = resolve(values.out);
		await mkdir(dirname(outPath), { recursive: true });
		await writeFile(outPath, `${JSON.stringify(comparison, null, 2)}\n`, "utf8");
	}
	return 0;
}

export async function runTextCommand(command: string, args: string[]): Promise<number> {
	try {
		switch (command) {
			case "text-run":
				return await textRun(args);
			case "score":
				return await score(args);
			case "compare-predictions":
				return await comparePredictions(args);
			default:
				throw new Error(`Unknown text command ${command}`);
		}
	} catch (error) {
		if (error instanceof TextRunFatalError) {
			console.error(`edubench: fatal provider error: ${error.message}`);
		} else {
			console.error(`edubench: ${error instanceof Error ? error.message : String(error)}`);
		}
		return 1;
	}
}
