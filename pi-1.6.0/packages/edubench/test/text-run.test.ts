import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parseBlindDataset } from "../src/text-eval/blind.ts";
import { buildInitialMessages, buildRequestBody, deriveSeed, requestSha256 } from "../src/text-eval/prompts.ts";
import { runQuestion, runTextBatch, TextRunFatalError } from "../src/text-eval/run.ts";
import { buildProtocol, createTextRun, RunStore, StorageError } from "../src/text-eval/storage.ts";
import type {
	BlindQuestion,
	ParsedCompletion,
	RequestIntentEvent,
	TextProtocol,
	ThinkingMode,
} from "../src/text-eval/types.ts";
import {
	completionOf,
	goldText,
	type MockReply,
	multipleQuestion,
	singleQuestion,
	startMockServer,
	toolCall,
} from "./text-fixtures.ts";

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
	while (cleanup.length > 0) {
		const fn = cleanup.pop();
		if (fn) await fn();
	}
});

async function makeFixture(input: {
	readonly questions: readonly BlindQuestion[];
	readonly baseUrl: string;
	readonly thinking?: ThinkingMode;
	readonly maxTokens?: number;
	readonly timeoutMs?: number;
	readonly retryBackoffMs?: number;
	readonly runId?: string;
}) {
	const root = await mkdtemp(join(tmpdir(), "edubench-text-run-"));
	cleanup.push(() => rm(root, { recursive: true, force: true }));
	const blindText = JSON.stringify(input.questions);
	const blind = parseBlindDataset(blindText, { split: "dev" });
	const protocol: TextProtocol = buildProtocol({
		runId: input.runId ?? "20261218T000000Z-run00001",
		split: "dev",
		modelId: "qwen3.5-2b",
		modelVersion: "Q4_K_M-fixture",
		datasetVersion: "dev-synthetic",
		datasetSha256: blind.sha256,
		datasetCount: blind.questions.length,
		thinking: input.thinking ?? "off",
		decoding: {
			temperature: 0.2,
			top_p: 0.95,
			top_k: 40,
			min_p: 0.05,
			max_tokens: input.maxTokens ?? 512,
			seed_mode: "sha256-id-v1",
		},
		concurrency: 1,
		backendBuild: "b11669-fixture",
		baseUrl: input.baseUrl,
		retryBackoffMs: input.retryBackoffMs ?? 0,
		timeoutMs: input.timeoutMs ?? 5000,
	});
	const runDir = await createTextRun({ outputRoot: root, protocol, blind });
	const store = await RunStore.open(runDir, { repairTail: true });
	return { root, blind, blindText, protocol, runDir, store };
}

function reply(input: Parameters<typeof completionOf>[0]): MockReply {
	return { status: 200, body: completionOf(input) };
}

function resultEvents(store: RunStore, questionId?: string) {
	return store.events.filter(
		(event): event is Extract<(typeof store.events)[number], { type: "request_result" }> =>
			event.type === "request_result" && (questionId === undefined || event.question_id === questionId),
	);
}

function intentEvents(store: RunStore, questionId?: string): RequestIntentEvent[] {
	return store.events.filter(
		(event): event is RequestIntentEvent =>
			event.type === "request_intent" && (questionId === undefined || event.question_id === questionId),
	);
}

describe("text blind execution and full request/response retention", () => {
	test("sends real enable_thinking for Off/High, deterministic seed, frozen budget and retains full response fields", async () => {
		const q = singleQuestion("s_5opt", { choices: { A: "1", B: "2", C: "3", D: "4", E: "5" } });
		for (const thinking of ["off", "high"] as const) {
			const server = await startMockServer(() =>
				reply({
					content: 'FINAL_ANSWER: ["E"]',
					reasoning_content: thinking === "high" ? "思考过程：逐一排除。" : null,
					usage: {
						prompt_tokens: 123,
						completion_tokens: 45,
						total_tokens: 168,
						prompt_tokens_details: { cached_tokens: 7 },
					},
				}),
			);
			cleanup.push(server.close);
			const fixture = await makeFixture({ questions: [q], baseUrl: server.baseUrl, thinking, maxTokens: 777 });
			const summary = await runTextBatch(fixture.store, {
				baseUrl: server.baseUrl,
				apiKey: "secret-test-key",
				concurrency: 1,
			});
			expect(summary).toMatchObject({ planned: 1, completed: 1, pending: 0, valid: 1, anomalies: 0 });
			expect(server.requests).toHaveLength(1);
			const body = server.requests[0].body as Record<string, unknown>;
			expect(body).toMatchObject({
				model: "qwen3.5-2b",
				max_tokens: 777,
				temperature: 0.2,
				top_p: 0.95,
				top_k: 40,
				min_p: 0.05,
				stream: false,
				seed: deriveSeed("s_5opt"),
				chat_template_kwargs: { enable_thinking: thinking === "high" },
			});
			expect(body.tools).toEqual([expect.objectContaining({ type: "function" })]);
			expect(server.requests[0].headers.authorization).toBe("Bearer secret-test-key");
			const messages = body.messages as { role: string; content: string }[];
			expect(messages[0].role).toBe("system");
			expect(messages[1].content).toContain("E. 5");
			const intent = intentEvents(fixture.store)[0];
			expect(intent).toMatchObject({
				phase: "r0",
				base_phase: "r0",
				retry_of: null,
				seed: deriveSeed("s_5opt"),
				enable_thinking: thinking === "high",
				request_sha256: requestSha256(intent.request),
			});
			expect(JSON.stringify(fixture.store.events)).not.toContain("secret-test-key");
			const result = resultEvents(fixture.store)[0];
			expect(result.status).toBe("response");
			const parsed = result.response as ParsedCompletion;
			expect(parsed).toMatchObject({
				finishReason: "stop",
				content: 'FINAL_ANSWER: ["E"]',
				reasoningContent: thinking === "high" ? "思考过程：逐一排除。" : null,
				systemFingerprint: "b11669-fixture",
			});
			expect(parsed.usage).toMatchObject({
				prompt_tokens: 123,
				completion_tokens: 45,
				prompt_tokens_details: { cached_tokens: 7 },
			});
			expect(parsed.raw).toMatchObject({ object: "chat.completion", usage: { total_tokens: 168 } });
			const terminal = fixture.store.terminals.get("s_5opt");
			expect(terminal).toMatchObject({
				outcome: "valid",
				prediction: ["E"],
				stage: "R0",
				source: "r1_content_marker",
				attempts_used: 1,
				attempted: true,
			});
			const onDisk = JSON.parse(await readFile(join(fixture.runDir, "terminals.json"), "utf8")) as Record<
				string,
				unknown
			>;
			expect(Object.keys(onDisk)).toEqual(["s_5opt"]);
			const snapshot = await readFile(join(fixture.runDir, "snapshot.json"), "utf8");
			expect(snapshot).not.toContain("secret-test-key");
			expect(JSON.parse(snapshot)).toMatchObject({
				protocol: { thinking, model_id: "qwen3.5-2b" },
				backend_build: "b11669-fixture",
			});
		}
	});

	test("stops immediately on a valid declaration regardless of correctness (wrong answers are never retried)", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["A"]' }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "valid",
			prediction: ["A"],
			attempts_used: 1,
		});
	});

	test("accepts native submit_answer tool calls and stores tool_calls in the raw response", async () => {
		const calls = [toolCall("submit_answer", { prediction: ["c"] })];
		const server = await startMockServer(() =>
			reply({ content: "已提交", tool_calls: calls, finish_reason: "tool_calls" }),
		);
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "valid",
			prediction: ["C"],
			source: "r1_tool_call",
			stage: "R0",
		});
		const result = resultEvents(fixture.store)[0];
		expect((result.response as ParsedCompletion).toolCalls).toEqual(calls);
	});
});

describe("R2 format repair and R3 reinference", () => {
	test("R2 sends only the fragment without question/gold, preserves mode and budget, and accepts mechanically identical repair", async () => {
		const multi = multipleQuestion("m1");
		let repairRequest: Record<string, unknown> | undefined;
		const server = await startMockServer((request) => {
			const body = request.body as Record<string, unknown>;
			const messages = body.messages as { content: string }[];
			const user = messages[1].content;
			if (user.includes("答案片段")) {
				repairRequest = body;
				return reply({ content: 'FINAL_ANSWER: ["A", "C"]' });
			}
			return reply({ content: "推导略\n答案：A、C" });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({
			questions: [multi],
			baseUrl: server.baseUrl,
			thinking: "high",
			maxTokens: 900,
		});
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(2);
		expect(repairRequest).toBeDefined();
		expect(repairRequest).toMatchObject({
			max_tokens: 900,
			seed: deriveSeed("m1"),
			chat_template_kwargs: { enable_thinking: true },
		});
		expect(repairRequest?.tools).toBeUndefined();
		const repairMessages = JSON.stringify(repairRequest?.messages);
		expect(repairMessages).toContain("A、C");
		expect(repairMessages).not.toContain("下列各数中");
		expect(repairMessages).not.toContain("是偶数的有");
		expect(repairMessages).not.toContain("选项：");
		const intents = intentEvents(fixture.store);
		expect(intents.map((intent) => [intent.phase, intent.base_phase])).toEqual([
			["r0", "r0"],
			["r2_repair", "r2_repair"],
		]);
		expect(intents[1].enable_thinking).toBe(true);
		expect(fixture.store.terminals.get("m1")).toMatchObject({
			outcome: "valid",
			prediction: ["A", "C"],
			source: "r2_format_repair",
			stage: "R2",
			attempts_used: 2,
		});
	});

	test("R2 rejects a repair that changes values or order and ends as parse_error without R3", async () => {
		let calls = 0;
		const server = await startMockServer(() => {
			calls++;
			if (calls === 1) return reply({ content: "推导略\n答案：A、C" });
			return reply({ content: 'FINAL_ANSWER: ["A", "D"]' });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [multipleQuestion("m1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(2);
		expect(fixture.store.terminals.get("m1")).toMatchObject({
			outcome: "anomaly",
			anomaly_reason: "parse_error",
			source: "r2_repair_rejected",
			stage: "R2",
			attempts_used: 2,
		});
	});

	test("R3 triggers only for truncation/protocol loss, keeps same mode/budget/seed, and accepts the reinference", async () => {
		const server = await startMockServer((request) => {
			const index = request.index;
			if (index === 0) return reply({ content: "很长但没有给出最终答案", finish_reason: "length" });
			return reply({ content: 'FINAL_ANSWER: ["C"]' });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({
			questions: [singleQuestion("s1")],
			baseUrl: server.baseUrl,
			thinking: "high",
			maxTokens: 333,
		});
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(2);
		const first = server.requests[0].body as Record<string, unknown>;
		const second = server.requests[1].body as Record<string, unknown>;
		expect(second).toMatchObject({
			max_tokens: first.max_tokens,
			seed: first.seed,
			temperature: first.temperature,
			chat_template_kwargs: { enable_thinking: true },
		});
		expect(JSON.stringify(second.messages)).toContain("下列各数中");
		expect(JSON.stringify(second.messages)).toContain("上一次作答没有产生完整可解析的最终答案");
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "valid",
			prediction: ["C"],
			stage: "R3",
			attempts_used: 2,
		});
		expect(fixture.store.terminals.get("s1")?.source).toMatch(/^r3_reinference:/);
		expect(intentEvents(fixture.store).map((intent) => [intent.phase, intent.base_phase])).toEqual([
			["r0", "r0"],
			["r3_reinference", "r3_reinference"],
		]);
	});

	test("truncation with a complete trustworthy answer is accepted without R3", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]', finish_reason: "length" }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		expect(fixture.store.terminals.get("s1")).toMatchObject({ outcome: "valid", prediction: ["C"], stage: "R0" });
	});

	test.each([
		{
			name: "conflict",
			content: 'FINAL_ANSWER: ["A"]\nFINAL_ANSWER: ["C"]',
			reason: "parse_error",
			source: "r1_conflict",
		},
		{ name: "abstain", content: "无法确定答案", reason: "missing_prediction", source: "r1_missing_prediction" },
		{ name: "blank content", content: "", reason: "missing_prediction", source: "r1_missing_prediction" },
		{
			name: "single multiple keys",
			content: 'FINAL_ANSWER: ["A", "C"]',
			reason: "invalid_format",
			source: "r1_invalid_format",
		},
		{ name: "unknown key", content: 'FINAL_ANSWER: ["Z"]', reason: "invalid_format", source: "r1_invalid_format" },
		{ name: "derivation only", content: "推导过程，没有结论", reason: "parse_error", source: "r1_parse_error" },
	])("does not grant R3 to $name", async ({ content, reason, source }) => {
		const server = await startMockServer(() => reply({ content }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "anomaly",
			anomaly_reason: reason,
			source,
			attempts_used: 1,
		});
	});
});

describe("transport retries and request budget", () => {
	test("429 retries use identical request parameters and seed, then succeed within budget", async () => {
		let calls = 0;
		const server = await startMockServer(() => {
			calls++;
			if (calls === 1) return { status: 429, body: { error: { message: "rate limited" } } };
			return reply({ content: 'FINAL_ANSWER: ["C"]' });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(2);
		expect(server.requests[0].rawBody).toBe(server.requests[1].rawBody);
		const intents = intentEvents(fixture.store);
		expect(intents).toHaveLength(2);
		expect(intents[1]).toMatchObject({
			phase: "t_retry",
			base_phase: "r0",
			retry_of: intents[0].attempt_id,
			request_sha256: intents[0].request_sha256,
		});
		const results = resultEvents(fixture.store);
		expect(results[0]).toMatchObject({ status: "http_error", http_status: 429 });
		expect(results[1]).toMatchObject({ status: "response", http_status: 200 });
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "valid",
			prediction: ["C"],
			attempts_used: 2,
		});
	});

	test("a bad 200 response package is retried as transient and then succeeds", async () => {
		let calls = 0;
		const server = await startMockServer(() => {
			calls++;
			if (calls === 1) return { status: 200, rawBody: "{not-json" };
			return reply({ content: 'FINAL_ANSWER: ["C"]' });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(2);
		const results = resultEvents(fixture.store);
		expect(results[0]).toMatchObject({ status: "bad_response", http_status: 200 });
		expect(results[0].raw_text).toBe("{not-json");
		expect(fixture.store.terminals.get("s1")).toMatchObject({ outcome: "valid", attempts_used: 2 });
	});

	test("a later transport failure after a consumable gate never overwrites the original evidence", async () => {
		let calls = 0;
		const server = await startMockServer(() => {
			calls++;
			if (calls === 1) return reply({ content: "截断无答案", finish_reason: "length" });
			return { status: 503, body: { error: { message: "busy" } } };
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(3);
		expect(intentEvents(fixture.store).map((intent) => [intent.phase, intent.base_phase])).toEqual([
			["r0", "r0"],
			["r3_reinference", "r3_reinference"],
			["t_retry", "r3_reinference"],
		]);
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "anomaly",
			anomaly_reason: "parse_error",
			attempts_used: 3,
		});
	});

	test("timeouts are transient retries and do not change the request body", async () => {
		let calls = 0;
		const server = await startMockServer(() => {
			calls++;
			if (calls === 1) return { ...reply({ content: 'FINAL_ANSWER: ["C"]' }), delayMs: 150 };
			return reply({ content: 'FINAL_ANSWER: ["C"]' });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({
			questions: [singleQuestion("s1")],
			baseUrl: server.baseUrl,
			timeoutMs: 40,
		});
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(2);
		expect(server.requests[0].rawBody).toBe(server.requests[1].rawBody);
		const results = resultEvents(fixture.store);
		expect(results[0]).toMatchObject({ status: "transport_error", http_status: null });
		expect(results[0].error).toMatch(/timed out/);
		expect(fixture.store.terminals.get("s1")).toMatchObject({ outcome: "valid", attempts_used: 2 });
	});

	test("exhausting three transient failures yields request_failed and never more than three physical requests", async () => {
		const server = await startMockServer(() => ({ status: 500, body: { error: { message: "boom" } } }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(3);
		expect(intentEvents(fixture.store)).toHaveLength(3);
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "anomaly",
			anomaly_reason: "request_failed",
			attempted: true,
			attempts_used: 3,
		});
	});

	test("budget is shared across R0, T, R2 and R3 and never exceeds three requests", async () => {
		let calls = 0;
		const server = await startMockServer(() => {
			calls++;
			if (calls <= 2) return { status: 503, body: { error: { message: "busy" } } };
			if (calls === 3) return reply({ content: "截断", finish_reason: "length" });
			return reply({ content: 'FINAL_ANSWER: ["C"]' });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(3);
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "anomaly",
			anomaly_reason: "parse_error",
			attempts_used: 3,
		});
		expect(intentEvents(fixture.store).map((intent) => intent.phase)).toEqual(["r0", "t_retry", "t_retry"]);
	});

	test("R3 transport failure still classifies from the earlier consumable response and stays within budget", async () => {
		let calls = 0;
		const server = await startMockServer(() => {
			calls++;
			if (calls === 1) return reply({ content: "截断无答案", finish_reason: "length" });
			if (calls === 2) return { status: 429, body: { error: { message: "busy" } } };
			return reply({ content: 'FINAL_ANSWER: ["C"]' });
		});
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(3);
		expect(intentEvents(fixture.store).map((intent) => [intent.phase, intent.base_phase])).toEqual([
			["r0", "r0"],
			["r3_reinference", "r3_reinference"],
			["t_retry", "r3_reinference"],
		]);
		expect(fixture.store.terminals.get("s1")).toMatchObject({
			outcome: "valid",
			prediction: ["C"],
			stage: "R3",
			attempts_used: 3,
		});
	});

	test("non-retryable 4xx aborts as a fatal evaluation error without fabricating an anomaly terminal", async () => {
		const server = await startMockServer(() => ({ status: 400, body: { error: { message: "bad request" } } }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await expect(
			runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 }),
		).rejects.toBeInstanceOf(TextRunFatalError);
		expect(server.requests).toHaveLength(1);
		expect(fixture.store.terminals.size).toBe(0);
		expect(resultEvents(fixture.store)[0]).toMatchObject({ status: "fatal_error", http_status: 400 });
	});
});

describe("crash recovery, tail repair and idempotent resume", () => {
	test("resuming a completed run sends no new requests and changes no terminal", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]' }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		const firstTerminal = fixture.store.terminals.get("s1");
		const reopened = await RunStore.open(fixture.runDir, { repairTail: true });
		const summary = await runTextBatch(reopened, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		expect(summary).toMatchObject({ planned: 1, completed: 1, pending: 0 });
		expect(reopened.terminals.get("s1")).toEqual(firstTerminal);
	});

	test("a persisted response without a terminal event is replayed offline with zero new requests", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]', reasoning_content: "思考" }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		// Simulate a crash after persisting intent+response but before writing decision/terminal events.
		const eventsPath = join(fixture.runDir, "events.jsonl");
		const lines = (await readFile(eventsPath, "utf8")).trim().split("\n");
		const kept = lines.filter((line) => {
			const event = JSON.parse(line) as { type: string };
			return event.type === "request_intent" || event.type === "request_result";
		});
		await writeFile(eventsPath, `${kept.join("\n")}\n`, "utf8");
		await writeFile(join(fixture.runDir, "terminals.json"), "{}\n", "utf8");
		const reopened = await RunStore.open(fixture.runDir, { repairTail: true });
		expect(reopened.terminals.size).toBe(0);
		await runTextBatch(reopened, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		expect(reopened.terminals.get("s1")).toMatchObject({
			outcome: "valid",
			prediction: ["C"],
			attempts_used: 1,
		});
		const after = await readFile(join(fixture.runDir, "terminals.json"), "utf8");
		expect(JSON.parse(after)).toMatchObject({ s1: { outcome: "valid", prediction: ["C"] } });
	});

	test("an open intent without a result is marked interrupted, consumes budget and is retried as a new attempt", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]' }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		const seed = deriveSeed("s1");
		const body = buildRequestBody({
			model_id: fixture.protocol.model_id,
			thinking: fixture.protocol.thinking,
			decoding: fixture.protocol.decoding,
			messages: buildInitialMessages(fixture.blind.questions[0]),
			seed,
			includeTools: true,
		});
		fixture.store.appendIntent({
			question_id: "s1",
			attempt_id: "openintent01-a1",
			attempt_no: 1,
			phase: "r0",
			base_phase: "r0",
			retry_of: null,
			seed,
			enable_thinking: false,
			request_sha256: requestSha256(body),
			request: body,
		});
		// Simulate abrupt process death here: no result event, no terminal.
		const reopened = await RunStore.open(fixture.runDir, { repairTail: true });
		await runTextBatch(reopened, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		const intents = intentEvents(reopened);
		expect(intents).toHaveLength(2);
		expect(intents[1]).toMatchObject({
			phase: "t_retry",
			base_phase: "r0",
			retry_of: "openintent01-a1",
			request_sha256: intents[0].request_sha256,
		});
		expect(resultEvents(reopened)[0]).toMatchObject({ status: "interrupted", attempt_id: "openintent01-a1" });
		expect(reopened.terminals.get("s1")).toMatchObject({
			outcome: "valid",
			prediction: ["C"],
			attempts_used: 2,
		});
	});

	test("resume never resets the request budget: two open intents leave only one physical request", async () => {
		const server = await startMockServer(() => ({ status: 500, body: { error: { message: "down" } } }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		const seed = deriveSeed("s1");
		const body = buildRequestBody({
			model_id: fixture.protocol.model_id,
			thinking: fixture.protocol.thinking,
			decoding: fixture.protocol.decoding,
			messages: buildInitialMessages(fixture.blind.questions[0]),
			seed,
			includeTools: true,
		});
		const requestHash = requestSha256(body);
		fixture.store.appendIntent({
			question_id: "s1",
			attempt_id: "intent01-a1",
			attempt_no: 1,
			phase: "r0",
			base_phase: "r0",
			retry_of: null,
			seed,
			enable_thinking: false,
			request_sha256: requestHash,
			request: body,
		});
		fixture.store.appendIntent({
			question_id: "s1",
			attempt_id: "intent01-a2",
			attempt_no: 2,
			phase: "t_retry",
			base_phase: "r0",
			retry_of: "intent01-a1",
			seed,
			enable_thinking: false,
			request_sha256: requestHash,
			request: body,
		});
		const reopened = await RunStore.open(fixture.runDir, { repairTail: true });
		await runTextBatch(reopened, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		expect(server.requests).toHaveLength(1);
		expect(intentEvents(reopened)).toHaveLength(3);
		expect(reopened.terminals.get("s1")).toMatchObject({
			outcome: "anomaly",
			anomaly_reason: "request_failed",
			attempted: true,
			attempts_used: 3,
		});
	});

	test("repairs a torn final JSONL line and continues without losing completed work", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]' }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		const eventsPath = join(fixture.runDir, "events.jsonl");
		await appendFile(eventsPath, '{"seq":99,"run_id":"torn', "utf8");
		const reopened = await RunStore.open(fixture.runDir, { repairTail: true });
		expect(reopened.terminals.get("s1")).toMatchObject({ outcome: "valid", prediction: ["C"] });
		const repairedText = await readFile(eventsPath, "utf8");
		expect(repairedText.endsWith("\n")).toBe(true);
		expect(() => JSON.parse(repairedText.split("\n").filter(Boolean).at(-1) as string)).not.toThrow();
		// Appending new events after tail repair keeps contiguous sequence numbers.
		const reopened2 = await RunStore.open(fixture.runDir, { repairTail: true });
		expect(reopened2.events.at(-1)?.seq).toBe(reopened.events.at(-1)?.seq);
	});

	test("rejects middle corruption, conflicting terminals, foreign run ids, unknown ids and protocol tampering", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]' }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
		const eventsPath = join(fixture.runDir, "events.jsonl");
		const goodEvents = await readFile(eventsPath, "utf8");
		const lines = goodEvents.trim().split("\n");
		const brokenMiddle = [lines[0], "{broken", ...lines.slice(1)].join("\n");
		await writeFile(eventsPath, `${brokenMiddle}\n`, "utf8");
		await expect(RunStore.open(fixture.runDir, { repairTail: true })).rejects.toThrow(StorageError);
		await writeFile(eventsPath, goodEvents, "utf8");

		const conflicting = [
			...lines,
			JSON.stringify({
				...JSON.parse(lines.at(-1) as string),
				seq: lines.length + 1,
				terminal: { ...JSON.parse(lines.at(-1) as string).terminal, prediction: ["A"] },
			}),
		].join("\n");
		await writeFile(eventsPath, `${conflicting}\n`, "utf8");
		await expect(RunStore.open(fixture.runDir, { repairTail: true })).rejects.toThrow(/Conflicting terminal/);
		await writeFile(eventsPath, goodEvents, "utf8");

		const foreign = lines.map((line, index) => {
			if (index !== 0) return line;
			return JSON.stringify({ ...JSON.parse(line), run_id: "other-run-id" });
		});
		await writeFile(eventsPath, `${foreign.join("\n")}\n`, "utf8");
		await expect(RunStore.open(fixture.runDir, { repairTail: true })).rejects.toThrow(/different run_id/);
		await writeFile(eventsPath, goodEvents, "utf8");

		const unknownId = lines.map((line, index) => {
			if (index !== 0) return line;
			return JSON.stringify({ ...JSON.parse(line), question_id: "unknown-id" });
		});
		await writeFile(eventsPath, `${unknownId.join("\n")}\n`, "utf8");
		await expect(RunStore.open(fixture.runDir, { repairTail: true })).rejects.toThrow(/unknown question id/);
		await writeFile(eventsPath, goodEvents, "utf8");

		const protocolPath = join(fixture.runDir, "protocol.json");
		const protocolRaw = await readFile(protocolPath, "utf8");
		const tampered = JSON.parse(protocolRaw) as Record<string, unknown>;
		tampered.thinking = "high";
		await writeFile(protocolPath, JSON.stringify(tampered), "utf8");
		await expect(RunStore.open(fixture.runDir, { repairTail: true })).rejects.toThrow(/protocol hash mismatch/);
		await writeFile(protocolPath, protocolRaw, "utf8");

		const terminalsPath = join(fixture.runDir, "terminals.json");
		const terminalsRaw = await readFile(terminalsPath, "utf8");
		const badTerminals = JSON.parse(terminalsRaw) as Record<string, { prediction: string[] }>;
		badTerminals.s1 = { ...badTerminals.s1, prediction: ["A"] };
		await writeFile(terminalsPath, JSON.stringify(badTerminals), "utf8");
		await expect(RunStore.open(fixture.runDir, { repairTail: true })).rejects.toThrow(/disagrees with event log/);
	});
});

describe("concurrency and gold isolation", () => {
	test("worker pool respects concurrency, preserves all terminals and leaves contiguous event sequence", async () => {
		const questions = Array.from({ length: 6 }, (_, i) => singleQuestion(`c${i}`));
		const server = await startMockServer(() => ({ ...reply({ content: 'FINAL_ANSWER: ["C"]' }), delayMs: 25 }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions, baseUrl: server.baseUrl });
		const summary = await runTextBatch(fixture.store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 3 });
		expect(summary).toMatchObject({ planned: 6, completed: 6, pending: 0, valid: 6 });
		expect(server.maxActive).toBeGreaterThanOrEqual(2);
		expect(server.maxActive).toBeLessThanOrEqual(3);
		expect(fixture.store.terminals.size).toBe(6);
		for (let i = 0; i < fixture.store.events.length; i++) {
			expect(fixture.store.events[i].seq).toBe(i + 1);
		}
		const seeds = new Set(intentEvents(fixture.store).map((intent) => intent.seed));
		expect(seeds.size).toBe(6);
		// Reopen and verify persisted terminal index matches the event log.
		const reopened = await RunStore.open(fixture.runDir, { repairTail: true });
		expect(reopened.terminals.size).toBe(6);
	});

	test("fake gold sentinels never enter requests, events or stop decisions", async () => {
		const q = singleQuestion("s1");
		const sentinelA = "GOLD_SENTINEL_ALPHA_111";
		const sentinelB = "GOLD_SENTINEL_BETA_222";
		const root = await mkdtemp(join(tmpdir(), "edubench-gold-isolation-"));
		cleanup.push(() => rm(root, { recursive: true, force: true }));
		const blindText = JSON.stringify([q]);
		const blind = parseBlindDataset(blindText, { split: "dev" });
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]' }));
		cleanup.push(server.close);
		const makeRun = async (runId: string, goldSentinel: string) => {
			const goldPath = join(root, `gold-${runId}.json`);
			await writeFile(
				goldPath,
				goldText([{ id: "s1", question_type: "single_choice", answers: [goldSentinel] }]),
				"utf8",
			);
			const protocol = buildProtocol({
				runId,
				split: "dev",
				modelId: "qwen3.5-2b",
				modelVersion: "Q4_K_M-fixture",
				datasetVersion: "dev-synthetic",
				datasetSha256: blind.sha256,
				datasetCount: 1,
				thinking: "off",
				decoding: {
					temperature: 0.2,
					top_p: 0.95,
					top_k: 40,
					min_p: 0.05,
					max_tokens: 512,
					seed_mode: "sha256-id-v1",
				},
				concurrency: 1,
				backendBuild: null,
				baseUrl: server.baseUrl,
				retryBackoffMs: 0,
				timeoutMs: 5000,
			});
			const runDir = await createTextRun({ outputRoot: root, protocol, blind });
			const store = await RunStore.open(runDir, { repairTail: true });
			await runTextBatch(store, { baseUrl: server.baseUrl, apiKey: null, concurrency: 1 });
			return { runDir, store, goldSentinel };
		};
		const runA = await makeRun("20261218T000010Z-gold000a", sentinelA);
		const runB = await makeRun("20261218T000011Z-gold000b", sentinelB);
		expect(server.requests).toHaveLength(2);
		expect(server.requests[0].rawBody).toBe(server.requests[1].rawBody);
		for (const run of [runA, runB]) {
			const eventText = await readFile(join(run.runDir, "events.jsonl"), "utf8");
			const snapshotText = await readFile(join(run.runDir, "snapshot.json"), "utf8");
			const terminalText = await readFile(join(run.runDir, "terminals.json"), "utf8");
			for (const sentinel of [sentinelA, sentinelB]) {
				expect(eventText).not.toContain(sentinel);
				expect(snapshotText).not.toContain(sentinel);
				expect(terminalText).not.toContain(sentinel);
			}
			expect(run.store.terminals.get("s1")).toMatchObject({ outcome: "valid", prediction: ["C"] });
		}
		expect(runA.store.terminals.get("s1")?.prediction).toEqual(runB.store.terminals.get("s1")?.prediction);
		void runA.goldSentinel;
	});

	test("runQuestion is idempotent once a terminal exists and skips network work", async () => {
		const server = await startMockServer(() => reply({ content: 'FINAL_ANSWER: ["C"]' }));
		cleanup.push(server.close);
		const fixture = await makeFixture({ questions: [singleQuestion("s1")], baseUrl: server.baseUrl });
		await runQuestion(fixture.blind.questions[0], fixture.store, {
			baseUrl: server.baseUrl,
			apiKey: null,
			concurrency: 1,
		});
		await runQuestion(fixture.blind.questions[0], fixture.store, {
			baseUrl: server.baseUrl,
			apiKey: null,
			concurrency: 1,
		});
		expect(server.requests).toHaveLength(1);
	});
});
