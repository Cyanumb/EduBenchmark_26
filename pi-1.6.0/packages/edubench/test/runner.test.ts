import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { shuffleChoices } from "../src/domain/shuffle.ts";
import type { BenchmarkQuestion, TrialIdentity } from "../src/domain/types.ts";
import { validateQuestionAssets } from "../src/pi-adapter/assets.ts";
import { BENCHMARK_SYSTEM_PROMPT } from "../src/pi-adapter/extension.ts";
import { createRunProtocol } from "../src/pi-adapter/protocol.ts";
import { loadBenchmarkModel, runBenchmarkTrial } from "../src/pi-adapter/runner.ts";
import {
	type FixtureReply,
	type ProviderFixture,
	startProviderFixture,
	writeFixtureModelConfig,
} from "./provider-fixture.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZSoAAAAASUVORK5CYII=";
const QUESTION: BenchmarkQuestion = {
	schemaVersion: "1.0.0",
	id: "demo",
	questionType: "single_choice",
	question: "What is two plus two?",
	choices: { A: "4", B: "5", C: "6" },
	answers: ["A"],
	imgUrl: null,
	assets: [],
	knowledgePoints: ["addition"],
	variantOf: null,
};
const BASE: TrialIdentity = {
	trialId: "base-demo",
	trialKey: "base-demo",
	questionId: "demo",
	taskKind: "base",
	seed: null,
};
const answer = (...labels: string[]) => [{ name: "submit_answer", arguments: { selected_choices: labels } }];
let root: string;
let server: ProviderFixture | undefined;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "edubench-runner-test-"));
});

afterEach(async () => {
	await server?.close();
	server = undefined;
	await rm(root, { recursive: true, force: true });
});

async function trial(
	reply: FixtureReply,
	question: BenchmarkQuestion = QUESTION,
	identity: TrialIdentity = BASE,
	datasetRoot = root,
) {
	return runTrial([reply], question, identity, datasetRoot);
}

async function runTrial(
	replies: readonly FixtureReply[],
	question: BenchmarkQuestion = QUESTION,
	identity: TrialIdentity = BASE,
	datasetRoot = root,
) {
	let index = 0;
	server = await startProviderFixture(() => replies[Math.min(index++, replies.length - 1)]);
	const agentDir = join(root, "model-config");
	await writeFixtureModelConfig(agentDir, server.baseUrl);
	await writeFile(join(root, "AGENTS.md"), "PRIVATE_WORKSPACE_SENTINEL");
	await writeFile(join(agentDir, "SYSTEM.md"), "PRIVATE_AGENT_SENTINEL");
	const selected = await loadBenchmarkModel(agentDir, "fixture", "fixture-vlm");
	const sessionsDir = join(root, "sessions");
	const observation = await runBenchmarkTrial({
		identity,
		question,
		datasetRoot,
		sessionsDir,
		...selected,
		thinkingLevel: "low",
	});
	return { observation, requests: server.requests, sessionsDir };
}

describe("single-inference benchmark runner", () => {
	test("grades the one allowed tool and persists the native Pi transcript", async () => {
		const { observation, requests, sessionsDir } = await trial({ toolCalls: answer(" a ") });
		expect(observation).toMatchObject({
			status: "completed",
			turns: 1,
			score: 1,
			formatCompliant: true,
			normalizedAnswer: ["A"],
			firstTurnCompliant: true,
			repaired: false,
			repairKind: "none",
			usage: { inputTokens: 19, outputTokens: 11, reportedReasoningTokens: null, cotCharLength: 0 },
		});
		expect(requests).toHaveLength(1);
		const { messages, tools } = requests[0].body;
		expect(tools?.map(({ function: tool }) => tool.name)).toEqual(["submit_answer"]);
		expect(messages.filter(({ role }) => role === "user")).toHaveLength(1);
		expect(messages.filter(({ role }) => role === "system" || role === "developer")).toEqual([
			expect.objectContaining({ content: BENCHMARK_SYSTEM_PROMPT }),
		]);
		expect(JSON.stringify(messages)).not.toContain("PRIVATE_WORKSPACE_SENTINEL");
		expect(JSON.stringify(messages)).not.toContain("PRIVATE_AGENT_SENTINEL");

		expect(await readdir(sessionsDir)).toEqual(["base-demo.jsonl"]);
		const entries = (await readFile(join(sessionsDir, "base-demo.jsonl"), "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(entries[0]).toMatchObject({ type: "session" });
		expect(entries.filter(({ type, message }) => type === "message" && message.role === "assistant")).toHaveLength(1);
		expect(entries).toContainEqual(
			expect.objectContaining({
				type: "message",
				message: expect.objectContaining({
					role: "toolResult",
					toolName: "submit_answer",
					content: [{ type: "text", text: "SUBMITTED" }],
				}),
			}),
		);
	});

	test("attaches a question image once and keeps explanation images out of the provider payload", async () => {
		const bytes = Buffer.from(PNG, "base64");
		await Promise.all([writeFile(join(root, "main.png"), bytes), writeFile(join(root, "solution.png"), bytes)]);
		const question = {
			...QUESTION,
			imgUrl: "main.png",
			assets: [
				{ path: "main.png", type: "image", role: "question", choiceId: null },
				{ path: "solution.png", type: "image", role: "explanation", choiceId: null },
			],
		};
		expect((await validateQuestionAssets(question, root)).map(({ relativePath }) => relativePath)).toEqual([
			"main.png",
			"solution.png",
		]);
		const { observation, requests } = await trial({ toolCalls: answer("A") }, question);
		expect(observation).toMatchObject({ status: "completed", score: 1 });
		expect(requests).toHaveLength(1);
		const content = requests[0].body.messages.find(({ role }) => role === "user")?.content;
		expect(content).toEqual([
			{ type: "text", text: expect.stringContaining("Image 1 accompanies the question.") },
			{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
		]);
	});

	test("maps a shuffled option and its image label back to the original answer", async () => {
		await writeFile(join(root, "choice.png"), Buffer.from(PNG, "base64"));
		const question = {
			...QUESTION,
			choices: { ...QUESTION.choices, A: "4 ![选项A](choice.png)" },
			assets: [{ path: "choice.png", type: "image", role: "choice", choiceId: "A" }],
		};
		const seed = 101;
		const shuffled = shuffleChoices(question, seed).question;
		expect(shuffled.answers).not.toEqual(question.answers);
		const { observation, requests } = await trial({ toolCalls: answer(...shuffled.answers) }, question, {
			...BASE,
			taskKind: "shuffled",
			seed,
		});
		expect(observation).toMatchObject({ status: "completed", score: 1, normalizedAnswer: ["A"] });
		const content = requests[0].body.messages.find(({ role }) => role === "user")?.content;
		expect(content).toEqual([
			{ type: "text", text: expect.stringContaining(`${shuffled.answers[0]}. 4 ![选项图](choice.png)`) },
			{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
		]);
		expect(JSON.stringify(content)).toContain(`Image 1 accompanies options ${shuffled.answers[0]}.`);
		expect(JSON.stringify(content)).not.toContain("![选项A]");
	});

	test("grades a submission that follows visible reasoning without a repair round", async () => {
		const { observation, requests } = await trial({ text: "The answer is A.", toolCalls: answer("A") });
		expect(observation).toMatchObject({
			status: "completed",
			turns: 1,
			score: 1,
			formatCompliant: true,
			firstTurnCompliant: false,
			repaired: false,
			repairKind: "none",
		});
		expect(requests).toHaveLength(1);
	});

	test("repairs a reply that never called the tool", async () => {
		const { observation, requests } = await runTrial([{ text: "A" }, { toolCalls: answer("A") }]);
		expect(observation).toMatchObject({
			status: "completed",
			turns: 2,
			score: 1,
			formatCompliant: true,
			firstTurnCompliant: false,
			repaired: true,
			repairKind: "no_tool_call",
		});
		expect(requests).toHaveLength(2);
		const repair = JSON.stringify(requests[1].body.messages);
		expect(repair).toContain("You have not called submit_answer yet");
		expect(repair).toContain("from [A, B, C]");
	});

	test("repairs option labels the tool rejects", async () => {
		const { observation, requests } = await runTrial([{ toolCalls: answer("Z") }, { toolCalls: answer("A") }]);
		expect(observation).toMatchObject({
			status: "completed",
			turns: 2,
			score: 1,
			formatCompliant: true,
			repaired: true,
			repairKind: "invalid_choice_labels",
		});
		expect(requests).toHaveLength(2);
		const toolFeedback = JSON.stringify(requests[1].body.messages);
		expect(toolFeedback).toContain("Valid option labels for this question are: A, B, C");
	});

	test("blocks an unsupported tool and lets the model correct itself", async () => {
		const { observation, requests } = await runTrial([
			{ toolCalls: [{ name: "bash", arguments: { command: "printf unexpected" } }] },
			{ toolCalls: answer("A") },
		]);
		expect(observation).toMatchObject({
			status: "completed",
			turns: 2,
			score: 1,
			formatCompliant: true,
			repaired: true,
			repairKind: "wrong_tool",
		});
		expect(requests).toHaveLength(2);
		expect(JSON.stringify(requests[1].body.messages)).toContain("Tool bash not found");
	});

	test("accepts the first of duplicate submissions and records a noncompliant first turn", async () => {
		const { observation, requests } = await trial({ toolCalls: [...answer("A"), ...answer("B")] });
		expect(observation).toMatchObject({
			status: "completed",
			turns: 1,
			score: 1,
			formatCompliant: true,
			firstTurnCompliant: false,
			repaired: false,
		});
		expect(requests).toHaveLength(1);
	});

	test("stops after three turns when no valid submission arrives", async () => {
		const { observation, requests } = await trial({ text: "A" });
		expect(observation).toMatchObject({
			status: "completed",
			turns: 3,
			score: 0,
			formatCompliant: false,
			repaired: false,
			repairKind: "no_tool_call",
		});
		expect(requests).toHaveLength(3);
		expect(requests[0].body.tool_choice).toBeUndefined();
		expect(requests[1].body.tool_choice).toBeUndefined();
		expect(requests[2].body.tool_choice).toBe("required");
		expect(JSON.stringify(requests[1].body.messages)).toContain("a text answer is discarded");
	});

	test("escalates the output budget after a length stop", async () => {
		const { observation, requests } = await runTrial([
			{ text: "A long truncated derivation.", finishReason: "length" },
			{ toolCalls: answer("A") },
		]);
		expect(observation).toMatchObject({
			status: "completed",
			turns: 2,
			score: 1,
			repaired: true,
			repairKind: "length",
		});
		expect(requests).toHaveLength(2);
		const [firstBudget, secondBudget] = requests.map(({ body }) => body.max_tokens ?? body.max_completion_tokens);
		expect(firstBudget).toBe(8192);
		expect(secondBudget).toBeGreaterThan(8192);
		expect(JSON.stringify(requests[1].body.messages)).toContain("hit the output limit");
		// The truncated attempt is dropped from the repair context so the window stays usable.
		expect(JSON.stringify(requests[1].body.messages)).not.toContain("A long truncated derivation.");
		expect(JSON.stringify(requests[1].body.messages)).toContain("What is two plus two?");
	});

	test.each([undefined, 0, 6])("preserves reported reasoning tokens (%s)", async (reasoningTokens) => {
		const { observation, requests } = await trial({
			toolCalls: answer("A"),
			reasoningText: "Compute two plus two.",
			reasoningTokens,
		});
		expect(observation).toMatchObject({
			status: "completed",
			usage: { reportedReasoningTokens: reasoningTokens ?? null, cotCharLength: 21, outputTokens: 11 },
		});
		expect(requests).toHaveLength(1);
	});

	test("disables thinking on the last attempt after repeated length stops", async () => {
		const { observation, requests } = await runTrial([
			{ text: "truncated one", finishReason: "length" },
			{ text: "truncated two", finishReason: "length" },
			{ toolCalls: answer("A") },
		]);
		expect(observation).toMatchObject({
			status: "completed",
			turns: 3,
			score: 1,
			repaired: true,
			repairKind: "length",
		});
		expect(requests).toHaveLength(3);
		expect(requests[1].body.chat_template_kwargs?.enable_thinking).not.toBe(false);
		expect(requests[2].body.chat_template_kwargs?.enable_thinking).toBe(false);
		expect(requests[2].body.tool_choice).toBe("required");
	});

	test("retries a transient provider error and still grades the answer", async () => {
		const { observation, requests } = await runTrial([{ status: 429 }, { toolCalls: answer("A") }]);
		expect(observation).toMatchObject({
			status: "completed",
			turns: 2,
			score: 1,
			formatCompliant: true,
			repaired: true,
			repairKind: "error",
		});
		expect(requests).toHaveLength(2);
	});

	test("stops after the retry budget with a rate-limited provider", async () => {
		const { observation, requests } = await trial({ status: 429 });
		expect(observation).toMatchObject({ status: "error", turns: 3 });
		expect(requests).toHaveLength(3);
	});

	test("reports a missing asset before any model request", async () => {
		const missing = { ...QUESTION, imgUrl: "missing.png" };
		const { observation, requests } = await trial({ toolCalls: answer("A") }, missing);
		expect(observation).toMatchObject({
			status: "error",
			turns: 0,
			error: "Cannot resolve image asset: missing.png",
		});
		expect(requests).toHaveLength(0);
	});

	// Creating a symlink needs Developer Mode or elevation on Windows.
	test.skipIf(process.platform === "win32")("rejects an asset that escapes the dataset root", async () => {
		await writeFile(join(root, "external.png"), Buffer.from(PNG, "base64"));
		const inside = join(root, "model-config");
		await mkdir(inside);
		await symlink(join(root, "external.png"), join(inside, "escape.png"));
		await expect(validateQuestionAssets({ ...QUESTION, imgUrl: "escape.png" }, inside)).rejects.toThrow(
			"Image asset escapes dataset root: escape.png",
		);
	});
});

test("protocol is reproducible and locks model, dataset and shuffle seeds without recording URL credentials", () => {
	const seeds = [101, 202];
	const input = {
		datasetSha256: "a".repeat(64),
		provider: "fixture",
		modelId: "fixture-vlm",
		api: "openai-completions",
		baseUrl: "https://user:password@example.test/v1?api_key=secret",
		thinkingLevel: "low",
		shuffleSeeds: seeds,
	};
	const protocol = createRunProtocol(input);
	expect(protocol).toMatchObject({ baseUrl: "https://example.test/v1", maxTurns: 3, shuffleSeeds: [101, 202] });
	expect(JSON.stringify(protocol)).not.toMatch(/password|secret/);
	expect(createRunProtocol(input).protocolHash).toEqual(protocol.protocolHash);
	expect(createRunProtocol({ ...input, baseUrl: `${input.baseUrl}&route=other` }).protocolHash).not.toEqual(
		protocol.protocolHash,
	);
	expect(createRunProtocol({ ...input, modelId: "other" }).protocolHash).not.toEqual(protocol.protocolHash);
	expect(createRunProtocol({ ...input, datasetSha256: "b".repeat(64) }).protocolHash).not.toEqual(
		protocol.protocolHash,
	);
	seeds.push(303);
	expect(protocol.shuffleSeeds).toEqual([101, 202]);
	expect(createRunProtocol(input).protocolHash).not.toEqual(protocol.protocolHash);
});
