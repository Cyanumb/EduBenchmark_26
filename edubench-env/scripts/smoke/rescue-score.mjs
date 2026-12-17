// Supplementary scoring for smoke runs whose tool submission was lost.
//
// Two deterministic paths, no free-text guessing:
//   1. normalized-tool: the model DID call submit_answer, but its arguments carried
//      option text or "A. text" instead of bare labels. Map each entry back to a label
//      only when the mapping is unambiguous.
//   2. text-protocol: ask the model one fresh question (images included) and require
//      exactly one line `FINAL_ANSWER: ["A"]`. Only that line is read.
// Anything else is reported as unanswered. Scores are recorded next to the run, never
// merged into the original report.
//
// Usage (from the pi checkout, with the model server running):
//   node edubench-env/scripts/smoke/rescue-score.mjs --run <run-dir> --base-url http://127.0.0.1:19101
//     [--max-tokens 2048] [--out <file>]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { gradeChoiceSubmission } from "../../../pi-1.6.0/packages/edubench/src/domain/grader.ts";
import { BENCHMARK_SYSTEM_PROMPT } from "../../../pi-1.6.0/packages/edubench/src/pi-adapter/extension.ts";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args[index + 1] : fallback;
};

const runDir = resolve(arg("run", ""));
if (!arg("run")) throw new Error("Use --run <run-directory>");
const baseUrl = arg("base-url", "").replace(/\/$/, "");
if (!baseUrl) throw new Error("Use --base-url http://127.0.0.1:<port>");
const protocol = JSON.parse(readFileSync(join(runDir, "protocol.json"), "utf8"));
const model = arg("model", protocol.modelId);
const thinking = arg("thinking", protocol.thinkingLevel);
const maxTokens = Number(arg("max-tokens", "2048"));
const outPath = resolve(arg("out", join(runDir, "rescue.json")));

const MIME = new Map([
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".webp", "image/webp"],
	[".gif", "image/gif"],
]);

const source = JSON.parse(readFileSync(join(runDir, "dataset-source.json"), "utf8"));
const records = (source.format === "json" ? JSON.parse(source.text) : source.text.split("\n").filter((line) => line.trim()))
	.map((line) => (typeof line === "string" ? JSON.parse(line) : line));
const byId = new Map(records.map((record) => [record.id, record]));

function normalizeAssetPath(raw) {
	return typeof raw === "string" ? raw.replaceAll("\\", "/") : raw;
}

function imagePaths(record) {
	const paths = new Set();
	const assets = record.metadata?.assets ?? [];
	if (record.img_url) {
		const roles = assets.filter((asset) => normalizeAssetPath(asset.path) === normalizeAssetPath(record.img_url) && asset.type === "image");
		if (roles.length === 0 || roles.some((asset) => asset.role !== "explanation")) paths.add(normalizeAssetPath(record.img_url));
	}
	for (const asset of assets) {
		if (asset.type === "image" && asset.role !== "explanation") paths.add(normalizeAssetPath(asset.path));
	}
	return [...paths];
}

function questionText(record, imageLabels) {
	const instruction = record.question_type === "single_choice" ? "Select one option." : "Select all correct options.";
	const options = Object.keys(record.choices)
		.sort()
		.map((label) => `${label}. ${record.choices[label]}`);
	return [instruction, "", record.question, "", ...options, ...imageLabels].join("\n");
}

// Deterministic mapping from a model-declared entry to one option label.
function toLabel(entry, record) {
	if (typeof entry !== "string") return undefined;
	const text = entry.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
	if (text.length === 0) return undefined;
	const prefixed = text.match(/^([A-Za-z])\s*[.、,，:：)．]/);
	if (prefixed) {
		const label = prefixed[1].toUpperCase();
		return Object.hasOwn(record.choices, label) ? label : undefined;
	}
	if (/^[A-Za-z]$/.test(text)) {
		const label = text.toUpperCase();
		return Object.hasOwn(record.choices, label) ? label : undefined;
	}
	const matches = Object.entries(record.choices)
		.filter(([, value]) => String(value).trim() === text)
		.map(([label]) => label);
	return matches.length === 1 ? matches[0] : undefined;
}

function normalizedToolAnswer(record, transcriptPath) {
	if (!existsSync(transcriptPath)) return undefined;
	const entries = readFileSync(transcriptPath, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line))
		.filter((row) => row.type === "message" && row.message?.role === "assistant")
		.flatMap((row) => row.message.content ?? [])
		.filter((part) => part.type === "toolCall" && part.name === "submit_answer")
		.map((part) => part.arguments?.selected_choices)
		.filter(Array.isArray)
		.at(-1);
	if (!entries) return undefined;
	const labels = entries.map((entry) => toLabel(entry, record));
	if (labels.some((label) => label === undefined)) return { raw: JSON.stringify(entries), labels: undefined };
	const unique = [...new Set(labels)].sort();
	if (unique.length !== labels.length) return { raw: JSON.stringify(entries), labels: undefined };
	return { raw: JSON.stringify(entries), labels: unique };
}

function parseFinalAnswer(text) {
	if (typeof text !== "string") return undefined;
	const lines = text.split(/\r?\n/);
	const candidates = [];
	for (const line of lines) {
		const match = line.match(/^\s*`{0,3}\s*FINAL[\s_-]?ANSWER\s*:\s*(.+?)\s*`{0,3}\s*$/i);
		if (match) candidates.push(match[1]);
	}
	const value = candidates.at(-1);
	if (value === undefined) return undefined;
	let tokens;
	if (value.startsWith("[")) {
		let parsed;
		try {
			parsed = JSON.parse(value.replaceAll("'", '"'));
		} catch {
			return undefined;
		}
		if (!Array.isArray(parsed)) return undefined;
		tokens = parsed.map(String);
	} else {
		tokens = value.split(/[,，、\s]+/).filter(Boolean);
	}
	const labels = tokens.map((token) => token.trim().replace(/^["'`]+|["'`]+$/g, ""));
	if (!labels.every((label) => /^[A-Za-z]$/.test(label))) return undefined;
	return [...new Set(labels.map((label) => label.toUpperCase()))].sort();
}

async function askTextProtocol(record) {
	const labels = imagePaths(record).map((_, index) => `Image ${index + 1} accompanies the question.`);
	const paths = imagePaths(record);
	const text = questionText(record, labels);
	const content = paths.length === 0 ? text : [
		{ type: "text", text },
		...paths.map((path) => {
			const bytes = readFileSync(join(runDir, "dataset-assets", path));
			const mime = MIME.get(extname(path).toLowerCase()) ?? "application/octet-stream";
			return { type: "image_url", image_url: { url: `data:${mime};base64,${bytes.toString("base64")}` } };
		}),
	];
	const instruction =
		"\n\nAnswer the question. Your final answer must be one line exactly in this format:\n" +
		'FINAL_ANSWER: ["A"]\n' +
		"Use option letters only, one per correct option. Do not write anything after that line.";
	const body = {
		model,
		messages: [
			{ role: "system", content: BENCHMARK_SYSTEM_PROMPT + instruction },
			{ role: "user", content },
		],
		max_tokens: maxTokens,
		temperature: 0.2,
		top_p: 0.95,
		top_k: 40,
		min_p: 0.05,
		// Declaration-only pass: the original run already holds the model's reasoning;
		// this request only asks it to state the answer line.
		chat_template_kwargs: { enable_thinking: false },
		stream: false,
	};
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 900_000);
	try {
		const response = await fetch(`${baseUrl}/v1/chat/completions`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			signal: controller.signal,
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
		const json = await response.json();
		const message = json.choices?.[0]?.message ?? {};
		return { content: message.content ?? "", reasoning: message.reasoning_content ?? "" };
	} finally {
		clearTimeout(timer);
	}
}

const rows = [];
const trials = readFileSync(join(runDir, "trials.jsonl"), "utf8")
	.split("\n")
	.filter(Boolean)
	.map((line) => JSON.parse(line));
const failed = trials.filter((trial) => trial.status === "completed" && !trial.formatCompliant);

for (const trial of failed) {
	const record = byId.get(trial.questionId);
	if (!record) throw new Error(`Question missing from dataset snapshot: ${trial.questionId}`);
	const transcript = join(runDir, "sessions", `${trial.trialId}.jsonl`);
	let normalized = normalizedToolAnswer(record, transcript);
	let rejectedNote;
	if (normalized?.labels) {
		// A single-choice question answered with several labels is the model listing the
		// options, not choosing one. Treat it as no answer and ask again in text.
		const usable = record.question_type === "single_choice" ? normalized.labels.length === 1 : normalized.labels.length > 0;
		if (!usable) {
			rejectedNote = `tool args unusable (${normalized.labels.join(",")})`;
			normalized = undefined;
		}
	}
	let row;
	if (normalized?.labels) {
		const grade = gradeChoiceSubmission(
			{ questionType: record.question_type, choices: record.choices, answers: record.answers },
			{ selected_choices: normalized.labels },
		);
		row = {
			trialKey: trial.trialKey,
			questionId: trial.questionId,
			source: "normalized-tool",
			raw: normalized.raw,
			labels: normalized.labels,
			formatCompliant: grade.formatCompliant,
			score: grade.score,
		};
	} else {
		const reply = await askTextProtocol(record);
		const labels = parseFinalAnswer(reply.content);
		const grade = labels
			? gradeChoiceSubmission(
					{ questionType: record.question_type, choices: record.choices, answers: record.answers },
					{ selected_choices: labels },
				)
			: { score: 0, formatCompliant: false, normalizedAnswer: [] };
		row = {
			trialKey: trial.trialKey,
			questionId: trial.questionId,
			source: labels ? "text-protocol" : "unanswered",
			raw: reply.content.slice(-800),
			labels: labels ?? null,
			formatCompliant: grade.formatCompliant,
			score: grade.score,
			note: rejectedNote,
		};
	}
	rows.push(row);
	console.log(
		`${row.source.padEnd(16)} ${row.questionId.padEnd(40)} labels=${row.labels ? row.labels.join(",") : "-"} score=${row.score}`,
	);
}

const total = trials.length;
const originalCorrect = trials.filter((trial) => trial.score === 1).length;
const rescuedCorrect = rows.filter((row) => row.score === 1).length;
const answered = rows.filter((row) => row.source !== "unanswered").length;
const summary = {
	runDirectory: runDir,
	model,
	thinking,
	planned: total,
	originalFormatCompliant: trials.filter((trial) => trial.formatCompliant).length,
	failedTrials: rows.length,
	recovered: answered,
	recoveredCorrect: rescuedCorrect,
	unanswered: rows.length - answered,
	originalAccuracy: originalCorrect / total,
	supplementaryAccuracy: (originalCorrect + rescuedCorrect) / total,
	rows,
};
writeFileSync(outPath, JSON.stringify(summary, null, 2) + "\n");
console.log(
	JSON.stringify({
		failed: rows.length,
		recovered: answered,
		recoveredCorrect: rescuedCorrect,
		unanswered: rows.length - answered,
		originalAccuracy: summary.originalAccuracy,
		supplementaryAccuracy: summary.supplementaryAccuracy,
		out: outPath,
	}),
);
