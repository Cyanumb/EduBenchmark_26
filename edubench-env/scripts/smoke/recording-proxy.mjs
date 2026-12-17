// Records every OpenAI-compatible request that reaches a local llama-server, then forwards it.
// Used to prove what actually went over the wire (for example that image bytes were attached)
// without changing the response.
//
// Usage: node edubench-env/scripts/smoke/recording-proxy.mjs --listen 19201 --upstream http://127.0.0.1:19102 --log edubench-env/logs/wire.jsonl

import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	options: { listen: { type: "string" }, upstream: { type: "string" }, log: { type: "string" } },
});
if (!values.listen || !values.upstream || !values.log) throw new Error("Use --listen <port> --upstream <url> --log <file>");
const upstream = values.upstream.replace(/\/$/, "");

const server = createServer(async (request, response) => {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	const raw = Buffer.concat(chunks);
	const record = { at: new Date().toISOString(), method: request.method, path: request.url };
	if (raw.length > 0) {
		try {
			record.body = JSON.parse(raw.toString("utf8"));
		} catch {
			record.body = { unparsedBytes: raw.length };
		}
	}
	appendFileSync(values.log, JSON.stringify(record) + "\n");

	const headers = { ...request.headers };
	delete headers.host;
	delete headers["content-length"];
	let body;
	try {
		body = await fetch(upstream + request.url, {
			method: request.method,
			headers,
			body: raw.length > 0 ? raw : undefined,
		});
	} catch (error) {
		response.writeHead(502, { "content-type": "application/json" });
		response.end(JSON.stringify({ error: String(error) }));
		return;
	}
	response.writeHead(body.status, {
		"content-type": body.headers.get("content-type") ?? "application/json",
		"cache-control": "no-cache",
	});
	if (!body.body) {
		response.end();
		return;
	}
	for await (const chunk of body.body) response.write(chunk);
	response.end();
});

server.listen(Number(values.listen), "127.0.0.1", () => {
	console.log(`recording proxy on http://127.0.0.1:${values.listen} -> ${upstream}, log ${values.log}`);
});
