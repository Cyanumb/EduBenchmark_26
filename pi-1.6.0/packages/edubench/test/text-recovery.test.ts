import { describe, expect, test } from "vitest";
import {
	analyzeCompletion,
	classifyChoicePrediction,
	classifyFillPrediction,
	resolveFailureReason,
	verifyRepairResponse,
} from "../src/text-eval/recovery.ts";
import { fillQuestion, multipleQuestion, parsedCompletion, singleQuestion, toolCall } from "./text-fixtures.ts";

const single = singleQuestion("s1");
const multi = multipleQuestion("m1");
const fill = fillQuestion("f1");

function analyze(question: Parameters<typeof analyzeCompletion>[0], input: Parameters<typeof parsedCompletion>[0]) {
	return analyzeCompletion(question, parsedCompletion(input));
}

describe("R1 deterministic recovery", () => {
	test("accepts FINAL_ANSWER JSON, fullwidth labels and stated tool submissions", () => {
		expect(analyze(single, { content: '推导略。\nFINAL_ANSWER: ["C"]' })).toEqual(
			expect.objectContaining({ status: "valid", prediction: ["C"], source: "r1_content_marker" }),
		);
		expect(analyze(single, { content: 'FINAL_ANSWER: ["Ｃ"]' })).toMatchObject({
			status: "valid",
			prediction: ["C"],
		});
		expect(
			analyze(single, { content: "提交", tool_calls: [toolCall("submit_answer", { prediction: ["c"] })] }),
		).toMatchObject({ status: "valid", prediction: ["C"], source: "r1_tool_call" });
		expect(
			analyze(single, { content: "提交", tool_calls: [toolCall("submit_answer", { selected_choices: ["C"] })] }),
		).toMatchObject({ status: "valid", prediction: ["C"] });
		expect(
			analyze(multi, { content: "略", tool_calls: [toolCall("submit_answer", { prediction: ["C", "A", "A"] })] }),
		).toMatchObject({ status: "valid", prediction: ["A", "C"] });
	});

	test("merges equivalent declarations and rejects conflicting ones without preferring a particular position", () => {
		const equivalent = analyze(single, {
			content: 'FINAL_ANSWER: ["C"]\n',
			tool_calls: [toolCall("submit_answer", { prediction: ["c"] })],
		});
		expect(equivalent).toMatchObject({ status: "valid", prediction: ["C"] });
		expect((equivalent as { source: string }).source).toContain("r1_tool_call");
		const conflict = analyze(single, {
			content: 'FINAL_ANSWER: ["C"]',
			tool_calls: [toolCall("submit_answer", { prediction: ["A"] })],
		});
		expect(conflict.status).toBe("conflict");
		const twoMarkers = analyze(single, { content: 'FINAL_ANSWER: ["A"]\nFINAL_ANSWER: ["C"]' });
		expect(twoMarkers.status).toBe("conflict");
		const bothFields = analyze(single, {
			content: "x",
			tool_calls: [toolCall("submit_answer", { prediction: ["A"], selected_choices: ["C"] })],
		});
		expect(bothFields.status).toBe("conflict");
	});

	test("parses complete JSON, code fences, wrapper objects, compact multi-key tokens and option text mapping", () => {
		expect(analyze(single, { content: '["C"]' })).toMatchObject({ status: "valid", prediction: ["C"] });
		expect(analyze(single, { content: '```json\n{"prediction":["C"]}\n```' })).toMatchObject({
			status: "valid",
			prediction: ["C"],
		});
		expect(analyze(single, { content: "C" })).toMatchObject({
			status: "valid",
			prediction: ["C"],
			source: "r1_standalone",
		});
		expect(analyze(single, { content: "推导过程较长\nC" })).toMatchObject({
			status: "valid",
			prediction: ["C"],
			source: "r1_content_last_line",
		});
		expect(analyze(single, { content: "11" })).toMatchObject({ status: "valid", prediction: ["C"] });
		expect(analyze(single, { content: "C. 11" })).toMatchObject({ status: "valid", prediction: ["C"] });
		expect(analyze(single, { content: "C. 12" })).toMatchObject({ status: "invalid_format" });
		expect(analyze(multi, { content: "AC" })).toMatchObject({ status: "valid", prediction: ["A", "C"] });
		expect(analyze(multi, { content: "A、C" })).toMatchObject({ status: "valid", prediction: ["A", "C"] });
		expect(analyze(multi, { content: "A 或 C" })).toMatchObject({ status: "parse_error" });
		expect(analyze(multi, { content: 'FINAL_ANSWER: ["A", "C"]' })).toMatchObject({
			status: "valid",
			prediction: ["A", "C"],
		});
		expect(analyze(multi, { content: "A 或 C" }).status).toBe("parse_error");
	});

	test("rejects type-structure violations, partial blank entries, missing answers and abstention distinctly", () => {
		expect(analyze(single, { content: 'FINAL_ANSWER: ["A", "C"]' })).toMatchObject({ status: "invalid_format" });
		expect(analyze(single, { content: "AC" })).toMatchObject({ status: "invalid_format" });
		expect(analyze(multi, { content: 'FINAL_ANSWER: ["A", "Z"]' })).toMatchObject({ status: "invalid_format" });
		expect(analyze(multi, { content: 'FINAL_ANSWER: [["A"]]' })).toMatchObject({ status: "invalid_format" });
		expect(analyze(multi, { content: 'FINAL_ANSWER: ["A", ""]' })).toMatchObject({ status: "invalid_format" });
		expect(analyze(multi, { content: 'FINAL_ANSWER: [""]' })).toMatchObject({ status: "missing_prediction" });
		expect(analyze(multi, { content: "FINAL_ANSWER: []" })).toMatchObject({ status: "missing_prediction" });
		expect(analyze(multi, { content: "" })).toMatchObject({ status: "missing_prediction" });
		expect(analyze(multi, { content: "无法确定，不能作答。" })).toMatchObject({ status: "missing_prediction" });
		expect(analyze(multi, { content: 'FINAL_ANSWER: ["A", "C"', finish_reason: "length" })).toMatchObject({
			status: "truncated",
		});
	});

	test("keeps reasoning_content isolated and only recovers an explicit final marker as a flagged fallback", () => {
		const visibleWins = analyze(single, {
			content: 'FINAL_ANSWER: ["A"]',
			reasoning_content: 'FINAL_ANSWER: ["C"]',
		});
		expect(visibleWins).toMatchObject({ status: "valid", prediction: ["A"], recoveredFromReasoning: false });
		const fallback = analyze(single, { content: "", reasoning_content: '思考……\nFINAL_ANSWER: ["C"]' });
		expect(fallback).toMatchObject({
			status: "valid",
			prediction: ["C"],
			source: "r1_reasoning_marker",
			recoveredFromReasoning: true,
		});
		const noMarker = analyze(single, { content: "推导过程", reasoning_content: "经过分析应该是 C" });
		expect(noMarker.status).toBe("parse_error");
		const abstain = analyze(single, { content: "无法确定", reasoning_content: 'FINAL_ANSWER: ["C"]' });
		expect(abstain).toMatchObject({ status: "missing_prediction" });
	});

	test("handles fill_blank markers, standalone values and refuses to guess from derivation", () => {
		expect(analyze(fill, { content: "1/2" })).toMatchObject({
			status: "valid",
			prediction: ["1/2"],
			source: "r1_standalone",
		});
		expect(analyze(fill, { content: 'FINAL_ANSWER: ["1/2"]' })).toMatchObject({
			status: "valid",
			prediction: ["1/2"],
		});
		expect(analyze(fill, { content: "最终答案：1/2" })).toMatchObject({ status: "valid", prediction: ["1/2"] });
		expect(analyze(fill, { content: 'FINAL_ANSWER: ["4", "3或4"]' })).toMatchObject({
			status: "valid",
			prediction: ["4", "3或4"],
		});
		expect(analyze(fill, { content: "由题意得 1/2\n所以答案是 1/2" })).toMatchObject({ status: "parse_error" });
		expect(analyze(fill, { content: 'FINAL_ANSWER: ["1/2", ""]' })).toMatchObject({ status: "invalid_format" });
		expect(analyze(fill, { content: 'FINAL_ANSWER: ["", "　"]' })).toMatchObject({ status: "missing_prediction" });
		expect(analyze(fill, { content: "计算过程……\n1/2" })).toMatchObject({ status: "parse_error" });
		expect(analyze(fill, { content: "x² + ②③④ = 10¹²" })).toMatchObject({
			status: "valid",
			prediction: ["x² + ②③④ = 10¹²"],
		});
	});

	test("extracts only clear R2 fragments and never splits ambiguous or bracketed fill answers", () => {
		const genericChoice = analyze(multi, { content: "推导略\n答案：A、C" });
		expect(genericChoice).toMatchObject({ status: "needs_reformat" });
		if (genericChoice.status === "needs_reformat") {
			expect(genericChoice.fragment.kind).toBe("choice_tokens");
			expect(genericChoice.fragment.expectedValues).toEqual(["A", "C"]);
		}
		const ambiguous = analyze(multi, { content: "推导略\n答案：A 或 C" });
		expect(ambiguous.status).toBe("parse_error");
		const pseudoArray = analyze(multi, { content: "推导略\nFINAL_ANSWER: [A, C]" });
		expect(pseudoArray).toMatchObject({ status: "needs_reformat" });
		if (pseudoArray.status === "needs_reformat") {
			expect(pseudoArray.fragment.expectedValues).toEqual(["A", "C"]);
		}
		const fillFragment = analyze(fill, { content: "推导过程……\n答案：1/2" });
		expect(fillFragment).toMatchObject({ status: "needs_reformat" });
		if (fillFragment.status === "needs_reformat") {
			expect(fillFragment.fragment.kind).toBe("fill_value");
			expect(fillFragment.fragment.expectedValues).toEqual(["1/2"]);
		}
		expect(analyze(fill, { content: "推导……\nFINAL_ANSWER: [1, 2" }).status).toBe("parse_error");
		expect(analyze(multi, { content: "推导……\nFINAL_ANSWER: [A", finish_reason: "length" }).status).toBe("truncated");
		expect(
			analyze(multi, {
				content: "KEYS",
				tool_calls: [{ id: "x", type: "function", function: { name: "submit_answer", arguments: "{broken" } }],
			}),
		).toMatchObject({
			status: "parse_error",
		});
		expect(analyze(multi, { content: "", finish_reason: "tool_calls", tool_calls: [] })).toMatchObject({
			status: "protocol_loss",
		});
	});
});

describe("classification and R2 mechanical verification", () => {
	test("classifies choice and fill candidate structures without gold", () => {
		expect(classifyChoicePrediction(single, ["C"])).toMatchObject({ kind: "valid", prediction: ["C"] });
		expect(classifyChoicePrediction(single, ["A", "C"])).toMatchObject({ kind: "invalid_format" });
		expect(classifyChoicePrediction(single, [])).toMatchObject({ kind: "missing_prediction" });
		expect(classifyChoicePrediction(multi, ["c", "a", "a"])).toMatchObject({ kind: "valid", prediction: ["A", "C"] });
		expect(classifyChoicePrediction(multi, ["A", ""])).toMatchObject({ kind: "invalid_format" });
		expect(classifyChoicePrediction(multi, ["A", ["C"]])).toMatchObject({ kind: "invalid_format" });
		expect(classifyFillPrediction(["1", "1"])).toMatchObject({ kind: "valid", prediction: ["1", "1"] });
		expect(classifyFillPrediction([])).toMatchObject({ kind: "missing_prediction" });
		expect(classifyFillPrediction([" ", "1"])).toMatchObject({ kind: "invalid_format" });
		expect(classifyFillPrediction(["x²", "②③④"])).toMatchObject({ kind: "valid", prediction: ["x²", "②③④"] });
	});

	test("accepts only mechanically identical repair transcriptions", () => {
		const fragment = {
			kind: "choice_tokens" as const,
			raw: "A、C",
			expectedValues: ["A", "C"],
			sourceLine: "答案：A、C",
		};
		const accepted = verifyRepairResponse(multi, parsedCompletion({ content: 'FINAL_ANSWER: ["A", "C"]' }), fragment);
		expect(accepted).toEqual({ status: "accepted", prediction: ["A", "C"], raw: ["A", "C"] });
		const toolAccepted = verifyRepairResponse(
			multi,
			parsedCompletion({
				content: null,
				tool_calls: [toolCall("submit_answer", { prediction: ["C", "A"] })],
				finish_reason: "tool_calls",
			}),
			fragment,
		);
		expect(toolAccepted.status).toBe("rejected");
		const changed = verifyRepairResponse(multi, parsedCompletion({ content: 'FINAL_ANSWER: ["A", "D"]' }), fragment);
		expect(changed.status).toBe("rejected");
		const extra = verifyRepairResponse(
			multi,
			parsedCompletion({ content: 'FINAL_ANSWER: ["A", "C", "D"]' }),
			fragment,
		);
		expect(extra.status).toBe("rejected");
		const missing = verifyRepairResponse(multi, parsedCompletion({ content: 'FINAL_ANSWER: ["A"]' }), fragment);
		expect(missing.status).toBe("rejected");
		const notJson = verifyRepairResponse(multi, parsedCompletion({ content: "答案：A、C" }), fragment);
		expect(notJson.status).toBe("rejected");
		const singleFragment = {
			kind: "choice_tokens" as const,
			raw: "A、C",
			expectedValues: ["A", "C"],
			sourceLine: "答案：A、C",
		};
		expect(
			verifyRepairResponse(single, parsedCompletion({ content: 'FINAL_ANSWER: ["A", "C"]' }), singleFragment),
		).toMatchObject({ status: "invalid_format" });
		const fillFragment = {
			kind: "fill_value" as const,
			raw: "1/2",
			expectedValues: ["1/2"],
			sourceLine: "答案：1/2",
		};
		expect(
			verifyRepairResponse(fill, parsedCompletion({ content: 'FINAL_ANSWER: ["１／２"]' }), fillFragment),
		).toEqual({ status: "accepted", prediction: ["１／２"], raw: ["１／２"] });
		expect(
			verifyRepairResponse(fill, parsedCompletion({ content: 'FINAL_ANSWER: ["1/3"]' }), fillFragment),
		).toMatchObject({ status: "rejected" });
	});

	test("applies the fixed anomaly priority", () => {
		expect(resolveFailureReason({ invalidFormat: true, parseError: true, missingPrediction: true }, true)).toBe(
			"invalid_format",
		);
		expect(resolveFailureReason({ invalidFormat: false, parseError: true, missingPrediction: true }, true)).toBe(
			"parse_error",
		);
		expect(resolveFailureReason({ invalidFormat: false, parseError: false, missingPrediction: true }, true)).toBe(
			"missing_prediction",
		);
		expect(resolveFailureReason({ invalidFormat: false, parseError: false, missingPrediction: false }, true)).toBe(
			"request_failed",
		);
	});
});
