// Selects the Phase 2 smoke probe set from the question bank.
//
// The plan asks for 16 high-signal questions: 4 text single choice, 3 text multiple
// choice, 6 image questions (1 image, 2-3 images, the widest multi-image cases) and
// 3 historical traps. Trap ids come from recorded 2B/4B failures:
// - shanghai-paper-46aa91147c7a-q10: 2B submitted ["1<k<3"] (value instead of a label).
// - shanghai-paper-3884a09336d6-q14: 2B submitted ["充分非必要条件"] (option text).
// - hub-c7cf7b9e2033e9a550: 4B hit the 4096 output cap on repeated solid-geometry work.
//
// The probe set lives beside the bank so relative image paths keep resolving:
// see packages/edubench/src/pi-adapter/assets.ts.
//
// Usage: node edubench-env/scripts/smoke/make-smoke16.mjs [--bank <bank-dir>] [--check]

import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "../../..");
const bankArg = process.argv.indexOf("--bank");
const bankDir = resolve(bankArg >= 0 ? process.argv[bankArg + 1] : join(root, "data", "高考数学题库"));
const bankPath = join(bankDir, "questions.jsonl");
const outputPath = join(bankDir, "smoke-16.jsonl");
const manifestPath = join(bankDir, "smoke-16.manifest.json");
const check = process.argv.includes("--check");

const records = (await readFile(bankPath, "utf8"))
	.split("\n")
	.filter((line) => line.trim())
	.map((line) => JSON.parse(line));

const traps = [
	{
		id: "shanghai-paper-46aa91147c7a-q10",
		kind: "value_instead_of_label",
		evidence: 'qwen3.5-2b 01-full recorded selected_choices ["1<k<3"] with 297 output tokens.',
	},
	{
		id: "shanghai-paper-3884a09336d6-q14",
		kind: "option_text_instead_of_label",
		evidence: 'qwen3.5-2b 01-full recorded selected_choices ["充分非必要条件"] with 204 output tokens.',
	},
	{
		id: "hub-c7cf7b9e2033e9a550",
		kind: "length_truncation",
		evidence: "qwen3.5-4b 01-full stopped at 4096 output tokens on this 2-image solid-geometry question.",
	},
];

function imageCount(question) {
	const paths = new Set();
	const assets = question.metadata?.assets ?? [];
	if (question.img_url) {
		const roles = assets.filter((asset) => asset.path === question.img_url && asset.type === "image");
		if (roles.length === 0 || roles.some((asset) => asset.role !== "explanation")) paths.add(question.img_url);
	}
	for (const asset of assets) {
		if (asset.type === "image" && asset.role !== "explanation") paths.add(asset.path);
	}
	return paths.size;
}

const byId = new Map(records.map((question) => [question.id, question]));
const chosen = new Map();

function take(question, category, reason) {
	if (chosen.has(question.id)) throw new Error(`Duplicate smoke pick: ${question.id}`);
	chosen.set(question.id, { id: question.id, category, reason, images: imageCount(question), type: question.question_type });
	recordsById.set(question.id, question);
}
const recordsById = new Map();

const text = records.filter((question) => (question.metadata?.assets ?? []).length >= 0);
const isText = (question) => imageCount(question) === 0;
const lengthOf = (question) => question.question.length;
const byShortThenId = (left, right) => lengthOf(left) - lengthOf(right) || (left.id < right.id ? -1 : 1);
const byLongThenId = (left, right) => lengthOf(right) - lengthOf(left) || (left.id < right.id ? -1 : 1);

const trapIds = new Set(traps.map(({ id }) => id));
for (const trap of traps) {
	const question = byId.get(trap.id);
	if (!question) throw new Error(`Trap question missing from the bank: ${trap.id}`);
	take(question, "historical-trap", `${trap.kind}: ${trap.evidence}`);
}

const singles = text.filter((question) => question.question_type === "single_choice" && isText(question) && !trapIds.has(question.id));
const basic = singles.toSorted(byShortThenId).slice(0, 2);
for (const question of basic) take(question, "text-single-basic", `Short text-only single choice (${lengthOf(question)} chars).`);
const hardPool = singles.filter((question) => !chosen.has(question.id)).toSorted(byLongThenId);
for (const question of hardPool.slice(0, 2)) {
	take(question, "text-single-long", `Longest remaining text-only single choice (${lengthOf(question)} chars).`);
}

const multiples = text.filter(
	(question) => question.question_type === "multiple_choice" && isText(question) && !trapIds.has(question.id),
);
for (const [target, note] of [
	[2, "Two correct labels."],
	[3, "Three correct labels."],
	[4, "Four or more correct labels."],
]) {
	const pool = multiples
		.filter((question) => !chosen.has(question.id))
		.filter((question) => (target === 4 ? question.answers.length >= 4 : question.answers.length === target))
		.toSorted(byShortThenId);
	const question = pool[0];
	if (!question) continue;
	take(question, `text-multiple-${target}`, `${note} ${question.answers.length} labels, ${lengthOf(question)} chars.`);
}
for (const question of multiples.filter((item) => !chosen.has(item.id)).toSorted(byShortThenId)) {
	if ([...chosen.values()].filter(({ category }) => category.startsWith("text-multiple")).length >= 3) break;
	take(question, "text-multiple-fallback", `${question.answers.length} labels, ${lengthOf(question)} chars.`);
}

const imagePool = records.filter((question) => imageCount(question) > 0 && !chosen.has(question.id));
const geometry = (question) => /立体|棱|二面角|锥体|柱体|球|函数|几何/.test(question.question);

const singleImage = imagePool.filter((question) => imageCount(question) === 1).toSorted((left, right) => {
	const kind = Number(geometry(right)) - Number(geometry(left));
	return kind || byShortThenId(left, right);
});
for (const question of singleImage.slice(0, 2)) {
	take(question, "image-single", `One image${geometry(question) ? " on a geometry or function question" : ""}.`);
}
const middle = imagePool
	.filter((question) => !chosen.has(question.id) && imageCount(question) >= 2 && imageCount(question) <= 3)
	.toSorted((left, right) => Number(geometry(right)) - Number(geometry(left)) || imageCount(left) - imageCount(right) || byShortThenId(left, right));
for (const question of middle.slice(0, 2)) {
	take(question, "image-2-3", `${imageCount(question)} images.`);
}
const widest = imagePool
	.filter((question) => !chosen.has(question.id) && imageCount(question) >= 4)
	.toSorted((left, right) => imageCount(right) - imageCount(left) || byShortThenId(left, right));
for (const question of widest.slice(0, 2)) {
	take(question, "image-4-14", `${imageCount(question)} images, the widest cases in the bank.`);
}

if (chosen.size !== 16) throw new Error(`Expected 16 smoke picks, selected ${chosen.size}`);

const rows = [...chosen.values()].map(({ id }) => {
	const question = recordsById.get(id);
	if (!question) throw new Error(`Selected question missing: ${id}`);
	return question;
});

for (const question of rows) {
	for (const path of [question.img_url, ...(question.metadata?.assets ?? []).map((asset) => asset.path)]) {
		if (!path) continue;
		await stat(resolve(bankDir, path)).catch(() => {
			throw new Error(`Unresolvable image path for ${question.id}: ${path}`);
		});
	}
}

const jsonl = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const sha256 = createHash("sha256").update(jsonl).digest("hex");
const counts = {};
for (const entry of chosen.values()) {
	const bucket = entry.category.split("-").slice(0, 2).join("-");
	counts[bucket] = (counts[bucket] ?? 0) + 1;
}
const manifest = {
	generatedBy: "edubench-env/scripts/smoke/make-smoke16.mjs",
	source: "data/高考数学题库/questions.jsonl",
	dataset: "data/高考数学题库/smoke-16.jsonl",
	sha256,
	questionCount: rows.length,
	imageQuestionCount: rows.filter((question) => imageCount(question) > 0).length,
	maxImages: Math.max(...rows.map((question) => imageCount(question))),
	counts,
	selections: [...chosen.values()],
	note: "Stored beside questions.jsonl so img_url and metadata.assets paths resolve. The repository copy lives in edubench-env/config/smoke-16.jsonl; copy it into the extracted bank before running.",
};

if (check) {
	const existing = `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
	const current = await readFile(outputPath, "utf8").catch(() => "");
	if (current !== existing) throw new Error("smoke-16.jsonl is out of date; run without --check");
	console.log(`OK | smoke-16.jsonl is current (${sha256}).`);
} else {
	await writeFile(outputPath, jsonl);
	await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
	console.log(`Wrote ${outputPath}`);
	console.log(`Wrote ${manifestPath}`);
	console.log(`Questions ${rows.length}, image questions ${manifest.imageQuestionCount}, max images ${manifest.maxImages}, sha256 ${sha256}`);
	for (const entry of chosen.values()) console.log(`${entry.category.padEnd(20)} ${entry.id.padEnd(40)} ${entry.reason}`);
}
