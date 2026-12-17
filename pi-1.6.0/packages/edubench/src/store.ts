import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import lockfile from "proper-lockfile";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { type BenchmarkReport, planBenchmarkTrials, selectTrialQuestions } from "./domain/metrics.ts";
import { parseDatasetJson, parseDatasetJsonl } from "./domain/schema.ts";
import type {
	BenchmarkQuestion,
	QuarantinedRecord,
	QuarantineReason,
	RepairKind,
	RunProtocol,
	TrialIdentity,
	TrialObservation,
} from "./domain/types.ts";
import { MAX_TRIAL_TURNS } from "./domain/types.ts";
import { validateQuestionAssets } from "./pi-adapter/assets.ts";
import { hashRunProtocol } from "./pi-adapter/protocol.ts";

type DatasetFormat = "json" | "jsonl";
type DatasetQuarantine = QuarantinedRecord & { readonly detail?: string };
type SnapshotAsset = { readonly relativePath: string; readonly sha256: string };
type SourceAsset = SnapshotAsset & { readonly resolvedPath: string };

type PreparedDataset = {
	readonly format: DatasetFormat;
	readonly text: string;
	readonly questions: readonly BenchmarkQuestion[];
	readonly quarantined: readonly DatasetQuarantine[];
	readonly assets: readonly SourceAsset[];
	readonly datasetSha256: string;
};

type LoadedRun = {
	readonly protocol: RunProtocol;
	readonly questions: readonly BenchmarkQuestion[];
	readonly quarantined: readonly DatasetQuarantine[];
	readonly plan: readonly TrialIdentity[];
	readonly trials: Map<string, TrialObservation>;
};

const shaPattern = "^[a-f0-9]{64}$";
const shaString = Type.String({ pattern: shaPattern });
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const seed = Type.Integer({ minimum: 0, maximum: 0xffffffff });
const protocolSchema = Type.Object({
	schemaVersion: Type.Literal("1.0.0"),
	piVersion: Type.String(),
	nodeVersion: Type.String(),
	datasetSha256: shaString,
	systemPromptSha256: shaString,
	toolSchemaSha256: shaString,
	provider: Type.String(),
	modelId: Type.String(),
	api: Type.String(),
	baseUrl: Type.String(),
	modelConfigSha256: shaString,
	thinkingLevel: Type.String(),
	maxTurns: Type.Literal(MAX_TRIAL_TURNS),
	shuffleSeeds: Type.Array(seed, { uniqueItems: true }),
	trialSelection: Type.Optional(Type.Literal("variant-pairs")),
	protocolHash: shaString,
});
const snapshotSchema = Type.Object({
	format: Type.Union([Type.Literal("json"), Type.Literal("jsonl")]),
	text: Type.String(),
	acceptedIds: Type.Array(Type.String(), { uniqueItems: true }),
	assets: Type.Array(Type.Object({ relativePath: Type.String(), sha256: shaString })),
});
const reasons = [
	"invalid_json",
	"invalid_record",
	"invalid_schema_version",
	"invalid_id",
	"duplicate_id",
	"unsupported_question_type",
	"invalid_question",
	"invalid_choices",
	"invalid_answers",
	"invalid_asset_path",
	"invalid_metadata",
	"invalid_variant",
] as const satisfies readonly QuarantineReason[];
const quarantineSchema = Type.Object({
	recordNumber: Type.Integer({ minimum: 1 }),
	id: Type.Union([Type.String(), Type.Null()]),
	reason: Type.Union(reasons.map((reason) => Type.Literal(reason))),
	raw: Type.Unknown(),
	detail: Type.Optional(Type.String()),
});
const repairKinds = [
	"none",
	"no_tool_call",
	"wrong_tool",
	"invalid_choice_labels",
	"length",
	"error",
] as const satisfies readonly RepairKind[];
const trialStatusSchema = Type.Union([
	Type.Object({
		status: Type.Literal("completed"),
		turns: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
		score: Type.Union([Type.Literal(0), Type.Literal(1)]),
		formatCompliant: Type.Boolean(),
		normalizedAnswer: Type.Array(Type.String(), { uniqueItems: true }),
		firstTurnCompliant: Type.Boolean(),
		repaired: Type.Boolean(),
		repairKind: Type.Union(repairKinds.map((kind) => Type.Literal(kind))),
		usage: Type.Object({
			inputTokens: count,
			outputTokens: count,
			reportedReasoningTokens: Type.Union([count, Type.Null()]),
			cotCharLength: count,
		}),
	}),
	Type.Object({
		status: Type.Literal("error"),
		turns: Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
		error: Type.String(),
	}),
]);

export async function prepareDataset(path: string): Promise<PreparedDataset> {
	const file = resolve(path);
	const extension = extname(file).toLowerCase();
	if (extension !== ".json" && extension !== ".jsonl") throw new Error("Dataset filename must end in .json or .jsonl");
	const format: DatasetFormat = extension === ".json" ? "json" : "jsonl";
	const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(file));
	const parsed = parseDataset(format, text);
	const questions: BenchmarkQuestion[] = [];
	const quarantined: DatasetQuarantine[] = [...parsed.quarantined];
	const assets = new Map<string, SourceAsset>();
	let sourceRecords: Map<string, { recordNumber: number; raw: unknown }> | undefined;
	for (const question of parsed.questions) {
		try {
			const references = await validateQuestionAssets(question, dirname(file));
			const validated: SourceAsset[] = [];
			for (const { relativePath, resolvedPath } of references) {
				const asset = assets.get(relativePath) ?? {
					relativePath,
					resolvedPath,
					sha256: digest(await readFile(resolvedPath)),
				};
				if (asset.resolvedPath !== resolvedPath)
					throw new Error(`Image link changed during validation: ${relativePath}`);
				validated.push(asset);
			}
			for (const asset of validated) assets.set(asset.relativePath, asset);
			questions.push(question);
		} catch (error) {
			sourceRecords ??= indexSourceRecords(format, text, parsed.quarantined);
			const source = sourceRecords.get(question.id);
			if (!source) throw new Error(`Dataset parser did not retain source record ${question.id}`);
			quarantined.push({
				...source,
				id: question.id,
				reason: "invalid_asset_path",
				detail: error instanceof Error ? error.message : String(error),
			});
		}
	}
	const orderedAssets = [...assets.values()].sort((a, b) =>
		a.relativePath < b.relativePath ? -1 : Number(a.relativePath > b.relativePath),
	);
	quarantined.sort((a, b) => a.recordNumber - b.recordNumber);
	return {
		format,
		text,
		questions,
		quarantined,
		assets: orderedAssets,
		datasetSha256: fingerprint(text, orderedAssets),
	};
}

export async function writeQuarantine(directory: string, rows: readonly QuarantinedRecord[]): Promise<string> {
	await mkdir(directory, { recursive: true });
	const path = join(directory, "quarantine.jsonl");
	await writeAtomic(path, jsonl(rows));
	return path;
}

export async function createRun(out: string, dataset: PreparedDataset, protocol: RunProtocol): Promise<string> {
	await mkdir(out, { recursive: true });
	const directory = await mkdtemp(join(out, "run-"));
	try {
		const assetRoot = join(directory, "dataset-assets");
		await mkdir(assetRoot);
		await mkdir(join(directory, "sessions"));
		for (const asset of dataset.assets) {
			const dest = join(assetRoot, asset.relativePath);
			await mkdir(dirname(dest), { recursive: true });
			await copyFile(asset.resolvedPath, dest);
			if (digest(await readFile(dest)) !== asset.sha256)
				throw new Error(`Image changed during snapshot: ${asset.relativePath}`);
		}
		await writeAtomic(
			join(directory, "dataset-source.json"),
			json({
				format: dataset.format,
				text: dataset.text,
				acceptedIds: dataset.questions.map(({ id }) => id),
				assets: dataset.assets.map(({ relativePath, sha256 }) => ({ relativePath, sha256 })),
			}),
		);
		await writeQuarantine(directory, dataset.quarantined);
		await writeAtomic(join(directory, "trials.jsonl"), "");
		await writeAtomic(join(directory, "protocol.json"), json(protocol));
		return directory;
	} catch (error) {
		await rm(directory, { recursive: true, force: true });
		throw error;
	}
}

export async function withRunLock<T>(directory: string, action: () => Promise<T>): Promise<T> {
	const release = await lockfile.lock(directory, {
		stale: 10_000,
		retries: { retries: 12, minTimeout: 1_000, maxTimeout: 1_000 },
	});
	try {
		return await action();
	} finally {
		await release();
	}
}

export async function loadRun(directory: string): Promise<LoadedRun> {
	const protocol: unknown = JSON.parse(await readFile(join(directory, "protocol.json"), "utf8"));
	if (!Check(protocolSchema, protocol)) throw new Error("Invalid protocol.json");
	if (hashRunProtocol(protocol) !== protocol.protocolHash) throw new Error("Saved protocol hash mismatch");
	const source: unknown = JSON.parse(await readFile(join(directory, "dataset-source.json"), "utf8"));
	if (!Check(snapshotSchema, source)) throw new Error("Invalid dataset-source.json");
	if (fingerprint(source.text, source.assets) !== protocol.datasetSha256)
		throw new Error("Dataset snapshot does not match the run protocol");
	const parsed = parseDataset(source.format, source.text);
	const accepted = new Set(source.acceptedIds);
	const questions = parsed.questions.filter(({ id }) => accepted.has(id));
	if (questions.length !== accepted.size) throw new Error("Invalid accepted question IDs in dataset-source.json");
	const quarantineText = await readFile(join(directory, "quarantine.jsonl"), "utf8");
	const quarantined = readLines(quarantineText, "quarantine.jsonl", false).map((row) => {
		if (!Check(quarantineSchema, row)) throw new Error("Invalid quarantine entry");
		return row;
	});
	const rejectedAssets = new Set(
		quarantined
			.filter(({ reason, detail }) => reason === "invalid_asset_path" && detail !== undefined)
			.map(({ id }) => id),
	);
	if (parsed.questions.some(({ id }) => accepted.has(id) === rejectedAssets.has(id))) {
		throw new Error("Dataset snapshot and quarantine disagree about accepted questions");
	}
	const plan = planBenchmarkTrials(selectTrialQuestions(questions, protocol.trialSelection), protocol.shuffleSeeds);
	const expected = new Map(plan.map((trial) => [trial.trialKey, trial]));
	const trialText = await readFile(join(directory, "trials.jsonl"), "utf8");
	const trials = new Map<string, TrialObservation>();
	for (const row of readLines(trialText, "trials.jsonl", true)) {
		const trial = decodeTrial(row, expected);
		if (trials.get(trial.trialKey)?.status !== "completed") trials.set(trial.trialKey, trial);
	}
	return { protocol, questions, quarantined, plan, trials };
}

export async function recoverRun(directory: string, run: LoadedRun, dataset: PreparedDataset): Promise<void> {
	const root = await realpath(join(directory, "dataset-assets"));
	if (root !== join(await realpath(directory), "dataset-assets"))
		throw new Error("Saved image directory was replaced");
	for (const { relativePath, sha256 } of dataset.assets) {
		const path = resolve(root, relativePath);
		if ((await realpath(path)) !== path || digest(await readFile(path)) !== sha256) {
			throw new Error(`Saved image does not match the run protocol: ${relativePath}`);
		}
	}
	await normalizeTrialLog(directory, run.trials);
	const sessions = join(directory, "sessions");
	for (const entry of await readdir(sessions, { withFileTypes: true })) {
		if (entry.isDirectory() && /^\.trial-[a-zA-Z0-9]{6}$/.test(entry.name)) {
			await rm(join(sessions, entry.name), { recursive: true });
		}
	}
}

export async function saveReport(directory: string, report: BenchmarkReport, markdown: string): Promise<void> {
	await writeAtomic(join(directory, "report.json"), json(report));
	await writeAtomic(join(directory, "report.md"), markdown);
}

async function normalizeTrialLog(directory: string, trials: ReadonlyMap<string, TrialObservation>): Promise<void> {
	await writeAtomic(join(directory, "trials.jsonl"), jsonl(trials.values()));
}

export async function recordTrial(directory: string, run: LoadedRun, trial: TrialObservation): Promise<void> {
	const previous = run.trials.get(trial.trialKey);
	if (previous?.status === "completed") return;
	if (previous) {
		run.trials.set(trial.trialKey, trial);
		await normalizeTrialLog(directory, run.trials);
		return;
	}
	appendFileSync(join(directory, "trials.jsonl"), `${JSON.stringify(trial)}\n`, { flush: true });
	run.trials.set(trial.trialKey, trial);
}

function parseDataset(format: DatasetFormat, text: string) {
	return format === "json" ? parseDatasetJson(text) : parseDatasetJsonl(text);
}

function indexSourceRecords(format: DatasetFormat, text: string, rejected: readonly QuarantinedRecord[]) {
	const rejectedRows = new Set(rejected.map(({ recordNumber }) => recordNumber));
	const result = new Map<string, { recordNumber: number; raw: unknown }>();
	const source = text.replace(/^\uFEFF/, "");
	const raw: unknown = format === "json" ? JSON.parse(source) : source.split("\n");
	const rows: unknown[] = Array.isArray(raw) ? raw : [raw];
	for (const [index, item] of rows.entries()) {
		if (rejectedRows.has(index + 1)) continue;
		if (format === "jsonl" && typeof item === "string" && !item.trim()) continue;
		const record: unknown = format === "jsonl" ? JSON.parse(item as string) : item;
		if (typeof record === "object" && record !== null && "id" in record && typeof record.id === "string") {
			result.set(record.id.trim(), { recordNumber: index + 1, raw: record });
		}
	}
	return result;
}

function decodeTrial(raw: unknown, expected: ReadonlyMap<string, TrialIdentity>): TrialObservation {
	if (typeof raw !== "object" || raw === null || !("trialKey" in raw) || typeof raw.trialKey !== "string") {
		throw new Error("Invalid trial record");
	}
	const identity = expected.get(raw.trialKey);
	if (
		!identity ||
		!("trialId" in raw) ||
		raw.trialId !== identity.trialId ||
		!("taskKind" in raw) ||
		raw.taskKind !== identity.taskKind ||
		!("questionId" in raw) ||
		raw.questionId !== identity.questionId ||
		!("seed" in raw) ||
		raw.seed !== identity.seed ||
		!Check(trialStatusSchema, raw)
	) {
		throw new Error(`Invalid trial record for ${raw.trialKey}`);
	}
	if (raw.status === "error") return { ...identity, status: raw.status, turns: raw.turns, error: raw.error };
	const { status, turns, score, formatCompliant, normalizedAnswer, firstTurnCompliant, repaired, repairKind, usage } =
		raw;
	return {
		...identity,
		status,
		turns,
		score,
		formatCompliant,
		normalizedAnswer,
		firstTurnCompliant,
		repaired,
		repairKind,
		usage,
	};
}

function readLines(text: string, filename: string, allowTornTail: boolean): unknown[] {
	const lines = text.split("\n");
	const result: unknown[] = [];
	for (const [index, line] of lines.entries()) {
		if (!line.trim()) continue;
		try {
			result.push(JSON.parse(line));
		} catch (error) {
			if (allowTornTail && index === lines.length - 1) break;
			throw new Error(`Invalid JSON at ${filename} line ${index + 1}`, { cause: error });
		}
	}
	return result;
}

function fingerprint(text: string, assets: readonly SnapshotAsset[]): string {
	const hash = createHash("sha256").update(text);
	if (assets.length > 0) {
		hash.update("\0");
		hash.update(JSON.stringify(assets.map(({ relativePath, sha256 }) => [relativePath, sha256])));
	}
	return hash.digest("hex");
}

function digest(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function json(value: unknown): string {
	return `${JSON.stringify(value, null, 2)}\n`;
}

function jsonl(rows: Iterable<unknown>): string {
	return Array.from(rows, (row) => `${JSON.stringify(row)}\n`).join("");
}

async function writeAtomic(path: string, content: string): Promise<void> {
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, content, { flag: "wx", flush: true, mode: 0o600 });
		await rename(temporary, path);
	} finally {
		if (existsSync(temporary)) await rm(temporary, { force: true });
	}
}
