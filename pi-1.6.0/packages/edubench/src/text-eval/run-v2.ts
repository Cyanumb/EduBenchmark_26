/**
 * text-run-v3 runner: streaming Phase A, deterministic D, optional constrained Phase B and V gate.
 * Independent R3/reinference is disabled; every attempt is event-sourced before the physical call.
 */

import { setTimeout as delay } from "node:timers/promises";
import { callCompletionStream, type StreamingCallResult } from "./client.ts";
import { TextRunFatalError } from "./errors.ts";
import { sha256Hex } from "./normalization.ts";
import { deriveSeed, requestSha256 } from "./prompts.ts";
import {
	buildAPromptMessages,
	buildPhaseBMessages,
	buildV2ARequestBody,
	buildV2BRequestBody,
	phaseBBudget,
} from "./prompts-v2.ts";
import {
	analyzeCompletionV8,
	parsePhaseBSubmission,
	type RecoveryOutcomeV8,
	verifyPhaseBSubmission,
} from "./recovery-v8.ts";
import type { RunStore } from "./storage.ts";
import { StorageError } from "./storage.ts";
import type {
	AnomalyReason,
	BlindQuestion,
	CollectionStage,
	CompletionRequestBody,
	ParsedCompletion,
	RecoveryKind,
	RequestIntentEvent,
	RequestResultEvent,
	TerminalState,
} from "./types.ts";

export type RunV2Options = {
	readonly baseUrl: string;
	readonly apiKey: string | null;
	readonly concurrency: number;
	readonly onProgress?: (update: {
		readonly completed: number;
		readonly pending: number;
		readonly questionId: string;
	}) => void;
	readonly onRequestStart?: (info: {
		readonly questionId: string;
		readonly attemptId: string;
		readonly monoMs: number;
	}) => void;
	readonly onRequestFinished?: (info: {
		readonly questionId: string;
		readonly attemptId: string;
		readonly monoMs: number;
	}) => void;
};

type AttemptViewV2 = {
	readonly intent: RequestIntentEvent;
	readonly result: RequestResultEvent;
};

function anomalyTerminalV2(input: {
	readonly questionId: string;
	readonly reason: AnomalyReason;
	readonly attempted: boolean;
	readonly source: string;
	readonly stage: TerminalState["stage"];
	readonly attemptsUsed: number;
	readonly recoveryKind: RecoveryKind;
}): TerminalState {
	return {
		question_id: input.questionId,
		outcome: "anomaly",
		prediction: null,
		anomaly_reason: input.reason,
		attempted: input.attempted,
		source: input.source,
		stage: input.stage,
		attempts_used: input.attemptsUsed,
		collection_stage: "FINAL",
		recovery_kind: input.recoveryKind,
	};
}

function validTerminalV2(input: {
	readonly questionId: string;
	readonly prediction: readonly string[];
	readonly source: string;
	readonly stage: TerminalState["stage"];
	readonly attemptsUsed: number;
	readonly recoveryKind: RecoveryKind;
}): TerminalState {
	return {
		question_id: input.questionId,
		outcome: "valid",
		prediction: [...input.prediction],
		anomaly_reason: null,
		attempted: true,
		source: input.source,
		stage: input.stage,
		attempts_used: input.attemptsUsed,
		collection_stage: "FINAL",
		recovery_kind: input.recoveryKind,
	};
}

function outcomeDetail(outcome: RecoveryOutcomeV8): Record<string, unknown> {
	if (outcome.status === "valid") {
		return {
			status: outcome.status,
			source: outcome.source,
			channel: outcome.channel,
			rules: outcome.rules,
			legacy_preserved: outcome.legacyPreserved,
			evidence: outcome.evidence.slice(0, 6).map((e) => ({
				channel: e.channel,
				source: e.source,
				span: e.span,
				line: e.line,
				rules: e.rules,
				excerpt: e.excerpt,
			})),
		};
	}
	if (outcome.status === "needs_reformat") {
		return {
			status: outcome.status,
			detail: outcome.detail,
			candidate: {
				kind: outcome.candidate.kind,
				channel: outcome.candidate.channel,
				span: outcome.candidate.span,
				line: outcome.candidate.line,
				candidate_keys: outcome.candidate.candidateKeys,
				candidate_values: outcome.candidate.candidateValues,
				fragment_excerpt: outcome.candidate.fragment.slice(0, 240),
			},
			evidence: outcome.evidence.slice(0, 4).map((e) => ({
				channel: e.channel,
				source: e.source,
				span: e.span,
				line: e.line,
				rules: e.rules,
				excerpt: e.excerpt,
			})),
		};
	}
	return {
		status: outcome.status,
		detail: outcome.detail,
		evidence: outcome.evidence.slice(0, 6).map((e) => ({
			channel: e.channel,
			source: e.source,
			span: e.span,
			line: e.line,
			rules: e.rules,
			excerpt: e.excerpt,
		})),
	};
}

function anomalyFromOutcomeV2(
	outcome: Exclude<RecoveryOutcomeV8, { readonly status: "valid" } | { readonly status: "needs_reformat" }>,
	extra: {
		readonly recoveryKind: RecoveryKind;
		readonly stage: TerminalState["stage"];
		readonly attemptsUsed: number;
		readonly preferRequestFailed?: boolean;
	},
): { readonly reason: AnomalyReason; readonly source: string } {
	if (extra.preferRequestFailed) {
		return { reason: "request_failed", source: "v2_stream_partial_interrupted" };
	}
	switch (outcome.status) {
		case "invalid_format":
			return { reason: "invalid_format", source: "v2_d_invalid_format" };
		case "missing_prediction":
			return { reason: "missing_prediction", source: "v2_d_missing_prediction" };
		case "conflict":
			return { reason: "parse_error", source: "v2_d_conflict" };
		case "truncated":
			return { reason: "parse_error", source: "v2_d_truncated" };
		case "protocol_loss":
			return { reason: "parse_error", source: "v2_d_protocol_loss" };
		case "parse_error":
			return { reason: "parse_error", source: "v2_d_parse_error" };
	}
}

async function loadAttemptsV2(questionId: string, store: RunStore): Promise<AttemptViewV2[]> {
	const events = store.eventsFor(questionId);
	const intents = new Map<string, RequestIntentEvent>();
	const results = new Map<string, RequestResultEvent>();
	const ordered: RequestIntentEvent[] = [];
	for (const event of events) {
		if (event.type === "request_intent") {
			intents.set(event.attempt_id, event);
			ordered.push(event);
		} else if (event.type === "request_result") {
			results.set(event.attempt_id, event);
		}
	}
	for (const intent of ordered) {
		if (results.has(intent.attempt_id)) continue;
		const stage: CollectionStage = intent.base_phase === "b_submit" ? "B" : "A";
		const result = store.appendResult({
			question_id: questionId,
			attempt_id: intent.attempt_id,
			phase: intent.phase,
			base_phase: intent.base_phase,
			status: "interrupted",
			http_status: null,
			duration_ms: 0,
			error: "unresolved v2 request intent recovered on resume",
			collection_stage: stage,
			recovery_kind: "none",
		});
		results.set(intent.attempt_id, result);
		store.appendDecision({
			question_id: questionId,
			attempt_id: intent.attempt_id,
			stage: stage,
			action: "recover_unresolved_intent",
			outcome: "interrupted",
			source: null,
			detail: { phase: intent.phase, base_phase: intent.base_phase },
			collection_stage: stage,
			recovery_kind: "none",
		});
	}
	return ordered.map((intent) => {
		const result = results.get(intent.attempt_id);
		if (!result) throw new StorageError(`Missing v2 result for attempt ${intent.attempt_id}`);
		return { intent, result };
	});
}

function isRetryEligibleTransport(result: RequestResultEvent): boolean {
	return result.status === "transport_error" && result.http_status === null && result.response === undefined;
}

function buildV2RequestBodyForAttempt(input: {
	readonly question: BlindQuestion;
	readonly store: RunStore;
	readonly pendingAction: "a_solve" | "b_submit";
	readonly aCompletion: ParsedCompletion | null;
	readonly aOutcome: RecoveryOutcomeV8 | null;
}): { readonly body: CompletionRequestBody; readonly seed: number } {
	const seed = deriveSeed(input.question.id);
	if (input.pendingAction === "a_solve") {
		return {
			seed,
			body: buildV2ARequestBody({
				model_id: input.store.protocol.model_id,
				thinking: input.store.protocol.thinking,
				decoding: input.store.protocol.decoding,
				messages: buildAPromptMessages(input.question),
				seed,
			}),
		};
	}
	if (!input.aCompletion || !input.aOutcome || input.aOutcome.status !== "needs_reformat") {
		throw new StorageError("v2 B request requires a stored Phase A completion and D candidate");
	}
	const messages = buildPhaseBMessages({
		question: input.question,
		reasoningContent: input.aCompletion.reasoningContent,
		content: input.aCompletion.content,
	});
	return {
		seed,
		body: buildV2BRequestBody({
			model_id: input.store.protocol.model_id,
			question: input.question,
			messages,
			seed,
			maxTokens: phaseBBudget(input.question, input.store.protocol.phase_b_max_tokens ?? 128),
		}),
	};
}

async function sendAttemptV2(input: {
	readonly question: BlindQuestion;
	readonly store: RunStore;
	readonly options: RunV2Options;
	readonly pendingAction: "a_solve" | "b_submit";
	readonly isRetry: boolean;
	readonly retryOf: string | null;
	readonly attemptNo: number;
	readonly aCompletion: ParsedCompletion | null;
	readonly aOutcome: RecoveryOutcomeV8 | null;
}): Promise<AttemptViewV2> {
	const { question, store, options, pendingAction, isRetry, retryOf, attemptNo } = input;
	const request = buildV2RequestBodyForAttempt({
		question,
		store,
		pendingAction,
		aCompletion: input.aCompletion,
		aOutcome: input.aOutcome,
	});
	const attemptId = `${sha256Hex(question.id).slice(0, 12)}-a${attemptNo}`;
	const stage: CollectionStage = pendingAction === "b_submit" ? "B" : "A";
	const baseRecoveryKind: RecoveryKind = isRetry
		? "transport_retry"
		: pendingAction === "b_submit"
			? "constrained_submit"
			: "none";
	const intent = store.appendIntent({
		question_id: question.id,
		attempt_id: attemptId,
		attempt_no: attemptNo,
		phase: isRetry ? "t_retry" : pendingAction,
		base_phase: pendingAction,
		retry_of: isRetry ? retryOf : null,
		seed: request.seed,
		enable_thinking: pendingAction === "a_solve" && store.protocol.thinking === "high",
		request_sha256: requestSha256(request.body),
		request: request.body,
		collection_stage: stage,
		recovery_kind: baseRecoveryKind,
	});
	const idleTimeoutMs = store.protocol.idle_timeout_ms ?? 15_000;
	const totalTimeoutMs = store.protocol.timeout_ms;
	options.onRequestStart?.({ questionId: question.id, attemptId, monoMs: performance.now() });
	let streamResult: StreamingCallResult;
	try {
		streamResult = await callCompletionStream({
			baseUrl: options.baseUrl,
			apiKey: options.apiKey,
			body: request.body,
			idleTimeoutMs,
			totalTimeoutMs,
			onChunk: (event) => {
				store.appendStreamRecord(attemptId, event);
			},
		});
	} finally {
		options.onRequestFinished?.({ questionId: question.id, attemptId, monoMs: performance.now() });
	}
	let result: RequestResultEvent;
	if (streamResult.status === "response") {
		result = store.appendResult({
			question_id: question.id,
			attempt_id: attemptId,
			phase: intent.phase,
			base_phase: intent.base_phase,
			status: "response",
			http_status: streamResult.http_status,
			duration_ms: streamResult.duration_ms,
			response: streamResult.completion,
			partial: streamResult.partial,
			stream_meta: streamResult.meta,
			...(streamResult.error === undefined ? {} : { error: streamResult.error }),
			collection_stage: stage,
			recovery_kind: baseRecoveryKind,
		});
	} else if (streamResult.status === "fatal_error") {
		result = store.appendResult({
			question_id: question.id,
			attempt_id: attemptId,
			phase: intent.phase,
			base_phase: intent.base_phase,
			status: "fatal_error",
			http_status: streamResult.http_status,
			duration_ms: streamResult.duration_ms,
			raw_text: streamResult.raw_text,
			error: streamResult.error,
			collection_stage: stage,
			recovery_kind: baseRecoveryKind,
		});
	} else if (streamResult.completion !== null && streamResult.partial) {
		// Stream stalled/timed out after receiving tokens: persist the partial completion under a
		// response result with partial=true and the timeout reason, so D can inspect it and sealing
		// covers the retained prefix. The terminal validator allows request_failed when all
		// responses for the question are partial/technical only.
		result = store.appendResult({
			question_id: question.id,
			attempt_id: attemptId,
			phase: intent.phase,
			base_phase: intent.base_phase,
			status: "response",
			http_status: streamResult.http_status,
			duration_ms: streamResult.duration_ms,
			response: streamResult.completion,
			partial: true,
			stream_meta: streamResult.meta,
			error: streamResult.error,
			collection_stage: stage,
			recovery_kind: baseRecoveryKind,
		});
	} else {
		const status =
			streamResult.http_status === null
				? "transport_error"
				: streamResult.http_status === 200
					? "bad_response"
					: "http_error";
		result = store.appendResult({
			question_id: question.id,
			attempt_id: attemptId,
			phase: intent.phase,
			base_phase: intent.base_phase,
			status,
			http_status: streamResult.http_status,
			duration_ms: streamResult.duration_ms,
			raw_text: streamResult.raw_text ?? undefined,
			error: streamResult.error,
			stream_meta: streamResult.meta,
			collection_stage: stage,
			recovery_kind: baseRecoveryKind,
		});
	}
	return { intent, result };
}

/**
 * Runs one v2 question: streaming A -> D -> (optional, once) B -> V. Never reschedules R3/reinference,
 * never sends more than protocol.max_requests_per_question physical attempts, and replays saved events
 * without resending an existing attempt.
 */
export async function runQuestionV2(
	question: BlindQuestion,
	store: RunStore,
	options: RunV2Options,
): Promise<TerminalState> {
	const existingTerminal = store.terminals.get(question.id);
	if (existingTerminal) return existingTerminal;
	if (store.protocol.phase_b_enabled === undefined) {
		throw new StorageError("v2 protocol is missing phase_b_enabled");
	}
	const attempts = await loadAttemptsV2(question.id, store);
	const maxRequests = store.protocol.max_requests_per_question;
	const phaseBEnabled = store.protocol.phase_b_enabled === true;
	let cursor = 0;
	let attemptsUsed = 0;
	let pendingAction: "a_solve" | "b_submit" = "a_solve";
	let isRetry = false;
	let retryOf: string | null = null;
	let aCompletion: ParsedCompletion | null = null;
	let aOutcome: RecoveryOutcomeV8 | null = null;
	let bAttempted = false;
	let aPartial = false;
	const retriedPhases = new Set<"a_solve" | "b_submit">();
	let terminal: TerminalState | null = null;
	const decision = (input: {
		readonly attemptId: string | null;
		readonly stage: "A" | "D" | "B" | "V" | "FINAL";
		readonly action: string;
		readonly outcome: string | null;
		readonly source: string | null;
		readonly detail?: unknown;
		readonly stageForEvent: CollectionStage;
		readonly recoveryKind: RecoveryKind;
	}): void => {
		store.appendDecision({
			question_id: question.id,
			attempt_id: input.attemptId,
			stage: input.stage,
			action: input.action,
			outcome: input.outcome,
			source: input.source,
			...(input.detail === undefined ? {} : { detail: input.detail }),
			collection_stage: input.stageForEvent,
			recovery_kind: input.recoveryKind,
		});
	};
	const finalizeAnomalyFromA = (input: {
		readonly outcome: RecoveryOutcomeV8;
		readonly stage: TerminalState["stage"];
		readonly recoveryKind: RecoveryKind;
		readonly sourceOverride?: string;
		readonly reasonOverride?: AnomalyReason;
		readonly preferRequestFailed?: boolean;
	}): TerminalState => {
		if (input.outcome.status === "valid") {
			throw new StorageError("Cannot finalize anomaly from valid v2 D outcome");
		}
		let reason: AnomalyReason;
		let source: string;
		if (input.reasonOverride !== undefined) {
			reason = input.reasonOverride;
			source = input.sourceOverride ?? "v2_final_anomaly";
		} else if (input.outcome.status === "needs_reformat") {
			reason = input.preferRequestFailed ? "request_failed" : "parse_error";
			source =
				input.sourceOverride ??
				(input.preferRequestFailed ? "v2_stream_partial_interrupted" : "v2_d_needs_reformat");
		} else {
			const mapped = anomalyFromOutcomeV2(input.outcome, {
				recoveryKind: input.recoveryKind,
				stage: input.stage,
				attemptsUsed,
				preferRequestFailed: input.preferRequestFailed,
			});
			reason = mapped.reason;
			source = input.sourceOverride ?? mapped.source;
		}
		decision({
			attemptId: null,
			stage: "FINAL",
			action: "terminal_anomaly",
			outcome: input.outcome.status,
			source,
			detail: { ...outcomeDetail(input.outcome), reason },
			stageForEvent: "FINAL",
			recoveryKind: input.recoveryKind,
		});
		return anomalyTerminalV2({
			questionId: question.id,
			reason,
			attempted: attemptsUsed > 0,
			source,
			stage: input.stage,
			attemptsUsed,
			recoveryKind: input.recoveryKind,
		});
	};

	while (terminal === null) {
		let attempt: AttemptViewV2 | undefined;
		const existing = attempts[cursor];
		if (existing) {
			if (existing.intent.base_phase !== pendingAction) {
				throw new StorageError("Saved v2 event log does not match the deterministic A/B state machine");
			}
			const retryAttempt = existing.intent.phase === "t_retry";
			if (retryAttempt !== isRetry) {
				throw new StorageError("Saved v2 retry phase does not match the deterministic state machine");
			}
			if (isRetry && existing.intent.retry_of !== retryOf) {
				throw new StorageError("Saved v2 retry_of link does not match the deterministic state machine");
			}
			cursor++;
			attemptsUsed++;
			attempt = existing;
			if (attempt.result.status === "fatal_error") {
				throw new TextRunFatalError(
					`Saved fatal request error (${attempt.result.error ?? "unknown"})`,
					attempt.result.http_status,
				);
			}
		} else {
			if (attemptsUsed >= maxRequests) {
				decision({
					attemptId: null,
					stage: "FINAL",
					action: "budget_exhausted",
					outcome: null,
					source: null,
					detail: { attemptsUsed },
					stageForEvent: "FINAL",
					recoveryKind: isRetry ? "transport_retry" : "none",
				});
				if (aCompletion === null || aOutcome === null) {
					terminal = anomalyTerminalV2({
						questionId: question.id,
						reason: "request_failed",
						attempted: attemptsUsed > 0,
						source: "v2_request_budget_exhausted",
						stage: "none",
						attemptsUsed,
						recoveryKind: isRetry ? "transport_retry" : "none",
					});
				} else {
					terminal = finalizeAnomalyFromA({
						outcome: aOutcome,
						stage: pendingAction === "b_submit" ? "B" : "A",
						recoveryKind: isRetry ? "transport_retry" : "none",
						preferRequestFailed: aPartial,
					});
				}
				break;
			}
			if (isRetry && store.protocol.retry_backoff_ms > 0) {
				await delay(Math.min(store.protocol.retry_backoff_ms * 2 ** Math.max(0, attemptsUsed), 4000));
			}
			attempt = await sendAttemptV2({
				question,
				store,
				options,
				pendingAction,
				isRetry,
				retryOf,
				attemptNo: attemptsUsed + 1,
				aCompletion,
				aOutcome,
			});
			attemptsUsed++;
			if (attempt.result.status === "fatal_error") {
				throw new TextRunFatalError(
					`Provider rejected the request as fatal (${attempt.result.http_status ?? "?"}): ${attempt.result.error ?? ""}`,
					attempt.result.http_status,
				);
			}
		}

		const result = attempt.result;
		const stageLetter: CollectionStage = pendingAction === "b_submit" ? "B" : "A";
		const isPartialResponse = result.status === "response" && result.partial === true;
		if (result.status !== "response") {
			// Transport/protocol failures. T retry is allowed only once per base phase and only when
			// the request definitely produced no response (pre-response transport failure).
			decision({
				attemptId: attempt.intent.attempt_id,
				stage: pendingAction === "b_submit" ? "B" : "A",
				action: "transient_failure",
				outcome: result.status,
				source: null,
				detail: { error: result.error ?? null, http_status: result.http_status },
				stageForEvent: stageLetter,
				recoveryKind: isRetry ? "transport_retry" : "none",
			});
			const canRetry =
				!isRetry &&
				!retriedPhases.has(pendingAction) &&
				attemptsUsed < maxRequests &&
				isRetryEligibleTransport(result);
			if (canRetry) {
				retriedPhases.add(pendingAction);
				isRetry = true;
				retryOf = attempt.intent.attempt_id;
				continue;
			}
			if (aCompletion === null || aOutcome === null) {
				const partialRetained = result.response ?? null;
				if (partialRetained && result.partial === true) {
					aCompletion = partialRetained;
					aOutcome = analyzeCompletionV8(question, partialRetained);
					aPartial = true;
					if (aOutcome.status === "valid") {
						terminal = validTerminalV2({
							questionId: question.id,
							prediction: aOutcome.prediction,
							source: aOutcome.source,
							stage: "D",
							attemptsUsed,
							recoveryKind: "deterministic",
						});
						break;
					}
				}
				terminal = anomalyTerminalV2({
					questionId: question.id,
					reason: "request_failed",
					attempted: attemptsUsed > 0,
					source: "v2_request_failed_no_response",
					stage: "none",
					attemptsUsed,
					recoveryKind: isRetry ? "transport_retry" : "none",
				});
			} else {
				// A completed visibly, but B had a transport failure. Use A's deterministic anomaly.
				isRetry = false;
				retryOf = null;
				terminal = finalizeAnomalyFromA({
					outcome: aOutcome,
					stage: "B",
					recoveryKind: "transport_retry",
					sourceOverride: "v2_phase_b_transport_failed",
					reasonOverride: "parse_error",
				});
			}
			break;
		}

		const completion = result.response;
		if (!completion) throw new StorageError("v2 response result is missing completion");
		if (pendingAction === "a_solve") {
			isRetry = false;
			retryOf = null;
			aCompletion = completion;
			aPartial = isPartialResponse;
			aOutcome = analyzeCompletionV8(question, completion);
			decision({
				attemptId: attempt.intent.attempt_id,
				stage: "D",
				action: "deterministic_collect",
				outcome: aOutcome.status,
				source: aOutcome.status === "valid" ? aOutcome.source : null,
				detail: {
					...outcomeDetail(aOutcome),
					partial: isPartialResponse,
					finish_reason: completion.finishReason,
					stream_meta: result.stream_meta ?? null,
				},
				stageForEvent: "D",
				recoveryKind: "deterministic",
			});
			if (aOutcome.status === "valid") {
				terminal = validTerminalV2({
					questionId: question.id,
					prediction: aOutcome.prediction,
					source: aOutcome.source,
					stage: "D",
					attemptsUsed,
					recoveryKind: "deterministic",
				});
				break;
			}
			const canPhaseB =
				aOutcome.status === "needs_reformat" &&
				phaseBEnabled &&
				!bAttempted &&
				attemptsUsed < maxRequests &&
				!isPartialResponse;
			if (canPhaseB && aOutcome.status === "needs_reformat") {
				decision({
					attemptId: attempt.intent.attempt_id,
					stage: "D",
					action: "schedule_phase_b",
					outcome: "needs_reformat",
					source: null,
					detail: {
						candidate_kind: aOutcome.candidate.kind,
						candidate_channel: aOutcome.candidate.channel,
						candidate_keys: aOutcome.candidate.candidateKeys,
						candidate_values: aOutcome.candidate.candidateValues,
					},
					stageForEvent: "D",
					recoveryKind: "constrained_submit",
				});
				pendingAction = "b_submit";
				isRetry = false;
				retryOf = null;
				continue;
			}
			terminal = finalizeAnomalyFromA({
				outcome: aOutcome,
				stage: "D",
				recoveryKind: isPartialResponse ? "none" : "deterministic",
				...(isPartialResponse
					? { reasonOverride: "request_failed" as const, sourceOverride: "v2_stream_partial_interrupted" }
					: {}),
			});
			break;
		}

		// Phase B response: parse -> V -> terminal. B is attempted at most once.
		bAttempted = true;
		if (!aCompletion || !aOutcome || aOutcome.status !== "needs_reformat") {
			throw new StorageError("v2 Phase B response exists without a D candidate from Phase A");
		}
		const previousIsRetry = isRetry;
		isRetry = false;
		retryOf = null;
		const parsedB = parsePhaseBSubmission(question, completion.content);
		decision({
			attemptId: attempt.intent.attempt_id,
			stage: "B",
			action: "parse_phase_b",
			outcome: parsedB.kind === "prediction" ? "prediction" : parsedB.kind,
			source: null,
			detail:
				parsedB.kind === "invalid"
					? { detail: parsedB.detail }
					: { prediction: parsedB.kind === "prediction" ? parsedB.prediction : null },
			stageForEvent: "B",
			recoveryKind: "constrained_submit",
		});
		if (parsedB.kind === "prediction") {
			const verified = verifyPhaseBSubmission({
				question,
				phaseA: aCompletion,
				dOutcome: aOutcome,
				submission: parsedB,
			});
			decision({
				attemptId: attempt.intent.attempt_id,
				stage: "V",
				action: "verify_phase_b",
				outcome: verified.status,
				source: verified.status === "accepted" ? "v2_phase_b_verified" : null,
				detail:
					verified.status === "accepted"
						? { gate: verified.gate, prediction: verified.prediction }
						: { detail: verified.detail },
				stageForEvent: "V",
				recoveryKind: "constrained_submit",
			});
			if (verified.status === "accepted") {
				terminal = validTerminalV2({
					questionId: question.id,
					prediction: verified.prediction,
					source: "v2_phase_b_verified",
					stage: "V",
					attemptsUsed,
					recoveryKind: "constrained_submit",
				});
			} else {
				decision({
					attemptId: null,
					stage: "FINAL",
					action: "terminal_anomaly",
					outcome: verified.status,
					source: "v2_phase_b_v_rejected",
					detail: { detail: verified.detail },
					stageForEvent: "FINAL",
					recoveryKind: "constrained_submit",
				});
				terminal = anomalyTerminalV2({
					questionId: question.id,
					reason: "parse_error",
					attempted: true,
					source: "v2_phase_b_v_rejected",
					stage: "V",
					attemptsUsed,
					recoveryKind: "constrained_submit",
				});
			}
			break;
		}
		if (parsedB.kind === "undetermined") {
			decision({
				attemptId: null,
				stage: "FINAL",
				action: "terminal_anomaly",
				outcome: "undetermined",
				source: "v2_phase_b_undetermined",
				detail: { detail: parsedB.detail, d_detail: aOutcome.detail },
				stageForEvent: "FINAL",
				recoveryKind: "constrained_submit",
			});
			terminal = anomalyTerminalV2({
				questionId: question.id,
				reason: "parse_error",
				attempted: true,
				source: "v2_phase_b_undetermined",
				stage: "B",
				attemptsUsed,
				recoveryKind: "constrained_submit",
			});
			break;
		}
		decision({
			attemptId: null,
			stage: "FINAL",
			action: "terminal_anomaly",
			outcome: "invalid_format",
			source: "v2_phase_b_invalid_format",
			detail: { detail: parsedB.detail, previous_transport_retry: previousIsRetry },
			stageForEvent: "FINAL",
			recoveryKind: "constrained_submit",
		});
		terminal = anomalyTerminalV2({
			questionId: question.id,
			reason: "invalid_format",
			attempted: true,
			source: "v2_phase_b_invalid_format",
			stage: "B",
			attemptsUsed,
			recoveryKind: "constrained_submit",
		});
		break;
	}
	if (cursor < attempts.length) {
		throw new StorageError("Saved v2 event log contains attempts after the terminal decision");
	}
	if (!terminal) throw new StorageError("v2 runner reached no terminal state");
	await store.writeTerminal(terminal);
	return terminal;
}
