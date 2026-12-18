/** Run directory, protocol hash, lock, append-only event log, tail repair and atomic terminal index. */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { parseBlindDataset } from "./blind.ts";
import { sanitizeServerProps } from "./config.ts";
import { canonicalJson, isPlainObject, sanitizeUrlForLog, sha256Hex } from "./normalization.ts";
import {
	buildInitialMessages,
	buildReinferenceMessages,
	buildRepairMessages,
	buildRequestBody,
	deriveSeed,
	MAX_REQUESTS_PER_QUESTION,
	PREDICTIONS_PROTOCOL_VERSION,
	PROMPT_VERSION,
	protocolPromptFields,
	QUESTION_USER_TEMPLATE,
	RECOVERY_VERSION,
	REINFERENCE_USER_SUFFIX,
	REPAIR_SYSTEM_PROMPT,
	REPAIR_USER_TEMPLATE,
	RUN_PROTOCOL_VERSION,
	requestSha256,
	SEED_MODE,
	SUBMIT_ANSWER_TOOL,
	SYSTEM_PROMPT_INITIAL,
	SYSTEM_PROMPT_REINFERENCE,
} from "./prompts.ts";
import {
	ANOMALY_REASONS,
	type AnomalyReason,
	type BlindDataset,
	type BlindQuestion,
	type CompletionRequestBody,
	type DecodingConfig,
	type EventBase,
	type ImmutableProtocolFields,
	type PredictionSplit,
	type RecoveryDecisionEvent,
	type RequestIntentEvent,
	type RequestResultEvent,
	type RunEvent,
	type TerminalState,
	type TextProtocol,
	type ThinkingMode,
} from "./types.ts";

export class StorageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StorageError";
	}
}

const SHA_PATTERN = /^[a-f0-9]{64}$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type BuildProtocolInput = {
	readonly runId: string;
	readonly split: PredictionSplit;
	readonly modelId: string;
	readonly modelVersion: string;
	readonly datasetVersion: string;
	readonly datasetSha256: string;
	readonly datasetCount: number;
	readonly thinking: ThinkingMode;
	readonly decoding: DecodingConfig;
	readonly concurrency: number;
	readonly backendBuild: string | null;
	readonly baseUrl: string;
	readonly retryBackoffMs: number;
	readonly timeoutMs: number;
};

export function generateRunId(now: Date = new Date()): string {
	const stamp = now
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}Z$/, "Z");
	return `${stamp}-${randomUUID().slice(0, 8)}`;
}

export function buildProtocol(input: BuildProtocolInput): TextProtocol {
	if (!RUN_ID_PATTERN.test(input.runId)) {
		throw new StorageError("run_id must match [A-Za-z0-9][A-Za-z0-9._-]{0,127}");
	}
	const immutable: ImmutableProtocolFields = {
		...protocolPromptFields(),
		run_id: input.runId,
		split: input.split,
		model_id: input.modelId,
		model_version: input.modelVersion,
		dataset_version: input.datasetVersion,
		dataset_sha256: input.datasetSha256,
		dataset_count: input.datasetCount,
		thinking: input.thinking,
		max_requests_per_question: MAX_REQUESTS_PER_QUESTION,
		retry_backoff_ms: input.retryBackoffMs,
		timeout_ms: input.timeoutMs,
		decoding: input.decoding,
		backend_build: input.backendBuild,
		concurrency: input.concurrency,
		base_url: sanitizeUrlForLog(input.baseUrl),
	};
	const protocolHash = hashProtocolFields(immutable);
	return {
		...immutable,
		protocol_hash: protocolHash,
	};
}

function immutableFields(protocol: TextProtocol): ImmutableProtocolFields {
	return {
		protocol_version: protocol.protocol_version,
		run_protocol_version: protocol.run_protocol_version,
		run_id: protocol.run_id,
		split: protocol.split,
		model_id: protocol.model_id,
		model_version: protocol.model_version,
		dataset_version: protocol.dataset_version,
		dataset_sha256: protocol.dataset_sha256,
		dataset_count: protocol.dataset_count,
		thinking: protocol.thinking,
		prompt_version: protocol.prompt_version,
		prompt_sha256: protocol.prompt_sha256,
		tool_schema_sha256: protocol.tool_schema_sha256,
		recovery_version: protocol.recovery_version,
		max_requests_per_question: protocol.max_requests_per_question,
		retry_backoff_ms: protocol.retry_backoff_ms,
		timeout_ms: protocol.timeout_ms,
		decoding: protocol.decoding,
		backend_build: protocol.backend_build,
		concurrency: protocol.concurrency,
		base_url: protocol.base_url,
	};
}

function hashProtocolFields(fields: ImmutableProtocolFields): string {
	return sha256Hex(canonicalJson(fields));
}

export function protocolHashFor(protocol: TextProtocol): string {
	return hashProtocolFields(immutableFields(protocol));
}

export function validateProtocol(value: unknown): TextProtocol {
	if (!isPlainObject(value)) throw new StorageError("protocol.json must be a JSON object");
	const required = [
		"protocol_version",
		"run_protocol_version",
		"run_id",
		"split",
		"model_id",
		"model_version",
		"dataset_version",
		"dataset_sha256",
		"dataset_count",
		"thinking",
		"prompt_version",
		"prompt_sha256",
		"tool_schema_sha256",
		"recovery_version",
		"max_requests_per_question",
		"retry_backoff_ms",
		"timeout_ms",
		"decoding",
		"concurrency",
		"backend_build",
		"base_url",
		"protocol_hash",
	] as const;
	for (const key of required) {
		if (!(key in value)) throw new StorageError(`protocol.json missing field "${key}"`);
	}
	if (value.protocol_version !== PREDICTIONS_PROTOCOL_VERSION) throw new StorageError("Unsupported protocol_version");
	if (value.run_protocol_version !== RUN_PROTOCOL_VERSION) throw new StorageError("Unsupported run_protocol_version");
	if (typeof value.run_id !== "string" || !RUN_ID_PATTERN.test(value.run_id)) throw new StorageError("Invalid run_id");
	if (value.split !== "train" && value.split !== "dev" && value.split !== "test")
		throw new StorageError("Invalid split");
	if (typeof value.model_id !== "string" || value.model_id.trim().length === 0)
		throw new StorageError("Invalid model_id");
	if (typeof value.model_version !== "string" || value.model_version.trim().length === 0) {
		throw new StorageError("Invalid model_version");
	}
	if (typeof value.dataset_version !== "string" || value.dataset_version.trim().length === 0) {
		throw new StorageError("Invalid dataset_version");
	}
	if (typeof value.dataset_sha256 !== "string" || !SHA_PATTERN.test(value.dataset_sha256)) {
		throw new StorageError("Invalid dataset_sha256");
	}
	if (!Number.isInteger(value.dataset_count) || (value.dataset_count as number) <= 0) {
		throw new StorageError("Invalid dataset_count");
	}
	if (value.thinking !== "off" && value.thinking !== "high") throw new StorageError("Invalid thinking mode");
	if (value.prompt_version !== PROMPT_VERSION) throw new StorageError("Unsupported prompt_version");
	if (typeof value.prompt_sha256 !== "string" || !SHA_PATTERN.test(value.prompt_sha256)) {
		throw new StorageError("Invalid prompt_sha256");
	}
	if (typeof value.tool_schema_sha256 !== "string" || !SHA_PATTERN.test(value.tool_schema_sha256)) {
		throw new StorageError("Invalid tool_schema_sha256");
	}
	const currentFingerprints = protocolPromptFields();
	if (
		value.prompt_sha256 !== currentFingerprints.prompt_sha256 ||
		value.tool_schema_sha256 !== currentFingerprints.tool_schema_sha256
	) {
		throw new StorageError("Saved prompt or tool schema fingerprint does not match this build");
	}
	if (value.recovery_version !== RECOVERY_VERSION) throw new StorageError("Unsupported recovery_version");
	if (value.max_requests_per_question !== MAX_REQUESTS_PER_QUESTION) {
		throw new StorageError("Unsupported max_requests_per_question");
	}
	if (!Number.isInteger(value.retry_backoff_ms) || (value.retry_backoff_ms as number) < 0) {
		throw new StorageError("Invalid retry_backoff_ms");
	}
	if (!Number.isInteger(value.timeout_ms) || (value.timeout_ms as number) <= 0)
		throw new StorageError("Invalid timeout_ms");
	if (!Number.isInteger(value.concurrency) || (value.concurrency as number) <= 0) {
		throw new StorageError("Invalid concurrency");
	}
	if (value.backend_build !== null && (typeof value.backend_build !== "string" || value.backend_build.trim() === "")) {
		throw new StorageError("Invalid backend_build");
	}
	if (typeof value.base_url !== "string") throw new StorageError("Invalid base_url");
	const decoding = value.decoding;
	if (!isPlainObject(decoding)) throw new StorageError("Invalid decoding");
	for (const key of ["temperature", "top_p", "top_k", "min_p"]) {
		if (typeof decoding[key] !== "number" || !Number.isFinite(decoding[key])) {
			throw new StorageError(`Invalid decoding.${key}`);
		}
	}
	if (!Number.isInteger(decoding.max_tokens) || (decoding.max_tokens as number) <= 0) {
		throw new StorageError("Invalid decoding.max_tokens");
	}
	if (decoding.seed_mode !== SEED_MODE) throw new StorageError("Invalid decoding.seed_mode");
	if (typeof value.protocol_hash !== "string" || !SHA_PATTERN.test(value.protocol_hash)) {
		throw new StorageError("Invalid protocol_hash");
	}
	const protocol = value as unknown as TextProtocol;
	const expected = protocolHashFor(protocol);
	if (expected !== protocol.protocol_hash) throw new StorageError("Saved protocol hash mismatch");
	return protocol;
}

async function atomicWrite(path: string, content: string | Uint8Array): Promise<void> {
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, content, { flag: "wx", flush: true, mode: 0o600 });
		await rename(temporary, path);
	} finally {
		if (existsSync(temporary)) await rm(temporary, { force: true });
	}
}

async function readJsonFile(path: string): Promise<unknown> {
	return JSON.parse(await readFile(path, "utf8")) as unknown;
}

export async function withTextRunLock<T>(directory: string, action: () => Promise<T>): Promise<T> {
	const release = await lockfile.lock(directory, {
		stale: 10_000,
		retries: { retries: 3, minTimeout: 200, maxTimeout: 200 },
	});
	try {
		return await action();
	} finally {
		await release();
	}
}

function codeCommit(): string | null {
	try {
		const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
		return execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: repoRoot,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return null;
	}
}

export function buildSnapshotFields(
	protocol: TextProtocol,
	extra?: { readonly sanitizedServerProps?: unknown },
): Record<string, unknown> {
	return {
		protocol,
		prompts: {
			initialSystem: SYSTEM_PROMPT_INITIAL,
			questionUserTemplate: QUESTION_USER_TEMPLATE,
			repairSystem: REPAIR_SYSTEM_PROMPT,
			repairUserTemplate: REPAIR_USER_TEMPLATE,
			reinfrenceSystem: SYSTEM_PROMPT_REINFERENCE,
			reinfrenceUserSuffix: REINFERENCE_USER_SUFFIX,
		},
		toolSchema: SUBMIT_ANSWER_TOOL,
		runtime: {
			node: process.version,
			platform: process.platform,
			arch: process.arch,
		},
		code: { commit: codeCommit() },
		endpoint: { base_url: sanitizeUrlForLog(protocol.base_url) },
		backend_build: protocol.backend_build,
		...(extra?.sanitizedServerProps === undefined ? {} : { server_props: extra.sanitizedServerProps }),
	};
}

export async function createTextRun(input: {
	readonly outputRoot: string;
	readonly protocol: TextProtocol;
	readonly blind: BlindDataset;
	readonly serverProps?: unknown;
}): Promise<string> {
	// Validate optional server props before any directory, snapshot or request is created.
	const sanitizedServerProps = input.serverProps === undefined ? undefined : sanitizeServerProps(input.serverProps);
	const root = resolve(input.outputRoot);
	await mkdir(root, { recursive: true });
	const runDir = join(root, `run-${input.protocol.run_id}`);
	try {
		await mkdir(runDir, { recursive: false });
	} catch {
		throw new StorageError(`Run directory already exists: ${runDir}`);
	}
	try {
		await atomicWrite(join(runDir, "protocol.json"), `${JSON.stringify(input.protocol, null, 2)}\n`);
		await atomicWrite(join(runDir, "blind-source.json"), input.blind.text);
		await atomicWrite(join(runDir, "events.jsonl"), "");
		await atomicWrite(join(runDir, "terminals.json"), "{}\n");
		await atomicWrite(
			join(runDir, "snapshot.json"),
			`${JSON.stringify(buildSnapshotFields(input.protocol, { sanitizedServerProps }), null, 2)}\n`,
		);
		return runDir;
	} catch (error) {
		await rm(runDir, { recursive: true, force: true });
		throw error;
	}
}

export async function loadRunFiles(runDirInput: string): Promise<{
	readonly runDir: string;
	readonly protocol: TextProtocol;
	readonly blind: BlindDataset;
	readonly snapshot: unknown;
}> {
	const runDir = resolve(runDirInput);
	let protocolRaw: unknown;
	try {
		protocolRaw = await readJsonFile(join(runDir, "protocol.json"));
	} catch {
		throw new StorageError("Cannot read protocol.json from run directory");
	}
	const protocol = validateProtocol(protocolRaw);
	const blindBytes = await readFile(join(runDir, "blind-source.json"));
	const blindSha = sha256Hex(blindBytes);
	if (blindSha !== protocol.dataset_sha256)
		throw new StorageError("Saved blind snapshot hash does not match protocol");
	let blindText: string;
	try {
		blindText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(blindBytes);
	} catch {
		throw new StorageError("Saved blind snapshot is not valid UTF-8");
	}
	const blind = parseBlindDataset(blindText, { split: protocol.split });
	if (blind.questions.length !== protocol.dataset_count) {
		throw new StorageError("Saved blind snapshot count does not match protocol");
	}
	if (blind.sha256 !== protocol.dataset_sha256) throw new StorageError("Blind snapshot fingerprint mismatch");
	let snapshot: unknown;
	try {
		snapshot = await readJsonFile(join(runDir, "snapshot.json"));
	} catch {
		throw new StorageError("Cannot read or parse snapshot.json from run directory");
	}
	if (!isPlainObject(snapshot)) throw new StorageError("snapshot.json must be a JSON object");
	if (!isPlainObject(snapshot.protocol) || canonicalJson(snapshot.protocol) !== canonicalJson(protocol)) {
		throw new StorageError("snapshot.json protocol does not match protocol.json");
	}
	return { runDir, protocol, blind, snapshot };
}

type EventInput<T extends RunEvent> = Omit<T, "seq" | "run_id" | "ts">;

export class RunStore {
	readonly runDir: string;
	readonly protocol: TextProtocol;
	readonly blind: BlindDataset;
	readonly snapshot: unknown;
	readonly events: RunEvent[];
	readonly terminals: Map<string, TerminalState>;
	readonly eventsPath: string;
	readonly terminalsPath: string;
	private readonly eventsByQuestion: Map<string, RunEvent[]>;
	private nextSeq: number;
	private terminalWriteChain: Promise<void>;

	private constructor(input: {
		runDir: string;
		protocol: TextProtocol;
		blind: BlindDataset;
		snapshot: unknown;
		events: RunEvent[];
		terminals: Map<string, TerminalState>;
	}) {
		this.runDir = input.runDir;
		this.protocol = input.protocol;
		this.blind = input.blind;
		this.snapshot = input.snapshot;
		this.events = input.events;
		this.terminals = input.terminals;
		this.eventsPath = join(input.runDir, "events.jsonl");
		this.terminalsPath = join(input.runDir, "terminals.json");
		this.eventsByQuestion = new Map();
		for (const event of input.events) {
			const list = this.eventsByQuestion.get(event.question_id);
			if (list) list.push(event);
			else this.eventsByQuestion.set(event.question_id, [event]);
		}
		this.nextSeq = input.events.length === 0 ? 1 : input.events[input.events.length - 1].seq + 1;
		this.terminalWriteChain = Promise.resolve();
	}

	static async open(
		runDirInput: string,
		options: { readonly repairTail: boolean; readonly readOnly?: boolean },
	): Promise<RunStore> {
		const files = await loadRunFiles(runDirInput);
		const eventsPath = join(files.runDir, "events.jsonl");
		const { events, needsRewrite } = await readEvents(eventsPath, files.protocol, files.blind, options.repairTail);
		if (needsRewrite) {
			if (options.readOnly === true) {
				throw new StorageError("events.jsonl requires tail repair; resume or reopen in write mode first");
			}
			await atomicWrite(
				eventsPath,
				events.map((event) => JSON.stringify(event)).join("\n") + (events.length > 0 ? "\n" : ""),
			);
		}
		const terminals = await loadTerminals(
			files.runDir,
			files.protocol,
			files.blind,
			events,
			options.readOnly === true,
		);
		return new RunStore({
			runDir: files.runDir,
			protocol: files.protocol,
			blind: files.blind,
			snapshot: files.snapshot,
			events,
			terminals,
		});
	}

	appendIntent(input: Omit<EventInput<RequestIntentEvent>, "type">): RequestIntentEvent {
		return this.append({ ...input, type: "request_intent" } as EventInput<RequestIntentEvent>) as RequestIntentEvent;
	}

	appendResult(input: Omit<EventInput<RequestResultEvent>, "type">): RequestResultEvent {
		return this.append({ ...input, type: "request_result" } as EventInput<RequestResultEvent>) as RequestResultEvent;
	}

	appendDecision(input: Omit<EventInput<RecoveryDecisionEvent>, "type">): RecoveryDecisionEvent {
		return this.append({
			...input,
			type: "recovery_decision",
		} as EventInput<RecoveryDecisionEvent>) as RecoveryDecisionEvent;
	}

	private append<T extends { readonly type: string; readonly question_id: string }>(input: T): T & EventBase {
		const base: EventBase = {
			seq: this.nextSeq++,
			run_id: this.protocol.run_id,
			ts: new Date().toISOString(),
			question_id: input.question_id,
		};
		const event = { ...base, ...input } as T & EventBase;
		appendFileSync(this.eventsPath, `${JSON.stringify(event)}\n`, { encoding: "utf8", flush: true });
		const stored = event as unknown as RunEvent;
		this.events.push(stored);
		const list = this.eventsByQuestion.get(event.question_id);
		if (list) list.push(stored);
		else this.eventsByQuestion.set(event.question_id, [stored]);
		return event;
	}

	async writeTerminal(terminal: TerminalState): Promise<void> {
		validateTerminal(terminal, this.blind);
		const existing = this.terminals.get(terminal.question_id);
		if (existing) {
			if (canonicalJson(existing) === canonicalJson(terminal)) return;
			throw new StorageError(`Conflicting terminal state for question ${terminal.question_id}`);
		}
		this.append({ type: "terminal", question_id: terminal.question_id, terminal });
		this.terminals.set(terminal.question_id, terminal);
		this.terminalWriteChain = this.terminalWriteChain.then(() =>
			atomicWrite(this.terminalsPath, `${JSON.stringify(Object.fromEntries(this.terminals), null, 2)}\n`),
		);
		await this.terminalWriteChain;
	}

	async flush(): Promise<void> {
		await this.terminalWriteChain;
	}

	eventsFor(questionId: string): readonly RunEvent[] {
		return this.eventsByQuestion.get(questionId) ?? [];
	}
}

function validateTerminal(terminal: TerminalState, blind: BlindDataset): void {
	if (typeof terminal.question_id !== "string" || !blind.questions.some((q) => q.id === terminal.question_id)) {
		throw new StorageError("Terminal references unknown question id");
	}
	if (terminal.outcome !== "valid" && terminal.outcome !== "anomaly")
		throw new StorageError("Invalid terminal outcome");
	if (terminal.outcome === "valid") {
		if (
			!Array.isArray(terminal.prediction) ||
			terminal.prediction.length === 0 ||
			!terminal.prediction.every((v) => typeof v === "string")
		) {
			throw new StorageError("Valid terminal must have a non-empty string prediction");
		}
		if (terminal.anomaly_reason !== null) throw new StorageError("Valid terminal must not have an anomaly reason");
	} else {
		if (terminal.prediction !== null) throw new StorageError("Anomaly terminal must have prediction null");
		if (!ANOMALY_REASONS.includes(terminal.anomaly_reason as AnomalyReason)) {
			throw new StorageError("Invalid anomaly reason");
		}
	}
	if (typeof terminal.attempted !== "boolean") throw new StorageError("Invalid terminal attempted flag");
	if (typeof terminal.source !== "string" || typeof terminal.stage !== "string")
		throw new StorageError("Invalid terminal provenance");
	if (!Number.isInteger(terminal.attempts_used) || terminal.attempts_used < 0 || terminal.attempts_used > 3) {
		throw new StorageError("Invalid terminal attempts_used");
	}
}

const EVENT_TYPES = new Set(["request_intent", "request_result", "recovery_decision", "terminal"]);
const BASE_PHASES = new Set(["r0", "r2_repair", "r3_reinference"]);
const ATTEMPT_PHASES = new Set(["r0", "r2_repair", "r3_reinference", "t_retry"]);
const RESULT_STATUSES = new Set([
	"response",
	"transport_error",
	"http_error",
	"bad_response",
	"interrupted",
	"fatal_error",
]);
const DECISION_STAGES = new Set(["R0", "R1", "R2", "R3", "FINAL"]);

function parseEvent(raw: unknown, index: number, protocol: TextProtocol, blindIds: Set<string>): RunEvent {
	const location = `events.jsonl line ${index + 1}`;
	if (!isPlainObject(raw)) throw new StorageError(`${location}: event must be an object`);
	if (raw.run_id !== protocol.run_id) throw new StorageError(`${location}: event belongs to a different run_id`);
	if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq <= 0) {
		throw new StorageError(`${location}: invalid seq`);
	}
	if (typeof raw.question_id !== "string" || !blindIds.has(raw.question_id)) {
		throw new StorageError(`${location}: unknown question id or foreign record`);
	}
	if (typeof raw.type !== "string" || !EVENT_TYPES.has(raw.type)) {
		throw new StorageError(`${location}: unknown event type`);
	}
	if (typeof raw.ts !== "string") throw new StorageError(`${location}: missing timestamp`);
	return raw as unknown as RunEvent;
}

async function readEvents(
	path: string,
	protocol: TextProtocol,
	blind: BlindDataset,
	repairTail: boolean,
): Promise<{ events: RunEvent[]; needsRewrite: boolean }> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch {
		throw new StorageError("Cannot read events.jsonl");
	}
	const hasTrailingNewline = text.endsWith("\n");
	const lines = text.split("\n");
	const blindIds = new Set(blind.questions.map((q) => q.id));
	const events: RunEvent[] = [];
	let truncatedTail = false;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (line.trim() === "") continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			const isLastSegment = index === lines.length - 1;
			const restEmpty = lines.slice(index + 1).every((remaining) => remaining.trim() === "");
			// Only an unterminated final line (no LF) is an incomplete tail; a newline-terminated bad record is corruption.
			if (repairTail && !hasTrailingNewline && isLastSegment && restEmpty) {
				truncatedTail = true;
				break;
			}
			throw new StorageError(`Corrupt events.jsonl at line ${index + 1}`);
		}
		const event = parseEvent(parsed, events.length, protocol, blindIds);
		if (event.seq !== events.length + 1) throw new StorageError("Non-contiguous event sequence in events.jsonl");
		events.push(event);
	}
	validateEventRelations(events, protocol, blind);
	const needsRewrite = truncatedTail || (text.length > 0 && !hasTrailingNewline);
	return { events, needsRewrite };
}

function validateIntentRequest(event: RequestIntentEvent, protocol: TextProtocol, question: BlindQuestion): void {
	if (typeof event.attempt_id !== "string" || event.attempt_id.length === 0) {
		throw new StorageError("Invalid attempt_id in request intent");
	}
	if (typeof event.request_sha256 !== "string" || !SHA_PATTERN.test(event.request_sha256)) {
		throw new StorageError("Invalid request_sha256 in request intent");
	}
	if (!isPlainObject(event.request)) throw new StorageError("Invalid request body in intent");
	if (requestSha256(event.request as unknown as CompletionRequestBody) !== event.request_sha256) {
		throw new StorageError("Request body hash does not match request_sha256");
	}
	const seed = deriveSeed(question.id);
	const enableThinking = protocol.thinking === "high";
	let expectedBody: CompletionRequestBody;
	if (event.base_phase === "r2_repair") {
		const request = event.request as unknown as CompletionRequestBody;
		const messages = request.messages;
		if (!Array.isArray(messages) || messages.length !== 2) {
			throw new StorageError("Repair request must contain exactly system and user messages");
		}
		const systemMessage = messages[0];
		const userMessage = messages[1];
		if (
			!isPlainObject(systemMessage) ||
			!isPlainObject(userMessage) ||
			systemMessage.role !== "system" ||
			userMessage.role !== "user" ||
			typeof systemMessage.content !== "string" ||
			typeof userMessage.content !== "string"
		) {
			throw new StorageError("Repair request messages are malformed");
		}
		const prefix = "答案片段：\n";
		const suffix = "\n\n目标格式：FINAL_ANSWER: [JSON 字符串数组]。保持片段中的值和顺序完全不变，只补全格式。";
		if (!userMessage.content.startsWith(prefix) || !userMessage.content.endsWith(suffix)) {
			throw new StorageError("Repair request does not follow the frozen repair template");
		}
		const fragment = userMessage.content.slice(prefix.length, userMessage.content.length - suffix.length);
		expectedBody = buildRequestBody({
			model_id: protocol.model_id,
			thinking: protocol.thinking,
			decoding: protocol.decoding,
			messages: buildRepairMessages(fragment),
			seed,
			includeTools: false,
		});
	} else {
		const messages = event.base_phase === "r0" ? buildInitialMessages(question) : buildReinferenceMessages(question);
		expectedBody = buildRequestBody({
			model_id: protocol.model_id,
			thinking: protocol.thinking,
			decoding: protocol.decoding,
			messages,
			seed,
			includeTools: true,
		});
	}
	if (canonicalJson(event.request) !== canonicalJson(expectedBody)) {
		throw new StorageError("Request body does not match the frozen protocol, prompt or decoding settings");
	}
	if (event.seed !== seed || event.enable_thinking !== enableThinking) {
		throw new StorageError("Request intent seed or enable_thinking does not match the frozen protocol");
	}
}

function validateEventRelations(events: readonly RunEvent[], protocol: TextProtocol, blind: BlindDataset): void {
	const intents = new Map<string, RequestIntentEvent>();
	const results = new Map<string, RequestResultEvent>();
	const terminals = new Map<string, TerminalState>();
	const questionById = new Map(blind.questions.map((question) => [question.id, question]));
	const attemptsByQuestion = new Map<
		string,
		{ count: number; lastAttemptId: string | null; lastBasePhase: string | null }
	>();
	const terminatedQuestions = new Set<string>();
	for (const event of events) {
		const question = questionById.get(event.question_id);
		if (!question) throw new StorageError("Event references unknown question");
		if (terminatedQuestions.has(event.question_id) && event.type !== "terminal") {
			throw new StorageError("Event appears after the question already reached a terminal state");
		}
		if (event.type === "request_intent") {
			if (intents.has(event.attempt_id)) throw new StorageError("Duplicate request intent attempt_id");
			if (typeof event.attempt_id !== "string" || typeof event.request_sha256 !== "string") {
				throw new StorageError("Invalid request intent event");
			}
			if (!BASE_PHASES.has(event.base_phase) || !ATTEMPT_PHASES.has(event.phase)) {
				throw new StorageError("Invalid phase in request intent");
			}
			if (typeof event.attempt_no !== "number" || !Number.isInteger(event.attempt_no)) {
				throw new StorageError("Invalid attempt_no in request intent");
			}
			const attempts = attemptsByQuestion.get(event.question_id) ?? {
				count: 0,
				lastAttemptId: null,
				lastBasePhase: null,
			};
			if (attempts.count >= protocol.max_requests_per_question) {
				throw new StorageError("Request budget exceeded in event log");
			}
			if (event.attempt_no !== attempts.count + 1) {
				throw new StorageError("Request attempt_no is not sequential for this question");
			}
			if (event.phase === "t_retry") {
				if (event.retry_of !== attempts.lastAttemptId || event.base_phase !== attempts.lastBasePhase) {
					throw new StorageError("Transport retry must repeat the immediately previous attempt of the same phase");
				}
			} else if (event.phase !== event.base_phase || event.retry_of !== null) {
				throw new StorageError("Non-retry request phase must equal base_phase and have retry_of null");
			}
			validateIntentRequest(event, protocol, question);
			attempts.count++;
			attempts.lastAttemptId = event.attempt_id;
			attempts.lastBasePhase = event.base_phase;
			attemptsByQuestion.set(event.question_id, attempts);
			intents.set(event.attempt_id, event);
		} else if (event.type === "request_result") {
			if (results.has(event.attempt_id)) throw new StorageError("Duplicate request result attempt_id");
			const intent = intents.get(event.attempt_id);
			if (!intent) throw new StorageError("Request result without prior intent");
			if (intent.question_id !== event.question_id) throw new StorageError("Request result question mismatch");
			if (intent.phase !== event.phase || intent.base_phase !== event.base_phase) {
				throw new StorageError("Request result phase mismatch");
			}
			if (!RESULT_STATUSES.has(event.status)) throw new StorageError("Invalid request result status");
			if (typeof event.duration_ms !== "number" || !Number.isFinite(event.duration_ms) || event.duration_ms < 0) {
				throw new StorageError("Invalid request result duration");
			}
			if (event.status === "response") {
				const response = event.response;
				if (
					!isPlainObject(response) ||
					typeof response.finishReason !== "string" ||
					typeof response.content !== "string" ||
					!Array.isArray(response.toolCalls)
				) {
					throw new StorageError("Response result is missing saved completion fields");
				}
			}
			results.set(event.attempt_id, event);
		} else if (event.type === "terminal") {
			validateTerminal(event.terminal, blind);
			if (event.terminal.question_id !== event.question_id) {
				throw new StorageError("Terminal event question_id does not match its payload");
			}
			const existing = terminals.get(event.question_id);
			if (existing) {
				if (canonicalJson(existing) !== canonicalJson(event.terminal)) {
					throw new StorageError(`Conflicting terminal events for question ${event.question_id}`);
				}
			} else {
				terminals.set(event.question_id, event.terminal);
			}
			const count = attemptsByQuestion.get(event.question_id)?.count ?? 0;
			if (event.terminal.attempts_used !== count) {
				throw new StorageError("Terminal attempts_used does not match the request intent count");
			}
			if (event.terminal.attempted !== count > 0) {
				throw new StorageError("Terminal attempted flag does not match the request intent count");
			}
			terminatedQuestions.add(event.question_id);
		} else {
			if (!DECISION_STAGES.has(event.stage)) throw new StorageError("Invalid recovery decision stage");
			if (typeof event.action !== "string") throw new StorageError("Invalid recovery decision action");
			if (event.attempt_id !== null) {
				if (typeof event.attempt_id !== "string" || !intents.has(event.attempt_id)) {
					throw new StorageError("Recovery decision references an unknown attempt");
				}
				if (intents.get(event.attempt_id)?.question_id !== event.question_id) {
					throw new StorageError("Recovery decision question mismatch");
				}
			}
		}
	}
}

async function loadTerminals(
	runDir: string,
	_protocol: TextProtocol,
	blind: BlindDataset,
	events: readonly RunEvent[],
	readOnly: boolean,
): Promise<Map<string, TerminalState>> {
	const path = join(runDir, "terminals.json");
	const fileExists = existsSync(path);
	if (!fileExists && readOnly) throw new StorageError("terminals.json is missing in read-only mode");
	let raw: unknown = {};
	if (fileExists) {
		try {
			raw = await readJsonFile(path);
		} catch {
			throw new StorageError("terminals.json is not valid JSON");
		}
	}
	if (!isPlainObject(raw)) throw new StorageError("terminals.json must be an object");
	const index = new Map<string, TerminalState>();
	const blindIds = new Set(blind.questions.map((q) => q.id));
	for (const [id, value] of Object.entries(raw)) {
		if (!blindIds.has(id)) throw new StorageError("terminals.json contains unknown question id");
		if (!isPlainObject(value)) throw new StorageError("Invalid terminal entry in terminals.json");
		const terminal = value as unknown as TerminalState;
		if (terminal.question_id !== id) throw new StorageError("terminals.json key/question mismatch");
		validateTerminal(terminal, blind);
		index.set(id, terminal);
	}
	const eventTerminals = new Map<string, TerminalState>();
	for (const event of events) {
		if (event.type !== "terminal") continue;
		validateTerminal(event.terminal, blind);
		const existing = eventTerminals.get(event.question_id);
		if (existing && canonicalJson(existing) !== canonicalJson(event.terminal)) {
			throw new StorageError(`Conflicting terminal events for question ${event.question_id}`);
		}
		eventTerminals.set(event.question_id, event.terminal);
	}
	for (const [id, terminal] of index) {
		const fromEvents = eventTerminals.get(id);
		if (!fromEvents) throw new StorageError("terminals.json has a terminal with no event log record");
		if (canonicalJson(fromEvents) !== canonicalJson(terminal)) {
			throw new StorageError("terminals.json disagrees with event log terminal");
		}
	}
	let dirty = false;
	for (const [id, terminal] of eventTerminals) {
		if (!index.has(id)) {
			index.set(id, terminal);
			dirty = true;
		}
	}
	if (dirty || !fileExists) {
		if (readOnly) throw new StorageError("Terminals index requires recovery; resume or reopen in write mode first");
		await mkdir(dirname(path), { recursive: true });
		await atomicWrite(path, `${JSON.stringify(Object.fromEntries(index), null, 2)}\n`);
	}
	return index;
}

export function eventsPath(runDir: string): string {
	return join(resolve(runDir), "events.jsonl");
}
