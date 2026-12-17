// Reads a run's report.json and prints the Phase 3 exit gate as JSON.
// Exit code 0 means: complete coverage, no errored or missing trials, and a
// valid submission for every planned trial.
//
// Usage: node edubench-env/scripts/smoke/check-report.mjs <report.json>

import { readFileSync } from "node:fs";

const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
const gate = {
	complete: report.coverage.complete,
	completed: report.coverage.completed,
	errored: report.coverage.errored,
	missing: report.coverage.missing,
	planned: report.coverage.planned,
	effectiveSubmissionRate: report.layer3.effectiveSubmissionRate,
	firstTurnComplianceRate: report.layer3.firstTurnComplianceRate,
	formatComplianceRate: report.layer3.formatComplianceRate,
	repairedCount: report.layer3.repairedCount,
	repairKinds: report.layer3.repairKinds,
	overallAccuracy: report.layer1.overallAccuracy,
	maxTurns: report.protocol.maxTurns,
	thinkingLevel: report.protocol.thinkingLevel,
};
console.log(JSON.stringify(gate));
process.exit(gate.complete && gate.errored === 0 && gate.missing === 0 && gate.effectiveSubmissionRate === 1 ? 0 : 1);
