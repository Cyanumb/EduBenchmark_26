// Builds the Phase 4 smoke comparison report from recorded runs.
// Reads the latest run per model and thinking level, so rerunning after more
// smoke runs refreshes the report without touching earlier evidence.
//
// Usage: node edubench-env/scripts/smoke/build-report.mjs

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const benchDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(benchDir, "../../..");
const runsDir = join(root, "edubench-env", "runs", "smoke");
const reportsDir = join(root, "edubench-env", "reports");
const logsDir = join(root, "edubench-env", "logs", "smoke");
const rel = (path) => relative(root, path).split(sep).join("/");
const models = ["qwen3.5-2b", "qwen3.5-4b", "minicpm-v-4.7-1b", "lfm3-vl-2b"];
const modes = ["off", "high"];

const rows = [];
for (const model of models) {
	for (const mode of modes) {
		const dir = join(runsDir, model, mode);
		if (!existsSync(dir)) continue;
		const runs = readdirSync(dir)
			.filter((name) => name.startsWith("run-") && !name.endsWith(".lock"))
			.filter((name) => existsSync(join(dir, name, "report.json")))
			.toSorted((left, right) => statSync(join(dir, left)).mtimeMs - statSync(join(dir, right)).mtimeMs);
		const latest = runs.at(-1);
		if (!latest) continue;
		const runDir = join(dir, latest);
		const report = JSON.parse(readFileSync(join(runDir, "report.json"), "utf8"));
		const trials = readFileSync(join(runDir, "trials.jsonl"), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		const completed = trials.filter(({ status }) => status === "completed");
		const cot = completed.filter(({ usage }) => usage.cotCharLength > 0).length;
		const reported = completed.filter(({ usage }) => usage.reportedReasoningTokens !== null).length;
		const probePath = join(logsDir, `${model}.probe.json`);
		const probe = existsSync(probePath) ? JSON.parse(readFileSync(probePath, "utf8")) : null;
		rows.push({
			model,
			mode,
			runDirectory: rel(runDir),
			planned: report.coverage.planned,
			completed: report.coverage.completed,
			errored: report.coverage.errored,
			missing: report.coverage.missing,
			accuracy: report.layer1.overallAccuracy,
			formatComplianceRate: report.layer3.formatComplianceRate,
			firstTurnComplianceRate: report.layer3.firstTurnComplianceRate,
			effectiveSubmissionRate: report.layer3.effectiveSubmissionRate,
			repairedCount: report.layer3.repairedCount,
			repairKinds: report.layer3.repairKinds,
			maxTurns: report.protocol.maxTurns,
			turns: trials.reduce((counts, trial) => {
				const key = String(trial.turns);
				counts[key] = (counts[key] ?? 0) + 1;
				return counts;
			}, {}),
			outputTokenMax: Math.max(0, ...trials.map(({ usage }) => usage?.outputTokens ?? 0)),
			cotCharCoverage: completed.length === 0 ? null : cot / completed.length,
			reportedReasoningTrials: reported,
			ctxSize: probe?.ctxSize ?? null,
			templateMentionsTools: probe?.templateTools ?? null,
		});
	}
}

const verdict = (row) =>
	row.completed === row.planned &&
	row.errored === 0 &&
	row.missing === 0 &&
	row.effectiveSubmissionRate === 1
		? "PASS"
		: "FAIL";
const pct = (value) => (value === null || value === undefined ? "n/a" : `${(100 * value).toFixed(1)}%`);
const kinds = (row) =>
	Object.entries(row.repairKinds)
		.filter(([kind, count]) => kind !== "none" && count > 0)
		.map(([kind, count]) => `${kind}:${count}`)
		.join(" ") || "none";

const table = [
	"| Model | Thinking | Planned | Completed | Errored | Effective submission | First-turn compliance | Repaired | Repair kinds | Accuracy | Max output tokens | Gate |",
	"| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |",
	...rows.map(
		(row) =>
			`| ${row.model} | ${row.mode} | ${row.planned} | ${row.completed} | ${row.errored} | ${pct(row.effectiveSubmissionRate)} | ${pct(row.firstTurnComplianceRate)} | ${row.repairedCount} | ${kinds(row)} | ${pct(row.accuracy)} | ${row.outputTokenMax} | ${verdict(row)} |`,
	),
];

const perModel = models.map((model) => {
	const modelRows = rows.filter((row) => row.model === model);
	if (modelRows.length === 0) return `### ${model}\n\nNo smoke run recorded yet.\n`;
	const lines = [
		`### ${model}`,
		"",
		`- Config: edubench-env/config/agent-dirs/${model}/models.json`,
		`- Runs: ${modelRows.map((row) => `\`${row.mode}\` ${row.runDirectory}`).join("; ")}`,
		`- Context: ${modelRows[0].ctxSize ?? "unknown"} tokens; template mentions tools: ${modelRows[0].templateMentionsTools}`,
		`- Turn histogram: ${modelRows.map((row) => `${row.mode} ${JSON.stringify(row.turns)}`).join("; ")}`,
		`- Thinking evidence: ${modelRows
			.map(
				(row) =>
					`${row.mode} cotCharCoverage ${pct(row.cotCharCoverage)}, reportedReasoningTrials ${row.reportedReasoningTrials}/${row.completed}`,
			)
			.join("; ")}`,
		"",
	];
	return lines.join("\n");
});

const json = { generatedAt: new Date().toISOString(), rows };
writeFileSync(join(reportsDir, "smoke-16-metrics.json"), JSON.stringify(json, null, 2) + "\n");

const markdown = [
	"# Phase 3 smoke report (smoke-16)",
	"",
	"> Run directories under `edubench-env/runs/smoke/` are local artifacts and are not committed. Regenerate this file with `node edubench-env/scripts/smoke/build-report.mjs`.",
	"",
	"Per the plan: exit gate is complete coverage, 0 errored, and an effective submission rate of 100%.",
	"Repair rounds are allowed; the repair column attributes where they were needed.",
	"",
	...table,
	"",
	"First-turn compliance counts only trials answered on one inference with no visible answer text and one submission.",
	"With thinking off the benchmark prompt invites a short derivation in the reply, so a 0% first-turn rate with a 100% effective submission rate means repair worked, not that answers were lost.",
	"",
	"## Per-model evidence",
	"",
	...perModel,
	"## Reproduction commands",
	"",
	"```powershell",
	"cd <repo-root>",
	"node edubench-env/scripts/smoke/gen-configs.mjs",
	"pwsh edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking off",
	"pwsh edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking high",
	"node edubench-env/scripts/smoke/audit-run.mjs edubench-env/runs/smoke/qwen3.5-4b/off/run-XXXXXX",
	"```",
	"",
	"## Full-eval commands for the next phase",
	"",
	"```powershell",
	"# Windows node entry, per model and batch",
	"cd pi-1.6.0",
	"node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts run `",
	"  --dataset ../data/高考数学题库/questions.jsonl --provider local-llamacpp --model <model-id> `",
	"  --agent-dir ../edubench-env/config/agent-dirs/<model-key> `",
	"  --thinking <off|high> --concurrency 1 --out ../results/<model-key>/01-full",
	"```",
	"",
	"```bash",
	"# Linux / Colab entry with vLLM or SGLang behind the same OpenAI-compatible API",
	"./packages/edubench/bin/edubench run \\",
	'  --dataset ../data/高考数学题库/questions.jsonl --provider <provider> --model <model-id> \\',
	'  --agent-dir <agent-dir> --thinking <off|high> --concurrency 4 --out <run-parent>',
	"```",
	"",
];

writeFileSync(join(reportsDir, "smoke-16-summary.md"), markdown.join("\n") + "\n");
console.log(`Rows ${rows.length}`);
console.log(`Wrote ${join(reportsDir, "smoke-16-metrics.json")}`);
console.log(`Wrote ${join(reportsDir, "smoke-16-summary.md")}`);
for (const row of rows) console.log(`${row.model} ${row.mode} ${verdict(row)} effective=${pct(row.effectiveSubmissionRate)}`);
