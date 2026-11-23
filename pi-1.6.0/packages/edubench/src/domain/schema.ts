import type { BenchmarkQuestion, DatasetAsset, ParsedDataset, QuarantinedRecord, QuarantineReason } from "./types.ts";

export function parseDatasetJsonl(text: string): ParsedDataset {
	const questions: BenchmarkQuestion[] = [];
	const quarantined: QuarantinedRecord[] = [];
	const seen = new Set<string>();
	const lines = text.replace(/^\uFEFF/, "").split("\n");
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (!line.trim()) continue;
		let raw: unknown;
		try {
			raw = JSON.parse(line);
		} catch {
			quarantined.push({ recordNumber: index + 1, id: null, reason: "invalid_json", raw: line });
			continue;
		}
		collectRecord(raw, index + 1, seen, questions, quarantined);
	}
	return { questions, quarantined };
}

export function parseDatasetJson(text: string): ParsedDataset {
	let raw: unknown;
	try {
		raw = JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch {
		return { questions: [], quarantined: [{ recordNumber: 1, id: null, reason: "invalid_json", raw: text }] };
	}
	const questions: BenchmarkQuestion[] = [];
	const quarantined: QuarantinedRecord[] = [];
	const seen = new Set<string>();
	const records: readonly unknown[] = Array.isArray(raw) ? raw : [raw];
	for (const [index, record] of records.entries()) {
		collectRecord(record, index + 1, seen, questions, quarantined);
	}
	return { questions, quarantined };
}

export function normalizeChoiceKey(key: string): string {
	return key.trim().toUpperCase();
}

function collectRecord(
	raw: unknown,
	recordNumber: number,
	seen: Set<string>,
	questions: BenchmarkQuestion[],
	quarantined: QuarantinedRecord[],
): void {
	const result = parseQuestion(raw);
	if (typeof result === "string") {
		const id = isRecord(raw) && isNonemptyString(raw.id) ? raw.id.trim() : null;
		quarantined.push({ recordNumber, id, reason: result, raw });
	} else if (seen.has(result.id)) {
		quarantined.push({ recordNumber, id: result.id, reason: "duplicate_id", raw });
	} else {
		seen.add(result.id);
		questions.push(result);
	}
}

function parseQuestion(raw: unknown): BenchmarkQuestion | QuarantineReason {
	if (!isRecord(raw)) return "invalid_record";
	if (raw.schema_version !== undefined && raw.schema_version !== "1.0.0") return "invalid_schema_version";
	if (!isNonemptyString(raw.id)) return "invalid_id";
	if (raw.question_type !== "single_choice" && raw.question_type !== "multiple_choice") {
		return "unsupported_question_type";
	}
	if (!isNonemptyString(raw.question)) return "invalid_question";

	const choices = parseChoices(raw.choices);
	if (!choices) return "invalid_choices";
	const answers = parseAnswers(raw.answers, choices);
	if (!answers || (raw.question_type === "single_choice" && answers.length !== 1)) return "invalid_answers";

	const imgUrl = raw.img_url ?? null;
	if (imgUrl !== null && !isRelativeAssetPath(imgUrl)) return "invalid_asset_path";
	const metadata = raw.metadata === undefined ? {} : raw.metadata;
	if (!isRecord(metadata)) return "invalid_metadata";
	const assets = parseAssets(metadata.assets, choices);
	if (!assets) return "invalid_asset_path";

	const content = metadata.content === undefined ? {} : metadata.content;
	if (!isRecord(content)) return "invalid_metadata";
	const points = content.knowledge_points === undefined ? [] : content.knowledge_points;
	if (!Array.isArray(points) || !points.every(isNonemptyString)) return "invalid_metadata";

	const extensions = metadata.extensions === undefined ? {} : metadata.extensions;
	if (!isRecord(extensions)) return "invalid_metadata";
	const variantOf = extensions.variant_of ?? null;
	const id = raw.id.trim();
	if (variantOf !== null && (!isNonemptyString(variantOf) || variantOf.trim() === id)) return "invalid_variant";

	return {
		schemaVersion: "1.0.0",
		id,
		questionType: raw.question_type,
		question: raw.question,
		choices,
		answers,
		imgUrl,
		assets,
		knowledgePoints: [...new Set(points.map((point) => point.trim()))],
		variantOf: variantOf?.trim() ?? null,
	};
}

function parseChoices(value: unknown): Readonly<Record<string, string>> | null {
	if (!isRecord(value)) return null;
	const choices = new Map<string, string>();
	for (const [rawKey, choice] of Object.entries(value)) {
		const key = normalizeChoiceKey(rawKey);
		if (!key || choices.has(key) || !isNonemptyString(choice)) return null;
		choices.set(key, choice);
	}
	return choices.size >= 2 ? Object.fromEntries(choices) : null;
}

function parseAnswers(value: unknown, choices: Readonly<Record<string, string>>): readonly string[] | null {
	if (!Array.isArray(value) || value.length === 0 || !value.every(isNonemptyString)) return null;
	const keys = value.map(normalizeChoiceKey);
	return new Set(keys).size === keys.length && keys.every((key) => Object.hasOwn(choices, key)) ? keys.sort() : null;
}

function parseAssets(value: unknown, choices: Readonly<Record<string, string>>): readonly DatasetAsset[] | null {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return null;
	const assets: DatasetAsset[] = [];
	for (const asset of value as readonly unknown[]) {
		if (!isRecord(asset) || !isRelativeAssetPath(asset.path) || !isNonemptyString(asset.type)) return null;
		const role = asset.role ?? null;
		if (role !== null && !isNonemptyString(role)) return null;
		const choiceKey = asset.choice_id ?? null;
		if (choiceKey !== null && !isNonemptyString(choiceKey)) return null;
		const choiceId = choiceKey === null ? null : normalizeChoiceKey(choiceKey);
		if (choiceId !== null && !Object.hasOwn(choices, choiceId)) return null;
		assets.push({ path: asset.path, type: asset.type, role, choiceId });
	}
	return assets;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonemptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isRelativeAssetPath(value: unknown): value is string {
	return (
		isNonemptyString(value) &&
		!/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(value) &&
		!value.includes("\\") &&
		!value.includes("\0") &&
		!value.split("/").includes("..")
	);
}
