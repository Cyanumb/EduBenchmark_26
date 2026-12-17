// Audits one smoke run against the plan's Phase 3 exit gate and reports the
// observable thinking and repair evidence. Fails on inconsistent trial data.
//
// Usage: node edubench-env/scripts/smoke/audit-run.mjs <run-directory>

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const runDir = process.argv[2];
const json = (name) => JSON.parse(readFileSync(join(runDir, name), "utf8"));
const protocol = json("protocol.json");
const report = json("report.json");
const trials = readFileSync(join(runDir, "trials.jsonl"), "utf8")
	.split("\n")
	.filter(Boolean)
	.map((line) => JSON.parse(line));
const sessions = readdirSync(join(runDir, "sessions")).filter((name) => name.endsWith(".jsonl"));
const completed = trials.filter(({ status }) => status === "completed");
const histogram = {};
for (const trial of trials) {
	const key = `${trial.status}:${trial.turns}`;
	histogram[key] = (histogram[key] ?? 0) + 1;
	if (trial.status !== "completed") continue;
	if (trial.repaired && trial.turns <= 1) throw new Error(`repaired trial with ${trial.turns} turns: ${trial.trialKey}`);
	if (trial.firstTurnCompliant && trial.turns !== 1)
		throw new Error(`firstTurnCompliant trial with ${trial.turns} turns: ${trial.trialKey}`);
	if (trial.firstTurnCompliant && trial.repaired) throw new Error(`firstTurnCompliant trial marked repaired: ${trial.trialKey}`);
}
const cotShare = completed.length === 0 ? null : completed.filter(({ usage }) => usage.cotCharLength > 0).length / completed.length;
const audit = {
	model: `${protocol.provider}/${protocol.modelId}`,
	thinkingLevel: protocol.thinkingLevel,
	maxTurns: protocol.maxTurns,
	coverage: {
		planned: report.coverage.planned,
		completed: report.coverage.completed,
		errored: report.coverage.errored,
		missing: report.coverage.missing,
		complete: report.coverage.complete,
	},
	submissions: {
		effectiveSubmissionRate: report.layer3.effectiveSubmissionRate,
		formatComplianceRate: report.layer3.formatComplianceRate,
		firstTurnComplianceRate: report.layer3.firstTurnComplianceRate,
		repairedCount: report.layer3.repairedCount,
		repairKinds: report.layer3.repairKinds,
	},
	accuracy: report.layer1.overallAccuracy,
	turnsHistogram: histogram,
	sessions: sessions.length,
	reasoning: {
		cotCharCoverage: cotShare,
		reportedReasoningTrials: completed.filter(({ usage }) => usage.reportedReasoningTokens !== null).length,
	},
	outputTokenMax: Math.max(0, ...trials.map(({ usage }) => usage?.outputTokens ?? 0)),
};
if (sessions.length !== report.coverage.completed) {
	throw new Error(`Session count ${sessions.length} does not match completed trials ${report.coverage.completed}`);
}
console.log(JSON.stringify(audit, null, 2));
const gateOk =
	report.coverage.complete &&
	report.coverage.errored === 0 &&
	report.coverage.missing === 0 &&
	report.layer3.effectiveSubmissionRate === 1;
process.exit(gateOk ? 0 : 1);
