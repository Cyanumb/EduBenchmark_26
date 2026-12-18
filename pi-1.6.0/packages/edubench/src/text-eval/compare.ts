/** Offline comparison of two Predictions documents on their common valid sample. */

import { readFile } from "node:fs/promises";
import { loadBlindDataset } from "./blind.ts";
import { DEFAULT_SCORING_CONFIG, resolveScoringConfig } from "./fill-blank.ts";
import { average, canonicalJson, isPlainObject } from "./normalization.ts";
import { validatePredictionsStructure } from "./score.ts";
import {
	type BlindDataset,
	type BlindQuestion,
	type PredictionSummary,
	type PredictionsDocument,
	type ResolvedScoringConfig,
	type ScorablePredictionRow,
	TEXT_QUESTION_TYPES,
	type TextQuestionType,
} from "./types.ts";

export class ComparisonError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ComparisonError";
	}
}

export type CommonTypeMetrics = {
	readonly common: number;
	readonly correct: number;
	readonly valid: number;
	readonly accuracy: number | null;
};

export type CommonMetrics = {
	readonly common_size: number;
	readonly correct: number;
	readonly valid: number;
	readonly accuracy: number | null;
	readonly macro_by_type: number | null;
	readonly by_type: Readonly<Record<TextQuestionType, CommonTypeMetrics>>;
};

export type RunComparisonSide = {
	readonly model_id: string;
	readonly model_version: string;
	readonly run_id: string;
	readonly thinking: string;
	readonly expected: number;
	readonly valid: number;
	readonly missing: number;
	readonly valid_not_in_common: number;
	readonly full: PredictionSummary;
	readonly common: CommonMetrics;
};

export type PredictionComparison = {
	readonly protocol_version: string;
	readonly dataset_version: string;
	readonly dataset_sha256: string;
	readonly split: string;
	readonly scoring_version: string;
	readonly scoring_config_sha256: string;
	readonly expected: number;
	readonly common_size: number;
	readonly base: RunComparisonSide;
	readonly target: RunComparisonSide;
	readonly delta: {
		readonly direction: "target_minus_base";
		readonly label: string;
		readonly accuracy_pp: number | null;
		readonly macro_by_type_pp: number | null;
		readonly by_type_pp: Readonly<Record<TextQuestionType, number | null>>;
	};
};

function commonMetrics(
	rows: readonly ScorablePredictionRow[],
	questionsById: ReadonlyMap<string, BlindQuestion>,
	commonIds: ReadonlySet<string>,
): CommonMetrics {
	const counts: Record<TextQuestionType, { correct: number; valid: number; expected: number }> = {
		single_choice: { correct: 0, valid: 0, expected: 0 },
		multiple_choice: { correct: 0, valid: 0, expected: 0 },
		fill_blank: { correct: 0, valid: 0, expected: 0 },
	};
	for (const row of rows) {
		if (!commonIds.has(row.id)) continue;
		const question = questionsById.get(row.id);
		if (!question) throw new ComparisonError("Unknown question id in common set");
		const bucket = counts[question.question_type];
		bucket.expected++;
		if (row.score === 1) {
			bucket.correct++;
			bucket.valid++;
		} else if (row.score === 0) {
			bucket.valid++;
		}
	}
	const byType = {} as Record<TextQuestionType, CommonTypeMetrics>;
	for (const type of TEXT_QUESTION_TYPES) {
		const bucket = counts[type];
		byType[type] = {
			common: bucket.expected,
			correct: bucket.correct,
			valid: bucket.valid,
			accuracy: average(bucket.correct, bucket.valid),
		};
	}
	const totalExpected = counts.single_choice.expected + counts.multiple_choice.expected + counts.fill_blank.expected;
	const totalCorrect = counts.single_choice.correct + counts.multiple_choice.correct + counts.fill_blank.correct;
	const totalValid = counts.single_choice.valid + counts.multiple_choice.valid + counts.fill_blank.valid;
	const accuracies = TEXT_QUESTION_TYPES.map((type) => byType[type].accuracy);
	const macro = accuracies.some((value) => value === null)
		? null
		: (accuracies as number[]).reduce((sum, value) => sum + value, 0) / 3;
	return {
		common_size: totalExpected,
		correct: totalCorrect,
		valid: totalValid,
		accuracy: average(totalCorrect, totalValid),
		macro_by_type: macro,
		by_type: byType,
	};
}

function deltaPp(base: number | null, target: number | null): number | null {
	if (base === null || target === null) return null;
	return (target - base) * 100;
}

/** Validates two Predictions documents for comparability and computes common-valid-sample metrics. */
export function comparePredictionDocuments(
	baseRaw: unknown,
	targetRaw: unknown,
	blind: BlindDataset,
	scoring: ResolvedScoringConfig = resolveScoringConfig(DEFAULT_SCORING_CONFIG),
): PredictionComparison {
	const base = validatePredictionsStructure(baseRaw, blind, scoring);
	const target = validatePredictionsStructure(targetRaw, blind, scoring);
	for (const doc of [base, target]) {
		if (doc.config.scoring_version !== scoring.config.version) {
			throw new ComparisonError("Predictions scoring_version is not the requested scoring config version");
		}
		if (doc.config.scoring_config_sha256 !== scoring.configSha256) {
			throw new ComparisonError("Predictions scoring config hash mismatch");
		}
		if (doc.config.dataset_sha256 !== blind.sha256)
			throw new ComparisonError("Predictions dataset fingerprint mismatch");
	}
	if (base.split !== target.split) throw new ComparisonError("Cannot compare predictions from different splits");
	if (base.config.protocol_version !== target.config.protocol_version) {
		throw new ComparisonError("Cannot compare predictions with different protocol_version");
	}
	if (base.config.dataset_version !== target.config.dataset_version) {
		throw new ComparisonError("Cannot compare predictions with different dataset_version");
	}
	if (base.config.scoring_version !== target.config.scoring_version) {
		throw new ComparisonError("Cannot compare predictions with different scoring_version");
	}
	if (base.config.scoring_config_sha256 !== target.config.scoring_config_sha256) {
		throw new ComparisonError("Cannot compare predictions with different scoring rule configurations");
	}
	const baseIds = base.predictions.map((row) => row.id);
	const targetIds = target.predictions.map((row) => row.id);
	if (canonicalJson(baseIds) !== canonicalJson(targetIds)) {
		throw new ComparisonError("Cannot compare predictions with different id sets or order");
	}
	const questionsById = new Map(blind.questions.map((question) => [question.id, question]));
	const baseValid = new Set(base.predictions.filter((row) => row.score !== null).map((row) => row.id));
	const targetValid = new Set(target.predictions.filter((row) => row.score !== null).map((row) => row.id));
	const commonIds = new Set<string>();
	for (const question of blind.questions) {
		if (baseValid.has(question.id) && targetValid.has(question.id)) commonIds.add(question.id);
	}
	const baseCommon = commonMetrics(base.predictions, questionsById, commonIds);
	const targetCommon = commonMetrics(target.predictions, questionsById, commonIds);
	const side = (doc: PredictionsDocument, common: CommonMetrics): RunComparisonSide => {
		const valid = doc.predictions.filter((row) => row.score !== null).length;
		const expected = blind.questions.length;
		return {
			model_id: doc.model_id,
			model_version: doc.model_version,
			run_id: doc.run_id,
			thinking: doc.config.thinking,
			expected,
			valid,
			missing: expected - valid,
			valid_not_in_common: valid - common.common_size,
			full: doc.summary,
			common,
		};
	};
	const baseLabel = base.config.thinking;
	const targetLabel = target.config.thinking;
	const label =
		baseLabel === "off" && targetLabel === "high"
			? "High - Off"
			: baseLabel === "high" && targetLabel === "off"
				? "Off - High"
				: `${targetLabel} - ${baseLabel}`;
	const byTypePp = {} as Record<TextQuestionType, number | null>;
	for (const type of TEXT_QUESTION_TYPES) {
		byTypePp[type] = deltaPp(baseCommon.by_type[type].accuracy, targetCommon.by_type[type].accuracy);
	}
	return {
		protocol_version: base.config.protocol_version,
		dataset_version: base.config.dataset_version,
		dataset_sha256: blind.sha256,
		split: base.split,
		scoring_version: base.config.scoring_version,
		scoring_config_sha256: base.config.scoring_config_sha256,
		expected: blind.questions.length,
		common_size: commonIds.size,
		base: side(base, baseCommon),
		target: side(target, targetCommon),
		delta: {
			direction: "target_minus_base",
			label,
			accuracy_pp: deltaPp(baseCommon.accuracy, targetCommon.accuracy),
			macro_by_type_pp: deltaPp(baseCommon.macro_by_type, targetCommon.macro_by_type),
			by_type_pp: byTypePp,
		},
	};
}

export async function comparePredictionFiles(input: {
	readonly basePath: string;
	readonly targetPath: string;
	readonly blindPath: string;
	readonly scoringConfig?: unknown;
}): Promise<PredictionComparison> {
	const scoring = resolveScoringConfig(input.scoringConfig ?? DEFAULT_SCORING_CONFIG);
	const baseRaw = await readFile(input.basePath, "utf8").then((text) => JSON.parse(text) as unknown);
	const targetRaw = await readFile(input.targetPath, "utf8").then((text) => JSON.parse(text) as unknown);
	const baseSplit = isPlainObject(baseRaw) ? baseRaw.split : undefined;
	const targetSplit = isPlainObject(targetRaw) ? targetRaw.split : undefined;
	if (baseSplit !== targetSplit) throw new ComparisonError("Cannot compare predictions from different splits");
	if (baseSplit !== "train" && baseSplit !== "dev" && baseSplit !== "test") {
		throw new ComparisonError("Predictions have invalid split");
	}
	const blind = await loadBlindDataset(input.blindPath, { split: baseSplit });
	return comparePredictionDocuments(baseRaw, targetRaw, blind, scoring);
}

function formatRate(value: number | null): string {
	return value === null ? "null" : value.toFixed(6);
}

function formatPp(value: number | null): string {
	return value === null ? "null" : `${value >= 0 ? "+" : ""}${value.toFixed(2)} pp`;
}

export function formatComparisonMarkdown(result: PredictionComparison): string {
	const lines = [
		"# Prediction comparison (common valid sample)",
		"",
		`Dataset: ${result.dataset_version} (${result.dataset_sha256.slice(0, 12)}...), split=${result.split}`,
		`Scoring: ${result.scoring_version} (${result.scoring_config_sha256.slice(0, 12)}...)`,
		`Expected: ${result.expected}, common valid sample: ${result.common_size}`,
		"",
		"| Run | Role | Model | Thinking | Valid | Missing | Valid not in common | Common correct | Common accuracy | Common macro |",
		"| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
		`| ${result.base.run_id} | base | ${result.base.model_id} | ${result.base.thinking} | ${result.base.valid} | ${result.base.missing} | ${result.base.valid_not_in_common} | ${result.base.common.correct} | ${formatRate(result.base.common.accuracy)} | ${formatRate(result.base.common.macro_by_type)} |`,
		`| ${result.target.run_id} | target | ${result.target.model_id} | ${result.target.thinking} | ${result.target.valid} | ${result.target.missing} | ${result.target.valid_not_in_common} | ${result.target.common.correct} | ${formatRate(result.target.common.accuracy)} | ${formatRate(result.target.common.macro_by_type)} |`,
		"",
		"## Full-run summary (as reported)",
		"",
		"| Run | Accuracy | Coverage | Anomaly rate | Macro by type |",
		"| --- | ---: | ---: | ---: | ---: |",
		`| base | ${formatRate(result.base.full.accuracy)} | ${formatRate(result.base.full.coverage)} | ${formatRate(result.base.full.anomaly_rate)} | ${formatRate(result.base.full.macro_by_type)} |`,
		`| target | ${formatRate(result.target.full.accuracy)} | ${formatRate(result.target.full.coverage)} | ${formatRate(result.target.full.anomaly_rate)} | ${formatRate(result.target.full.macro_by_type)} |`,
		"",
		"## Common valid sample by question type",
		"",
		"| Type | Common | Base correct/valid | Base accuracy | Target correct/valid | Target accuracy | Delta |",
		"| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
	];
	for (const type of TEXT_QUESTION_TYPES) {
		const b = result.base.common.by_type[type];
		const t = result.target.common.by_type[type];
		lines.push(
			`| ${type} | ${b.common} | ${b.correct}/${b.valid} | ${formatRate(b.accuracy)} | ${t.correct}/${t.valid} | ${formatRate(t.accuracy)} | ${formatPp(result.delta.by_type_pp[type])} |`,
		);
	}
	lines.push(
		"",
		`Delta (${result.delta.label}, target minus base): overall ${formatPp(result.delta.accuracy_pp)}, macro ${formatPp(result.delta.macro_by_type_pp)}.`,
		"",
	);
	return lines.join("\n");
}
