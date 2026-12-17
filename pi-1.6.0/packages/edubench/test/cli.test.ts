import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { TrialObservation } from "../src/domain/types.ts";
import { type ProviderFixture, startProviderFixture, writeFixtureModelConfig } from "./provider-fixture.ts";

// Windows cannot exec the POSIX launcher, so drive the same entry point through Node and its source resolver.
const windows = process.platform === "win32";
const launcher = fileURLToPath(new URL("../bin/edubench", import.meta.url));
const command = windows ? process.execPath : launcher;
const commandPrefix = windows
	? [
			"--import",
			pathToFileURL(
				fileURLToPath(new URL("../../coding-agent/src/experimental/source-resolver.ts", import.meta.url)),
			).href,
			fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
		]
	: [];
const runOptions = ["--provider", "fixture", "--model", "fixture-a"];
const single = {
	schema_version: "1.0.0",
	id: "original",
	question_type: "single_choice",
	question: "How much is two plus two?",
	choices: { A: "4", B: "5" },
	answers: ["A"],
	img_url: null,
};
const variant = {
	...single,
	id: "variant",
	question: "What is the sum of two and two?",
	metadata: { extensions: { variant_of: "original" } },
};
const unsupported = { ...single, id: "unsupported", question_type: "fill_blank", choices: {}, answers: ["4"] };
let root: string;
let fixture: ProviderFixture | undefined;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "edubench-cli-test-"));
	await mkdir(join(root, "home"));
});

afterEach(async () => {
	try {
		await fixture?.close();
	} finally {
		fixture = undefined;
		await rm(root, { recursive: true, force: true });
	}
});

function cli(
	args: readonly string[],
	env: Readonly<Record<string, string>> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		execFile(
			command,
			[...commandPrefix, ...args],
			{
				cwd: root,
				env: {
					PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
					HOME: join(root, "home"),
					PI_CODING_AGENT_DIR: join(root, "agent"),
					TMPDIR: root,
					...env,
				},
				timeout: 12_000,
			},
			(error, stdout, stderr) => {
				if (error && typeof error.code !== "number") {
					reject(error);
					return;
				}
				resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
			},
		);
	});
}

async function onlyRun(parent: string): Promise<string> {
	const entries = await readdir(parent, { withFileTypes: true });
	expect(entries.map(({ name }) => name)).toEqual([expect.stringMatching(/^run-/)]);
	expect(entries[0].isDirectory()).toBe(true);
	return join(parent, entries[0].name);
}

async function trialRows(path: string): Promise<TrialObservation[]> {
	return (await readFile(path, "utf8"))
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line) as TrialObservation);
}

describe("EduBench CLI validation", () => {
	test("lists the public commands", async () => {
		const result = await cli(["--help"]);
		expect(result.code, result.stderr).toBe(0);
		for (const command of ["validate", "run", "report", "compare"]) {
			expect(result.stdout).toContain(`edubench ${command}`);
		}
	});

	test.each([
		{ args: ["validate"], message: /--dataset/ },
		{ args: ["validate", "--bogus"], message: /--bogus/ },
		{ args: ["compare", "--base", "run"], message: /--target/ },
		{ args: ["run", "--dataset", "file.json", ...runOptions, "--concurrency", "0"], message: /--concurrency/ },
		{ args: ["run", "--dataset", "file.json", ...runOptions, "--concurrency", "1.5"], message: /--concurrency/ },
		{
			args: ["run", "--dataset", "file.json", ...runOptions, "--shuffle-seeds", "101,101"],
			message: /distinct seeds/,
		},
		{
			args: ["run", "--dataset", "file.json", ...runOptions, "--shuffle-seeds", "4294967296"],
			message: /--shuffle-seeds/,
		},
		{
			args: ["run", "--dataset", "file.json", ...runOptions, "--no-shuffle", "--shuffle-seeds", "101"],
			message: /mutually exclusive/,
		},
		{
			args: ["run", "--dataset", "file.json", ...runOptions, "--variant-pairs", "--shuffle-seeds", "101"],
			message: /mutually exclusive/,
		},
		{ args: ["run", "--dataset", "file.json", ...runOptions, "--thinking", "invalid"], message: /--thinking/ },
	])("rejects invalid arguments $args", async ({ args, message }) => {
		const result = await cli(args);
		expect(result.code).toBe(1);
		expect(result.stderr).toMatch(message);
	});

	test("writes quarantine for all invalid input before exiting nonzero", async () => {
		const dataset = join(root, "invalid dataset.jsonl");
		const missingImage = { ...single, id: "missing-image", img_url: "missing.png" };
		await writeFile(dataset, `${[JSON.stringify(unsupported), "", JSON.stringify(missingImage)].join("\n")}\n`);
		const output = join(root, "validation");
		const result = await cli(["validate", "--dataset", dataset, "--out", output]);
		expect(result.code).toBe(1);
		expect(result.stdout).toContain("Valid choice questions 0");
		const quarantined = (await readFile(join(output, "quarantine.jsonl"), "utf8"))
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(quarantined).toEqual([
			{ recordNumber: 1, id: "unsupported", reason: "unsupported_question_type", raw: unsupported },
			{
				recordNumber: 3,
				id: "missing-image",
				reason: "invalid_asset_path",
				detail: expect.stringContaining("missing.png"),
				raw: missingImage,
			},
		]);
	});
});

test("runs only linked pairs and preserves their coverage and scores on resume and report", async () => {
	const server = await startProviderFixture(({ body }) => {
		const isVariant = JSON.stringify(body.messages).includes(variant.question);
		return { toolCalls: [{ name: "submit_answer", arguments: { selected_choices: [isVariant ? "B" : "A"] } }] };
	});
	fixture = server;
	await writeFixtureModelConfig(join(root, "agent"), server.baseUrl, ["fixture-a"]);
	const dataset = join(root, "variants.json");
	const out = join(root, "pairs");
	const unpaired = { ...single, id: "unpaired", question: "Should this be sent?" };
	await writeFile(dataset, JSON.stringify([variant, unpaired, single]));
	const validated = await cli(["validate", "--dataset", dataset, "--variant-pairs"]);
	expect(validated.code, validated.stderr).toBe(0);
	expect(validated.stdout).toContain("Linked variant pairs 1");

	const run = ["run", "--dataset", dataset, ...runOptions];
	const initial = await cli([...run, "--variant-pairs", "--out", out]);
	expect(initial.code, initial.stderr).toBe(0);
	expect(initial.stdout).toContain("Planned trials 2");
	expect(server.requests).toHaveLength(2);
	expect(JSON.stringify(server.requests)).not.toContain(unpaired.question);
	const directory = await onlyRun(out);
	const reportPath = join(directory, "report.json");
	const report = await readFile(reportPath, "utf8");
	expect(JSON.parse(report)).toMatchObject({
		protocol: { trialSelection: "variant-pairs", shuffleSeeds: [] },
		coverage: { planned: 2, completed: 2, byTaskKind: { shuffled: { planned: 0 } } },
		layer3: {
			variantRobustness: {
				plannedPairs: 1,
				matchedPairs: 1,
				originalAccuracy: 1,
				variantAccuracy: 0,
				scoreDelta: 1,
			},
		},
	});

	const resume = [...run, "--resume", directory];
	const mismatched = await cli([...resume, "--shuffle-seeds", "101"]);
	expect(mismatched.code).toBe(1);
	expect(mismatched.stderr).toMatch(/protocol hash mismatch/i);
	const resumed = await cli(resume);
	expect(resumed.code, resumed.stderr).toBe(0);
	expect(resumed.stdout).toContain("pending 0");
	expect(server.requests).toHaveLength(2);
	await rm(reportPath);
	const regenerated = await cli(["report", "--run-dir", directory]);
	expect(regenerated.code, regenerated.stderr).toBe(0);
	expect(await readFile(reportPath, "utf8")).toBe(report);

	const allOut = join(root, "all");
	const all = await cli([...run, "--no-shuffle", "--out", allOut]);
	expect(all.code, all.stderr).toBe(0);
	const comparison = await cli(["compare", "--base", await onlyRun(allOut), "--target", directory]);
	expect(comparison.code).toBe(1);
	expect(comparison.stderr).toMatch(/Incompatible benchmark protocols.*trialSelection/);
}, 35_000);

test("rejects orphan links and datasets without variants before connecting to a provider", async () => {
	const dataset = join(root, "unpaired.json");
	const validate = ["validate", "--dataset", dataset, "--variant-pairs"];
	await writeFile(dataset, JSON.stringify([single]));
	const empty = await cli(validate);
	expect(empty.code).toBe(1);
	expect(empty.stderr).toContain("no linked original");
	await writeFile(dataset, JSON.stringify([variant]));
	for (const args of [validate, ["run", "--dataset", dataset, "--variant-pairs", ...runOptions]]) {
		const orphan = await cli(args);
		expect(orphan.code).toBe(1);
		expect(orphan.stderr).toContain("Variant variant has no valid original: original");
	}
});

test("resumes only an errored trial and repairs duplicate rows and an interrupted append", async () => {
	let variantRequests = 0;
	const server = await startProviderFixture((request) => {
		const content = request.body.messages.find(({ role }) => role === "user")?.content;
		const userText = typeof content === "string" ? content : content?.map(({ text }) => text ?? "").join("\n");
		if (userText?.includes(variant.question) && ++variantRequests <= 3) return { status: 429 };
		const choice = userText?.match(/^([AB])\. 4$/m)?.[1];
		if (!choice) throw new Error("Provider did not receive the question choices");
		return { toolCalls: [{ name: "submit_answer", arguments: { selected_choices: [choice] } }] };
	});
	fixture = server;
	await writeFixtureModelConfig(join(root, "agent"), server.baseUrl, ["fixture-a"]);
	const dataset = join(root, "valid dataset.json");
	const out = join(root, "runs");
	await writeFile(dataset, JSON.stringify([single, variant, unsupported]));

	const run = ["run", "--dataset", dataset, ...runOptions, "--shuffle-seeds", "101", "--concurrency", "2"];
	const initial = await cli([...run, "--out", out, "--tui"]);
	expect(initial.code, initial.stderr).toBe(1);
	expect(initial.stderr).toContain("Live view requires an interactive terminal. Using plain output.");
	expect(initial.stdout).toContain("Planned trials 3");
	expect(server.requests).toHaveLength(5);
	const runDirectory = await onlyRun(out);
	const trialsPath = join(runDirectory, "trials.jsonl");
	const sessions = join(runDirectory, "sessions");
	const initialRows = await trialRows(trialsPath);
	expect(initialRows).toHaveLength(3);
	expect(initialRows).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ taskKind: "base", status: "completed", score: 1, turns: 1 }),
			expect.objectContaining({ taskKind: "shuffled", status: "completed", score: 1, turns: 1 }),
			expect.objectContaining({ taskKind: "variant", status: "error", turns: 3 }),
		]),
	);
	const savedProtocol = await readFile(join(runDirectory, "protocol.json"), "utf8");
	const quarantine = JSON.parse((await readFile(join(runDirectory, "quarantine.jsonl"), "utf8")).trim());
	expect(quarantine).toMatchObject({ id: "unsupported", reason: "unsupported_question_type" });

	const badResume = await cli([
		"run",
		"--dataset",
		dataset,
		...runOptions,
		"--shuffle-seeds",
		"202",
		"--resume",
		runDirectory,
	]);
	expect(badResume.code).toBe(1);
	expect(badResume.stderr).toMatch(/protocol hash mismatch/i);
	expect(server.requests).toHaveLength(5);
	expect(await trialRows(trialsPath)).toEqual(initialRows);

	const duplicate = initialRows.find(({ taskKind }) => taskKind === "base");
	await appendFile(trialsPath, `${JSON.stringify(duplicate)}\n{"trialK`);
	const resume = [...run, "--resume", runDirectory];
	const resumed = await cli(resume);
	expect(resumed.code, resumed.stderr).toBe(0);
	expect(server.requests).toHaveLength(6);
	expect(variantRequests).toBe(4);
	const finalRows = await trialRows(trialsPath);
	expect(finalRows).toHaveLength(3);
	expect(finalRows.every(({ status }) => status === "completed")).toBe(true);
	expect(new Set(finalRows.map(({ trialKey }) => trialKey))).toEqual(
		new Set(initialRows.map(({ trialKey }) => trialKey)),
	);
	expect(finalRows.filter(({ taskKind }) => taskKind !== "variant")).toEqual(
		initialRows.filter(({ taskKind }) => taskKind !== "variant"),
	);
	expect(await readdir(sessions)).toEqual(expect.arrayContaining(finalRows.map(({ trialId }) => `${trialId}.jsonl`)));
	expect(await readdir(sessions)).toHaveLength(3);
	expect(await readFile(join(runDirectory, "protocol.json"), "utf8")).toBe(savedProtocol);

	const unchanged = await cli(resume);
	expect(unchanged.code, unchanged.stderr).toBe(0);
	expect(server.requests).toHaveLength(6);
	expect(await trialRows(trialsPath)).toEqual(finalRows);

	await writeFixtureModelConfig(join(root, "agent"), `${server.baseUrl}?route=updated`, ["fixture-a"]);
	const differentRoute = await cli(resume);
	expect(differentRoute.code).toBe(1);
	expect(differentRoute.stderr).toMatch(/protocol hash mismatch/i);
	expect(server.requests).toHaveLength(6);

	const modelPath = join(root, "agent", "models.json");
	await writeFixtureModelConfig(join(root, "agent"), server.baseUrl, ["fixture-a"]);
	const profile = JSON.parse(await readFile(modelPath, "utf8"));
	profile.providers.fixture.headers = { "X-Model-Variant": "alternate" };
	await writeFile(modelPath, JSON.stringify(profile));
	const differentHeader = await cli(resume);
	expect(differentHeader.code).toBe(1);
	expect(differentHeader.stderr).toMatch(/protocol hash mismatch/i);
	expect(server.requests).toHaveLength(6);

	const protocolPath = join(runDirectory, "protocol.json");
	await writeFile(protocolPath, JSON.stringify({ ...JSON.parse(savedProtocol), baseUrl: "http://127.0.0.1:1/v1" }));
	const editedProtocol = await cli(["report", "--run-dir", runDirectory]);
	expect(editedProtocol.code).toBe(1);
	expect(editedProtocol.stderr).toMatch(/Saved protocol hash mismatch/i);
	await writeFile(protocolPath, savedProtocol);

	const reportJson = join(runDirectory, "report.json");
	const reportMarkdown = join(runDirectory, "report.md");
	const expectedJson = await readFile(reportJson, "utf8");
	const expectedMarkdown = await readFile(reportMarkdown, "utf8");
	expect(JSON.parse(expectedJson)).toMatchObject({ coverage: { planned: 3, completed: 3, errored: 0, missing: 0 } });
	expect(expectedMarkdown).toContain("All planned trials completed.");
	await Promise.all([rm(reportJson), rm(reportMarkdown), rm(dataset)]);
	const regenerated = await cli(["report", "--run-dir", runDirectory]);
	expect(regenerated.code, regenerated.stderr).toBe(0);
	expect(await readFile(reportJson, "utf8")).toBe(expectedJson);
	expect(await readFile(reportMarkdown, "utf8")).toBe(expectedMarkdown);
	expect(server.requests).toHaveLength(6);
}, 35_000);

test("discovers an explicit llama.cpp router and completes without a models.json profile", async () => {
	const server = await startProviderFixture(
		({ body }) => {
			expect(body.model).toBe("fixture-llama");
			const prompt = JSON.stringify(body.messages);
			const choice = prompt.includes("A. 4") ? "A" : "B";
			return { toolCalls: [{ name: "submit_answer", arguments: { selected_choices: [choice] } }] };
		},
		["fixture-llama"],
	);
	fixture = server;
	const dataset = join(root, "dataset.json");
	const out = join(root, "llama-results");
	await writeFile(dataset, JSON.stringify([single]));
	const result = await cli(
		[
			"run",
			"--dataset",
			dataset,
			"--provider",
			"llama.cpp",
			"--model",
			"fixture-llama",
			"--shuffle-seeds",
			"101",
			"--out",
			out,
		],
		{ LLAMA_BASE_URL: server.baseUrl },
	);
	expect(result.code, result.stderr).toBe(0);
	expect(server.requests).toHaveLength(2);
	const directory = await onlyRun(out);
	expect((await trialRows(join(directory, "trials.jsonl"))).map(({ status }) => status)).toEqual([
		"completed",
		"completed",
	]);
	expect(JSON.parse(await readFile(join(directory, "protocol.json"), "utf8"))).toMatchObject({
		provider: "llama.cpp",
		modelId: "fixture-llama",
		baseUrl: server.baseUrl,
	});
});

test("compares real model runs and only allows incompatible protocols on request", async () => {
	const server = await startProviderFixture(({ body }) => {
		const selected = body.model === "fixture-a" ? "A" : "B";
		return { toolCalls: [{ name: "submit_answer", arguments: { selected_choices: [selected] } }] };
	});
	fixture = server;
	await writeFixtureModelConfig(join(root, "agent"), server.baseUrl, ["fixture-a", "fixture-b"]);
	const dataset = join(root, "dataset.json");
	await writeFile(dataset, JSON.stringify([single]));

	async function run(modelId: string, seed: string, output: string): Promise<string> {
		const result = await cli([
			"run",
			"--dataset",
			dataset,
			"--provider",
			"fixture",
			"--model",
			modelId,
			"--shuffle-seeds",
			seed,
			"--out",
			output,
		]);
		expect(result.code, result.stderr).toBe(0);
		return onlyRun(output);
	}

	const baseline = await run("fixture-a", "101", join(root, "baseline"));
	const candidate = await run("fixture-b", "101", join(root, "candidate"));
	const compare = await cli(["compare", "--base", baseline, "--target", candidate]);
	expect(compare.code, compare.stderr).toBe(0);
	expect(compare.stdout).toContain("| Overall accuracy | 100.00% | 0.00% | -100.00 pp |");
	expect(compare.stdout).not.toContain("Protocol differences were allowed");

	const changedSeed = await run("fixture-b", "202", join(root, "other-seed"));
	const args = ["compare", "--base", baseline, "--target", changedSeed];
	const refused = await cli(args);
	expect(refused.code).toBe(1);
	expect(refused.stderr).toMatch(/Incompatible benchmark protocols.*shuffleSeeds/);
	const allowed = await cli([...args, "--allow-protocol-mismatch"]);
	expect(allowed.code, allowed.stderr).toBe(0);
	expect(allowed.stdout).toContain("**Protocol differences were allowed.** shuffleSeeds.");
	expect(allowed.stdout).toContain("| Overall accuracy | 100.00% | 0.00% | -100.00 pp |");
	expect(server.requests).toHaveLength(6);
}, 35_000);
