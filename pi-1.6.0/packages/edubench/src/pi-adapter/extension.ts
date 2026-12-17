import type { Api } from "@earendil-works/pi-ai";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { gradeChoiceSubmission } from "../domain/grader.ts";
import type { BenchmarkQuestion, SubmissionPayload } from "../domain/types.ts";

export const BENCHMARK_SYSTEM_PROMPT =
	"You are answering a mathematics multiple-choice benchmark. Treat the user's text and images as the question and options. " +
	"Work through the problem first. When thinking is enabled, reason in the thinking channel; otherwise write a short derivation in your reply and then finish. " +
	'Finish by calling submit_answer exactly once. Pass only the option label letters from the option list, for example ["A"] or ["A", "C"], ' +
	"never the option text, a computed value, or an expression. " +
	"Use no other tools.";

export const SUBMIT_ANSWER_TOOL_NAME = "submit_answer";
export const SUBMIT_ANSWER_PARAMETERS = Type.Object(
	{
		selected_choices: Type.Array(Type.String()),
	},
	{ additionalProperties: false },
);

export function createEduBenchSessionControls(question: BenchmarkQuestion) {
	let submission: SubmissionPayload | undefined;
	let reportedReasoningTokens: number | null = null;
	const validLabels = Object.keys(question.choices).sort();

	const extension: ExtensionFactory = (pi) => {
		pi.on("before_agent_start", () => ({ systemPrompt: BENCHMARK_SYSTEM_PROMPT }));
		pi.on("tool_call", (event) => {
			if (event.toolName !== SUBMIT_ANSWER_TOOL_NAME) {
				return {
					block: true,
					reason: "Only submit_answer is available. Call submit_answer with option labels only.",
				};
			}
			if (submission !== undefined) {
				return { block: true, terminate: true, reason: "An answer was already accepted for this question." };
			}
		});
		pi.on("provider_stream_event", (event) => {
			const value = readReasoningTokens(event.api, event.data);
			if (value !== undefined) reportedReasoningTokens = (reportedReasoningTokens ?? 0) + value;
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
				throw new Error(
					"Invalid selection. Valid option labels for this question are: " +
						validLabels.join(", ") +
						". Pass option labels only, without duplicates.",
				);
			submission = { selected_choices: grade.normalizedAnswer };
			return { content: [{ type: "text", text: "SUBMITTED" }], details: { accepted: true }, terminate: true };
		},
	};

	return {
		extension,
		tool,
		validLabels,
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
