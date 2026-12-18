/** Strict, value-safe sanitizers for optional external configuration snapshots. */

import { isPlainObject, sha256Hex } from "./normalization.ts";

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

const TOP_LEVEL_KEYS = new Set([
	"default_generation_settings",
	"total_slots",
	"model_alias",
	"model_ftype",
	"model_path",
	"modalities",
	"media_marker",
	"endpoint_slots",
	"endpoint_props",
	"endpoint_metrics",
	"ui",
	"ui_settings",
	"chat_template",
	"chat_template_caps",
	"bos_token",
	"eos_token",
	"build_info",
	"is_sleeping",
	"cors_proxy_enabled",
]);

const GENERATION_PARAM_KEYS = new Set([
	"seed",
	"temperature",
	"dynatemp_range",
	"dynatemp_exponent",
	"top_k",
	"top_p",
	"min_p",
	"top_n_sigma",
	"xtc_probability",
	"xtc_threshold",
	"typical_p",
	"repeat_last_n",
	"repeat_penalty",
	"presence_penalty",
	"frequency_penalty",
	"dry_multiplier",
	"dry_base",
	"dry_allowed_length",
	"dry_penalty_last_n",
	"mirostat",
	"mirostat_tau",
	"mirostat_eta",
	"adaptive_target",
	"adaptive_decay",
	"max_tokens",
	"n_predict",
	"n_keep",
	"n_discard",
	"ignore_eos",
	"stream",
	"n_probs",
	"min_keep",
	"chat_format",
	"reasoning_format",
	"reasoning_in_content",
	"generation_prompt",
	"samplers",
	"speculative.types",
	"timings_per_token",
	"post_sampling_probs",
	"backend_sampling",
	"lora",
]);

const STORED_GENERATION_PARAMS = [
	"seed",
	"temperature",
	"top_p",
	"top_k",
	"min_p",
	"max_tokens",
	"n_predict",
	"chat_format",
	"reasoning_format",
	"reasoning_in_content",
	"ignore_eos",
	"stream",
	"samplers",
] as const;

const MODALITY_KEYS = new Set(["vision", "video", "audio"]);
const TEMPLATE_CAP_KEYS = new Set([
	"supports_object_arguments",
	"supports_parallel_tool_calls",
	"supports_preserve_reasoning",
	"supports_reasoning_effort",
	"supports_string_content",
	"supports_system_role",
	"supports_tool_calls",
	"supports_tools",
	"supports_typed_content",
]);

function boundedString(value: unknown, label: string, maxLength = 256): string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > maxLength ||
		/[\u0000-\u001f\u007f]/.test(value)
	) {
		throw new ConfigError(`${label} must be a bounded non-empty single-line string`);
	}
	return value;
}

function finiteNumber(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new ConfigError(`${label} must be a finite number`);
	return value;
}

function nonnegativeInteger(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new ConfigError(`${label} must be a non-negative integer`);
	}
	return value;
}

function booleanValue(value: unknown, label: string): boolean {
	if (typeof value !== "boolean") throw new ConfigError(`${label} must be a boolean`);
	return value;
}

function plainObject(value: unknown, label: string): Record<string, unknown> {
	if (!isPlainObject(value)) throw new ConfigError(`${label} must be a JSON object`);
	return value;
}

function assertKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
	for (const key of Object.keys(value)) {
		if (!allowed.has(key)) throw new ConfigError(`${label} contains an undeclared or forbidden field`);
	}
}

function sanitizeGenerationSettings(value: unknown): Record<string, unknown> {
	const settings = plainObject(value, "server_props.default_generation_settings");
	assertKeys(settings, new Set(["n_ctx", "params"]), "server_props.default_generation_settings");
	const result: Record<string, unknown> = {};
	if ("n_ctx" in settings)
		result.n_ctx = nonnegativeInteger(settings.n_ctx, "server_props.default_generation_settings.n_ctx");
	if ("params" in settings) {
		const params = plainObject(settings.params, "server_props.default_generation_settings.params");
		assertKeys(params, GENERATION_PARAM_KEYS, "server_props.default_generation_settings.params");
		const stored: Record<string, unknown> = {};
		for (const key of Object.keys(params)) {
			const raw = params[key];
			if (Array.isArray(raw)) {
				if (!raw.every((entry): entry is string => typeof entry === "string")) {
					throw new ConfigError("server_props.default_generation_settings.params array values must be strings");
				}
			} else if (typeof raw === "number") {
				finiteNumber(raw, "server_props.default_generation_settings.params");
			} else if (typeof raw !== "string" && typeof raw !== "boolean") {
				throw new ConfigError(
					"server_props.default_generation_settings.params values must be scalar or string arrays",
				);
			} else if (typeof raw === "string" && raw.length > 512) {
				throw new ConfigError("server_props.default_generation_settings.params string is too long");
			}
		}
		for (const key of STORED_GENERATION_PARAMS) {
			if (key in params) stored[key] = params[key];
		}
		result.params = stored;
	}
	return result;
}

function sanitizeModalities(value: unknown): Record<string, boolean> {
	const input = plainObject(value, "server_props.modalities");
	assertKeys(input, MODALITY_KEYS, "server_props.modalities");
	const result: Record<string, boolean> = {};
	for (const [key, raw] of Object.entries(input)) result[key] = booleanValue(raw, `server_props.modalities.${key}`);
	return result;
}

function sanitizeTemplateCaps(value: unknown): Record<string, boolean> {
	const input = plainObject(value, "server_props.chat_template_caps");
	assertKeys(input, TEMPLATE_CAP_KEYS, "server_props.chat_template_caps");
	const result: Record<string, boolean> = {};
	for (const [key, raw] of Object.entries(input)) {
		result[key] = booleanValue(raw, `server_props.chat_template_caps.${key}`);
	}
	return result;
}

/**
 * Accepts a llama.cpp /props JSON object and emits a redacted summary with only
 * typed, allowlisted modeling fields. Unknown fields, answer-shaped keys, arrays
 * posing as props, credentials, raw prompt/path/template text and nested sentinels
 * are rejected before any request or run directory is created.
 */
export function sanitizeServerProps(value: unknown): Record<string, unknown> {
	const input = plainObject(value, "server_props");
	if (Object.keys(input).length === 0) throw new ConfigError("server_props must not be empty");
	assertKeys(input, TOP_LEVEL_KEYS, "server_props");
	const output: Record<string, unknown> = {};
	if ("default_generation_settings" in input) {
		output.default_generation_settings = sanitizeGenerationSettings(input.default_generation_settings);
	}
	if ("total_slots" in input) output.total_slots = nonnegativeInteger(input.total_slots, "server_props.total_slots");
	if ("model_alias" in input) output.model_alias = boundedString(input.model_alias, "server_props.model_alias", 128);
	if ("model_ftype" in input) output.model_ftype = boundedString(input.model_ftype, "server_props.model_ftype", 64);
	if ("model_path" in input) {
		const path = boundedString(input.model_path, "server_props.model_path", 1024);
		output.model_path_sha256 = sha256Hex(path);
		const basename = path.split(/[\\/]/u).pop() ?? "";
		output.model_file = basename.length > 0 && basename.length <= 128 ? basename : null;
	}
	if ("modalities" in input) output.modalities = sanitizeModalities(input.modalities);
	if ("media_marker" in input)
		output.media_marker = boundedString(input.media_marker, "server_props.media_marker", 64);
	for (const flag of [
		"endpoint_slots",
		"endpoint_props",
		"endpoint_metrics",
		"ui",
		"is_sleeping",
		"cors_proxy_enabled",
	] as const) {
		if (flag in input) output[flag] = booleanValue(input[flag], `server_props.${flag}`);
	}
	if ("ui_settings" in input) {
		const uiSettings = plainObject(input.ui_settings, "server_props.ui_settings");
		if (Object.keys(uiSettings).length > 0)
			throw new ConfigError("server_props.ui_settings contains undeclared fields");
		output.ui_settings = {};
	}
	if ("chat_template" in input) {
		const template = input.chat_template;
		if (typeof template !== "string" || template.length > 1_000_000) {
			throw new ConfigError("server_props.chat_template must be a bounded string");
		}
		output.chat_template_sha256 = sha256Hex(template);
		output.chat_template_chars = template.length;
	}
	if ("chat_template_caps" in input) output.chat_template_caps = sanitizeTemplateCaps(input.chat_template_caps);
	if ("bos_token" in input) boundedString(input.bos_token, "server_props.bos_token", 64);
	if ("eos_token" in input) boundedString(input.eos_token, "server_props.eos_token", 64);
	if ("build_info" in input) output.build_info = boundedString(input.build_info, "server_props.build_info", 128);
	return output;
}
