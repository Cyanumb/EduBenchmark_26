#!/usr/bin/env node
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";

function parseArgs(argv) {
	let runDir = "";
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--run-dir") {
			runDir = argv[++i] ?? "";
		} else if (argv[i] === "--help" || argv[i] === "-h") {
			console.log("Usage: mock-openai-server.mjs --run-dir <path>");
			process.exit(0);
		}
	}
	if (!runDir) {
		console.error("Error: --run-dir is required");
		process.exit(2);
	}
	return { runDir };
}

function extractText(content) {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.filter((part) => part && part.type === "text" && typeof part.text === "string")
			.map((part) => part.text)
			.join("\n");
	}
	return "";
}

function buildCompletionPlan(messages) {
	const lastMessage = messages.at(-1);
	if (lastMessage?.role === "tool") {
		const toolOutput = extractText(lastMessage.content).replace(/\s+/g, " ").trim().slice(0, 120);
		return {
			type: "text",
			text: `TOOL_RESULT_ACK: ${toolOutput}`,
		};
	}

	const lastUser = [...messages].reverse().find((m) => m.role === "user");
	const userText = extractText(lastUser?.content);

	const writeMatch = userText.match(/\[TRIGGER_WRITE:([^:\]]+):([^\]]*)\]/);
	if (writeMatch) {
		return {
			type: "tool_call",
			id: "call_verify_write_1",
			name: "write",
			arguments: JSON.stringify({ path: writeMatch[1], content: writeMatch[2] }),
		};
	}

	const readMatch = userText.match(/\[TRIGGER_READ:([^\]]+)\]/);
	if (readMatch) {
		return {
			type: "tool_call",
			id: "call_verify_read_1",
			name: "read",
			arguments: JSON.stringify({ path: readMatch[1] }),
		};
	}

	const bashMatch = userText.match(/\[TRIGGER_BASH:([^\]]+)\]/);
	if (bashMatch) {
		return {
			type: "tool_call",
			id: "call_verify_bash_1",
			name: "bash",
			arguments: JSON.stringify({ command: bashMatch[1] }),
		};
	}

	return {
		type: "text",
		text: `MOCK_REPLY_OK: ${userText.trim()}`,
	};
}

const { runDir } = parseArgs(process.argv.slice(2));
mkdirSync(runDir, { recursive: true });
const portFile = join(runDir, "mock.port");
const pidFile = join(runDir, "mock.pid");
const logFile = join(runDir, "mock-requests.jsonl");
mkdirSync(dirname(portFile), { recursive: true });

const server = http.createServer(async (req, res) => {
	if (req.method === "GET" && req.url === "/health") {
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ ok: true, pid: process.pid }));
		return;
	}

	if (req.method === "POST" && req.url === "/v1/chat/completions") {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		let body;
		try {
			body = JSON.parse(raw);
		} catch {
			res.writeHead(400, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: { message: "Invalid JSON" } }));
			return;
		}

		const messages = Array.isArray(body.messages) ? body.messages : [];
		const plan = buildCompletionPlan(messages);
		appendFileSync(
			logFile,
			`${JSON.stringify({
				timestamp: new Date().toISOString(),
				model: body.model ?? "unknown",
				messageCount: messages.length,
				lastRole: messages.at(-1)?.role ?? null,
				planType: plan.type,
			})}\n`,
		);

		const model = typeof body.model === "string" ? body.model : "mock-model";
		res.writeHead(200, {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			Connection: "keep-alive",
		});
		const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);

		if (plan.type === "tool_call") {
			send({
				id: "chatcmpl-verify",
				object: "chat.completion.chunk",
				created: 1700000000,
				model,
				choices: [
					{
						index: 0,
						delta: {
							role: "assistant",
							tool_calls: [
								{
									index: 0,
									id: plan.id,
									type: "function",
									function: { name: plan.name, arguments: plan.arguments },
								},
							],
						},
						finish_reason: null,
					},
				],
			});
			send({
				id: "chatcmpl-verify",
				object: "chat.completion.chunk",
				created: 1700000000,
				model,
				choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
				usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
			});
		} else {
			send({
				id: "chatcmpl-verify",
				object: "chat.completion.chunk",
				created: 1700000000,
				model,
				choices: [{ index: 0, delta: { role: "assistant", content: plan.text }, finish_reason: null }],
			});
			send({
				id: "chatcmpl-verify",
				object: "chat.completion.chunk",
				created: 1700000000,
				model,
				choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
				usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
			});
		}
		res.write("data: [DONE]\n\n");
		res.end();
		return;
	}

	res.writeHead(404, { "Content-Type": "application/json" });
	res.end(JSON.stringify({ error: { message: `Unhandled ${req.method} ${req.url}` } }));
});

server.listen(0, "127.0.0.1", () => {
	const address = server.address();
	if (!address || typeof address === "string") {
		console.error("Failed to bind TCP port");
		process.exit(1);
	}
	writeFileSync(pidFile, String(process.pid));
	writeFileSync(portFile, String(address.port));
});

const shutdown = () => {
	server.close(() => process.exit(0));
	setTimeout(() => process.exit(0), 500).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
