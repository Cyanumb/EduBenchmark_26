import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

export type FixtureChatMessage = {
	role: string;
	content: string | { type: string; text?: string; image_url?: { url: string } }[];
};

export type FixtureRequest = {
	body: {
		model: string;
		messages: FixtureChatMessage[];
		tools?: { type: string; function: { name: string } }[];
		max_tokens?: number;
		max_completion_tokens?: number;
		tool_choice?: string | { type: string; function: { name: string } };
		chat_template_kwargs?: Record<string, unknown>;
	};
	receivedAt: number;
	respondedAt?: number;
};

export type FixtureReply = {
	toolCalls?: readonly { name: string; arguments: Record<string, unknown> }[];
	text?: string;
	reasoningText?: string;
	reasoningTokens?: number;
	delayMs?: number;
	status?: number;
	/** Overrides the finish reason, for example "length" to simulate a truncated answer. */
	finishReason?: "stop" | "tool_calls" | "length";
};

export type ProviderFixture = {
	baseUrl: string;
	requests: readonly FixtureRequest[];
	close: () => Promise<void>;
};

export async function startProviderFixture(
	plan: (request: FixtureRequest) => FixtureReply | Promise<FixtureReply>,
	llamaModels: readonly string[] = [],
): Promise<ProviderFixture> {
	const requests: FixtureRequest[] = [];
	const server = createServer((request, response) => {
		void serve(request, response).catch((error: unknown) => {
			if (response.headersSent) {
				response.destroy();
			} else {
				response.writeHead(500, { "content-type": "application/json", connection: "close" });
				response.end(JSON.stringify({ error: { message: String(error) } }));
			}
		});
	});

	async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const path = request.url?.split("?")[0];
		if (llamaModels.length > 0 && request.method === "GET" && (path === "/models" || path === "/props")) {
			response.writeHead(200, { "content-type": "application/json", connection: "close" });
			response.end(
				JSON.stringify(
					path === "/models"
						? {
								data: llamaModels.map((id) => ({
									id,
									status: { value: "loaded" },
									architecture: { input_modalities: ["text", "image"] },
								})),
							}
						: {},
				),
			);
			return;
		}
		if (request.method !== "POST" || path !== "/v1/chat/completions") {
			response.writeHead(404, { connection: "close" }).end();
			return;
		}
		request.setEncoding("utf8");
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const body = JSON.parse(raw) as FixtureRequest["body"];
		const captured: FixtureRequest = { body, receivedAt: performance.now() };
		requests.push(captured);
		const reply = await plan(captured);
		if (reply.delayMs !== undefined) await setTimeout(reply.delayMs);
		captured.respondedAt = performance.now();
		if (reply.status !== undefined) {
			response.writeHead(reply.status, { "content-type": "application/json", connection: "close" });
			response.end(JSON.stringify({ error: { message: "Fixture provider error" } }));
			return;
		}
		sendCompletion(response, body.model, requests.indexOf(captured), reply);
	}

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.removeListener("error", reject);
			resolve();
		});
	});
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("No TCP address for fixture provider");
	return {
		baseUrl: `http://127.0.0.1:${address.port}/v1`,
		requests,
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
				server.closeAllConnections();
			}),
	};
}

export async function writeFixtureModelConfig(
	agentDir: string,
	baseUrl: string,
	modelIds: readonly string[] = ["fixture-vlm"],
): Promise<void> {
	await mkdir(agentDir, { recursive: true });
	await writeFile(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fixture: {
					baseUrl,
					api: "openai-completions",
					apiKey: "fixture-key",
					models: modelIds.map((id) => ({
						id,
						name: id,
						input: ["text", "image"],
						reasoning: true,
						contextWindow: 32768,
						maxTokens: 8192,
					})),
				},
			},
		}),
	);
}
function sendCompletion(response: ServerResponse, model: string, requestIndex: number, reply: FixtureReply): void {
	response.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
	const send = (choices: unknown[], usage?: Record<string, unknown>) => {
		const chunk = {
			id: `chatcmpl-fixture-${requestIndex}`,
			object: "chat.completion.chunk",
			created: 1700000000,
			model,
			choices,
			usage,
		};
		response.write(`data: ${JSON.stringify(chunk)}\n\n`);
	};

	send([{ index: 0, delta: { role: "assistant", content: reply.text, reasoning_content: reply.reasoningText } }]);
	if (reply.toolCalls) {
		send([
			{
				index: 0,
				delta: {
					tool_calls: reply.toolCalls.map((call, index) => ({
						index,
						id: `call_fixture_${requestIndex}_${index}`,
						type: "function",
						function: { name: call.name, arguments: JSON.stringify(call.arguments) },
					})),
				},
			},
		]);
	}
	send([
		{ index: 0, delta: {}, finish_reason: reply.finishReason ?? (reply.toolCalls?.length ? "tool_calls" : "stop") },
	]);
	send([], {
		prompt_tokens: 19,
		completion_tokens: 11,
		total_tokens: 30,
		...(reply.reasoningTokens === undefined
			? {}
			: { completion_tokens_details: { reasoning_tokens: reply.reasoningTokens } }),
	});
	response.end("data: [DONE]\n\n");
}
