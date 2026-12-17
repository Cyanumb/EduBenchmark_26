import { createHash } from "node:crypto";
import type {
	BenchmarkQuestion,
	ChoiceQuestionType,
	QuarantinedRecord,
	QuarantineReason,
	RepairKind,
	RunProtocol,
	TrialIdentity,
	TrialObservation,
} from "./types.ts";

type TrialKind = TrialIdentity["taskKind"];
type TrialTask = { taskKind: "base" | "variant"; seed: null } | { taskKind: "shuffled"; seed: number };
type CompletedTrial = Extract<TrialObservation, { status: "completed" }>;
type ObservationIndex = ReadonlyMap<string, TrialObservation>;

type CoverageCounts = {
	planned: number;
	completed: number;
	errored: number;
	missing: number;
};

type Accuracy = {
	readonly correct: number;
	readonly completed: number;
	readonly accuracy: number | null;
};

type PairMetrics = {
	readonly plannedPairs: number;
	readonly matchedPairs: number;
	readonly incompletePairs: number;
	readonly comparablePairs: number;
	readonly consistencyRate: number | null;
};

type PairCounts = {
	plannedPairs: number;
	matchedPairs: number;
	originalCorrect: number;
	targetCorrect: number;
	comparablePairs: number;
	consistentPairs: number;
};

type VariantUnavailableReason = "no_variants" | "no_valid_originals" | "no_completed_pairs";

export type BenchmarkReport = {
	readonly protocol: RunProtocol;
	readonly coverage: Readonly<CoverageCounts> & {
		readonly complete: boolean;
		readonly byTaskKind: Readonly<Record<TrialKind, Readonly<CoverageCounts>>>;
		readonly duplicateRows: number;
		readonly unexpectedRows: number;
	};
	readonly quarantine: {
		readonly count: number;
		readonly byReason: Readonly<Partial<Record<QuarantineReason, number>>>;
	};
	readonly layer1: {
		readonly overallAccuracy: number | null;
		readonly byKnowledgePoint: Readonly<Record<string, Accuracy>>;
		readonly byQuestionType: Readonly<Record<ChoiceQuestionType, Accuracy>>;
	};
	readonly layer2: {
		readonly overallAvgTotalTokens: number | null;
		readonly overallAvgOutputTokens: number | null;
		readonly correctAvgOutputTokens: number | null;
		readonly incorrectAvgOutputTokens: number | null;
		readonly reportedReasoningTokens: {
			readonly reportedCount: number;
			readonly unavailableCount: number;
			readonly overallAvg: number | null;
			readonly correctAvg: number | null;
		};
		readonly cotCharLength: {
			readonly overallAvg: number | null;
			readonly correctAvg: number | null;
		};
	};
	readonly layer3: {
		/** Completed trials whose final submission used valid labels. */
		readonly formatComplianceRate: number | null;
		/** Completed trials answered correctly on one inference with no visible answer text. */
		readonly firstTurnComplianceRate: number | null;
		/** Planned trials that ended with a valid submission. */
		readonly effectiveSubmissionRate: number | null;
		/** Completed trials rescued by a repair round. */
		readonly repairedCount: number;
		readonly repairKinds: Readonly<Record<RepairKind, number>>;
		readonly choiceShuffle: PairMetrics & {
			readonly baseAccuracy: number | null;
			readonly shuffledAccuracy: number | null;
			readonly accuracyDelta: number | null;
			readonly flipCount: number;
		};
		readonly variantRobustness: PairMetrics & {
			readonly originalAccuracy: number | null;
			readonly variantAccuracy: number | null;
			readonly scoreDelta: number | null;
			readonly unmatchedOriginalCount: number;
			readonly unavailableReason: VariantUnavailableReason | null;
		};
	};
};

export function selectTrialQuestions(
	questions: readonly BenchmarkQuestion[],
	selection: RunProtocol["trialSelection"],
): readonly BenchmarkQuestion[] {
	if (selection === undefined) return questions;
	const originals = new Set(questions.filter(({ variantOf }) => variantOf === null).map(({ id }) => id));
	const pairedIds = new Set<string>();
	for (const { id, variantOf } of questions) {
		if (variantOf === null) continue;
		if (!originals.has(variantOf)) {
			throw new Error(`Variant ${id} has no valid original: ${variantOf}`);
		}
		pairedIds.add(id);
		pairedIds.add(variantOf);
	}
	if (pairedIds.size === 0) throw new Error("Dataset has no linked original–variant pairs");
	return questions.filter(({ id }) => pairedIds.has(id));
}

export function planBenchmarkTrials(
	questions: readonly BenchmarkQuestion[],
	shuffleSeeds: readonly number[],
): readonly TrialIdentity[] {
	const seeds = [...new Set(shuffleSeeds)];
	const trials: TrialIdentity[] = [];
	for (const question of questions) {
		if (question.variantOf !== null) {
			trials.push(identifyTrial(question.id, { taskKind: "variant", seed: null }));
			continue;
		}
		trials.push(identifyTrial(question.id, { taskKind: "base", seed: null }));
		for (const seed of seeds) trials.push(identifyTrial(question.id, { taskKind: "shuffled", seed }));
	}
	return trials;
}

export function computeBenchmarkReport(
	protocol: RunProtocol,
	questions: readonly BenchmarkQuestion[],
	quarantined: readonly QuarantinedRecord[],
	trials: readonly TrialObservation[],
): BenchmarkReport {
	const selected = selectTrialQuestions(questions, protocol.trialSelection);
	const planned = planBenchmarkTrials(selected, protocol.shuffleSeeds);
	const { observations, duplicateRows, unexpectedRows } = indexObservations(planned, trials);
	const { totals, byTaskKind, compliant, firstTurnCompliant, repaired, repairKinds } = countCoverage(
		planned,
		observations,
	);
	const { layer1, layer2 } = computeBaseMetrics(selected, observations);
	return {
		protocol,
		coverage: {
			...totals,
			complete: totals.planned > 0 && totals.completed === totals.planned,
			byTaskKind,
			duplicateRows,
			unexpectedRows,
		},
		quarantine: summarizeQuarantine(quarantined),
		layer1,
		layer2,
		layer3: {
			formatComplianceRate: average(compliant, totals.completed),
			firstTurnComplianceRate: average(firstTurnCompliant, totals.completed),
			effectiveSubmissionRate: average(compliant, totals.planned),
			repairedCount: repaired,
			repairKinds,
			...computePairedMetrics(selected, planned, observations),
		},
	};
}

function trialKey(questionId: string, taskKind: TrialKind, seed: number | null): string {
	return JSON.stringify([taskKind, questionId, seed]);
}

function identifyTrial(questionId: string, task: TrialTask): TrialIdentity {
	const key = trialKey(questionId, task.taskKind, task.seed);
	return { ...task, questionId, trialKey: key, trialId: createHash("sha256").update(key).digest("hex") };
}

function indexObservations(planned: readonly TrialIdentity[], trials: readonly TrialObservation[]) {
	const expected = new Map(planned.map((trial) => [trial.trialKey, trial]));
	const observations = new Map<string, TrialObservation>();
	let duplicateRows = 0;
	let unexpectedRows = 0;
	for (const row of trials) {
		const identity = expected.get(row.trialKey);
		if (
			!identity ||
			identity.trialId !== row.trialId ||
			identity.taskKind !== row.taskKind ||
			identity.questionId !== row.questionId ||
			identity.seed !== row.seed
		) {
			unexpectedRows++;
			continue;
		}
		const previous = observations.get(row.trialKey);
		if (previous) duplicateRows++;
		if (previous?.status !== "completed") observations.set(row.trialKey, row);
	}
	return { observations, duplicateRows, unexpectedRows };
}

function emptyCoverage(): CoverageCounts {
	return { planned: 0, completed: 0, errored: 0, missing: 0 };
}

function countCoverage(planned: readonly TrialIdentity[], observations: ObservationIndex) {
	const totals = emptyCoverage();
	const byTaskKind = { base: emptyCoverage(), shuffled: emptyCoverage(), variant: emptyCoverage() };
	const repairKinds: Record<RepairKind, number> = {
		none: 0,
		no_tool_call: 0,
		wrong_tool: 0,
		invalid_choice_labels: 0,
		length: 0,
		error: 0,
	};
	let compliant = 0;
	let firstTurnCompliant = 0;
	let repaired = 0;
	for (const trial of planned) {
		const observation = observations.get(trial.trialKey);
		const counts = byTaskKind[trial.taskKind];
		totals.planned++;
		counts.planned++;
		const outcome =
			observation?.status === "completed" ? "completed" : observation?.status === "error" ? "errored" : "missing";
		counts[outcome]++;
		totals[outcome]++;
		if (observation?.status !== "completed") continue;
		if (observation.formatCompliant) compliant++;
		if (observation.firstTurnCompliant) firstTurnCompliant++;
		if (observation.repaired) repaired++;
		repairKinds[observation.repairKind]++;
	}
	return { totals, byTaskKind, compliant, firstTurnCompliant, repaired, repairKinds };
}

function summarizeQuarantine(records: readonly QuarantinedRecord[]): BenchmarkReport["quarantine"] {
	const counts = new Map<QuarantineReason, number>();
	for (const record of records) counts.set(record.reason, (counts.get(record.reason) ?? 0) + 1);
	return {
		count: records.length,
		byReason: Object.fromEntries([...counts].sort(([left], [right]) => compareText(left, right))),
	};
}

type ScoreCounts = { correct: number; completed: number };

function scoreAccuracy({ correct, completed }: ScoreCounts): Accuracy {
	return { correct, completed, accuracy: average(correct, completed) };
}

function addScore(counts: ScoreCounts, trial: CompletedTrial | undefined): void {
	if (!trial) return;
	counts.correct += trial.score;
	counts.completed++;
}

function completed(row: TrialObservation | undefined): CompletedTrial | undefined {
	return row?.status === "completed" ? row : undefined;
}

function computeBaseMetrics(questions: readonly BenchmarkQuestion[], observations: ObservationIndex) {
	const overall = { correct: 0, completed: 0 };
	const byType = { single_choice: { ...overall }, multiple_choice: { ...overall } };
	const byPoint = new Map<string, ScoreCounts>();
	let inputTotal = 0;
	let outputTotal = 0;
	let correctOutputTotal = 0;
	let reasoningCount = 0;
	let reasoningTotal = 0;
	let correctReasoningCount = 0;
	let correctReasoningTotal = 0;
	let cotTotal = 0;
	let correctCotTotal = 0;
	for (const question of questions) {
		if (question.variantOf !== null) continue;
		const trial = completed(observations.get(trialKey(question.id, "base", null)));
		addScore(byType[question.questionType], trial);
		const tags = question.knowledgePoints.length > 0 ? question.knowledgePoints : ["未标注"];
		for (const tag of tags) {
			let counts = byPoint.get(tag);
			if (!counts) {
				counts = { correct: 0, completed: 0 };
				byPoint.set(tag, counts);
			}
			addScore(counts, trial);
		}
		if (!trial) continue;
		addScore(overall, trial);
		const { inputTokens, outputTokens, reportedReasoningTokens, cotCharLength } = trial.usage;
		inputTotal += inputTokens;
		outputTotal += outputTokens;
		cotTotal += cotCharLength;
		if (reportedReasoningTokens !== null) {
			reasoningCount++;
			reasoningTotal += reportedReasoningTokens;
		}
		if (trial.score === 1) {
			correctOutputTotal += outputTokens;
			correctCotTotal += cotCharLength;
			if (reportedReasoningTokens !== null) {
				correctReasoningCount++;
				correctReasoningTotal += reportedReasoningTokens;
			}
		}
	}
	const layer1: BenchmarkReport["layer1"] = {
		overallAccuracy: average(overall.correct, overall.completed),
		byKnowledgePoint: Object.fromEntries(
			[...byPoint]
				.sort(([left], [right]) => compareText(left, right))
				.map(([tag, count]) => [tag, scoreAccuracy(count)]),
		),
		byQuestionType: {
			single_choice: scoreAccuracy(byType.single_choice),
			multiple_choice: scoreAccuracy(byType.multiple_choice),
		},
	};
	const layer2: BenchmarkReport["layer2"] = {
		overallAvgTotalTokens: average(inputTotal + outputTotal, overall.completed),
		overallAvgOutputTokens: average(outputTotal, overall.completed),
		correctAvgOutputTokens: average(correctOutputTotal, overall.correct),
		incorrectAvgOutputTokens: average(outputTotal - correctOutputTotal, overall.completed - overall.correct),
		reportedReasoningTokens: {
			reportedCount: reasoningCount,
			unavailableCount: overall.completed - reasoningCount,
			overallAvg: average(reasoningTotal, reasoningCount),
			correctAvg: average(correctReasoningTotal, correctReasoningCount),
		},
		cotCharLength: {
			overallAvg: average(cotTotal, overall.completed),
			correctAvg: average(correctCotTotal, overall.correct),
		},
	};
	return { layer1, layer2 };
}

function emptyPairs(): PairCounts {
	return {
		plannedPairs: 0,
		matchedPairs: 0,
		originalCorrect: 0,
		targetCorrect: 0,
		comparablePairs: 0,
		consistentPairs: 0,
	};
}

function addPair(counts: PairCounts, original: CompletedTrial | undefined, target: CompletedTrial | undefined): void {
	counts.plannedPairs++;
	if (!original || !target) return;
	counts.matchedPairs++;
	counts.originalCorrect += original.score;
	counts.targetCorrect += target.score;
	if (!original.formatCompliant || !target.formatCompliant) return;
	counts.comparablePairs++;
	if (
		original.normalizedAnswer.length === target.normalizedAnswer.length &&
		original.normalizedAnswer.every((key, index) => key === target.normalizedAnswer[index])
	) {
		counts.consistentPairs++;
	}
}

function pairMetrics(counts: PairCounts): PairMetrics {
	return {
		plannedPairs: counts.plannedPairs,
		matchedPairs: counts.matchedPairs,
		incompletePairs: counts.plannedPairs - counts.matchedPairs,
		comparablePairs: counts.comparablePairs,
		consistencyRate: average(counts.consistentPairs, counts.comparablePairs),
	};
}

function computePairedMetrics(
	questions: readonly BenchmarkQuestion[],
	planned: readonly TrialIdentity[],
	observations: ObservationIndex,
): Pick<BenchmarkReport["layer3"], "choiceShuffle" | "variantRobustness"> {
	const questionsById = new Map(questions.map((question) => [question.id, question]));
	const shuffle = emptyPairs();
	const variant = emptyPairs();
	let unmatchedOriginalCount = 0;
	for (const trial of planned) {
		if (trial.taskKind === "base") continue;
		const target = completed(observations.get(trial.trialKey));
		if (trial.taskKind === "shuffled") {
			const original = completed(observations.get(trialKey(trial.questionId, "base", null)));
			addPair(shuffle, original, target);
			continue;
		}
		const originalId = questionsById.get(trial.questionId)?.variantOf;
		if (!originalId || questionsById.get(originalId)?.variantOf !== null) {
			unmatchedOriginalCount++;
			addPair(variant, undefined, target);
			continue;
		}
		addPair(variant, completed(observations.get(trialKey(originalId, "base", null))), target);
	}
	let unavailableReason: VariantUnavailableReason | null = null;
	if (variant.plannedPairs === 0) unavailableReason = "no_variants";
	else if (variant.plannedPairs === unmatchedOriginalCount) unavailableReason = "no_valid_originals";
	else if (variant.matchedPairs === 0) unavailableReason = "no_completed_pairs";
	return {
		choiceShuffle: {
			...pairMetrics(shuffle),
			baseAccuracy: average(shuffle.originalCorrect, shuffle.matchedPairs),
			shuffledAccuracy: average(shuffle.targetCorrect, shuffle.matchedPairs),
			accuracyDelta: average(shuffle.originalCorrect - shuffle.targetCorrect, shuffle.matchedPairs),
			flipCount: shuffle.comparablePairs - shuffle.consistentPairs,
		},
		variantRobustness: {
			...pairMetrics(variant),
			originalAccuracy: average(variant.originalCorrect, variant.matchedPairs),
			variantAccuracy: average(variant.targetCorrect, variant.matchedPairs),
			scoreDelta: average(variant.originalCorrect - variant.targetCorrect, variant.matchedPairs),
			unmatchedOriginalCount,
			unavailableReason,
		},
	};
}

function average(sum: number, count: number): number | null {
	return count === 0 ? null : sum / count;
}

function compareText(left: string, right: string): number {
	return left < right ? -1 : Number(left > right);
}
