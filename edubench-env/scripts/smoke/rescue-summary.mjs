// Summarizes supplementary (rescue) scoring for smoke runs.
//
// Method (uniform across runs):
//   1. normalized-tool: if the model called submit_answer with option text or "A. text",
//      map each entry to a label deterministically; unusable for single choice unless
//      exactly one label remains.
//   2. text-protocol (declaration-only): ask the same question again with thinking off and
//      require exactly one line `FINAL_ANSWER: ["A"]`; only that line is read.
//   3. Everything else counts as unanswered (score 0). No prose scanning.
//
// Usage: node edubench-env/scripts/smoke/rescue-summary.mjs

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "../../..");
const runsDir = join(root, "edubench-env", "runs", "smoke");
const reportsDir = join(root, "edubench-env", "reports");
const rel = (path) => relative(root, path).split(sep).join("/");
const models = ["qwen3.5-2b", "qwen3.5-4b", "minicpm-v-4.7-1b", "lfm3-vl-2b"];
const modes = ["off", "high"];

const pct = (value) => (value === null || value === undefined ? "n/a" : `${(100 * value).toFixed(1)}%`);
const rows = [];

for (const model of models) {
	for (const mode of modes) {
		const dir = join(runsDir, model, mode);
		if (!existsSync(dir)) continue;
		const runs = readdirSync(dir)
			.filter((name) => name.startsWith("run-") && !name.endsWith(".lock"))
			.toSorted((left, right) => statSync(join(dir, left)).mtimeMs - statSync(join(dir, right)).mtimeMs);
		const latest = runs.at(-1);
		if (!latest) continue;
		const runDir = join(dir, latest);
		const reportPath = join(runDir, "report.json");
		if (!existsSync(reportPath)) continue;
		const report = JSON.parse(readFileSync(reportPath, "utf8"));
		const rescuePath = join(runDir, "rescue.json");
		const rescue = existsSync(rescuePath) ? JSON.parse(readFileSync(rescuePath, "utf8")) : null;
		const originalAccuracy = report.layer1.overallAccuracy;
		const planned = report.coverage.planned;
		const originalCorrect = Math.round((originalAccuracy ?? 0) * planned);
		rows.push({
			model,
			mode,
			runDirectory: rel(runDir),
			planned,
			originalFormatCompliant: report.layer3.formatComplianceRate,
			originalAccuracy,
			originalCorrect,
			failedTrials: rescue?.failedTrials ?? planned - Math.round((report.layer3.effectiveSubmissionRate ?? 0) * planned),
			recovered: rescue?.recovered ?? 0,
			recoveredCorrect: rescue?.recoveredCorrect ?? 0,
			unanswered: rescue?.unanswered ?? null,
			supplementaryAccuracy: originalAccuracy === null ? null : (originalCorrect + (rescue?.recoveredCorrect ?? 0)) / planned,
			hasRescue: rescue !== null,
		});
	}
}

const table = [
	"| 模型 | 模式 | 计划 | 原有效提交率 | 原准确率 | 丢失试次 | 补回 | 补回且正确 | 补充判分准确率 |",
	"| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
	...rows.map(
		(row) =>
			`| ${row.model} | ${row.mode} | ${row.planned} | ${pct(row.originalFormatCompliant)} | ${pct(row.originalAccuracy)} | ${row.hasRescue ? row.failedTrials : 0} | ${row.recovered} | ${row.recoveredCorrect} | ${pct(row.supplementaryAccuracy)} |`,
	),
];

const markdown = [
	"# 补充判分（文本申明协议）",
	"",
	"主表是工具协议口径。本表只回答一个问题：那些因为没调工具、参数填错而丢掉的试次，模型自己到底会不会答。",
	"",
	"规则固定，不猜：",
	"1. 模型确实调了 `submit_answer`、但参数是选项原文或 `A. 选项` 时，做确定性映射；单选题映射后不是恰好一个标签就不算作答。",
	"2. 否则重新问同一道题（图片照带），关闭思考，只接受模型自己写的一行 `FINAL_ANSWER: [\"A\"]`。",
	"3. 没有这一行就记未作答，按 0 分算。不从推理正文里正则找答案。",
	"",
	...table,
	"",
	"补充判分只用于回答“模型知识”，不替代工具协议口径；两列数字要分开读。",
	"",
];

writeFileSync(join(reportsDir, "rescue-results.json"), JSON.stringify({ rows }, null, 2) + "\n");
writeFileSync(join(reportsDir, "rescue-scoring.md"), markdown.join("\n"));
console.log(`Rows ${rows.length}`);
for (const row of rows) {
	console.log(
		`${row.model.padEnd(18)} ${row.mode.padEnd(5)} original=${pct(row.originalAccuracy)} supplementary=${pct(row.supplementaryAccuracy)} recovered=${row.recovered}/${row.failedTrials}`,
	);
}
