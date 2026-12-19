// End-to-end acceptance test. The only server is an ephemeral loopback mock; every record and weight is synthetic.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { exportReview } from "./export-review.mjs";

const cli = fileURLToPath(new URL("./text-cli-entry.mjs", import.meta.url));
const options = parseArgs({
	options: { "out-dir": { type: "string" }, "formal-size": { type: "boolean" }, interrupt: { type: "boolean" }, outages: { type: "boolean" } },
}).values;
if (!options["out-dir"]) throw new Error("Usage: verify-pipeline.mjs --out-dir NEW_DIR [--formal-size [--outages]] [--interrupt]");
if (options.outages && !options["formal-size"]) throw new Error("--outages requires --formal-size");
const out = resolve(options["out-dir"]);
mkdirSync(out, { mode: 0o700 });
const full = options["formal-size"] === true;
const split = full ? "test" : "dev";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (name, value) => {
	const path = join(out, name);
	writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value), { flag: "wx", mode: 0o600 });
	return path;
};
const runId = "synthetic-" + split;
const runDir = join(out, "run-" + runId);
const blind = [],
	keys = [];
for (const [type, count] of [
	["single_choice", full ? 9587 : 10],
	["multiple_choice", full ? 147 : 3],
	["fill_blank", full ? 266 : 3],
]) {
	for (let i = 0; i < count; i++) {
		const id = type + "-" + i;
		const question = "SYN_CLASS_" + id + (type === "fill_blank" ? " ____ 和 ____" : "");
		const choices = type === "fill_blank" ? {} : { A: "甲", B: "乙", C: "丙", D: "丁" };
		blind.push({ id, school_stage: "合成", grade: 1, subject: "合成", question_type: type, question, choices });
		const answers = type === "single_choice" ? ["B"] : type === "multiple_choice" ? ["A", "C"] : ["1/2", "42"];
		keys.push({ id, question_type: type, answers, answer_text: "NEVER_TRANSMIT_THIS_KEY" });
	}
}
const dataPath = put("synthetic-blind.json", blind);
const weight = put("fixture.gguf", "synthetic weight");
const props = put("props.json", {
	model_alias: "fixture",
	model_path: weight,
	model_ftype: "mock",
	build_info: "synthetic-1",
	total_slots: 8,
	modalities: { vision: false },
	default_generation_settings: { n_ctx: 4096 },
	chat_template: "synthetic template",
});
const frame = (content, finish_reason = null) =>
	"data: " + JSON.stringify({ model: "fixture", choices: [{ index: 0, delta: { content }, finish_reason }] }) + "\n\n";
const done = "data: [DONE]\n\n";
let hints = 0,
	active = null,
	killed = false,
	fail = null;
const hits = new Map();
const finished = new Set();
const pauses = [];
let outage = null;
let rejected = 0;
let replayPrefix = "";
const server = createServer(async (req, res) => {
	try {
		assert.equal(req.url, "/v1/chat/completions");
		let raw = "";
		req.setEncoding("utf8");
		for await (const chunk of req) raw += chunk;
		assert(!raw.includes("NEVER_TRANSMIT_THIS_KEY"));
		const body = JSON.parse(raw);
		assert.equal(body.stream, true);
		assert.equal(body.tools, undefined);
		const marker = /SYN_CLASS_(\w+-\d+)/u.exec(body.messages[1].content);
		const id = marker?.[1];
		if (id) {
			assert(!finished.has(id), "attempted to repeat a terminal question");
			hits.set(id, (hits.get(id) ?? 0) + 1);
			assert(hits.get(id) <= 3, "physical budget exceeded");
			if (outage && hits.size >= outage.after) {
				rejected++;
				res.writeHead(outage.status);
				res.end('{"error":"synthetic outage"}');
				return;
			}
		}
		if (id === "single_choice-0" && hits.get(id) === 1) {
			res.writeHead(503);
			res.end('{"error":"busy"}');
			return;
		}
		if (id === "single_choice-1") {
			res.writeHead(400);
			res.end('{"error":{"code":"context_length_exceeded"}}');
			return;
		}
		res.writeHead(200, { "content-type": "text/event-stream", connection: "keep-alive" });
		if (options.interrupt && id === "single_choice-2" && !killed) {
			// Isolate the crash from the separate 503 test. Wait for its successful terminal to be committed.
			const events = join(runDir, "events.jsonl");
			let committed = false;
			for (let i = 0; i < 250 && !committed; i++) {
				await delay(15);
				committed = readFileSync(events, "utf8")
					.split("\n")
					.some((line) => line.includes('"question_id":"single_choice-0"') && line.includes('"type":"terminal"'));
			}
			assert(committed, "503 retry must finish before the crash");
			res.write(frame("最终答案：B。"));
			const path = join(runDir, "streams", sha(id).slice(0, 12) + "-a1.jsonl");
			for (let i = 0; i < 200; i++) {
				await delay(20);
				try {
					if (readFileSync(path, "utf8").includes("最终答案：B。")) break;
				} catch {
					continue;
				}
			}
			assert(readFileSync(path, "utf8").includes("最终答案：B。"));
			killed = true;
			active.kill("SIGKILL");
			return;
		}
		if (body.response_format) {
			hints++;
			assert.equal(body.response_format.type, "json_schema");
			assert.equal(body.chat_template_kwargs.enable_thinking, false);
			assert(!id);
			res.end(frame('{"status":"answered","answers":["30","42"]}', "stop"));
			return;
		}
		const response =
			id === "single_choice-3"
				? "答案：B。不，应该选 D。"
				: id === "single_choice-4"
					? "答案：C。更正：最终答案：B。最后我选 D。"
					: id === "fill_blank-0"
						? "最终两个空分别是 30 和 42。"
						: id?.startsWith("fill_blank-")
							? "答案：$1/2$；**42**。"
							: id?.startsWith("multiple_choice-")
								? "最终答案：C、A 都正确。"
								: id === "single_choice-6" ? "B" : "最终答案：B。";
		res.end(frame(response, id === "single_choice-5" ? "length" : "stop") + (id === "single_choice-6" ? "" : done));
	} catch (error) {
		fail = error;
		if (!res.writableEnded) res.end();
	}
});
async function invoke(command, args, crash = false) {
	const proc = spawn(process.execPath, [cli, command, ...args], {
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	active = proc;
	let messages = "";
	for (const pipe of [proc.stdout, proc.stderr])
		pipe.on("data", (chunk) => {
			messages += chunk.toString();
		});
	const code = await new Promise((ok, reject) => {
		proc.on("error", reject);
		proc.on("close", (code) => ok(code));
	});
	if (fail) throw fail;
	if (crash) {
		assert(killed && code !== 0, "failed to interrupt process");
		return;
	}
	if (outage) {
		assert.equal(code, 1, messages);
		assert.match(messages, /Evaluation paused/u);
		assert(rejected > 0 && rejected <= 9, "outage must stop dispatch within the active wave plus one retry");
		const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
		assert(events.startsWith(replayPrefix), "resume modified historical events");
		replayPrefix = events;
		const rows = events.trim().split("\n").map((line) => JSON.parse(line));
		const pause = rows.findLast((event) => event.action === "service_paused");
		assert.equal(pause?.detail.http_status, outage.status);
		for (const event of rows) if (event.type === "terminal") finished.add(event.question_id);
		assert(finished.size > 0 && finished.size < blind.length);
		const failed = rows.filter((event) => event.type === "request_result" && event.seq >= pause.seq - 1 &&
			event.http_status === outage.status);
		assert(failed.length > 0 && failed.every((event) => !finished.has(event.question_id)));
		pauses.push({ http: outage.status, rejected, terminals: finished.size, events_prefix_sha256: sha(events) });
		return;
	}
	assert.equal(code, 0, messages);
}
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
try {
	const base = [
		"--no-shuffle",
		"--model-file",
		weight,
		"--expected-model-sha256",
		sha(readFileSync(weight)),
		"--server-props",
		props,
		"--backend-build",
		"synthetic-1",
		"--expected-dataset-sha256",
		sha(readFileSync(dataPath)),
	];
	const args = [
		...base,
		"--model",
		"fixture",
		"--model-version",
		"synthetic",
		"--thinking",
		"off",
		"--split",
		split,
		"--blind",
		dataPath,
		"--base-url",
		"http://127.0.0.1:" + server.address().port + "/v1",
		"--run-id",
		runId,
		"--concurrency",
		"8",
		"--max-tokens",
		"1024",
		"--output-dir",
		out,
		"--retry-backoff-ms",
		"5",
	];
	const started = Date.now();
	let next = args;
	if (options.interrupt) {
		await invoke("text-run", next, true);
		// Wait out the lock lease of our intentionally killed child.
		await delay(11000);
		next = [...base, "--resume", runDir];
	}
	if (options.outages) {
		for (const status of [401, 503]) {
			outage = { status, after: hits.size + 400 };
			rejected = 0;
			await invoke("text-run", next);
			next = [...base, "--resume", runDir];
		}
		outage = null;
	}
	await invoke("text-run", next);
	const wall = Date.now() - started;
	const raw = readFileSync(join(runDir, "events.jsonl"), "utf8");
	assert(raw.startsWith(replayPrefix), "final resume modified historical events");
	const events = raw.trim().split("\n").map((line) => JSON.parse(line));
	const intents = events.filter((event) => event.type === "request_intent");
	assert.equal(intents.length, events.filter((event) => event.type === "request_result").length);
	assert.equal(events.filter((event) => event.type === "terminal").length, blind.length);
	assert(intents.every((event) => event.attempt_no <= 3));
	assert(intents.some((event) => event.base_phase === "b_submit"), "must exercise a real collection B, excluding preflight");
	const snapshot = () => sha(readFileSync(join(runDir, "events.jsonl")));
	const before = snapshot();
	const requestsBefore = [...hits.values()].reduce((n, calls) => n + calls, hints);
	await invoke("text-run", [...base, "--resume", runDir]);
	assert.equal(before, snapshot(), "terminal jobs must never replay");
	assert.equal([...hits.values()].reduce((n, calls) => n + calls, hints), requestsBefore);
	const receipt = join(out, "receipt.json");
	await invoke("seal-run", ["--run-dir", runDir, "--receipt-out", receipt]);
	assert.equal(hits.size, blind.length);
	assert.equal(hits.get("single_choice-0"), 2);
	assert.equal(hits.get("single_choice-2"), 1, "a complete visible prefix must survive interruption");
	assert(hints > 0, "the constrained transcription must run");
	const review = await exportReview(runDir, join(out, "review"));
	const packet = readFileSync(review.review, "utf8");
	assert(!/NEVER_TRANSMIT_THIS_KEY|"prediction"|"model_id"|"score"|"question_id"|"terminal"/u.test(packet));
	assert(review.count >= 4);
	const gold = put("synthetic-key.json", keys);
	await invoke("score", ["--run-dir", runDir, "--gold", gold, "--out-dir", join(out, "scored")]);
	const doc = JSON.parse(readFileSync(join(out, "scored", "Predictions_fixture_" + runId + ".json"), "utf8"));
	assert.equal(doc.config.collection_protocol, "text-collect-v2");
	assert.equal(doc.config.phase_b_mode, "active");
	assert.equal(doc.config.concurrency, 8);
	assert.equal(doc.predictions.length, blind.length);
	assert.deepEqual(
		doc.predictions.map((p) => p.id),
		blind.map((q) => q.id),
	);
	assert.equal(doc.predictions[3].score, 0);
	assert.deepEqual(doc.predictions[3].prediction, ["D"]);
	assert.deepEqual(doc.predictions.find((p) => p.id === "fill_blank-0").prediction, ["30", "42"]);
	assert.equal(doc.summary.valid, blind.length - 2);
	assert.equal(doc.summary.correct, blind.length - 4);
	assert.equal(before, snapshot());
	const summary = {
		source: "synthetic-local-mock",
		count: blind.length,
		killed,
		pauses,
		intents: intents.length,
		max_attempts: Math.max(...intents.map((event) => event.attempt_no)),
		repeated_after_completion: 0,
		events_sha256: before,
		source_commit: doc.config.code_commit ?? JSON.parse(readFileSync(join(runDir, "protocol.json"), "utf8")).code_commit,
		wall_ms: wall,
		review_cases: review.count,
		seal_sha256: review.seal_sha256,
		summary: doc.summary,
	};
	put("result.json", summary);
	console.log(JSON.stringify(summary));
} finally {
	server.closeAllConnections();
	server.close();
}
