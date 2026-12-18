/** Deterministic R1 recovery, R2 fragment extraction/verification and response analysis (text-recover-v1). */

import { isPlainObject, normalizeChoiceLabel, normalizeWidthTrim } from "./normalization.ts";
import { SUBMIT_ANSWER_TOOL_NAME } from "./prompts.ts";
import type { AnomalyReason, BlindQuestion, ParsedCompletion } from "./types.ts";

export type CandidateResult =
	| { readonly kind: "valid"; readonly prediction: readonly string[]; readonly raw: unknown }
	| { readonly kind: "invalid_format"; readonly detail: string; readonly raw?: unknown }
	| { readonly kind: "missing_prediction"; readonly detail: string }
	| { readonly kind: "parse_error"; readonly detail: string }
	| { readonly kind: "conflict"; readonly detail: string }
	| { readonly kind: "needs_reformat"; readonly fragment: RepairFragment };

export type RepairFragment = {
	readonly kind: "choice_tokens" | "fill_value";
	readonly raw: string;
	readonly expectedValues: readonly string[];
	readonly sourceLine: string;
};

export type RecoveryOutcome =
	| {
			readonly status: "valid";
			readonly prediction: readonly string[];
			readonly source: string;
			readonly rawPrediction: unknown;
			readonly recoveredFromReasoning: boolean;
	  }
	| { readonly status: "invalid_format"; readonly detail: string; readonly rawCandidate?: unknown }
	| { readonly status: "parse_error"; readonly detail: string; readonly evidence: readonly string[] }
	| { readonly status: "missing_prediction"; readonly detail: string }
	| { readonly status: "conflict"; readonly detail: string }
	| { readonly status: "needs_reformat"; readonly detail: string; readonly fragment: RepairFragment }
	| { readonly status: "truncated"; readonly detail: string }
	| { readonly status: "protocol_loss"; readonly detail: string };

type ChoiceInfo = {
	readonly keys: readonly string[];
	readonly normalizedToKey: ReadonlyMap<string, string>;
	readonly textToKeys: ReadonlyMap<string, readonly string[]>;
};

function choiceInfo(question: BlindQuestion): ChoiceInfo {
	const normalizedToKey = new Map<string, string>();
	const textToKeys = new Map<string, string[]>();
	for (const [key, text] of Object.entries(question.choices)) {
		normalizedToKey.set(normalizeChoiceLabel(key), key);
		const normalizedText = normalizeWidthTrim(text);
		const existing = textToKeys.get(normalizedText) ?? [];
		existing.push(key);
		textToKeys.set(normalizedText, existing);
	}
	return { keys: Object.keys(question.choices), normalizedToKey, textToKeys };
}

type EntryMatch =
	| { readonly kind: "key"; readonly key: string }
	| { readonly kind: "keys"; readonly keys: readonly string[] }
	| { readonly kind: "blank" }
	| { readonly kind: "invalid"; readonly detail: string };

/** Maps a single array entry to one or more real option keys without consulting gold. */
function matchChoiceEntry(question: BlindQuestion, info: ChoiceInfo, entry: string): EntryMatch {
	const trimmed = normalizeWidthTrim(entry);
	if (trimmed.length === 0) return { kind: "blank" };
	const normalizedLabel = normalizeChoiceLabel(trimmed);
	const directKey = info.normalizedToKey.get(normalizedLabel);
	if (directKey) return { kind: "key", key: directKey };

	const textKeys = info.textToKeys.get(trimmed);
	if (textKeys && textKeys.length === 1) return { kind: "key", key: textKeys[0] };
	if (textKeys && textKeys.length > 1) return { kind: "invalid", detail: "option text maps to multiple keys" };

	// Explicit "A. option text" form: the text must exactly match the stated key's option.
	const labelled = /^([A-Za-z0-9Ａ-Ｚａ-ｚ０-９]{1,8})\s*[.、．:：]\s*(.+)$/su.exec(trimmed);
	if (labelled) {
		const key = info.normalizedToKey.get(normalizeChoiceLabel(labelled[1]));
		if (!key) return { kind: "invalid", detail: "option text label has no matching option key" };
		const expectedText = normalizeWidthTrim(question.choices[key]);
		if (normalizeWidthTrim(labelled[2]) !== expectedText) {
			return { kind: "invalid", detail: `option text does not match label ${key}` };
		}
		return { kind: "key", key };
	}

	// Compact multi-key token (e.g. "AC") only when every character is a real option key.
	if (normalizedLabel.length > 1) {
		let chars = "";
		for (let index = 0; index < trimmed.length; index++) {
			const code = trimmed.charCodeAt(index);
			if (code > 0x7f) {
				chars = "";
				break;
			}
			chars += trimmed[index];
		}
		if (chars.length > 1) {
			const keys: string[] = [];
			let allKeys = true;
			for (const char of normalizeChoiceLabel(chars)) {
				const key = info.normalizedToKey.get(char);
				if (!key) {
					allKeys = false;
					break;
				}
				keys.push(key);
			}
			if (allKeys) return { kind: "keys", keys };
		}
	}
	return { kind: "invalid", detail: "unknown option key" };
}

export function classifyChoicePrediction(question: BlindQuestion, raw: unknown): CandidateResult {
	if (raw === null) return { kind: "missing_prediction", detail: "prediction is null" };
	if (!Array.isArray(raw)) return { kind: "invalid_format", detail: "prediction must be an array", raw };
	if (raw.length === 0) return { kind: "missing_prediction", detail: "empty prediction array" };
	const info = choiceInfo(question);
	const keys: string[] = [];
	let blankCount = 0;
	for (const entry of raw) {
		if (typeof entry !== "string")
			return { kind: "invalid_format", detail: "prediction entries must be strings", raw };
		const match = matchChoiceEntry(question, info, entry);
		if (match.kind === "blank") {
			blankCount++;
			continue;
		}
		if (match.kind === "invalid") return { kind: "invalid_format", detail: match.detail, raw };
		if (match.kind === "key") keys.push(match.key);
		else keys.push(...match.keys);
	}
	if (blankCount === raw.length) return { kind: "missing_prediction", detail: "all prediction entries are blank" };
	if (blankCount > 0) return { kind: "invalid_format", detail: "blank entry mixed with answer values", raw };
	if (question.question_type === "single_choice") {
		if (keys.length !== 1) {
			return { kind: "invalid_format", detail: "single_choice requires exactly one option key", raw };
		}
		return { kind: "valid", prediction: [keys[0]], raw };
	}
	const unique = [...new Set(keys)].sort();
	return { kind: "valid", prediction: unique, raw };
}

export function classifyFillPrediction(raw: unknown): CandidateResult {
	if (raw === null) return { kind: "missing_prediction", detail: "prediction is null" };
	if (!Array.isArray(raw)) return { kind: "invalid_format", detail: "prediction must be an array", raw };
	if (raw.length === 0) return { kind: "missing_prediction", detail: "empty prediction array" };
	let blankCount = 0;
	for (const entry of raw) {
		if (typeof entry !== "string")
			return { kind: "invalid_format", detail: "prediction entries must be strings", raw };
		if (normalizeWidthTrim(entry).length === 0) blankCount++;
	}
	if (blankCount === raw.length) return { kind: "missing_prediction", detail: "all prediction entries are blank" };
	if (blankCount > 0) return { kind: "invalid_format", detail: "blank entry mixed with answer values", raw };
	return { kind: "valid", prediction: [...(raw as readonly string[])], raw };
}

type ChoiceSyntaxResult =
	| { readonly kind: "keys"; readonly keys: readonly string[] }
	| { readonly kind: "blank" }
	| { readonly kind: "invalid"; readonly detail: string }
	| { readonly kind: "ambiguous"; readonly detail: string }
	| { readonly kind: "not_syntax" };

/** Parses plain-text choice label syntax (no JSON, no arithmetic, no connector splitting). */
function parseChoiceSyntax(question: BlindQuestion, payload: string): ChoiceSyntaxResult {
	const trimmed = normalizeWidthTrim(payload);
	if (trimmed.length === 0) return { kind: "blank" };
	if (/[\r\n]/u.test(payload)) return { kind: "not_syntax" };
	const info = choiceInfo(question);
	const directText = info.textToKeys.get(trimmed);
	if (directText && directText.length === 1) return { kind: "keys", keys: [directText[0]] };
	if (directText && directText.length > 1) return { kind: "ambiguous", detail: "option text maps to multiple keys" };
	if (/^[[\]{}()（）]/u.test(trimmed) || /[[\]{}()（）]$/u.test(trimmed)) return { kind: "not_syntax" };
	const labelled = /^([A-Za-z0-9Ａ-Ｚａ-ｚ０-９]{1,8})\s*[.、．:：]\s*(.+)$/su.exec(trimmed);
	let labelledKey: string | undefined;
	if (labelled) {
		const key = info.normalizedToKey.get(normalizeChoiceLabel(labelled[1]));
		if (key) {
			labelledKey = key;
			if (normalizeWidthTrim(labelled[2]) === normalizeWidthTrim(question.choices[key])) {
				return { kind: "keys", keys: [key] };
			}
		}
	}
	const parts = trimmed.split(/[,，、;；\s]+/u).filter((part) => part.length > 0);
	const keys: string[] = [];
	const unknown: string[] = [];
	for (const part of parts) {
		const match = matchChoiceEntry(question, info, part);
		if (match.kind === "key") keys.push(match.key);
		else if (match.kind === "keys") keys.push(...match.keys);
		else if (match.kind === "blank") continue;
		else unknown.push(normalizeWidthTrim(part));
	}
	if (unknown.length === 0 && keys.length > 0) return { kind: "keys", keys };
	if (/(?:或者|或|\bor\b|和|与|及|\band\b)/iu.test(trimmed)) {
		return { kind: "ambiguous", detail: "ambiguous connector between choices" };
	}
	if (labelledKey) return { kind: "invalid", detail: `option text does not match label ${labelledKey}` };
	if (unknown.length > 0) {
		const shortAsciiLabels = unknown.every((token) => /^[A-Za-z0-9]+$/.test(token) && token.length <= 2);
		if (shortAsciiLabels) return { kind: "invalid", detail: "unknown option key" };
	}
	return { kind: "not_syntax" };
}

function parseChoiceFragment(question: BlindQuestion, rawPayload: string): CandidateResult {
	const trimmed = normalizeWidthTrim(rawPayload);
	if (trimmed.length === 0) return { kind: "missing_prediction", detail: "empty fragment payload" };
	const info = choiceInfo(question);
	const bracketPseudo = /^\[(.*)\]$/su.exec(trimmed);
	if (bracketPseudo) {
		const inner = normalizeWidthTrim(bracketPseudo[1]);
		if (inner.length === 0) return { kind: "missing_prediction", detail: "empty pseudo array" };
		if (/(?:或者|或|\bor\b|和|与|及|\band\b)/iu.test(inner)) {
			return { kind: "parse_error", detail: "ambiguous connector inside answer fragment" };
		}
		const parts = inner.split(/[,，、;；\s]+/u).filter((part) => part.length > 0);
		const keys: string[] = [];
		for (const part of parts) {
			const match = matchChoiceEntry(question, info, part);
			if (match.kind === "key") keys.push(match.key);
			else if (match.kind === "keys") keys.push(...match.keys);
			else if (match.kind === "blank") continue;
			else return { kind: "invalid_format", detail: "unknown option key inside answer fragment" };
		}
		if (keys.length === 0) return { kind: "missing_prediction", detail: "no keys inside answer fragment" };
		return needsReformatChoice(rawPayload, keys, rawPayload);
	}
	const syntax = parseChoiceSyntax(question, rawPayload);
	if (syntax.kind === "keys") return needsReformatChoice(rawPayload, syntax.keys, rawPayload);
	if (syntax.kind === "blank") return { kind: "missing_prediction", detail: "blank fragment" };
	if (syntax.kind === "invalid") return { kind: "invalid_format", detail: syntax.detail };
	if (syntax.kind === "ambiguous") return { kind: "parse_error", detail: syntax.detail };
	return { kind: "parse_error", detail: "answer fragment is not a clear choice label list" };
}

function needsReformatChoice(rawLine: string, keys: readonly string[], _raw: string): CandidateResult {
	return {
		kind: "needs_reformat",
		fragment: {
			kind: "choice_tokens",
			raw: rawLine.trim(),
			expectedValues: keys,
			sourceLine: rawLine,
		},
	};
}

function evalKeysAsChoice(question: BlindQuestion, keys: readonly string[], raw: unknown): CandidateResult {
	if (keys.length === 0) return { kind: "missing_prediction", detail: "no option keys" };
	if (question.question_type === "single_choice") {
		if (keys.length !== 1) {
			return { kind: "invalid_format", detail: "single_choice requires exactly one option key", raw };
		}
		return { kind: "valid", prediction: [keys[0]], raw };
	}
	return { kind: "valid", prediction: [...new Set(keys)].sort(), raw };
}

function evalChoiceString(question: BlindQuestion, value: string): CandidateResult {
	const syntax = parseChoiceSyntax(question, value);
	if (syntax.kind === "keys") return evalKeysAsChoice(question, syntax.keys, value);
	if (syntax.kind === "blank") return { kind: "missing_prediction", detail: "blank choice answer" };
	if (syntax.kind === "invalid") return { kind: "invalid_format", detail: syntax.detail, raw: value };
	if (syntax.kind === "ambiguous") return { kind: "parse_error", detail: syntax.detail };
	return { kind: "parse_error", detail: "choice answer is not in a clear label format" };
}

function evalChoiceValue(question: BlindQuestion, value: unknown): CandidateResult {
	if (typeof value === "string") return evalChoiceString(question, value);
	return classifyChoicePrediction(question, value);
}

function evalFillValue(value: unknown): CandidateResult {
	if (typeof value === "string") return classifyFillPrediction([value]);
	return classifyFillPrediction(value);
}

function evalJsonValue(question: BlindQuestion, value: unknown, rawText: string): CandidateResult {
	if (Array.isArray(value)) {
		return question.question_type === "fill_blank"
			? classifyFillPrediction(value)
			: classifyChoicePrediction(question, value);
	}
	if (value === null) return { kind: "missing_prediction", detail: "null declaration" };
	if (typeof value === "string") {
		return question.question_type === "fill_blank"
			? classifyFillPrediction([value])
			: evalChoiceString(question, value);
	}
	if (typeof value === "number" || typeof value === "boolean") {
		if (question.question_type === "fill_blank") return classifyFillPrediction([rawText.trim()]);
		return { kind: "invalid_format", detail: "choice declaration must be an array or string", raw: value };
	}
	return { kind: "parse_error", detail: "JSON declaration object is not an answer wrapper" };
}

function evaluateObjectDeclaration(question: BlindQuestion, object: Record<string, unknown>): CandidateResult[] {
	const results: CandidateResult[] = [];
	if ("prediction" in object) {
		results.push(
			question.question_type === "fill_blank"
				? evalFillValue(object.prediction)
				: evalChoiceValue(question, object.prediction),
		);
	}
	if ("selected_choices" in object) {
		if (question.question_type === "fill_blank") {
			return [{ kind: "parse_error", detail: "selected_choices is only valid for choice questions" }];
		}
		results.push(evalChoiceValue(question, object.selected_choices));
	}
	if (results.length === 0) return [{ kind: "parse_error", detail: "JSON object has no prediction field" }];
	return results;
}

function stripVerifiableWrappers(text: string): string {
	let value = text.trim();
	const fence = /^```[A-Za-z0-9_-]*\s*\n([\s\S]*?)\n```$/u.exec(value);
	if (fence) value = fence[1].trim();
	if (value.startsWith("`") && value.endsWith("`") && value.length >= 2 && !value.startsWith("```")) {
		value = value.slice(1, -1).trim();
	}
	return value;
}

function tryParseJson(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
	try {
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false };
	}
}

function lastNonEmptyLineIndex(lines: readonly string[]): number {
	for (let index = lines.length - 1; index >= 0; index--) {
		if (lines[index].trim().length > 0) return index;
	}
	return -1;
}

const FROZEN_MARKER = /^\s*(?:FINAL_ANSWER|最终答案)\s*[:：]\s*(.*)$|^\s*最终答案为\s*(.*)$/iu;
const GENERIC_MARKER = /^\s*(?:FINAL_ANSWER|最终答案|答案|Answer)\s*(?:[:：]|为|是)\s*(.*)$/iu;

function markerPayload(line: string): string | null {
	const frozen = FROZEN_MARKER.exec(line);
	if (frozen) return frozen[1] ?? frozen[2] ?? "";
	const generic = GENERIC_MARKER.exec(line);
	if (generic) return generic[1] ?? "";
	return null;
}

const ABSTENTION =
	/(?:无法确定|无法作答|无法判断|不能确定|不知道|不会做|不确定|无法给出|不能给出|i\s*(?:don't|do not)\s*know|i\s*(?:can't|cannot)\s*(?:determine|answer)|unable\s+to\s+(?:determine|answer))/iu;

const FILL_DERIVATION_CUE =
	/(?:因为|所以|因此|解析|推导|步骤|详解|说明|理由|解得|可得|由题意|由此|综上|故(?:而)?|答案(?:是|为|[:：])|therefore|because|explanation|solution|the answer is)/iu;

function isStandaloneFillValue(content: string): string | null {
	const trimmed = content.trim();
	if (trimmed.length === 0 || trimmed.length > 160) return null;
	if (/[\r\n]/u.test(trimmed)) return null;
	if (/^[[\]{}]/u.test(trimmed)) return null;
	if (FILL_DERIVATION_CUE.test(trimmed)) return null;
	if (ABSTENTION.test(trimmed)) return null;
	return trimmed;
}

type Declaration = {
	readonly source: string;
	readonly result: CandidateResult;
};

type ContentAnalysis = {
	readonly declarations: Declaration[];
	readonly reasoningRecovered?: { readonly prediction: readonly string[]; readonly rawPrediction: unknown };
};

function evaluateMarkerPayload(question: BlindQuestion, payload: string): CandidateResult {
	const stripped = stripVerifiableWrappers(payload);
	if (stripped.length === 0) return { kind: "missing_prediction", detail: "empty answer marker" };
	const parsed = tryParseJson(stripped);
	if (parsed.ok) {
		return evalJsonValue(question, parsed.value, stripped);
	}
	if (question.question_type === "fill_blank") {
		if (/^[[\]{}]/u.test(stripped) || /[\r\n]/u.test(payload)) {
			return { kind: "parse_error", detail: "broken fill_blank declaration" };
		}
		return classifyFillPrediction([stripped]);
	}
	const bracketPseudo = /^\[.*\]$/su.test(stripped);
	if (bracketPseudo) return parseChoiceFragment(question, stripped);
	const syntax = parseChoiceSyntax(question, stripped);
	if (syntax.kind === "keys") return evalKeysAsChoice(question, syntax.keys, stripped);
	if (syntax.kind === "blank") return { kind: "missing_prediction", detail: "blank choice marker" };
	if (syntax.kind === "invalid") return { kind: "invalid_format", detail: syntax.detail, raw: stripped };
	if (syntax.kind === "ambiguous") return { kind: "parse_error", detail: syntax.detail };
	return { kind: "parse_error", detail: "choice marker payload is not a clear label answer" };
}

function analyzeContent(question: BlindQuestion, content: string): ContentAnalysis {
	const declarations: Declaration[] = [];
	const lines = content.split(/\r?\n/u);
	const lastIndex = lastNonEmptyLineIndex(lines);
	if (lastIndex < 0) return { declarations };

	// 1. Frozen FINAL_ANSWER / 最终答案 marker lines.
	const markerLineIndexes: number[] = [];
	for (const [index, line] of lines.entries()) {
		if (index <= lastIndex && FROZEN_MARKER.test(line)) markerLineIndexes.push(index);
	}
	if (markerLineIndexes.length > 0) {
		if (!markerLineIndexes.includes(lastIndex)) {
			return {
				declarations: [
					{
						source: "r1_content_marker",
						result: { kind: "parse_error", detail: "answer marker is not on the final line" },
					},
				],
			};
		}
		for (const index of markerLineIndexes) {
			const payload = markerPayload(lines[index]) ?? "";
			declarations.push({ source: "r1_content_marker", result: evaluateMarkerPayload(question, payload) });
		}
		return { declarations };
	}

	// 2. Complete JSON on the whole content or its final line/code fence.
	const strippedWhole = stripVerifiableWrappers(content);
	const wholeParsed = tryParseJson(strippedWhole);
	if (
		wholeParsed.ok &&
		(Array.isArray(wholeParsed.value) || isPlainObject(wholeParsed.value) || typeof wholeParsed.value === "string")
	) {
		if (Array.isArray(wholeParsed.value) || typeof wholeParsed.value === "string") {
			declarations.push({
				source: "r1_content_json",
				result: evalJsonValue(question, wholeParsed.value, strippedWhole),
			});
			return { declarations };
		}
		if (
			isPlainObject(wholeParsed.value) &&
			("prediction" in wholeParsed.value || "selected_choices" in wholeParsed.value)
		) {
			for (const result of evaluateObjectDeclaration(question, wholeParsed.value)) {
				declarations.push({ source: "r1_content_json", result });
			}
			return { declarations };
		}
	}
	const lastLine = lines[lastIndex].trim();
	const lastFenceOpen = content.lastIndexOf("```");
	if (lastFenceOpen >= 0 && content.slice(lastFenceOpen).trim().endsWith("```")) {
		const tail = content.slice(lastFenceOpen);
		const inner = stripVerifiableWrappers(tail);
		const parsed = tryParseJson(inner);
		if (
			parsed.ok &&
			(Array.isArray(parsed.value) || isPlainObject(parsed.value) || typeof parsed.value === "string")
		) {
			if (Array.isArray(parsed.value) || typeof parsed.value === "string") {
				declarations.push({ source: "r1_content_json", result: evalJsonValue(question, parsed.value, inner) });
				return { declarations };
			}
			if (isPlainObject(parsed.value) && ("prediction" in parsed.value || "selected_choices" in parsed.value)) {
				for (const result of evaluateObjectDeclaration(question, parsed.value)) {
					declarations.push({ source: "r1_content_json", result });
				}
				return { declarations };
			}
		}
	}
	if (lastLine.startsWith("[") || lastLine.startsWith("{") || lastLine.startsWith('"')) {
		const parsed = tryParseJson(stripVerifiableWrappers(lastLine));
		if (parsed.ok) {
			if (Array.isArray(parsed.value) || typeof parsed.value === "string") {
				declarations.push({
					source: "r1_content_json",
					result: evalJsonValue(question, parsed.value, lastLine),
				});
				return { declarations };
			}
			if (isPlainObject(parsed.value) && ("prediction" in parsed.value || "selected_choices" in parsed.value)) {
				for (const result of evaluateObjectDeclaration(question, parsed.value)) {
					declarations.push({ source: "r1_content_json", result });
				}
				return { declarations };
			}
		} else if (question.question_type !== "fill_blank" && /^\[.*\]$/su.test(lastLine)) {
			const fragment = parseChoiceFragment(question, lastLine);
			if (fragment.kind !== "needs_reformat" && fragment.kind !== "parse_error") {
				declarations.push({ source: "r1_content_json", result: fragment });
				return { declarations };
			}
		}
	}

	// 3. Standalone short answer / unique final choice line.
	if (question.question_type === "fill_blank") {
		const standalone = isStandaloneFillValue(content);
		if (standalone !== null) {
			declarations.push({ source: "r1_standalone", result: classifyFillPrediction([standalone]) });
			return { declarations };
		}
		if (!ABSTENTION.test(content)) {
			const generic = markerPayload(lines[lastIndex]);
			if (generic !== null) {
				const result = evaluateFragmentFromMarker(question, lines[lastIndex], generic);
				if (result) declarations.push({ source: "r1_generic_marker", result });
				if (declarations.length > 0) return { declarations };
			}
		}
		return { declarations };
	}

	const wholeTrim = content.trim();
	if (!/[\r\n]/u.test(wholeTrim)) {
		const syntax = parseChoiceSyntax(question, wholeTrim);
		if (syntax.kind === "keys") {
			declarations.push({ source: "r1_standalone", result: evalKeysAsChoice(question, syntax.keys, wholeTrim) });
			return { declarations };
		}
		if (syntax.kind === "invalid") {
			declarations.push({
				source: "r1_standalone",
				result: { kind: "invalid_format", detail: syntax.detail, raw: wholeTrim },
			});
			return { declarations };
		}
		if (syntax.kind === "ambiguous") {
			declarations.push({ source: "r1_standalone", result: { kind: "parse_error", detail: syntax.detail } });
			return { declarations };
		}
		if (syntax.kind === "blank") {
			declarations.push({ source: "r1_standalone", result: { kind: "missing_prediction", detail: "blank answer" } });
			return { declarations };
		}
	}
	if (lastIndex > 0 && lastLine.length > 0) {
		const lastSyntax = parseChoiceSyntax(question, lastLine);
		if (lastSyntax.kind === "keys") {
			declarations.push({
				source: "r1_content_last_line",
				result: evalKeysAsChoice(question, lastSyntax.keys, lastLine),
			});
			return { declarations };
		}
		if (lastSyntax.kind === "invalid") {
			declarations.push({
				source: "r1_content_last_line",
				result: { kind: "invalid_format", detail: lastSyntax.detail, raw: lastLine },
			});
			return { declarations };
		}
	}
	const generic = markerPayload(lastLine);
	if (generic !== null) {
		const result = evaluateFragmentFromMarker(question, lastLine, generic);
		if (result) declarations.push({ source: "r1_generic_marker", result });
	}
	return { declarations };
}

function evaluateFragmentFromMarker(question: BlindQuestion, line: string, payload: string): CandidateResult | null {
	const trimmed = payload.trim();
	if (question.question_type === "fill_blank") {
		if (trimmed.length === 0) return { kind: "missing_prediction", detail: "empty answer fragment" };
		if (/^[[\]{}]/u.test(trimmed)) return { kind: "parse_error", detail: "broken fill answer fragment" };
		return {
			kind: "needs_reformat",
			fragment: {
				kind: "fill_value",
				raw: trimmed,
				expectedValues: [trimmed],
				sourceLine: line,
			},
		};
	}
	return parseChoiceFragment(question, trimmed);
}

function analyzeReasoning(
	question: BlindQuestion,
	reasoning: string,
): { prediction: readonly string[]; rawPrediction: unknown } | null {
	const lines = reasoning.split(/\r?\n/u);
	const lastIndex = lastNonEmptyLineIndex(lines);
	if (lastIndex < 0) return null;
	const lastLine = lines[lastIndex];
	if (!/^\s*(?:FINAL_ANSWER|最终答案)\s*[:：]/iu.test(lastLine) && !/^\s*最终答案为/u.test(lastLine)) return null;
	const payload = markerPayload(lastLine) ?? "";
	const result = evaluateMarkerPayload(question, payload);
	if (result.kind === "valid") return { prediction: result.prediction, rawPrediction: result.raw };
	return null;
}

function collectToolDeclarations(
	question: BlindQuestion,
	toolCalls: readonly unknown[],
	declarations: Declaration[],
): void {
	for (const rawCall of toolCalls) {
		if (!isPlainObject(rawCall)) continue;
		const fn = isPlainObject(rawCall.function) ? rawCall.function : undefined;
		const name = fn?.name ?? rawCall.name;
		if (name !== SUBMIT_ANSWER_TOOL_NAME) continue;
		const argsRaw = fn?.arguments ?? rawCall.arguments;
		let args: unknown = argsRaw;
		if (typeof argsRaw === "string") {
			const parsed = tryParseJson(argsRaw);
			if (!parsed.ok) {
				declarations.push({
					source: "r1_tool_call",
					result: { kind: "parse_error", detail: "tool arguments are not valid JSON" },
				});
				continue;
			}
			args = parsed.value;
		}
		if (!isPlainObject(args)) {
			declarations.push({
				source: "r1_tool_call",
				result: { kind: "parse_error", detail: "tool arguments are not a JSON object" },
			});
			continue;
		}
		const results = evaluateObjectDeclaration(question, args);
		for (const result of results) declarations.push({ source: "r1_tool_call", result });
	}
}

function canonicalKeyOf(result: Extract<CandidateResult, { kind: "valid" }>): string {
	return JSON.stringify(result.prediction);
}

function combineDeclarations(declarations: readonly Declaration[]): RecoveryOutcome {
	if (declarations.length === 0) {
		return { status: "parse_error", detail: "no declarations", evidence: [] };
	}
	const valid = declarations.filter(
		(d): d is Declaration & { result: Extract<CandidateResult, { kind: "valid" }> } => d.result.kind === "valid",
	);
	if (valid.length > 0) {
		if (valid.length === declarations.length) {
			const canonical = new Set(valid.map((d) => canonicalKeyOf(d.result)));
			if (canonical.size === 1) {
				const mergedPrediction = valid[0].result.prediction;
				const sources = [...new Set(valid.map((d) => d.source))].join("+");
				return {
					status: "valid",
					prediction: mergedPrediction,
					source: sources,
					rawPrediction: valid.length === 1 ? valid[0].result.raw : valid.map((d) => d.result.raw),
					recoveredFromReasoning: false,
				};
			}
			return { status: "conflict", detail: "multiple declarations disagree" };
		}
		// A valid declaration coexists with an invalid/broken one: not a unique trustworthy submission.
		return { status: "conflict", detail: "valid declaration conflicts with another declaration" };
	}
	const invalid = declarations.filter((d) => d.result.kind === "invalid_format");
	if (invalid.length > 0) {
		const first = invalid[0].result as Extract<CandidateResult, { kind: "invalid_format" }>;
		return { status: "invalid_format", detail: first.detail, rawCandidate: first.raw };
	}
	const conflicts = declarations.filter((d) => d.result.kind === "conflict");
	if (conflicts.length > 0) {
		return { status: "parse_error", detail: "multiple declarations disagree", evidence: ["conflict"] };
	}
	const parseErrors = declarations.filter((d) => d.result.kind === "parse_error");
	if (parseErrors.length > 0) {
		const detail = (parseErrors[0].result as Extract<CandidateResult, { kind: "parse_error" }>).detail;
		return { status: "parse_error", detail, evidence: ["parse_error"] };
	}
	const missing = declarations.filter((d) => d.result.kind === "missing_prediction");
	if (missing.length === declarations.length) {
		const detail = (missing[0].result as Extract<CandidateResult, { kind: "missing_prediction" }>).detail;
		return { status: "missing_prediction", detail };
	}
	return { status: "parse_error", detail: "unclassified declaration failure", evidence: [] };
}

/** Applies R1 deterministic recovery to a consumable completion response without touching gold. */
export function analyzeCompletion(question: BlindQuestion, completion: ParsedCompletion): RecoveryOutcome {
	const declarations: Declaration[] = [];
	collectToolDeclarations(question, completion.toolCalls, declarations);
	const contentAnalysis = analyzeContent(question, completion.content);
	declarations.push(...contentAnalysis.declarations);

	// Frozen adapter marker in reasoning_content is only a strict fallback when visible content/tool has no declaration.
	const reasoningCandidate = analyzeReasoning(question, completion.reasoningContent ?? "");

	if (declarations.length > 0) {
		const direct = declarations.filter((d) => d.result.kind !== "needs_reformat");
		const fragmentDeclarations = declarations.filter(
			(d): d is Declaration & { result: Extract<CandidateResult, { kind: "needs_reformat" }> } =>
				d.result.kind === "needs_reformat",
		);
		if (fragmentDeclarations.length > 0) {
			if (declarations.length === 1) {
				const fragment = fragmentDeclarations[0].result.fragment;
				return { status: "needs_reformat", detail: "clear answer fragment needs format repair", fragment };
			}
			// Mixed declaration evidence: treat multiple non-equivalent declarations as conflict.
			const combined = combineDeclarations(direct);
			return { status: "conflict", detail: `conflicting declarations (${combined.status})` };
		}
		const combined = combineDeclarations(declarations);
		if (combined.status === "parse_error" && completion.finishReason === "length") {
			const hasInvalid = declarations.some((d) => d.result.kind === "invalid_format");
			const hasMissing = declarations.some((d) => d.result.kind === "missing_prediction");
			const hasConflict = declarations.some((d) => d.result.kind === "conflict");
			if (!hasInvalid && !hasMissing && !hasConflict) {
				return { status: "truncated", detail: "declaration truncated at output limit" };
			}
		}
		return combined;
	}

	// No visible declaration: try strict reasoning fallback when adapters leaked a final marker into reasoning_content.
	if (reasoningCandidate && !ABSTENTION.test(completion.content)) {
		return {
			status: "valid",
			prediction: reasoningCandidate.prediction,
			source: "r1_reasoning_marker",
			rawPrediction: reasoningCandidate.rawPrediction,
			recoveredFromReasoning: true,
		};
	}

	const content = completion.content;
	const trimmed = content.trim();
	if (ABSTENTION.test(trimmed)) return { status: "missing_prediction", detail: "explicit abstention" };
	if (completion.finishReason === "length")
		return { status: "truncated", detail: "output truncated with no complete answer" };
	if (completion.finishReason === "tool_calls" && completion.toolCalls.length === 0) {
		return { status: "protocol_loss", detail: "finish_reason tool_calls without tool calls" };
	}
	if (trimmed.length === 0) return { status: "missing_prediction", detail: "empty response content" };

	// Choice: final-line pseudo-array fragment without a marker.
	if (question.question_type !== "fill_blank") {
		const lines = content.split(/\r?\n/u);
		const lastIndex = lastNonEmptyLineIndex(lines);
		if (lastIndex >= 0) {
			const lastLine = lines[lastIndex].trim();
			if (/^\[.*\]$/su.test(lastLine)) {
				const fragment = parseChoiceFragment(question, lastLine);
				if (fragment.kind === "needs_reformat") {
					return { status: "needs_reformat", detail: "pseudo-array answer fragment", fragment: fragment.fragment };
				}
				if (fragment.kind === "invalid_format") {
					return { status: "invalid_format", detail: fragment.detail, rawCandidate: fragment.raw };
				}
				if (fragment.kind === "parse_error")
					return { status: "parse_error", detail: fragment.detail, evidence: ["fragment"] };
			}
		}
	}
	return { status: "parse_error", detail: "no unambiguous final answer declaration", evidence: ["derivation_only"] };
}

export type RepairVerification =
	| { readonly status: "accepted"; readonly prediction: readonly string[]; readonly raw: unknown }
	| { readonly status: "rejected"; readonly detail: string }
	| { readonly status: "invalid_format"; readonly detail: string };

type StrictArrayParse =
	| { readonly kind: "array"; readonly values: readonly unknown[] }
	| { readonly kind: "missing" }
	| { readonly kind: "rejected"; readonly detail: string };

function parseStrictArrayFromCompletion(question: BlindQuestion, completion: ParsedCompletion): StrictArrayParse {
	const arrays: unknown[] = [];
	for (const rawCall of completion.toolCalls) {
		if (!isPlainObject(rawCall)) continue;
		const fn = isPlainObject(rawCall.function) ? rawCall.function : undefined;
		const name = fn?.name ?? rawCall.name;
		if (name !== SUBMIT_ANSWER_TOOL_NAME) continue;
		let argsRaw = fn?.arguments ?? rawCall.arguments;
		if (typeof argsRaw === "string") {
			const parsed = tryParseJson(argsRaw);
			if (!parsed.ok) return { kind: "rejected", detail: "repair tool arguments are not valid JSON" };
			argsRaw = parsed.value;
		}
		if (!isPlainObject(argsRaw)) return { kind: "rejected", detail: "repair tool arguments are not an object" };
		if (!("prediction" in argsRaw)) return { kind: "rejected", detail: "repair tool call missing prediction" };
		if (argsRaw.selected_choices !== undefined) {
			return { kind: "rejected", detail: "repair must not use selected_choices" };
		}
		const value = argsRaw.prediction;
		if (typeof value === "string" && question.question_type === "fill_blank") arrays.push([value]);
		else arrays.push(value);
	}
	const lines = completion.content.split(/\r?\n/u);
	const lastIndex = lastNonEmptyLineIndex(lines);
	if (lastIndex >= 0) {
		const line = lines[lastIndex];
		if (FROZEN_MARKER.test(line)) {
			const payload = markerPayload(line) ?? "";
			const parsed = tryParseJson(stripVerifiableWrappers(payload));
			if (!parsed.ok) return { kind: "rejected", detail: "repair marker payload is not valid JSON" };
			arrays.push(parsed.value);
		}
	}
	if (arrays.length === 0) return { kind: "missing" };
	if (arrays.length > 1) {
		const canonical = new Set(arrays.map((value) => JSON.stringify(value)));
		if (canonical.size !== 1) return { kind: "rejected", detail: "repair response has conflicting declarations" };
	}
	const value = arrays[0];
	if (value === null || (Array.isArray(value) && value.length === 0)) return { kind: "missing" };
	if (!Array.isArray(value)) return { kind: "rejected", detail: "repair payload is not a JSON array" };
	return { kind: "array", values: value };
}

function mapChoiceSequence(
	question: BlindQuestion,
	raw: readonly unknown[],
): { keys: string[] } | { rejected: string } | { invalid: string } {
	const info = choiceInfo(question);
	const keys: string[] = [];
	for (const entry of raw) {
		if (typeof entry !== "string") return { invalid: "repair array contains a non-string entry" };
		const match = matchChoiceEntry(question, info, entry);
		if (match.kind === "key") keys.push(match.key);
		else if (match.kind === "keys") keys.push(...match.keys);
		else if (match.kind === "blank") return { invalid: "repair array contains a blank entry" };
		else return { invalid: "repair array contains an unknown option key" };
	}
	return { keys };
}

/** Verifies an R2 format-repair response mechanically against the original fragment values and order. */
export function verifyRepairResponse(
	question: BlindQuestion,
	completion: ParsedCompletion,
	fragment: RepairFragment,
): RepairVerification {
	const parsed = parseStrictArrayFromCompletion(question, completion);
	if (parsed.kind === "missing")
		return { status: "rejected", detail: "repair response has no strict array declaration" };
	if (parsed.kind === "rejected") return { status: "rejected", detail: parsed.detail };
	if (question.question_type === "fill_blank") {
		if (!parsed.values.every((entry): entry is string => typeof entry === "string")) {
			return { status: "rejected", detail: "repair fill_blank array contains non-string entries" };
		}
		const normalizedRepaired = parsed.values.map((value) => normalizeWidthTrim(value));
		const normalizedExpected = fragment.expectedValues.map((value) => normalizeWidthTrim(value));
		if (normalizedRepaired.length !== normalizedExpected.length) {
			return { status: "rejected", detail: "repair changed the number of blank values" };
		}
		for (let index = 0; index < normalizedExpected.length; index++) {
			if (normalizedRepaired[index] !== normalizedExpected[index]) {
				return { status: "rejected", detail: "repair changed a value or blank order" };
			}
		}
		const classified = classifyFillPrediction(parsed.values);
		if (classified.kind === "valid") {
			return { status: "accepted", prediction: classified.prediction, raw: parsed.values };
		}
		if (classified.kind === "invalid_format") return { status: "invalid_format", detail: classified.detail };
		return { status: "rejected", detail: "repair result is missing or unparseable" };
	}
	const mapped = mapChoiceSequence(question, parsed.values);
	if ("invalid" in mapped) return { status: "rejected", detail: mapped.invalid };
	if ("rejected" in mapped) return { status: "rejected", detail: mapped.rejected };
	if (mapped.keys.length !== fragment.expectedValues.length) {
		return { status: "rejected", detail: "repair changed the number of selected choices" };
	}
	for (let index = 0; index < fragment.expectedValues.length; index++) {
		if (mapped.keys[index] !== fragment.expectedValues[index]) {
			return { status: "rejected", detail: "repair changed a selected choice or its order" };
		}
	}
	const classified = classifyChoicePrediction(question, parsed.values);
	if (classified.kind === "valid") {
		return { status: "accepted", prediction: classified.prediction, raw: parsed.values };
	}
	if (classified.kind === "invalid_format") return { status: "invalid_format", detail: classified.detail };
	return { status: "rejected", detail: "repair result is not a valid answer" };
}

/** Priority among accumulated failure evidence: invalid_format > parse_error > missing_prediction. */
export function resolveFailureReason(
	flags: { readonly invalidFormat: boolean; readonly parseError: boolean; readonly missingPrediction: boolean },
	requestFailed: boolean,
): AnomalyReason {
	if (flags.invalidFormat) return "invalid_format";
	if (flags.parseError) return "parse_error";
	if (flags.missingPrediction) return "missing_prediction";
	if (requestFailed) return "request_failed";
	return "parse_error";
}
