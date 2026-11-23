import { describe, expect, it } from "vitest";
import {
	gradeChoiceSubmission,
	parseDatasetJson,
	parseDatasetJsonl,
	shuffleChoices,
	unmapSubmittedKeys,
} from "../src/index.ts";

const single = {
	schema_version: "1.0.0",
	id: "original",
	question_type: "single_choice",
	question: "Which value is greatest?",
	choices: { A: "1", B: "2", C: "3", D: "4" },
	answers: ["D"],
	img_url: null,
};

const multiple = {
	...single,
	id: "variant",
	question_type: "multiple_choice",
	question: "Select all even values.",
	answers: ["D", "B"],
};

describe("dataset validation", () => {
	it("accepts JSON arrays and single records with normalized keys and useful metadata", () => {
		const record = {
			...multiple,
			choices: { " a ": "1", b: "2", C: "3", " d ": "4" },
			answers: [" d ", "B"],
			img_url: "images/main.png",
			metadata: {
				assets: [{ path: "images/choice.png", type: "image", role: "choice", choice_id: " d " }],
				content: { knowledge_points: ["整数", " 奇偶性 ", "整数"] },
				extensions: { variant_of: " original " },
			},
		};
		const list = parseDatasetJson(JSON.stringify([single, record]));
		expect(list.quarantined).toEqual([]);
		expect(list.questions.map((question) => question.id)).toEqual(["original", "variant"]);
		expect(parseDatasetJson(JSON.stringify(record)).questions).toEqual([
			{
				schemaVersion: "1.0.0",
				id: "variant",
				questionType: "multiple_choice",
				question: multiple.question,
				choices: single.choices,
				answers: ["B", "D"],
				imgUrl: "images/main.png",
				assets: [{ path: "images/choice.png", type: "image", role: "choice", choiceId: "D" }],
				knowledgePoints: ["整数", "奇偶性"],
				variantOf: "original",
			},
		]);
	});

	it("keeps physical JSONL line numbers and raw failures while continuing after invalid records", () => {
		const unsupported = { ...single, id: "fill", question_type: "fill_blank" };
		const duplicate = { ...single, id: " original " };
		const text = `\ufeff${JSON.stringify(single)}\r\n\r\n{broken\n${JSON.stringify(unsupported)}\n${JSON.stringify(duplicate)}\n${JSON.stringify(multiple)}\n`;
		const result = parseDatasetJsonl(text);
		expect(result.questions.map((question) => question.id)).toEqual(["original", "variant"]);
		expect(result.quarantined).toEqual([
			{ recordNumber: 3, id: null, reason: "invalid_json", raw: "{broken" },
			{ recordNumber: 4, id: "fill", reason: "unsupported_question_type", raw: unsupported },
			{ recordNumber: 5, id: "original", reason: "duplicate_id", raw: duplicate },
		]);
	});

	it("isolates malformed JSON documents and invalid records in a well-formed array", () => {
		expect(parseDatasetJson("[broken")).toEqual({
			questions: [],
			quarantined: [{ recordNumber: 1, id: null, reason: "invalid_json", raw: "[broken" }],
		});
		expect(parseDatasetJson(JSON.stringify([null, single])).quarantined).toEqual([
			{ recordNumber: 1, id: null, reason: "invalid_record", raw: null },
		]);
	});

	it("defaults an omitted schema version while still requiring a usable answer key", () => {
		const withoutVersion = { ...single, schema_version: undefined };
		const withoutAnswers = { ...withoutVersion, id: "unscored", answers: undefined };
		const result = parseDatasetJsonl(
			[withoutVersion, withoutAnswers].map((question) => JSON.stringify(question)).join("\n"),
		);
		expect(result.questions).toEqual([
			expect.objectContaining({ id: "original", schemaVersion: "1.0.0", answers: ["D"] }),
		]);
		expect(result.quarantined).toEqual([
			expect.objectContaining({ id: "unscored", reason: "invalid_answers", recordNumber: 2 }),
		]);
	});

	it.each([
		{ changes: { schema_version: "2.0.0" }, reason: "invalid_schema_version" },
		{ changes: { id: " " }, reason: "invalid_id" },
		{ changes: { question: " " }, reason: "invalid_question" },
		{ changes: { choices: { A: "1" } }, reason: "invalid_choices" },
		{ changes: { choices: { A: "1", B: " " } }, reason: "invalid_choices" },
		{ changes: { choices: { A: "1", " a ": "2" } }, reason: "invalid_choices" },
		{ changes: { answers: ["a", " d "] }, reason: "invalid_answers" },
		{ changes: { answers: ["Z"] }, reason: "invalid_answers" },
		{ changes: { answers: [] }, reason: "invalid_answers" },
		{ changes: { question_type: "multiple_choice", answers: ["D", " d "] }, reason: "invalid_answers" },
		{ changes: { img_url: "/abs/main.png" }, reason: "invalid_asset_path" },
		{ changes: { img_url: "C:/abs/main.png" }, reason: "invalid_asset_path" },
		{ changes: { img_url: "https://example.invalid/main.png" }, reason: "invalid_asset_path" },
		{
			changes: { metadata: { assets: [{ path: "assets/../main.png", type: "image" }] } },
			reason: "invalid_asset_path",
		},
		{ changes: { metadata: { extensions: { variant_of: 2 } } }, reason: "invalid_variant" },
		{ changes: { metadata: { extensions: { variant_of: "original" } } }, reason: "invalid_variant" },
	])("quarantines $changes as $reason", ({ changes, reason }) => {
		const raw = { ...single, ...changes };
		const result = parseDatasetJson(JSON.stringify(raw));
		expect(result.questions).toEqual([]);
		expect(result.quarantined).toEqual([expect.objectContaining({ reason, raw, recordNumber: 1 })]);
	});
});

describe("shuffle and grading", () => {
	it("produces stable permutations from sorted keys and round-trips single and multiple answers", () => {
		const { questions } = parseDatasetJson(JSON.stringify([single, multiple]));
		for (const question of questions) {
			const first = shuffleChoices(question, 101);
			const reversed = { ...question, choices: Object.fromEntries(Object.entries(question.choices).reverse()) };
			expect(shuffleChoices(reversed, 101)).toEqual(first);
			expect(first.shuffledToOriginalKey).toEqual({ A: "D", B: "B", C: "C", D: "A" });
			expect(shuffleChoices(question, 202).shuffledToOriginalKey).toEqual({ A: "B", B: "D", C: "C", D: "A" });
			expect(first.question.choices).toEqual({ A: "4", B: "2", C: "3", D: "1" });
			expect(unmapSubmittedKeys(first.question.answers, first.shuffledToOriginalKey)).toEqual(question.answers);
			expect(gradeChoiceSubmission(first.question, { selected_choices: first.question.answers }).score).toBe(1);
		}
	});

	it("remaps choice images and clears old option letters from their markdown labels", () => {
		const { questions } = parseDatasetJson(
			JSON.stringify({
				...single,
				choices: { ...single.choices, D: "![选项D](images/option.png) ![函数图](images/plot.png)" },
				metadata: { assets: [{ path: "images/option.png", type: "image", role: "choice", choice_id: "D" }] },
			}),
		);
		const { question, shuffledToOriginalKey } = shuffleChoices(questions[0], 101);
		expect(question.assets[0].choiceId).toBe("A");
		expect(question.choices.A).toBe("![选项图](images/option.png) ![函数图](images/plot.png)");
		expect(questions[0].choices.D).toContain("![选项D]");
		expect(unmapSubmittedKeys([" a "], shuffledToOriginalKey)).toEqual(["D"]);
		expect(unmapSubmittedKeys(["A", "Z"], shuffledToOriginalKey)).toBeNull();
	});

	it("grades exact sets independent of case and order and distinguishes wrong answers from malformed submissions", () => {
		const {
			questions: [one, many],
		} = parseDatasetJson(JSON.stringify([single, multiple]));
		expect(gradeChoiceSubmission(one, { selected_choices: [" d "] })).toEqual({
			score: 1,
			formatCompliant: true,
			normalizedAnswer: ["D"],
		});
		expect(gradeChoiceSubmission(one, { selected_choices: ["A"] })).toEqual({
			score: 0,
			formatCompliant: true,
			normalizedAnswer: ["A"],
		});
		expect(gradeChoiceSubmission(many, { selected_choices: [" d ", " b"] })).toEqual({
			score: 1,
			formatCompliant: true,
			normalizedAnswer: ["B", "D"],
		});
		expect(gradeChoiceSubmission(many, { selected_choices: ["D"] })).toEqual({
			score: 0,
			formatCompliant: true,
			normalizedAnswer: ["D"],
		});
		for (const selected_choices of [["D", " d "], ["B", "Z"], []]) {
			expect(gradeChoiceSubmission(many, { selected_choices })).toMatchObject({ score: 0, formatCompliant: false });
		}
		expect(gradeChoiceSubmission(one, { selected_choices: ["B", "D"] })).toMatchObject({
			score: 0,
			formatCompliant: false,
		});
	});
});
