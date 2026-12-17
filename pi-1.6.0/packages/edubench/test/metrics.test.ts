import { describe, expect, it } from "vitest";
import { computeBenchmarkReport, planBenchmarkTrials } from "../src/domain/metrics.ts";
import {
	compareReports,
	formatMarkdownComparison,
	formatMarkdownReport,
	ProtocolMismatchError,
} from "../src/domain/report.ts";
import type {
	BenchmarkQuestion,
	QuarantinedRecord,
	RunProtocol,
	TrialIdentity,
	TrialObservation,
} from "../src/domain/types.ts";

const protocol: RunProtocol = {
	schemaVersion: "1.0.0",
	piVersion: "1.6.0",
	nodeVersion: "v22.23.2",
	datasetSha256: "dataset-fingerprint",
	systemPromptSha256: "prompt-fingerprint",
	toolSchemaSha256: "tool-fingerprint",
	provider: "loopback",
	modelId: "model-a",
	api: "openai-completions",
	baseUrl: "http://127.0.0.1:1234",
	thinkingLevel: "high",
	maxTurns: 3,
	shuffleSeeds: [101, 202],
	protocolHash: "run-a",
	modelConfigSha256: "model-config",
};

function question(id: string, changes: Partial<BenchmarkQuestion> = {}): BenchmarkQuestion {
	return {
		id,
		schemaVersion: "1.0.0",
		questionType: "single_choice",
		question: "Which value is smallest?",
		choices: { A: "1", B: "2" },
		answers: ["A"],
		imgUrl: null,
		assets: [],
		knowledgePoints: [],
		variantOf: null,
		...changes,
	};
}

type CompletedTrial = Extract<TrialObservation, { status: "completed" }>;

function completed(
	identity: TrialIdentity,
	changes: Partial<Omit<CompletedTrial, keyof TrialIdentity>> = {},
): CompletedTrial {
	return {
		...identity,
		status: "completed",
		turns: 1,
		score: 1,
		formatCompliant: true,
		normalizedAnswer: ["A"],
		firstTurnCompliant: true,
		repaired: false,
		repairKind: "none",
		usage: { inputTokens: 10, outputTokens: 100, reportedReasoningTokens: 0, cotCharLength: 20 },
		...changes,
	};
}

describe("benchmark metrics", () => {
	it("plans stable identities that handle punctuation, repeated seeds and variants", () => {
		const original = question("test/path:[x]");
		const variant = question("variant", { variantOf: original.id });
		const trials = planBenchmarkTrials([original, variant], [101, 101, 202]);
		expect(trials.map(({ taskKind, questionId, seed }) => [taskKind, questionId, seed])).toEqual([
			["base", original.id, null],
			["shuffled", original.id, 101],
			["shuffled", original.id, 202],
			["variant", "variant", null],
		]);
		expect(trials[0].trialKey).toBe('["base","test/path:[x]",null]');
		expect(new Set(trials.map(({ trialId }) => trialId)).size).toBe(4);
		expect(trials.every(({ trialId }) => /^[0-9a-f]{64}$/.test(trialId))).toBe(true);
		expect(
			planBenchmarkTrials([variant, original], [202, 101]).find(({ trialKey }) => trialKey === trials[0].trialKey),
		).toEqual(trials[0]);
	});

	it("separates unavailable values, partial coverage, paired accuracy and answer consistency", () => {
		const questions = [
			question("a", { knowledgePoints: ["函数", "共享|标签"] }),
			question("b", { questionType: "multiple_choice", answers: ["A", "B"] }),
			question("c", { knowledgePoints: ["未完成"] }),
			question("variant-a", { variantOf: "a" }),
			question("orphan", { variantOf: "unknown-original" }),
		];
		const [a, a101, a202, b, b101, , c, , , variant, orphan] = planBenchmarkTrials(questions, protocol.shuffleSeeds);
		const observations: TrialObservation[] = [
			completed(a),
			completed(a101, { score: 0, normalizedAnswer: ["B"] }),
			completed(a202),
			completed(b, {
				score: 0,
				usage: { inputTokens: 9, outputTokens: 30, reportedReasoningTokens: null, cotCharLength: 0 },
			}),
			{ ...b101, status: "error", turns: 1, error: "Provider error" },
			{ ...c, status: "error", turns: 0, error: "Missing image" },
			completed(variant, { score: 0, normalizedAnswer: ["B"] }),
			completed(orphan, { score: 0, formatCompliant: false, normalizedAnswer: [], firstTurnCompliant: false }),
		];
		const quarantined: QuarantinedRecord[] = [
			{ recordNumber: 2, id: null, reason: "invalid_json", raw: "{broken" },
			{ recordNumber: 9, id: "fill", reason: "unsupported_question_type", raw: {} },
		];
		const report = computeBenchmarkReport(protocol, questions, quarantined, observations);
		expect(report.coverage).toEqual({
			planned: 11,
			completed: 6,
			errored: 2,
			missing: 3,
			complete: false,
			byTaskKind: {
				base: { planned: 3, completed: 2, errored: 1, missing: 0 },
				shuffled: { planned: 6, completed: 2, errored: 1, missing: 3 },
				variant: { planned: 2, completed: 2, errored: 0, missing: 0 },
			},
			duplicateRows: 0,
			unexpectedRows: 0,
		});
		expect(report.quarantine).toEqual({ count: 2, byReason: { invalid_json: 1, unsupported_question_type: 1 } });
		expect(report.layer1).toEqual({
			overallAccuracy: 0.5,
			byKnowledgePoint: {
				函数: { correct: 1, completed: 1, accuracy: 1 },
				"共享|标签": { correct: 1, completed: 1, accuracy: 1 },
				未标注: { correct: 0, completed: 1, accuracy: 0 },
				未完成: { correct: 0, completed: 0, accuracy: null },
			},
			byQuestionType: {
				single_choice: { correct: 1, completed: 1, accuracy: 1 },
				multiple_choice: { correct: 0, completed: 1, accuracy: 0 },
			},
		});
		expect(report.layer2).toEqual({
			overallAvgTotalTokens: 74.5,
			overallAvgOutputTokens: 65,
			correctAvgOutputTokens: 100,
			incorrectAvgOutputTokens: 30,
			reportedReasoningTokens: { reportedCount: 1, unavailableCount: 1, overallAvg: 0, correctAvg: 0 },
			cotCharLength: { overallAvg: 10, correctAvg: 20 },
		});
		expect(report.layer3).toEqual({
			formatComplianceRate: 5 / 6,
			firstTurnComplianceRate: 5 / 6,
			effectiveSubmissionRate: 5 / 11,
			repairedCount: 0,
			repairKinds: { none: 6, no_tool_call: 0, wrong_tool: 0, invalid_choice_labels: 0, length: 0, error: 0 },
			choiceShuffle: {
				plannedPairs: 6,
				matchedPairs: 2,
				incompletePairs: 4,
				comparablePairs: 2,
				baseAccuracy: 1,
				shuffledAccuracy: 0.5,
				accuracyDelta: 0.5,
				consistencyRate: 0.5,
				flipCount: 1,
			},
			variantRobustness: {
				plannedPairs: 2,
				matchedPairs: 1,
				incompletePairs: 1,
				comparablePairs: 1,
				originalAccuracy: 1,
				variantAccuracy: 0,
				scoreDelta: 1,
				consistencyRate: 0,
				unmatchedOriginalCount: 1,
				unavailableReason: null,
			},
		});
		const markdown = formatMarkdownReport(report);
		expect(markdown).toContain("**Incomplete coverage.**");
		expect(markdown).toContain("| Total | 11 | 6 | 2 | 3 |");
		expect(markdown).toContain("| Knowledge point / 共享\\|标签 | 1 | 1 | 100.00% |");
		expect(markdown).toContain("| Average output tokens | 65 | 100 | 30 |");
		expect(markdown).toContain("| Average reported reasoning tokens | 0 | 0 |");
		expect(markdown).toContain("Reasoning tokens reported on 1 completed base trials and unavailable on 1.");
		expect(markdown).toContain("| Answer consistency | 50.00% | 0.00% |");
		expect(markdown).toContain("| unsupported_question_type | 1 |");
		expect(markdown).toContain("| Dataset SHA-256 | dataset-fingerprint |");
	});

	it("ignores unexpected and duplicate rows, including errors superseded by a successful retry", () => {
		const questions = [question("a")];
		const [base, shuffle] = planBenchmarkTrials(questions, protocol.shuffleSeeds);
		const observations: TrialObservation[] = [
			{ ...base, status: "error", turns: 1, error: "Retryable" },
			completed(base),
			completed(base, { score: 0, normalizedAnswer: ["B"] }),
			completed({ ...base, trialKey: "[unplanned]" }),
			completed({ ...shuffle, questionId: "different-subject" }),
		];
		const report = computeBenchmarkReport(protocol, questions, [], observations);
		expect(report.coverage).toMatchObject({
			planned: 3,
			completed: 1,
			errored: 0,
			missing: 2,
			duplicateRows: 2,
			unexpectedRows: 2,
		});
		expect(report.layer1.overallAccuracy).toBe(1);
		expect(report.layer3.choiceShuffle.shuffledAccuracy).toBeNull();
	});

	it("reports all-null reasoning separately and excludes pairs without two compliant answers from consistency", () => {
		const questions = [question("a")];
		const [base, shuffle] = planBenchmarkTrials(questions, protocol.shuffleSeeds);
		const usage = { inputTokens: 10, outputTokens: 0, reportedReasoningTokens: null, cotCharLength: 0 };
		const report = computeBenchmarkReport(
			protocol,
			questions,
			[],
			[
				completed(base, {
					score: 0,
					formatCompliant: false,
					normalizedAnswer: [],
					usage,
					firstTurnCompliant: false,
				}),
				completed(shuffle, {
					score: 0,
					formatCompliant: false,
					normalizedAnswer: [],
					usage,
					firstTurnCompliant: false,
				}),
			],
		);
		expect(report.layer2.reportedReasoningTokens).toEqual({
			reportedCount: 0,
			unavailableCount: 1,
			overallAvg: null,
			correctAvg: null,
		});
		expect(report.layer3.choiceShuffle).toMatchObject({
			matchedPairs: 1,
			comparablePairs: 0,
			consistencyRate: null,
			flipCount: 0,
		});
		expect(report.layer3.variantRobustness).toMatchObject({
			plannedPairs: 0,
			unavailableReason: "no_variants",
			scoreDelta: null,
		});
		expect(formatMarkdownReport(report)).toContain("The dataset contains no variant records.");
	});

	it("gives different reasons for variants without an original and variants without a completed pair", () => {
		const original = question("a");
		const orphan = question("variant-a", { variantOf: "unavailable" });
		const variant = question("variant-a", { variantOf: "a" });
		expect(computeBenchmarkReport(protocol, [original, orphan], [], []).layer3.variantRobustness).toMatchObject({
			unmatchedOriginalCount: 1,
			unavailableReason: "no_valid_originals",
		});
		expect(computeBenchmarkReport(protocol, [original, variant], [], []).layer3.variantRobustness).toMatchObject({
			unmatchedOriginalCount: 0,
			unavailableReason: "no_completed_pairs",
		});
	});
});

describe("benchmark comparison", () => {
	const questions = [question("a")];
	const [base] = planBenchmarkTrials(questions, protocol.shuffleSeeds);

	it("permits model selection differences while reporting deltas and incomplete coverage", () => {
		const baseline = computeBenchmarkReport(protocol, questions, [], [completed(base)]);
		const candidate = computeBenchmarkReport(
			{
				...protocol,
				modelId: "model-b",
				provider: "other",
				baseUrl: "http://127.0.0.1:5678",
				thinkingLevel: "low",
				protocolHash: "run-b",
			},
			questions,
			[],
			[
				completed(base, {
					score: 0,
					normalizedAnswer: ["B"],
					usage: { inputTokens: 10, outputTokens: 50, reportedReasoningTokens: null, cotCharLength: 3 },
				}),
			],
		);
		const comparison = compareReports(baseline, candidate);
		expect(comparison.protocolMismatches).toEqual([]);
		expect(comparison.deltas).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ metric: "Overall accuracy", layer: 1, baseline: 1, candidate: 0, delta: -1 }),
				expect.objectContaining({
					metric: "Average output tokens",
					layer: 2,
					baseline: 100,
					candidate: 50,
					delta: -50,
				}),
				expect.objectContaining({
					metric: "Average reported reasoning tokens",
					layer: 2,
					baseline: 0,
					candidate: null,
					delta: null,
				}),
				expect.objectContaining({ metric: "Format compliance", layer: 3, baseline: 1, candidate: 1, delta: 0 }),
			]),
		);
		const markdown = formatMarkdownComparison(comparison);
		expect(markdown).toContain("Baseline model loopback/model-a. Candidate model other/model-b.");
		expect(markdown).toContain("**Incomplete coverage.**");
		expect(markdown).toContain("| Overall accuracy | 100.00% | 0.00% | -100.00 pp |");
		expect(markdown).toContain("| Average reported reasoning tokens | 0 | unavailable | unavailable |");
	});

	it("rejects mismatched invariant fields even when the full hash happens to match", () => {
		const baseline = computeBenchmarkReport(protocol, questions, [], []);
		const candidate = computeBenchmarkReport(
			{
				...protocol,
				api: "openai-responses",
				datasetSha256: "different-dataset",
				systemPromptSha256: "different-prompt",
				shuffleSeeds: [202, 101],
			},
			questions,
			[],
			[],
		);
		expect(() => compareReports(baseline, candidate)).toThrow(ProtocolMismatchError);
		const allowed = compareReports(baseline, candidate, { allowProtocolMismatch: true });
		expect(allowed.protocolMismatches).toEqual(["api", "datasetSha256", "systemPromptSha256", "shuffleSeeds"]);
		expect(formatMarkdownComparison(allowed)).toContain("**Protocol differences were allowed.**");
	});
});
