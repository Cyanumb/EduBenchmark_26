// Copies one image question out of smoke-16 into a one-line dataset, for the
// wire-level image payload proof.
//
// Usage: node edubench-env/scripts/smoke/make-image-probe.mjs <question-id> <output.jsonl>

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const bankDir = resolve(scriptDir, "../../..", "data", "高考数学题库");
const [questionId, output] = process.argv.slice(2);
if (!questionId || !output) throw new Error("Use <question-id> <output.jsonl>");
const records = readFileSync(join(bankDir, "smoke-16.jsonl"), "utf8")
	.split("\n")
	.filter(Boolean)
	.map((line) => JSON.parse(line));
const record = records.find(({ id }) => id === questionId);
if (!record) throw new Error(`Not in smoke-16: ${questionId}`);
writeFileSync(resolve(output), JSON.stringify(record) + "\n");
console.log(`Wrote ${resolve(output)} (${questionId})`);
