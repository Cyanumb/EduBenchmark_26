#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	appendFile, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile,
} from "node:fs/promises";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	startProviderFixture, writeFixtureModelConfig,
} from "../../../../packages/edubench/test/provider-fixture.ts";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const windows = process.platform === "win32";
// Windows cannot exec the POSIX launcher, so drive the same entry point through Node and its source resolver.
const command = windows ? process.execPath : join(repo, "packages/edubench/bin/edubench");
const commandPrefix = windows
	? [
			"--import",
			pathToFileURL(join(repo, "packages/coding-agent/src/experimental/source-resolver.ts")).href,
			join(repo, "packages/edubench/src/cli.ts"),
		]
	: [];
const { positionals, values } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
const mode = positionals[0] ?? "all";
assert(positionals.length < 2 && ["doctor", "live", "perf", "all"].includes(mode), "Use doctor, live, perf or all");
let evidence;
if (values.out) {
	evidence = resolve(values.out);
	await mkdir(evidence);
} else if (mode !== "doctor") {
	const parent = join(repo, ".artifacts/verify-edubench");
	await mkdir(parent, { recursive: true });
	evidence = await mkdtemp(join(parent, "run-"));
}

const tmp = await mkdtemp(join(tmpdir(), "verify-edubench-"));
const home = join(tmp, "home");
const children = new Set();
const fixtures = [];
const modelA = "fixture-a";
const modelB = "fixture-b";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkOOHGgA0wYRUdtBIA15YBHooVk/8AAAAASUVORK5CYII=", "base64");
let crash = null;
let bashSent = false;

function kill(child) {
	if (!children.has(child) || child.pid === undefined) return;
	if (windows) {
		spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
		return;
	}
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch (error) {
		if (error.code !== "ESRCH") throw error;
	}
}

function start(label, args) {
	const started = performance.now();
	let stdout = "";
	let stderr = "";
	const child = spawn(command, [...commandPrefix, ...args], {
		cwd: tmp,
		detached: true,
		env: {
			HOME: home,
			PATH: dirname(process.execPath) + delimiter + process.env.PATH,
			LANG: "en_US.UTF-8",
			NO_PROXY: "127.0.0.1,localhost",
			PI_OFFLINE: "1",
			PI_CODING_AGENT_DIR: join(tmp, "unused-agent-dir"),
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	children.add(child);
	child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
	child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
	const timer = setTimeout(30_000, undefined, { ref: false }).then(() => kill(child));
	void timer.catch((error) => console.error(error));
	const result = new Promise((complete) => {
		child.on("error", (error) => { stderr += String(error) + "\n"; });
		child.once("close", (code, signal) => {
			children.delete(child);
			complete({ args: [command, ...commandPrefix, ...args], code, signal, stdout, stderr, milliseconds: performance.now() - started });
		});
	}).then(async (receipt) => {
		if (evidence) {
			await writeFile(join(evidence, label + ".stdout.txt"), receipt.stdout);
			await writeFile(join(evidence, label + ".stderr.txt"), receipt.stderr);
			await appendFile(join(evidence, "commands.jsonl"), JSON.stringify({ label, ...receipt }) + "\n");
		}
		return receipt;
	});
	return { child, stdout: () => stdout, result };
}

async function execute(label, args, code = 0) {
	const result = await start(label, args).result;
	assert.equal(result.signal, null, label + ": " + result.stderr);
	assert.equal(result.code, code, label + ": " + result.stdout + result.stderr);
	return result;
}

function answer(labels) {
	assert(labels.length > 0);
	return [{ name: "submit_answer", arguments: { selected_choices: labels } }];
}

function choice(id, text, choices, answers, extra = {}) {
	return {
		schema_version: "1.0.0", id, question_type: answers.length > 1 ? "multiple_choice" : "single_choice",
		question: text, choices, answers, img_url: null, ...extra,
	};
}

function liveQuestions() {
	return [
		choice("single", "Single choice fixture.", { A: "wrong single", B: "answer single" }, ["B"]),
		choice("multi", "Multiple choice fixture.", { A: "wrong multi", B: "answer multi one", C: "answer multi two" }, ["B", "C"]),
		choice("image", "Image fixture.", { A: "wrong image", B: "answer image" }, ["B"], { img_url: "problem.png" }),
		choice("variant", "Variant fixture.", { A: "wrong variant", B: "answer variant" }, ["B"], {
			metadata: { extensions: { variant_of: "single" } },
		}),
		choice("fill", "Incomplete sentence.", {}, ["answer"], { question_type: "fill_blank" }),
	];
}

function requestText(request) {
	const content = request.body.messages.find(({ role }) => role === "user")?.content;
	assert(content);
	return typeof content === "string" ? content : content.filter(({ type }) => type === "text").map(({ text }) => text).join("\n");
}

async function waitFor(predicate) {
	const deadline = performance.now() + 10_000;
	while (performance.now() < deadline) {
		const result = await predicate();
		if (result) return result;
		await setTimeout(30);
	}
	throw new Error("Timed out waiting for interrupted trial checkpoint");
}

function directoryFrom(stdout) {
	return stdout.match(/^Run directory (.+)$/m)?.[1];
}

async function readJsonl(path) {
	return (await readFile(path, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function inspectRun(directory, expected) {
	assert(directory, "The CLI must print its saved run directory");
	const filenames = ["dataset-source.json", "protocol.json", "quarantine.jsonl", "trials.jsonl", "report.json", "report.md"];
	await Promise.all(filenames.map((name) => readFile(join(directory, name))));
	const trials = await readJsonl(join(directory, "trials.jsonl"));
	const sessions = join(directory, "sessions");
	const transcripts = (await readdir(sessions)).filter((name) => name.endsWith(".jsonl"));
	assert.equal(trials.length, expected);
	assert.equal(new Set(trials.map(({ trialKey }) => trialKey)).size, expected);
	assert.equal(transcripts.length, expected);
	const sessionIds = new Set();
	for (const trial of trials) {
		assert.equal(trial.status, "completed", JSON.stringify(trial));
		assert.ok(trial.turns >= 1 && trial.turns <= 3, "turns must stay within the protocol cap");
		const native = await readJsonl(join(sessions, trial.trialId + ".jsonl"));
		assert.equal(native[0].type, "session");
		assert.equal(typeof native[0].id, "string");
		sessionIds.add(native[0].id);
		const messages = native.filter((record) => record.type === "message");
		assert.equal(messages.filter(({ message }) => message.role === "assistant").length, trial.turns);
	}
	assert.equal(sessionIds.size, expected);
	const report = JSON.parse(await readFile(join(directory, "report.json"), "utf8"));
	const protocol = JSON.parse(await readFile(join(directory, "protocol.json"), "utf8"));
	assert.equal(report.coverage.complete, true);
	assert.equal(report.coverage.completed, expected);
	assert.equal(report.coverage.errored, 0);
	assert.equal(report.coverage.missing, 0);
	return { directory, trials, report, protocol };
}

function inspectRequests(requests, expected, model, images) {
	assert.equal(requests.length, expected);
	let attached = 0;
	for (const request of requests) {
		assert.equal(request.body.model, model);
		assert.deepEqual(request.body.tools?.map(({ function: tool }) => tool.name), ["submit_answer"]);
		assert.ok(!request.body.messages.some(({ role }) => role === "tool"));
		const user = request.body.messages.find(({ role }) => role === "user");
		assert(user);
		if (!Array.isArray(user.content)) continue;
		const imageParts = user.content.filter(({ type }) => type === "image_url");
		if (imageParts.length === 0) continue;
		assert.equal(imageParts.length, 1);
		assert.equal(imageParts[0].image_url.url, "data:image/png;base64," + png.toString("base64"));
		attached++;
	}
	assert.equal(attached, images);
}

async function makeInputs() {
	const providerA = await startProviderFixture(async (request) => {
		const prompt = requestText(request);
		if (crash && crash.requests++ === 1) {
			crash.blocked.resolve();
			await crash.release.promise;
		}
		const labels = [...prompt.matchAll(/^([A-Z]+)\. answer /gm)].map((match) => match[1]);
		return {
			toolCalls: answer(labels), reasoningTokens: 4, reasoningText: "Fixture reasoning.",
			...(prompt.includes("Throughput fixture ") ? { delayMs: 50 } : {}),
		};
	});
	fixtures.push(providerA);
	const providerB = mode === "perf" ? null : await startProviderFixture((request) => {
		if (!bashSent && requestText(request).includes("Image fixture.")) {
			bashSent = true;
			return { toolCalls: [{ name: "bash", arguments: { command: "echo unavailable" } }] };
		}
		return { toolCalls: answer(["A"]) };
	});
	if (providerB) fixtures.push(providerB);
	const agentsA = join(tmp, modelA);
	const agentsB = join(tmp, modelB);
	await writeFixtureModelConfig(agentsA, providerA.baseUrl, [modelA]);
	if (providerB) await writeFixtureModelConfig(agentsB, providerB.baseUrl, [modelB]);
	const run = (dataset, model, options, thinking = "high") => [
		"run", "--dataset", dataset, "--provider", "fixture", "--model", model, "--thinking", thinking,
		"--agent-dir", model === modelA ? agentsA : agentsB, ...options,
	];
	return { providerA, providerB, run };
}

async function live({ providerA, providerB, run }) {
	const fixturePath = join(evidence, "fixture.json");
	const questions = liveQuestions();
	await writeFile(fixturePath, JSON.stringify(questions, null, 2) + "\n");
	await writeFile(join(evidence, "problem.png"), png);
	const validation = join(evidence, "validation");
	const valid = await execute("validate", ["validate", "--dataset", fixturePath, "--out", validation]);
	assert.match(valid.stdout, /^Valid choice questions 4$/m);
	assert.match(valid.stdout, /^Quarantined records 1$/m);
	const quarantined = await readJsonl(join(validation, "quarantine.jsonl"));
	assert.deepEqual(quarantined.map(({ id, reason }) => [id, reason]), [["fill", "unsupported_question_type"]]);
	const invalidPath = join(evidence, "unsupported.json");
	await writeFile(invalidPath, JSON.stringify(questions.slice(-1)) + "\n");
	await execute("validate-empty", ["validate", "--dataset", invalidPath, "--out", join(evidence, "validation-empty")], 1);
	console.log("validate | 4 choice questions, 1 quarantined; unsupported-only exits 1");

	const firstArgs = run(fixturePath, modelA, ["--out", join(evidence, "model-a")]);
	crash = { requests: 0, blocked: Promise.withResolvers(), release: Promise.withResolvers() };
	const initial = start("interrupted", firstArgs);
	const firstRun = await waitFor(() => directoryFrom(initial.stdout()));
	await waitFor(async () => (await readJsonl(join(firstRun, "trials.jsonl"))).length === 1);
	await Promise.race([
		crash.blocked.promise,
		setTimeout(8_000, undefined, { ref: false }).then(() => { throw new Error("Second request did not reach the fixture"); }),
	]);
	const checkpoint = await readJsonl(join(firstRun, "trials.jsonl"));
	assert.equal(checkpoint.length, 1);
	assert.equal(checkpoint[0].status, "completed");
	kill(initial.child);
	const stopped = await initial.result;
	assert.notEqual(stopped.code, 0, "The interrupted run must not exit cleanly");
	if (!windows) assert.equal(stopped.signal, "SIGKILL");
	crash.release.resolve();
	crash = null;
	assert.equal(providerA.requests.length, 2);
	const checkpointSession = join(firstRun, "sessions", checkpoint[0].trialId + ".jsonl");
	const checkpointTranscript = await readFile(checkpointSession, "utf8");
	await writeFile(join(evidence, "interrupted-trials.json"), JSON.stringify(checkpoint, null, 2) + "\n");
	console.log("run | Forced stop after one persisted result; second request was in flight");
	console.log("resume | Waiting for the CLI to reclaim the stale run lock.");

	const resumed = await execute("resume", run(fixturePath, modelA, ["--resume", firstRun, "--concurrency", "4"]));
	assert.match(resumed.stdout, /Planned trials 10, pending 9, already complete 1/);
	const base = await inspectRun(firstRun, 10);
	assert.equal(base.protocol.thinkingLevel, "high");
	assert.equal(base.protocol.maxTurns, 3);
	assert.ok(base.trials.every(({ usage }) => usage.cotCharLength > 0));
	assert.ok(base.trials.every(({ turns, firstTurnCompliant, repaired }) => turns === 1 && firstTurnCompliant && !repaired));
	assert.equal(base.report.layer3.firstTurnComplianceRate, 1);
	assert.equal(base.report.layer3.effectiveSubmissionRate, 1);
	assert.equal(base.report.layer3.repairedCount, 0);
	assert.deepEqual(base.trials.find(({ trialKey }) => trialKey === checkpoint[0].trialKey), checkpoint[0]);
	assert.equal(await readFile(checkpointSession, "utf8"), checkpointTranscript);
	assert.deepEqual(await readFile(join(firstRun, "dataset-assets", "problem.png")), png);
	assert.deepEqual(await readJsonl(join(firstRun, "quarantine.jsonl")), quarantined);
	inspectRequests(providerA.requests.slice(2), 9, modelA, 3);
	inspectRequests(providerA.requests.slice(0, 1), 1, modelA, 0);
	assert.ok(base.trials.every((row) => row.score === 1 && row.formatCompliant && row.usage.reportedReasoningTokens === 4));
	assert.equal(base.report.layer1.overallAccuracy, 1);
	assert.equal(base.report.layer2.reportedReasoningTokens.reportedCount, 3);
	assert.equal(base.report.layer3.choiceShuffle.consistencyRate, 1);
	assert.equal(base.report.layer3.variantRobustness.matchedPairs, 1);
	assert.equal(base.report.layer3.variantRobustness.scoreDelta, 0);
	assert.equal(base.report.quarantine.count, 1);
	console.log("resume | 9 pending requests completed. Preserved result and transcript unchanged.");

	const repeated = await execute("resume-again", run(fixturePath, modelA, ["--resume", firstRun]));
	assert.match(repeated.stdout, /pending 0, already complete 10/);
	const mismatch = await execute(
		"resume-mismatch", run(fixturePath, modelA, ["--resume", firstRun, "--shuffle-seeds", "101,303"]), 1,
	);
	assert.match(mismatch.stderr, /protocol hash mismatch/i);
	assert.equal(providerA.requests.length, 11);
	console.log("resume | Repeating sends 0 requests. Changed seeds rejected.");

	const targetOut = await execute("model-b", run(fixturePath, modelB, ["--out", join(evidence, "model-b"), "--concurrency", "1", "--tui"], "off"));
	const target = await inspectRun(directoryFrom(targetOut.stdout), 10);
	assert.equal(target.protocol.thinkingLevel, "off");
	assert.match(targetOut.stderr, /Live view requires an interactive terminal/);
	const hasToolResult = ({ body }) => body.messages.some(({ role }) => role === "tool");
	const repairRequests = providerB.requests.filter(hasToolResult);
	assert.equal(repairRequests.length, 1);
	assert.ok(JSON.stringify(repairRequests[0].body.messages).includes("Tool bash not found"));
	inspectRequests(providerB.requests.filter((request) => !hasToolResult(request)), 10, modelB, 3);
	assert.equal(providerB.requests.length, 11);
	assert.equal(target.trials.filter((row) => !row.formatCompliant).length, 0);
	const rescued = target.trials.filter((row) => row.repaired);
	assert.equal(rescued.length, 1);
	assert.equal(rescued[0].turns, 2);
	assert.equal(rescued[0].repairKind, "wrong_tool");
	assert.ok(target.trials.every((row) => row.usage.reportedReasoningTokens === null));
	assert.equal(target.report.layer1.overallAccuracy, 0);
	assert.equal(target.report.layer2.reportedReasoningTokens.unavailableCount, 3);
	assert.equal(target.report.layer3.formatComplianceRate, 1);
	assert.equal(target.report.layer3.firstTurnComplianceRate, 0.9);
	assert.equal(target.report.layer3.effectiveSubmissionRate, 1);
	assert.equal(target.report.layer3.repairedCount, 1);
	assert.equal(target.report.layer3.repairKinds.wrong_tool, 1);
	assert.equal(target.report.layer3.variantRobustness.matchedPairs, 1);
	const transcript = await readJsonl(join(target.directory, "sessions", rescued[0].trialId + ".jsonl"));
	assert.ok(transcript.some(({ message }) => message?.toolName === "bash" && message.isError === true));
	console.log("run | Model B completed 10; one blocked bash call repaired on the next turn.");
	console.log("wire | Model A used 1 request per trial; one model B trial used 2. PNG bytes matched on both models.");

	const reports = ["report.json", "report.md"];
	const originals = await Promise.all(reports.map((name) => readFile(join(firstRun, name), "utf8")));
	await Promise.all(reports.map((name) => unlink(join(firstRun, name))));
	await execute("report", ["report", "--run-dir", firstRun]);
	for (const [index, name] of reports.entries()) assert.equal(await readFile(join(firstRun, name), "utf8"), originals[index]);
	for (const phrase of ["Layer 1", "Layer 2", "Layer 3", "Trial coverage", "Dataset quarantine", "Run protocol"]) {
		assert.ok(originals[1].includes(phrase));
	}
	const compared = await execute("compare", ["compare", "--base", firstRun, "--target", target.directory]);
	assert.match(compared.stdout, /Baseline model fixture\/fixture-a\. Candidate model fixture\/fixture-b/);
	assert.match(compared.stdout, /\| Overall accuracy \| 100\.00% \| 0\.00% \| -100\.00 pp \|/);
	assert.equal(providerA.requests.length, 11);
	assert.equal(providerB.requests.length, 11);
	await writeFile(join(evidence, "comparison.md"), compared.stdout);
	await writeFile(join(evidence, "live-wire.json"), JSON.stringify({ modelA: providerA.requests, modelB: providerB.requests }, null, 2) + "\n");
	console.log("report | JSON and Markdown regenerated byte-for-byte.");
	console.log("compare | Accuracy A 100% / B 0%; delta -100 pp. No provider requests.");
}

function median(values) {
	const ordered = values.toSorted((left, right) => left - right);
	return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.ceil((ordered.length - 1) / 2)]) / 2;
}

async function perf({ providerA, run }) {
	const dataset = join(evidence, "throughput.jsonl");
	const rows = Array.from({ length: 10 }, (_, index) => choice(
		"perf-" + index, "Throughput fixture " + index + ".", { A: "wrong", B: "answer benchmark" }, ["B"],
	));
	await writeFile(dataset, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
	console.log("perf | Five pairs, 40 trials per run, 50 ms loopback provider delay.");
	const samples = [];
	const perfStart = providerA.requests.length;
	for (let pair = 1; pair <= 5; pair++) {
		const times = {};
		for (const concurrency of pair % 2 === 0 ? [4, 1] : [1, 4]) {
			const label = "perf-" + pair + "-c" + concurrency;
			const args = run(dataset, modelA, [
				"--out", join(evidence, "throughput-runs", label), "--shuffle-seeds", "101,202,303",
				"--concurrency", String(concurrency),
			]);
			const before = providerA.requests.length;
			const completed = await execute(label, args);
			const result = await inspectRun(directoryFrom(completed.stdout), 40);
			assert.ok(result.trials.every((row) => row.score === 1 && row.formatCompliant));
			const requests = providerA.requests.slice(before);
			inspectRequests(requests, 40, modelA, 0);
			const wire = Math.max(...requests.map(({ respondedAt }) => respondedAt)) - requests[0].receivedAt;
			assert.ok(requests.every(({ receivedAt, respondedAt }) => respondedAt - receivedAt >= 48));
			times[concurrency] = { wallMilliseconds: completed.milliseconds, wireMilliseconds: wire };
		}
		const wireRatio = times[1].wireMilliseconds / times[4].wireMilliseconds;
		const wallRatio = times[1].wallMilliseconds / times[4].wallMilliseconds;
		samples.push({ pair, ...times, wireRatio, wallRatio });
		console.log("perf | Pair " + pair + ": " + wireRatio.toFixed(2) + "x wire; " + wallRatio.toFixed(2) + "x wall.");
	}
	const wireMedian = median(samples.map(({ wireRatio }) => wireRatio));
	const wallMedian = median(samples.map(({ wallRatio }) => wallRatio));
	await writeFile(join(evidence, "throughput-results.json"), JSON.stringify({
		node: process.version, cpuCount: availableParallelism(), loadAverage: loadavg(),
		method: "Wire interval is the first complete request body to the last initial response write. Wall interval is process spawn to close.",
		wireMedian, wallMedian, samples,
	}, null, 2) + "\n");
	await writeFile(join(evidence, "throughput-wire.json"), JSON.stringify(providerA.requests.slice(perfStart)) + "\n");
	assert.ok(wireMedian >= 2.5, "Median trial-throughput ratio below 2.5x");
	assert.ok(samples.every(({ wireRatio }) => wireRatio >= 2), "A throughput pair fell below 2.0x");
	console.log("perf | " + wireMedian.toFixed(2) + "x median throughput; " + wallMedian.toFixed(2) + "x median subprocess wall.");
}

try {
	const [major, minor] = process.versions.node.split(".").map(Number);
	assert.ok(major > 22 || (major === 22 && minor >= 19), "Require Node 22.19 or later, found " + process.version);
	await mkdir(home);
	const doctor = await execute("doctor", ["--help"]);
	for (const subcommand of ["validate", "run", "report", "compare"]) assert.ok(doctor.stdout.includes("edubench " + subcommand));
	console.log("doctor | Real launcher responds. Node " + process.version + ".");
	if (mode !== "doctor") {
		const input = await makeInputs();
		console.log("fixture | Bound to private loopback ports with synthetic credentials.");
		if (mode === "all" || mode === "live") await live(input);
		if (mode === "all" || mode === "perf") await perf(input);
	}
} finally {
	crash?.release.resolve();
	for (const child of children) kill(child);
	await Promise.all(fixtures.map((fixture) => fixture.close()));
	await rm(tmp, { recursive: true, force: true });
}
if (evidence) {
	await writeFile(join(evidence, "cleanup.json"), JSON.stringify({ scratchRemoved: tmp, providersClosed: fixtures.length }) + "\n");
	console.log("cleanup | Scratch removed; providers closed; evidence kept.");
}
console.log("PASS | EduBench " + mode);
