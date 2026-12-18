/** Direct OpenAI-compatible HTTP client with no SDK retries and full raw response retention. */

import { isPlainObject } from "./normalization.ts";
import type { CompletionRequestBody, ParsedCompletion } from "./types.ts";

export type CompletionCallResult =
	| {
			readonly status: "response";
			readonly http_status: number;
			readonly duration_ms: number;
			readonly completion: ParsedCompletion;
	  }
	| {
			readonly status: "transient_error";
			readonly http_status: number | null;
			readonly duration_ms: number;
			readonly raw_text: string | null;
			readonly error: string;
	  }
	| {
			readonly status: "fatal_error";
			readonly http_status: number;
			readonly duration_ms: number;
			readonly raw_text: string;
			readonly error: string;
	  };

export type CallCompletionInput = {
	readonly baseUrl: string;
	readonly apiKey: string | null;
	readonly body: CompletionRequestBody;
	readonly timeoutMs: number;
};

function completionUrl(baseUrl: string): string {
	const trimmed = baseUrl.replace(/\/+$/u, "");
	return `${trimmed}/chat/completions`;
}

export function parseCompletionResponse(json: unknown): ParsedCompletion | string {
	if (!isPlainObject(json)) return "response body is not a JSON object";
	const choices = json.choices;
	if (!Array.isArray(choices) || choices.length === 0 || !isPlainObject(choices[0])) {
		return "response has no choices[0]";
	}
	const choice = choices[0];
	const message = choice.message;
	if (!isPlainObject(message)) return "response choice has no message object";
	const finishReason = typeof choice.finish_reason === "string" ? choice.finish_reason : "stop";
	let content = "";
	if (typeof message.content === "string") content = message.content;
	else if (message.content !== null && message.content !== undefined) return "response content is not a string";
	let reasoningContent: string | null = null;
	if (typeof message.reasoning_content === "string") reasoningContent = message.reasoning_content;
	else if (typeof message.reasoning === "string") reasoningContent = message.reasoning;
	const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
	return {
		finishReason,
		content,
		reasoningContent,
		toolCalls,
		usage: json.usage ?? null,
		systemFingerprint: typeof json.system_fingerprint === "string" ? json.system_fingerprint : null,
		raw: json,
	};
}

/**
 * Sends exactly one physical chat-completions request. Transport retries are decided by the caller,
 * never by an SDK; the HTTP request body is sent verbatim.
 */
export async function callCompletion(input: CallCompletionInput): Promise<CompletionCallResult> {
	const started = performance.now();
	const headers: Record<string, string> = {
		"content-type": "application/json",
		accept: "application/json",
	};
	if (input.apiKey) headers.authorization = `Bearer ${input.apiKey}`;
	let response: Response;
	try {
		response = await fetch(completionUrl(input.baseUrl), {
			method: "POST",
			headers,
			body: JSON.stringify(input.body),
			redirect: "manual",
			signal: AbortSignal.timeout(input.timeoutMs),
		});
	} catch (error) {
		const duration = Math.round(performance.now() - started);
		const message = error instanceof Error ? error.message : String(error);
		const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
		return {
			status: "transient_error",
			http_status: null,
			duration_ms: duration,
			raw_text: null,
			error: isTimeout ? "request timed out" : `transport error: ${message}`,
		};
	}
	if (response.status !== 200) {
		let rawText: string | null = null;
		let readError: string | null = null;
		try {
			rawText = await response.text();
		} catch (error) {
			readError = error instanceof Error ? error.message : String(error);
		}
		const duration = Math.round(performance.now() - started);
		// Classify by HTTP status before reading the error body: a 4xx remains fatal even if its body is unreadable.
		const transient = response.status === 408 || response.status === 429 || response.status >= 500;
		if (transient) {
			return {
				status: "transient_error",
				http_status: response.status,
				duration_ms: duration,
				raw_text: rawText,
				error: `HTTP ${response.status}${readError === null ? "" : " (response body unreadable)"}`,
			};
		}
		return {
			status: "fatal_error",
			http_status: response.status,
			duration_ms: duration,
			raw_text: rawText ?? "",
			error: `HTTP ${response.status}${readError === null ? "" : " (response body unreadable)"}`,
		};
	}
	let rawText: string;
	try {
		rawText = await response.text();
	} catch (error) {
		const duration = Math.round(performance.now() - started);
		return {
			status: "transient_error",
			http_status: response.status,
			duration_ms: duration,
			raw_text: null,
			error: `response read error: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
	const duration = Math.round(performance.now() - started);
	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawText) as unknown;
	} catch {
		return {
			status: "transient_error",
			http_status: response.status,
			duration_ms: duration,
			raw_text: rawText,
			error: "bad response: invalid JSON body",
		};
	}
	const completion = parseCompletionResponse(parsedJson);
	if (typeof completion === "string") {
		return {
			status: "transient_error",
			http_status: response.status,
			duration_ms: duration,
			raw_text: rawText,
			error: `bad response: ${completion}`,
		};
	}
	return { status: "response", http_status: response.status, duration_ms: duration, completion };
}
