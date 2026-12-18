/** Deterministic R1 recovery, R2 fragment extraction/verification and response analysis (text-recover-v3). */

import { isPlainObject, normalizeChoiceLabel, normalizeWidthTrim } from "./normalization.ts";
import { SUBMIT_ANSWER_TOOL_NAME } from "./prompts.ts";
import type { AnomalyReason, BlindQuestion, ParsedCompletion } from "./types.ts";

export type CandidateResult =
	| { readonly kind: "valid"; readonly prediction: readonly string[]; readonly raw: unknown }
	| { readonly kind: "invalid_format"; readonly detail: string; readonly raw?: unknown }
	| { readonly kind: "missing_prediction"; readonly detail: string }
	| { readonly kind: "parse_error"; readonly detail: string; readonly truncated?: boolean }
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
	// Explicit single-letter label wins over option full-text mapping (a key may equal another option's text).
	const directLabel = info.normalizedToKey.get(normalizeChoiceLabel(trimmed));
	if (directLabel) return { kind: "keys", keys: [directLabel] };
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

function needsReformatChoice(rawLine: string, keys: readonly string[]): CandidateResult {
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
	if (typeof value === "string") {
		if (isAbstentionValue(value)) return { kind: "missing_prediction", detail: "explicit abstention" };
		return classifyFillPrediction([value]);
	}
	if (Array.isArray(value)) {
		for (const entry of value) {
			if (typeof entry === "string" && isAbstentionValue(entry)) {
				return { kind: "missing_prediction", detail: "explicit abstention" };
			}
		}
		return classifyFillPrediction(value);
	}
	return classifyFillPrediction(value);
}

function evalJsonValue(question: BlindQuestion, value: unknown, rawText: string): CandidateResult {
	if (Array.isArray(value)) {
		return question.question_type === "fill_blank" ? evalFillValue(value) : classifyChoicePrediction(question, value);
	}
	if (value === null) return { kind: "missing_prediction", detail: "null declaration" };
	if (typeof value === "string") {
		if (isAbstentionValue(value)) return { kind: "missing_prediction", detail: "explicit abstention" };
		return question.question_type === "fill_blank" ? evalFillValue(value) : evalChoiceString(question, value);
	}
	if (typeof value === "number" || typeof value === "boolean") {
		if (question.question_type === "fill_blank") {
			if (isAbstentionValue(rawText)) return { kind: "missing_prediction", detail: "explicit abstention" };
			return classifyFillPrediction([rawText.trim()]);
		}
		return { kind: "invalid_format", detail: "choice declaration must be an array or string", raw: value };
	}
	if (isPlainObject(value)) {
		if ("prediction" in value || "selected_choices" in value) {
			return combineCandidateResults(evaluateObjectDeclaration(question, value));
		}
		return { kind: "parse_error", detail: "JSON declaration object is not an answer wrapper" };
	}
	return { kind: "parse_error", detail: "JSON declaration is not an answer value" };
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

function combineCandidateResults(results: readonly CandidateResult[]): CandidateResult {
	if (results.length === 0) return { kind: "parse_error", detail: "empty declaration object" };
	if (results.length === 1) return results[0];
	const invalid = results.find((result) => result.kind === "invalid_format");
	if (invalid) return invalid;
	const valid = results.filter(
		(result): result is Extract<CandidateResult, { kind: "valid" }> => result.kind === "valid",
	);
	if (valid.length === results.length) {
		const canonical = new Set(valid.map((result) => JSON.stringify(result.prediction)));
		if (canonical.size === 1) return { kind: "valid", prediction: valid[0].prediction, raw: valid[0].raw };
		return { kind: "conflict", detail: "object fields disagree" };
	}
	const missing = results.find((result) => result.kind === "missing_prediction");
	if (missing && valid.length === 0) return missing;
	const parse = results.find(
		(result): result is Extract<CandidateResult, { kind: "parse_error" }> => result.kind === "parse_error",
	);
	if (parse) return parse;
	return { kind: "parse_error", detail: "object declaration is not uniquely usable" };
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

const ABSTENTION_ATOM =
	"(?:(?:我\\s*)?(?:无法确定(?:答案)?|不能确定(?:答案)?|不知道(?:答案)?|不确定(?:答案)?|无法给出(?:答案)?|不能给出(?:答案)?)|无法作答|无法判断|不会做|不能作答|i\\s*(?:don't|do not)\\s*know(?:\\s+the\\s+answer)?|i\\s*(?:can't|cannot)\\s*(?:determine|answer)(?:\\s+it)?|unable\\s+to\\s+(?:determine|answer))";

// Whole-value abstention check for fill-blank arrays/tool payloads; anchored so ordinary values are not rejected by substring.
const ABSTENTION_VALUE = new RegExp(`^${ABSTENTION_ATOM}[。.!！?？\\s]*$`, "iu");
const ABSTENTION_SENTENCE = new RegExp(
	`^${ABSTENTION_ATOM}(?:[，,。.!！?？;；\\s]+${ABSTENTION_ATOM})*[。.!！?？\\s]*$`,
	"iu",
);

function isAbstentionValue(value: string): boolean {
	return ABSTENTION_VALUE.test(normalizeWidthTrim(value));
}

function isAbstentionExpression(value: string): boolean {
	const normalized = normalizeWidthTrim(value);
	return ABSTENTION_VALUE.test(normalized) || ABSTENTION_SENTENCE.test(normalized);
}

function hasVisibleAbstention(content: string): boolean {
	const lines = content
		.split(/\r?\n/u)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	return lines.some((line) => ABSTENTION_SENTENCE.test(normalizeWidthTrim(line)));
}

const UNTRUSTED_VISIBLE_CUE =
	/(?:示例|样例|举例|例如|比如|引述|引用|示范|格式(?:如下|示例|样例|为|是)|仅供(?:参考|示例)|不是(?:最终|答案)|非最终|草稿|example|e\.g\.|for\s+example|sample|illustrat|format\s+(?:example|shown|below|is|for)|not\s+(?:the\s+)?final|draft|tentative)/iu;

const REASONING_UNTRUSTED_CUE =
	/(?:示例|样例|举例|例如|比如|引述|引用|示范|格式(?:如下|示例|样例|为|是)|仅供(?:参考|示例)|不是(?:最终|答案)|非最终|草稿|撤回|撤销|作废|更正|忽略(?:上述|以上|前面)|不要采用|example|e\.g\.|for\s+example|sample|illustrat|format\s+(?:example|shown|below|is|for)|retract|withdraw|cancel|ignore\s+(?:the\s+)?(?:above|previous)|not\s+(?:the\s+)?final|draft|tentative)/iu;

const ACKNOWLEDGEMENT =
	/^(?:已提交(?:答案)?|提交成功|已作答|答案已提交|已完成提交|已给出答案|已填写|submitted|submission\s+(?:complete|done)|done|ok(?:ay)?|好的?)[。.!！?？\s]*$/iu;

const FILL_DERIVATION_CUE =
	/(?:因为|所以|因此|解析|推导|步骤|详解|说明|理由|解得|可得|由题意|由此|综上|故(?:而)?|答案(?:是|为|[:：])|首先|接下来|我们|therefore|because|explanation|solution|the answer is)/iu;

// Sentence-like starts require a following word so a single-word English answer such as "find" is not rejected.
const PROSE_STARTER =
	/^(?:let\s+us\b|let's\b|we\s+|we're\b|i\s+|i'm\b|first(?:ly)?\s+|now\s+|next\s+|then\s+|so\s+|thus\s+|therefore\b|because\b|since\s+|to\s+find\b|we\s+need\b|we\s+can\b|we\s+should\b|let\s+me\b|the\s+question\b|given\s+|consider\s+|suppose\s+|assume\s+|compute\s+|calculate\s+|solve\s+|find\s+)/iu;

const TRAILING_FUNCTION_WORDS = new Set([
	"of",
	"the",
	"a",
	"an",
	"to",
	"and",
	"or",
	"but",
	"if",
	"that",
	"which",
	"who",
	"in",
	"on",
	"at",
	"by",
	"for",
	"with",
	"from",
	"as",
	"is",
	"are",
	"was",
	"were",
	"be",
	"been",
	"being",
	"has",
	"have",
	"had",
	"do",
	"does",
	"did",
	"will",
	"would",
	"can",
	"could",
	"should",
	"may",
	"might",
	"must",
	"because",
	"when",
	"while",
	"where",
	"how",
	"what",
	"why",
]);

function looksLikeCompleteFillValue(text: string): boolean {
	if (text.length === 0 || text.length > 160) return false;
	if (/[\r\n]/u.test(text)) return false;
	if (ACKNOWLEDGEMENT.test(text)) return false;
	if (isAbstentionExpression(text)) return false;
	if (FILL_DERIVATION_CUE.test(text)) return false;
	if (PROSE_STARTER.test(text)) return false;
	if (/(?:\.\.\.|…)\s*$/u.test(text)) return false;
	if (/[[{(（【]$/u.test(text)) return false;
	if (/\s/u.test(text)) {
		const words = text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? [];
		if (words.length > 6) return false;
		if (words.length >= 4) {
			const last = words[words.length - 1].toLowerCase();
			if (TRAILING_FUNCTION_WORDS.has(last)) return false;
		}
	}
	return true;
}

function isStandaloneFillValue(content: string): string | null {
	const trimmed = content.trim();
	if (trimmed.length === 0 || trimmed.length > 160) return null;
	if (/[\r\n]/u.test(trimmed)) return null;
	if (/^[[\]{}]/u.test(trimmed)) return null;
	if (!looksLikeCompleteFillValue(trimmed)) return null;
	return trimmed;
}

type Declaration = {
	readonly source: string;
	readonly result: CandidateResult;
};

type ContentAnalysis = {
	readonly declarations: Declaration[];
};

function evaluateDeclaredPayload(question: BlindQuestion, payload: string): CandidateResult {
	const stripped = stripVerifiableWrappers(payload);
	if (stripped.length === 0) return { kind: "missing_prediction", detail: "empty answer marker" };
	if (isAbstentionExpression(stripped)) return { kind: "missing_prediction", detail: "explicit abstention" };
	const parsed = tryParseJson(stripped);
	if (parsed.ok) {
		return evalJsonValue(question, parsed.value, stripped);
	}
	if (question.question_type === "fill_blank") {
		if (/^[[\]{}"]/u.test(stripped) || /[\r\n]/u.test(payload)) {
			return { kind: "parse_error", detail: "broken fill_blank declaration", truncated: true };
		}
		if (!looksLikeCompleteFillValue(stripped)) {
			return { kind: "parse_error", detail: "incomplete or non-value fill_blank declaration", truncated: true };
		}
		return classifyFillPrediction([stripped]);
	}
	const bracketPseudo = /^\[.*\]$/su.test(stripped);
	if (bracketPseudo) return parseChoiceFragment(question, stripped);
	if (/^[[\]{}"]/u.test(stripped)) {
		return { kind: "parse_error", detail: "unclosed choice declaration", truncated: true };
	}
	const syntax = parseChoiceSyntax(question, stripped);
	if (syntax.kind === "keys") return evalKeysAsChoice(question, syntax.keys, stripped);
	if (syntax.kind === "blank") return { kind: "missing_prediction", detail: "blank choice marker" };
	if (syntax.kind === "invalid") return { kind: "invalid_format", detail: syntax.detail, raw: stripped };
	if (syntax.kind === "ambiguous") return { kind: "parse_error", detail: syntax.detail };
	return { kind: "parse_error", detail: "choice marker payload is not a clear label answer" };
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
		if (question.question_type === "single_choice") {
			if (keys.length !== 1) {
				return { kind: "invalid_format", detail: "single_choice requires exactly one option key", raw: trimmed };
			}
			// Unambiguous single key in a bracketed pseudo-array is safe to accept directly in R1.
			return evalKeysAsChoice(question, keys, trimmed);
		}
		return needsReformatChoice(rawPayload, keys);
	}
	if (/^[[\]{}"]/u.test(trimmed)) {
		return { kind: "parse_error", detail: "unclosed or malformed answer fragment", truncated: true };
	}
	const syntax = parseChoiceSyntax(question, rawPayload);
	if (syntax.kind === "keys") return needsReformatChoice(rawPayload, syntax.keys);
	if (syntax.kind === "blank") return { kind: "missing_prediction", detail: "blank fragment" };
	if (syntax.kind === "invalid") return { kind: "invalid_format", detail: syntax.detail };
	if (syntax.kind === "ambiguous") return { kind: "parse_error", detail: syntax.detail };
	return { kind: "parse_error", detail: "answer fragment is not a clear choice label list" };
}

function isJsonDeclarationValue(value: unknown): boolean {
	if (Array.isArray(value) || typeof value === "string") return true;
	return isPlainObject(value) && ("prediction" in value || "selected_choices" in value);
}

function addJsonDeclaration(question: BlindQuestion, raw: unknown, rawText: string, declarations: Declaration[]): void {
	if (Array.isArray(raw) || typeof raw === "string") {
		declarations.push({ source: "r1_content_json", result: evalJsonValue(question, raw, rawText) });
		return;
	}
	if (isPlainObject(raw)) {
		for (const result of evaluateObjectDeclaration(question, raw)) {
			declarations.push({ source: "r1_content_json", result });
		}
	}
}

type ParsedBareJsonLine = {
	readonly value: unknown;
	readonly rawText: string;
};

function parseBareJsonLine(text: string): ParsedBareJsonLine | null {
	const trimmed = text.trim();
	if (!/^[[{"]./u.test(trimmed)) return null;
	const parsed = tryParseJson(stripVerifiableWrappers(trimmed));
	if (!parsed.ok) return null;
	const value = parsed.value;
	if (!Array.isArray(value) && !isPlainObject(value) && typeof value !== "string") return null;
	return { value, rawText: trimmed };
}

function isAnswerShapedJsonValue(value: unknown): boolean {
	if (Array.isArray(value)) return value.every((entry) => typeof entry === "string");
	if (typeof value === "string") return true;
	return isPlainObject(value) && ("prediction" in value || "selected_choices" in value);
}

function analyzeContent(question: BlindQuestion, content: string): ContentAnalysis {
	const declarations: Declaration[] = [];
	const lines = content.split(/\r?\n/u);
	const lastIndex = lastNonEmptyLineIndex(lines);
	if (lastIndex < 0) return { declarations };

	// 1. All explicit marker lines anywhere in the visible content are collected; conflicts are resolved later.
	for (const line of lines) {
		if (FROZEN_MARKER.test(line)) {
			declarations.push({
				source: "r1_content_marker",
				result: evaluateDeclaredPayload(question, markerPayload(line) ?? ""),
			});
		} else if (GENERIC_MARKER.test(line)) {
			declarations.push({
				source: "r1_generic_marker",
				result: evaluateDeclaredPayload(question, markerPayload(line) ?? ""),
			});
		}
	}

	// 2. Complete JSON declarations: whole content, trailing fenced block (complete open/close pair), and a
	//    trailing bare-JSON final block. Example/quotation cues and calculation arrays inside derivation are ignored.
	const strippedWhole = stripVerifiableWrappers(content);
	const wholeParsed = tryParseJson(strippedWhole);
	if (wholeParsed.ok && isJsonDeclarationValue(wholeParsed.value)) {
		addJsonDeclaration(question, wholeParsed.value, strippedWhole, declarations);
	}
	const fenceMatch = /(?:^|\r?\n)[ \t]*```[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/u.exec(content);
	if (fenceMatch) {
		const prefix = content.slice(0, fenceMatch.index);
		if (!UNTRUSTED_VISIBLE_CUE.test(prefix)) {
			const inner = fenceMatch[1].trim();
			const parsed = tryParseJson(inner);
			if (parsed.ok && isJsonDeclarationValue(parsed.value)) {
				addJsonDeclaration(question, parsed.value, inner, declarations);
			}
		}
	}
	const trailingJsonLines: { readonly index: number; readonly parsed: ParsedBareJsonLine }[] = [];
	for (let index = lastIndex; index >= 0; index--) {
		const parsed = parseBareJsonLine(lines[index]);
		if (!parsed) break;
		trailingJsonLines.unshift({ index, parsed });
	}
	if (trailingJsonLines.length > 0) {
		const prefix = lines.slice(0, trailingJsonLines[0].index).join("\n");
		if (!UNTRUSTED_VISIBLE_CUE.test(prefix)) {
			const answerShaped = trailingJsonLines.filter((item) => isAnswerShapedJsonValue(item.parsed.value));
			const chosen = answerShaped.length > 0 ? answerShaped : [trailingJsonLines[trailingJsonLines.length - 1]];
			for (const item of chosen) {
				addJsonDeclaration(question, item.parsed.value, item.parsed.rawText, declarations);
			}
		}
	}
	if (declarations.length > 0) return { declarations };

	// 3. No explicit declaration: an unambiguous standalone answer or final-line choice label.
	const lastLine = lines[lastIndex].trim();
	if (question.question_type === "fill_blank") {
		const standalone = isStandaloneFillValue(content);
		if (standalone !== null) {
			declarations.push({ source: "r1_standalone", result: classifyFillPrediction([standalone]) });
		}
		return { declarations };
	}

	const wholeTrim = content.trim();
	if (ACKNOWLEDGEMENT.test(wholeTrim)) return { declarations };
	if (!/[\r\n]/u.test(wholeTrim)) {
		if (/^[[{"]./u.test(wholeTrim)) {
			if (parseBareJsonLine(wholeTrim) !== null) return { declarations };
			declarations.push({ source: "r1_content_last_line", result: evaluateDeclaredPayload(question, wholeTrim) });
			return { declarations };
		}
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
	if (lastLine.length > 0) {
		if (/^[[{"]./u.test(lastLine)) {
			if (parseBareJsonLine(lastLine) !== null) return { declarations };
			declarations.push({ source: "r1_content_last_line", result: evaluateDeclaredPayload(question, lastLine) });
			return { declarations };
		}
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
		if (lastSyntax.kind === "ambiguous" && lastIndex > 0) {
			declarations.push({
				source: "r1_content_last_line",
				result: { kind: "parse_error", detail: lastSyntax.detail },
			});
			return { declarations };
		}
	}
	return { declarations };
}

function analyzeReasoning(question: BlindQuestion, reasoning: string): RecoveryOutcome | null {
	const lines = reasoning.split(/\r?\n/u);
	const markerLines = lines.filter((line) => FROZEN_MARKER.test(line));
	if (markerLines.length === 0) return null;
	const declarations: Declaration[] = markerLines.map((line) => ({
		source: "r1_reasoning_marker",
		result: evaluateDeclaredPayload(question, markerPayload(line) ?? ""),
	}));
	const combined = combineDeclarations(declarations);
	if (combined.status === "missing_prediction") return null;
	if (combined.status !== "valid") {
		return {
			status: "parse_error",
			detail: "reasoning_content declarations are not a unique complete final marker",
			evidence: ["reasoning_marker"],
		};
	}
	const lastIndex = lastNonEmptyLineIndex(lines);
	if (lastIndex < 0 || !FROZEN_MARKER.test(lines[lastIndex])) return null;
	if (REASONING_UNTRUSTED_CUE.test(reasoning)) return null;
	return {
		status: "valid",
		prediction: combined.prediction,
		source: "r1_reasoning_marker",
		rawPrediction: combined.rawPrediction,
		recoveredFromReasoning: true,
	};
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

	if (declarations.length > 0) {
		const fragmentDeclarations = declarations.filter(
			(d): d is Declaration & { result: Extract<CandidateResult, { kind: "needs_reformat" }> } =>
				d.result.kind === "needs_reformat",
		);
		if (fragmentDeclarations.length > 0) {
			if (declarations.length === 1) {
				const fragment = fragmentDeclarations[0].result.fragment;
				return { status: "needs_reformat", detail: "clear answer fragment needs format repair", fragment };
			}
			return { status: "conflict", detail: "fragment declaration conflicts with another declaration" };
		}
		const combined = combineDeclarations(declarations);
		if (
			combined.status === "parse_error" &&
			completion.finishReason === "length" &&
			declarations.every(
				(d) =>
					d.result.kind === "parse_error" &&
					(d.result as Extract<CandidateResult, { kind: "parse_error" }>).truncated === true,
			)
		) {
			return { status: "truncated", detail: "incomplete declaration truncated at output limit" };
		}
		return combined;
	}

	const content = completion.content;
	const trimmed = content.trim();
	// Explicit abstention in the visible response always wins over reasoning-channel fallback and length status.
	if (hasVisibleAbstention(content)) return { status: "missing_prediction", detail: "explicit abstention" };

	// Visible content/tool has no declaration: strict, unique frozen-marker fallback from reasoning_content only.
	const reasoningOutcome = analyzeReasoning(question, completion.reasoningContent ?? "");
	if (reasoningOutcome) return reasoningOutcome;

	if (completion.finishReason === "length") {
		return { status: "truncated", detail: "output truncated with no complete answer" };
	}
	if (completion.finishReason === "tool_calls" && completion.toolCalls.length === 0) {
		return { status: "protocol_loss", detail: "finish_reason tool_calls without tool calls" };
	}
	if (trimmed.length === 0) return { status: "missing_prediction", detail: "empty response content" };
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
	let structuredDeclaration = false;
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
		structuredDeclaration = true;
		if (typeof value === "string" && question.question_type === "fill_blank") arrays.push([value]);
		else arrays.push(value);
	}
	const lines = completion.content.split(/\r?\n/u);
	for (const line of lines) {
		if (FROZEN_MARKER.test(line) || GENERIC_MARKER.test(line)) {
			structuredDeclaration = true;
			const payload = markerPayload(line) ?? "";
			const parsed = tryParseJson(stripVerifiableWrappers(payload));
			if (!parsed.ok) return { kind: "rejected", detail: "repair marker payload is not valid JSON" };
			arrays.push(parsed.value);
			continue;
		}
		// Any extra bare JSON declaration in a repair response must also agree; conflicting declarations are rejected.
		const extra = parseBareJsonLine(line);
		if (extra) arrays.push(extra.value);
	}
	if (!structuredDeclaration) return { kind: "missing" };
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
