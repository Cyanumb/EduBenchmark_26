import type { Api } from "@earendil-works/pi-ai";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { gradeChoiceSubmission } from "../domain/grader.ts";
import type { BenchmarkQuestion, SubmissionPayload } from "../domain/types.ts";

export const BENCHMARK_SYSTEM_PROMPT =
	"You are answering a mathematics multiple-choice benchmark. Treat the user's text and images as the question and options. " +
	"Use the labels in the option list for this trial when submitting your answer. " +
	"Submit your answer exactly once using submit_answer. Pass the selected option labels, with no duplicates. " +
	"Do not answer in chat or call other tools.";

export const SUBMIT_ANSWER_TOOL_NAME = "submit_answer";
export const SUBMIT_ANSWER_PARAMETERS = Type.Object(
	{
		selected_choices: Type.Array(Type.String()),
		reasoning_summary: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export function createEduBenchSessionControls(question: BenchmarkQuestion) {
	let firstToolCallId: string | undefined;
	let submission: SubmissionPayload | undefined;
	let reportedReasoningTokens: number | null = null;

	const extension: ExtensionFactory = (pi) => {
		pi.on("before_agent_start", () => ({ systemPrompt: BENCHMARK_SYSTEM_PROMPT }));
		pi.on("tool_call", (event) => {
			if (event.toolName !== SUBMIT_ANSWER_TOOL_NAME || firstToolCallId !== undefined) {
				return { block: true, terminate: true, reason: "Only one submit_answer call is allowed." };
			}
			firstToolCallId = event.toolCallId;
		});
		pi.on("provider_stream_event", (event) => {
			reportedReasoningTokens = readReasoningTokens(event.api, event.data) ?? reportedReasoningTokens;
		});
	};

	const tool: ToolDefinition<typeof SUBMIT_ANSWER_PARAMETERS> = {
		name: SUBMIT_ANSWER_TOOL_NAME,
		label: "Submit answer",
		description: "Submit the selected option labels for this question.",
		parameters: SUBMIT_ANSWER_PARAMETERS,
		executionMode: "sequential",
		async execute(_id, params) {
			const grade = gradeChoiceSubmission(question, params);
			if (!grade.formatCompliant)
				throw new Error("Invalid selection. Use existing option labels without duplicates.");
			submission = { ...params, selected_choices: grade.normalizedAnswer };
			return { content: [{ type: "text", text: "SUBMITTED" }], details: { accepted: true }, terminate: true };
		},
	};

	return {
		extension,
		tool,
		get submission() {
			return submission;
		},
		get reportedReasoningTokens() {
			return reportedReasoningTokens;
		},
	};
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value === "object" && value !== null && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
}

function nonnegativeInteger(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
}

function readReasoningTokens(api: Api, data: unknown): number | undefined {
	const event = asRecord(data);
	switch (api) {
		case "openai-completions": {
			const choice = Array.isArray(event?.choices) ? asRecord(event.choices[0]) : undefined;
			const usage = asRecord(event?.usage) ?? asRecord(choice?.usage);
			return (
				nonnegativeInteger(asRecord(usage?.completion_tokens_details)?.reasoning_tokens) ??
				nonnegativeInteger(usage?.reasoning_tokens)
			);
		}
		case "openai-responses":
		case "azure-openai-responses":
		case "openai-codex-responses": {
			const usage = asRecord(asRecord(event?.response)?.usage);
			return nonnegativeInteger(asRecord(usage?.output_tokens_details)?.reasoning_tokens);
		}
		case "google-generative-ai":
		case "google-vertex":
			return nonnegativeInteger(asRecord(event?.usageMetadata)?.thoughtsTokenCount);
	}
}
