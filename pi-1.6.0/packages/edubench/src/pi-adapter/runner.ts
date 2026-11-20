import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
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
import type { BenchmarkQuestion, GradeResult, TrialIdentity, TrialObservation } from "../domain/types.ts";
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
	let turns: 0 | 1 = 0;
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

		const finishTurn = session.agent.finishTurn;
		session.agent.finishTurn = async (turn, signal) => {
			await finishTurn?.(turn, signal);
			return { action: "end" };
		};
		const stream = session.agent.streamFunction;
		session.agent.streamFunction = (model, context, options) => {
			if (turns === 1) throw new Error("Benchmark trials allow only one inference");
			turns = 1;
			return stream(model, context, options);
		};

		await session.prompt(formatQuestion(question, labels), { images, expandPromptTemplates: false });
		const assistant = session.messages.findLast((message) => message.role === "assistant");
		if (!assistant) throw new Error("No assistant response");
		await rename(transcript, join(input.sessionsDir, `${input.identity.trialId}.jsonl`));
		if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
			return { ...input.identity, status: "error", turns, error: assistant.errorMessage ?? assistant.stopReason };
		}

		const calls = assistant.content.filter((content) => content.type === "toolCall");
		const hasPublicAnswer = assistant.content.some(
			(content) => content.type === "text" && content.text.trim() !== "",
		);
		let grade: GradeResult = { score: 0, formatCompliant: false, normalizedAnswer: [] };
		if (!hasPublicAnswer && calls.length === 1 && calls[0].name === SUBMIT_ANSWER_TOOL_NAME && controls.submission) {
			const selected = controls.submission.selected_choices;
			const originalKeys = shuffled ? unmapSubmittedKeys(selected, shuffled.shuffledToOriginalKey) : selected;
			if (originalKeys) grade = gradeChoiceSubmission(input.question, { selected_choices: originalKeys });
		}
		const { input: inputTokens, output, cacheRead, cacheWrite } = assistant.usage;
		return {
			...input.identity,
			status: "completed",
			turns: 1,
			...grade,
			usage: {
				inputTokens: inputTokens + cacheRead + cacheWrite,
				outputTokens: output,
				reportedReasoningTokens: controls.reportedReasoningTokens,
				cotCharLength: assistant.content.reduce(
					(total, part) => total + (part.type === "thinking" ? part.thinking.length : 0),
					0,
				),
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

function formatQuestion(question: BenchmarkQuestion, imageLabels: readonly string[]): string {
	const instruction = question.questionType === "single_choice" ? "Select one option." : "Select all correct options.";
	const options = Object.keys(question.choices)
		.sort()
		.map((label) => `${label}. ${question.choices[label]}`);
	return [instruction, "", question.question, "", ...options, ...imageLabels].join("\n");
}
