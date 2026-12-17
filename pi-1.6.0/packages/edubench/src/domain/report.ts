import type { BenchmarkReport } from "./metrics.ts";
import type { RunProtocol } from "./types.ts";

const comparisonInvariants = [
	"schemaVersion",
	"piVersion",
	"nodeVersion",
	"api",
	"datasetSha256",
	"systemPromptSha256",
	"toolSchemaSha256",
	"maxTurns",
	"shuffleSeeds",
	"trialSelection",
] as const satisfies readonly (keyof RunProtocol)[];

type ProtocolInvariant = (typeof comparisonInvariants)[number] | "modelConfigSha256";
type Layer = 1 | 2 | 3;
type MetricUnit = "rate" | "count" | "average";
type Metric = { layer: Layer; metric: string; value: number | null; unit: MetricUnit };

export type BenchmarkComparison = {
	readonly baselineModel: string;
	readonly candidateModel: string;
	readonly protocolMismatches: readonly ProtocolInvariant[];
	readonly baselineCoverage: BenchmarkReport["coverage"];
	readonly candidateCoverage: BenchmarkReport["coverage"];
	readonly deltas: readonly (Omit<Metric, "value"> & {
		readonly baseline: number | null;
		readonly candidate: number | null;
		readonly delta: number | null;
	})[];
};

export class ProtocolMismatchError extends Error {
	readonly mismatches: readonly ProtocolInvariant[];

	constructor(mismatches: readonly ProtocolInvariant[]) {
		super(`Incompatible benchmark protocols (${mismatches.join(", ")})`);
		this.name = "ProtocolMismatchError";
		this.mismatches = mismatches;
	}
}

export function compareReports(
	baseline: BenchmarkReport,
	candidate: BenchmarkReport,
	options: { readonly allowProtocolMismatch?: boolean } = {},
): BenchmarkComparison {
	const protocolMismatches: ProtocolInvariant[] = comparisonInvariants.filter((field) => {
		if (field !== "shuffleSeeds") return baseline.protocol[field] !== candidate.protocol[field];
		const left = baseline.protocol.shuffleSeeds;
		const right = candidate.protocol.shuffleSeeds;
		return left.length !== right.length || left.some((seed, index) => seed !== right[index]);
	});
	const sameModelEndpoint =
		baseline.protocol.provider === candidate.protocol.provider &&
		baseline.protocol.modelId === candidate.protocol.modelId &&
		baseline.protocol.baseUrl === candidate.protocol.baseUrl;
	if (sameModelEndpoint && baseline.protocol.modelConfigSha256 !== candidate.protocol.modelConfigSha256) {
		protocolMismatches.push("modelConfigSha256");
	}
	if (protocolMismatches.length > 0 && !options.allowProtocolMismatch) {
		throw new ProtocolMismatchError(protocolMismatches);
	}
	const baseMetrics = metricsByName(baseline);
	const candidateMetrics = metricsByName(candidate);
	const metrics = new Map([...baseMetrics, ...candidateMetrics]);
	return {
		baselineModel: modelLabel(baseline.protocol),
		candidateModel: modelLabel(candidate.protocol),
		protocolMismatches,
		baselineCoverage: baseline.coverage,
		candidateCoverage: candidate.coverage,
		deltas: [...metrics.values()].map(({ layer, metric, unit }) => {
			const baseValue = baseMetrics.get(metric)?.value ?? null;
			const candidateValue = candidateMetrics.get(metric)?.value ?? null;
			return {
				layer,
				metric,
				unit,
				baseline: baseValue,
				candidate: candidateValue,
				delta: baseValue === null || candidateValue === null ? null : candidateValue - baseValue,
			};
		}),
	};
}

export function formatMarkdownReport(report: BenchmarkReport): string {
	const { coverage, quarantine, layer1, layer2, layer3, protocol } = report;
	const { choiceShuffle: shuffle, variantRobustness: variant } = layer3;
	const parts = [
		"# EduBench report",
		"",
		"## Trial coverage",
		"",
		coverage.complete
			? "All planned trials completed."
			: "**Incomplete coverage.** Review the missing and errored counts.",
		"Accuracy and token statistics use completed trials. Paired accuracy uses pairs with both trials completed.",
		"",
		...coverageTable(coverage),
		"",
		`Ignored ${coverage.duplicateRows} duplicate rows and ${coverage.unexpectedRows} unexpected rows.`,
		"",
		"## Layer 1. Single-inference solving",
		"",
		`Overall accuracy is ${displayValue(layer1.overallAccuracy, "rate")}.`,
		"",
		"| Group | Correct | Completed | Accuracy |",
		"| --- | ---: | ---: | ---: |",
	];
	for (const [kind, summary] of Object.entries(layer1.byQuestionType)) {
		parts.push(accuracyRow(kind, summary));
	}
	for (const [tag, summary] of Object.entries(layer1.byKnowledgePoint)) {
		parts.push(accuracyRow(`Knowledge point / ${tag}`, summary));
	}
	parts.push(
		"",
		"## Layer 2. Single-inference thinking efficiency",
		"",
		"| Metric | Overall | Correct | Incorrect |",
		"| --- | ---: | ---: | ---: |",
		row("Average total tokens (input + output)", displayValue(layer2.overallAvgTotalTokens), "—", "—"),
		row(
			"Average output tokens",
			displayValue(layer2.overallAvgOutputTokens),
			displayValue(layer2.correctAvgOutputTokens),
			displayValue(layer2.incorrectAvgOutputTokens),
		),
		row(
			"Average reported reasoning tokens",
			displayValue(layer2.reportedReasoningTokens.overallAvg),
			displayValue(layer2.reportedReasoningTokens.correctAvg),
			"—",
		),
		row(
			"Average chain-of-thought characters",
			displayValue(layer2.cotCharLength.overallAvg),
			displayValue(layer2.cotCharLength.correctAvg),
			"—",
		),
		"",
		"Reasoning tokens reported on " +
			layer2.reportedReasoningTokens.reportedCount +
			" completed base trials and unavailable on " +
			layer2.reportedReasoningTokens.unavailableCount +
			".",
		"",
		"## Layer 3. Reliability and robustness",
		"",
		`Format compliance is ${displayValue(layer3.formatComplianceRate, "rate")} across completed trials.`,
		`First-turn compliance is ${displayValue(layer3.firstTurnComplianceRate, "rate")} across completed trials.`,
		`Effective submission is ${displayValue(layer3.effectiveSubmissionRate, "rate")} of planned trials, with ` +
			`${layer3.repairedCount} trials rescued by a repair round.`,
		"",
		"| Repair kind | Completed trials |",
		"| --- | ---: |",
		...Object.entries(layer3.repairKinds)
			.filter(([, count]) => count > 0)
			.map(([kind, count]) => row(kind, count)),
		"",
		"| Metric | Choice shuffle | Variant |",
		"| --- | ---: | ---: |",
		row("Planned pairs", shuffle.plannedPairs, variant.plannedPairs),
		row("Completed pairs", shuffle.matchedPairs, variant.matchedPairs),
		row("Incomplete pairs", shuffle.incompletePairs, variant.incompletePairs),
		row("Pairs with two compliant answers", shuffle.comparablePairs, variant.comparablePairs),
		row(
			"Original accuracy",
			displayValue(shuffle.baseAccuracy, "rate"),
			displayValue(variant.originalAccuracy, "rate"),
		),
		row(
			"Paired trial accuracy",
			displayValue(shuffle.shuffledAccuracy, "rate"),
			displayValue(variant.variantAccuracy, "rate"),
		),
		row(
			"Original minus paired accuracy",
			displayDelta(shuffle.accuracyDelta, "rate"),
			displayDelta(variant.scoreDelta, "rate"),
		),
		row(
			"Answer consistency",
			displayValue(shuffle.consistencyRate, "rate"),
			displayValue(variant.consistencyRate, "rate"),
		),
		row("Answer flips", shuffle.flipCount, "—"),
		"",
		"Consistency compares normalized choice labels in pairs with two compliant answers.",
	);
	if (variant.unmatchedOriginalCount > 0) {
		parts.push(
			"",
			variant.unmatchedOriginalCount +
				" variant records refer to an original that is absent or itself marked as a variant.",
		);
	}
	if (variant.unavailableReason !== null) {
		const reasons = {
			no_variants: "The dataset contains no variant records.",
			no_valid_originals: "No variant has a valid original in the dataset.",
			no_completed_pairs: "No variant and original both completed.",
		};
		parts.push("", reasons[variant.unavailableReason]);
	}
	parts.push("", "## Dataset quarantine", "", `${quarantine.count} records quarantined.`);
	if (quarantine.count > 0) {
		parts.push("", "| Reason | Records |", "| --- | ---: |");
		for (const [reason, count] of Object.entries(quarantine.byReason)) {
			parts.push(row(reason, count));
		}
	}
	parts.push(
		"",
		"## Run protocol",
		"",
		"| Field | Value |",
		"| --- | --- |",
		row("Model", modelLabel(protocol)),
		row("API", protocol.api),
		row("Endpoint", protocol.baseUrl),
		row("Model configuration SHA-256", protocol.modelConfigSha256),
		row("Thinking level", protocol.thinkingLevel),
		row("Maximum turns", protocol.maxTurns),
		row("Trial selection", protocol.trialSelection ?? "all questions"),
		row("Shuffle seeds", protocol.shuffleSeeds.join(", ") || "—"),
		row("Pi version", protocol.piVersion),
		row("Node version", protocol.nodeVersion),
		row("Schema version", protocol.schemaVersion),
		row("Dataset SHA-256", protocol.datasetSha256),
		row("System prompt SHA-256", protocol.systemPromptSha256),
		row("Tool schema SHA-256", protocol.toolSchemaSha256),
		row("Protocol hash", protocol.protocolHash),
		"",
	);
	return parts.join("\n");
}

export function formatMarkdownComparison(comparison: BenchmarkComparison): string {
	const parts = [
		"# EduBench comparison",
		"",
		"Baseline model " +
			escapeCell(comparison.baselineModel) +
			". Candidate model " +
			escapeCell(comparison.candidateModel) +
			".",
		"",
		"Deltas are candidate minus baseline. Rate deltas use percentage points (pp).",
		"",
		"| Run | Planned trials | Completed | Errored | Missing |",
		"| --- | ---: | ---: | ---: | ---: |",
		coverageRow("Baseline", comparison.baselineCoverage),
		coverageRow("Candidate", comparison.candidateCoverage),
	];
	if (!comparison.baselineCoverage.complete || !comparison.candidateCoverage.complete) {
		parts.push("", "**Incomplete coverage.** The models may have completed different trials.");
	}
	if (comparison.protocolMismatches.length > 0) {
		parts.push("", `**Protocol differences were allowed.** ${comparison.protocolMismatches.join(", ")}.`);
	}
	for (const layer of [1, 2, 3] as const) {
		parts.push(
			"",
			`## Layer ${layer}`,
			"",
			"| Metric | Baseline | Candidate | Delta |",
			"| --- | ---: | ---: | ---: |",
		);
		for (const metric of comparison.deltas) {
			if (metric.layer !== layer) continue;
			parts.push(
				row(
					metric.metric,
					displayValue(metric.baseline, metric.unit),
					displayValue(metric.candidate, metric.unit),
					displayDelta(metric.delta, metric.unit),
				),
			);
		}
	}
	return `${parts.join("\n")}\n`;
}

function metricsByName(report: BenchmarkReport): Map<string, Metric> {
	const { layer1, layer2, layer3 } = report;
	const { choiceShuffle, variantRobustness } = layer3;
	const metrics = new Map<string, Metric>();
	const add = (layer: Layer, unit: MetricUnit, values: Record<string, number | null>) => {
		for (const [metric, value] of Object.entries(values)) {
			metrics.set(metric, { layer, unit, metric, value });
		}
	};
	add(1, "rate", { "Overall accuracy": layer1.overallAccuracy });
	for (const [kind, info] of Object.entries(layer1.byQuestionType)) {
		add(1, "rate", { [`${kind} accuracy`]: info.accuracy });
	}
	for (const [point, info] of Object.entries(layer1.byKnowledgePoint)) {
		add(1, "rate", { [`Knowledge point / ${point}`]: info.accuracy });
	}
	add(2, "average", {
		"Average total tokens (input + output)": layer2.overallAvgTotalTokens,
		"Average output tokens": layer2.overallAvgOutputTokens,
		"Average output tokens for correct trials": layer2.correctAvgOutputTokens,
		"Average output tokens for incorrect trials": layer2.incorrectAvgOutputTokens,
		"Average reported reasoning tokens": layer2.reportedReasoningTokens.overallAvg,
		"Average reported reasoning tokens for correct trials": layer2.reportedReasoningTokens.correctAvg,
		"Average chain-of-thought characters": layer2.cotCharLength.overallAvg,
		"Average chain-of-thought characters for correct trials": layer2.cotCharLength.correctAvg,
	});
	add(2, "count", {
		"Trials with reported reasoning tokens": layer2.reportedReasoningTokens.reportedCount,
		"Trials with unavailable reasoning tokens": layer2.reportedReasoningTokens.unavailableCount,
	});
	add(3, "rate", {
		"Format compliance": layer3.formatComplianceRate,
		"First-turn compliance": layer3.firstTurnComplianceRate,
		"Effective submission": layer3.effectiveSubmissionRate,
		"Shuffle original accuracy": choiceShuffle.baseAccuracy,
		"Shuffled accuracy": choiceShuffle.shuffledAccuracy,
		"Shuffle accuracy loss": choiceShuffle.accuracyDelta,
		"Shuffle answer consistency": choiceShuffle.consistencyRate,
		"Variant original accuracy": variantRobustness.originalAccuracy,
		"Variant accuracy": variantRobustness.variantAccuracy,
		"Variant accuracy loss": variantRobustness.scoreDelta,
		"Variant answer consistency": variantRobustness.consistencyRate,
	});
	add(3, "count", {
		"Shuffled completed pairs": choiceShuffle.matchedPairs,
		"Shuffled answer flips": choiceShuffle.flipCount,
		"Variant completed pairs": variantRobustness.matchedPairs,
		"Repaired trials": layer3.repairedCount,
	});
	return metrics;
}

function modelLabel(protocol: RunProtocol): string {
	return `${protocol.provider}/${protocol.modelId}`;
}

function coverageRow(
	name: string,
	counts: Pick<BenchmarkReport["coverage"], "planned" | "completed" | "errored" | "missing">,
): string {
	return row(name, counts.planned, counts.completed, counts.errored, counts.missing);
}

function coverageTable(coverage: BenchmarkReport["coverage"]): readonly string[] {
	return [
		"| Trial kind | Planned | Completed | Errored | Missing |",
		"| --- | ---: | ---: | ---: | ---: |",
		coverageRow("Total", coverage),
		...Object.entries(coverage.byTaskKind).map(([name, value]) => coverageRow(name, value)),
	];
}

function accuracyRow(name: string, summary: BenchmarkReport["layer1"]["byKnowledgePoint"][string]): string {
	return row(name, summary.correct, summary.completed, displayValue(summary.accuracy, "rate"));
}

function row(...cells: readonly (string | number)[]): string {
	return `| ${cells.map((cell) => escapeCell(String(cell))).join(" | ")} |`;
}

function displayValue(value: number | null, unit: MetricUnit = "average"): string {
	if (value === null) return "unavailable";
	if (unit === "rate") return `${(100 * value).toFixed(2)}%`;
	return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function displayDelta(value: number | null, unit: MetricUnit): string {
	if (value === null) return "unavailable";
	const sign = value > 0 ? "+" : "";
	return sign + (unit === "rate" ? `${(100 * value).toFixed(2)} pp` : displayValue(value, unit));
}

function escapeCell(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("\\", "\\\\")
		.replaceAll("|", "\\|")
		.replace(/[\r\n]+/g, " ");
}
