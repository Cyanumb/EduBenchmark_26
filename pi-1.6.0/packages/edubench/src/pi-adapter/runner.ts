import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createLlamaProvider, LLAMA_PROVIDER_ID } from "../../../coding-agent/src/extensions/llama/provider.ts";
import { gradeChoiceSubmission } from "../domain/grader.ts";
import { shuffleChoices, unmapSubmittedKeys } from "../domain/shuffle.ts";
import {
	type BenchmarkQuestion,
	type ErrorTrialTurns,
	type GradeResult,
	MAX_TRIAL_TURNS,
	type RepairKind,
	type TrialIdentity,
	type TrialObservation,
} from "../domain/types.ts";
import { loadQuestionImages } from "./assets.ts";
import { BENCHMARK_SYSTEM_PROMPT, createEduBenchSessionControls, SUBMIT_ANSWER_TOOL_NAME } from "./extension.ts";

type BenchmarkTrialInput = {
	readonly identity: TrialIdentity;
	readonly question: BenchmarkQuestion;
	readonly datasetRoot: string;
	readonly sessionsDir: string;
	readonly modelRuntime: ModelRuntime;
	readonly model: Model<Api>;
	readonly thinkingLevel: ModelThinkingLevel;
};

type SessionMessage = AgentSession["messages"][number];
type Assistant = Extract<SessionMessage, { role: "assistant" }>;

const ERROR_RETRY_LIMIT = 2;

export async function loadBenchmarkModel(
	agentDir: string,
	provider: string,
	modelId: string,
): Promise<{ modelRuntime: ModelRuntime; model: Model<Api> }> {
	const modelRuntime = await ModelRuntime.create({
		authPath: join(agentDir, "auth.json"),
		modelsPath: join(agentDir, "models.json"),
		refreshOnCreate: false,
	});
	let model = modelRuntime.getPhysicalModel(provider, modelId);
	if (!model && provider === LLAMA_PROVIDER_ID && process.env.LLAMA_BASE_URL?.trim()) {
		modelRuntime.registerNativeProvider(createLlamaProvider().provider);
		const signal = AbortSignal.timeout(15_000);
		const result = await modelRuntime.refresh({ providers: [provider], allowNetwork: true, signal });
		const error = result.errors.get(provider);
		if (error) throw error;
		if (result.aborted) throw new Error("Timed out discovering llama.cpp models");
		model = modelRuntime.getPhysicalModel(provider, modelId);
	}
	if (!model) throw new Error(`Unknown benchmark model: ${provider}/${modelId}`);
	return { modelRuntime, model };
}

export async function runBenchmarkTrial(input: BenchmarkTrialInput): Promise<TrialObservation> {
	let stage: string | undefined;
	let session: AgentSession | undefined;
	let turns: ErrorTrialTurns = 0;
	try {
		if (!/^[a-zA-Z0-9_-]{1,128}$/.test(input.identity.trialId)) throw new Error("Invalid trialId");
		const shuffled =
			input.identity.taskKind === "shuffled" ? shuffleChoices(input.question, input.identity.seed) : null;
		const question = shuffled?.question ?? input.question;
		const { images, labels } = await loadQuestionImages(question, input.datasetRoot);
		if (images.length > 0 && !input.model.input.includes("image")) throw new Error("Model does not accept images");

		await mkdir(input.sessionsDir, { recursive: true });
		stage = await mkdtemp(join(input.sessionsDir, ".trial-"));
		const cwd = join(stage, "workspace");
		const agentDir = join(stage, "agent");
		const transcript = join(stage, "session.jsonl");
		await Promise.all([mkdir(cwd), mkdir(agentDir)]);
		const controls = createEduBenchSessionControls(question);
		const settingsManager = SettingsManager.inMemory({
			retry: { enabled: false, provider: { maxRetries: 0 } },
			compaction: { enabled: false },
			cacheWarming: "off",
			transport: "sse",
			images: { autoResize: false, blockImages: false },
		});
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			systemPrompt: BENCHMARK_SYSTEM_PROMPT,
			appendSystemPrompt: [],
			extensionFactories: [controls.extension],
		});
		await resourceLoader.reload();
		({ session } = await createAgentSession({
			cwd,
			agentDir,
			modelRuntime: input.modelRuntime,
			model: input.model,
			thinkingLevel: input.thinkingLevel,
			sessionManager: SessionManager.open(transcript, stage, cwd),
			resourceLoader,
			settingsManager,
			noTools: "builtin",
			tools: [SUBMIT_ANSWER_TOOL_NAME],
			customTools: [controls.tool],
		}));
		const active = session;

		const finishTurn = active.agent.finishTurn;
		active.agent.finishTurn = async (turn, signal) => {
			await finishTurn?.(turn, signal);
			if (controls.submission !== undefined || turns >= MAX_TRIAL_TURNS) return { action: "end" };
		};
		const stream = active.agent.streamFunction;
		active.agent.streamFunction = (model, context, options) => {
			if (turns >= MAX_TRIAL_TURNS) throw new Error(`Benchmark trials allow at most ${MAX_TRIAL_TURNS} inferences`);
			const previousStop = lastAssistant(active)?.stopReason;
			// The last allowed inference constrains the grammar to a tool call, so a model that
			// would otherwise keep reasoning or answer in text still submits its own labels.
			const finalAttempt = turns === MAX_TRIAL_TURNS - 1;
			turns = (turns + 1) as ErrorTrialTurns;
			const maxTokens =
				previousStop === "length" ? Math.min(model.maxTokens * 2 ** turns, model.contextWindow) : model.maxTokens;
			const nextOptions = finalAttempt
				? { ...options, onPayload: constrainRequestPayload(options?.onPayload, previousStop === "length") }
				: options;
			return stream({ ...model, maxTokens }, context, nextOptions);
		};

		await active.prompt(formatQuestion(question, labels), { images, expandPromptTemplates: false });
		let errorRetries = 0;
		let failure: string | undefined;
		let compactNextRequest = false;
		const transformContext = active.agent.transformContext;
		active.agent.transformContext = async (messages, signal) => {
			const base = transformContext ? await transformContext(messages, signal) : messages;
			if (!compactNextRequest) return base;
			compactNextRequest = false;
			const firstUser = base.find((message) => message.role === "user");
			const lastUser = base.findLast((message) => message.role === "user");
			if (!firstUser || !lastUser || firstUser === lastUser) return base;
			// A length stop means the model's own text filled the window. Drop it so the repair
			// request keeps a usable output budget instead of being clamped to a few tokens.
			return base.filter((message) => message.role === "system" || message === firstUser || message === lastUser);
		};
		for (;;) {
			const assistant = lastAssistant(active);
			if (!assistant) throw new Error("No assistant response");
			if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
				if (assistant.stopReason === "error" && errorRetries < ERROR_RETRY_LIMIT && turns < MAX_TRIAL_TURNS) {
					errorRetries += 1;
					await delay(500 * errorRetries);
					await active.prompt(TRANSIENT_ERROR_REPAIR, { expandPromptTemplates: false });
					continue;
				}
				failure = assistant.errorMessage ?? assistant.stopReason;
				break;
			}
			if (controls.submission !== undefined) break;
			if (turns >= MAX_TRIAL_TURNS) break;
			const repair =
				assistant.stopReason === "length"
					? lengthRepairPrompt(controls.validLabels, turns)
					: noToolCallRepairPrompt(controls.validLabels);
			if (assistant.stopReason === "length") compactNextRequest = true;
			await active.prompt(repair, { expandPromptTemplates: false });
		}
		await rename(transcript, join(input.sessionsDir, `${input.identity.trialId}.jsonl`));
		if (failure !== undefined) return { ...input.identity, status: "error", turns, error: failure };

		const assistants = active.messages.filter((message) => message.role === "assistant");
		const first = assistants[0];
		if (!first) throw new Error("No assistant response");
		if (turns === 0) throw new Error("Trial completed without an inference");
		const submission = controls.submission;
		const firstText = first.content.some((part) => part.type === "text" && part.text.trim() !== "");
		const submitCalls = first.content.filter(
			(part) => part.type === "toolCall" && part.name === SUBMIT_ANSWER_TOOL_NAME,
		).length;
		const firstTurnCompliant = submission !== undefined && turns === 1 && !firstText && submitCalls === 1;

		let grade: GradeResult = { score: 0, formatCompliant: false, normalizedAnswer: [] };
		if (submission) {
			const selected = submission.selected_choices;
			const originalKeys = shuffled ? unmapSubmittedKeys(selected, shuffled.shuffledToOriginalKey) : selected;
			if (originalKeys) grade = gradeChoiceSubmission(input.question, { selected_choices: originalKeys });
		}
		let inputTokens = 0;
		let outputTokens = 0;
		let cotCharLength = 0;
		for (const assistant of assistants) {
			const { input, output, cacheRead, cacheWrite } = assistant.usage;
			inputTokens += input + cacheRead + cacheWrite;
			outputTokens += output;
			for (const part of assistant.content) {
				if (part.type === "thinking") cotCharLength += part.thinking.length;
			}
		}
		return {
			...input.identity,
			status: "completed",
			turns,
			...grade,
			firstTurnCompliant,
			repaired: submission !== undefined && turns > 1,
			repairKind: repairKind(first, turns),
			usage: {
				inputTokens,
				outputTokens,
				reportedReasoningTokens: controls.reportedReasoningTokens,
				cotCharLength,
			},
		};
	} catch (error) {
		return {
			...input.identity,
			status: "error",
			turns,
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		session?.dispose();
		if (stage) await rm(stage, { force: true, recursive: true });
	}
}

function lastAssistant(session: AgentSession): Assistant | undefined {
	return session.messages.findLast((message) => message.role === "assistant");
}

type PayloadHook = (payload: unknown, model: Model<Api>) => unknown | undefined | Promise<unknown | undefined>;

/**
 * The neutral toolChoice type only offers "auto" and "none", while the OpenAI-compatible
 * adapter accepts "required". Setting the wire payload keeps the forced call without a
 * type lie the other adapters would inherit. A final attempt after repeated length stops
 * also turns the reasoning channel off for that request, because the derivation has already
 * consumed every remaining output token and the trial would otherwise lose its submission.
 */
function constrainRequestPayload(previous: PayloadHook | undefined, disableThinking: boolean): PayloadHook {
	return async (payload, model) => {
		const base = (await previous?.(payload, model)) ?? payload;
		// The OpenAI request body is a plain object by contract.
		const record: Record<string, unknown> = { ...(base as Record<string, unknown>), tool_choice: "required" };
		if (disableThinking) {
			const kwargs = (record.chat_template_kwargs ?? {}) as Record<string, unknown>;
			record.chat_template_kwargs = { ...kwargs, enable_thinking: false };
		}
		return record;
	};
}

function repairKind(first: Assistant, turns: number): RepairKind {
	if (turns <= 1) return "none";
	if (first.stopReason === "error" || first.stopReason === "aborted") return "error";
	if (first.stopReason === "length") return "length";
	const calls = first.content.filter((part) => part.type === "toolCall");
	if (calls.length === 0) return "no_tool_call";
	if (calls.length > 1 || calls.some((part) => part.name !== SUBMIT_ANSWER_TOOL_NAME)) return "wrong_tool";
	return "invalid_choice_labels";
}

const TRANSIENT_ERROR_REPAIR =
	"The previous request failed. Continue and call submit_answer with only option labels from the option list.";

function noToolCallRepairPrompt(labels: readonly string[]): string {
	return (
		"You have not called submit_answer yet. Do not reply with text: a text answer is discarded. " +
		"Emit one submit_answer tool call now with only the final option label(s) from [" +
		labels.join(", ") +
		"]."
	);
}

function lengthRepairPrompt(labels: readonly string[], turns: number): string {
	const lastAttempt = turns + 1 >= MAX_TRIAL_TURNS;
	return (
		"Your previous response hit the output limit. " +
		(lastAttempt ? "Stop reasoning and derivation now. " : "Do not repeat the full derivation. ") +
		"Emit one submit_answer tool call now with only the final option label(s) from [" +
		labels.join(", ") +
		"]. Do not reply with text."
	);
}

function formatQuestion(question: BenchmarkQuestion, imageLabels: readonly string[]): string {
	const instruction = question.questionType === "single_choice" ? "Select one option." : "Select all correct options.";
	const options = Object.keys(question.choices)
		.sort()
		.map((label) => `${label}. ${question.choices[label]}`);
	return [instruction, "", question.question, "", ...options, ...imageLabels].join("\n");
}
