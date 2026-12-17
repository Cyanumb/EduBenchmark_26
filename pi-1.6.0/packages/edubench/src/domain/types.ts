export type ChoiceQuestionType = "single_choice" | "multiple_choice";

export type DatasetAsset = {
	readonly path: string;
	readonly type: string;
	readonly role: string | null;
	readonly choiceId: string | null;
};

export type BenchmarkQuestion = {
	readonly schemaVersion: "1.0.0";
	readonly id: string;
	readonly questionType: ChoiceQuestionType;
	readonly question: string;
	readonly choices: Readonly<Record<string, string>>;
	readonly answers: readonly string[];
	readonly imgUrl: string | null;
	readonly assets: readonly DatasetAsset[];
	readonly knowledgePoints: readonly string[];
	readonly variantOf: string | null;
};

export type QuarantineReason =
	| "invalid_json"
	| "invalid_record"
	| "invalid_schema_version"
	| "invalid_id"
	| "duplicate_id"
	| "unsupported_question_type"
	| "invalid_question"
	| "invalid_choices"
	| "invalid_answers"
	| "invalid_asset_path"
	| "invalid_metadata"
	| "invalid_variant";

export type QuarantinedRecord = {
	readonly recordNumber: number;
	readonly id: string | null;
	readonly reason: QuarantineReason;
	readonly raw: unknown;
};

export type ParsedDataset = {
	readonly questions: readonly BenchmarkQuestion[];
	readonly quarantined: readonly QuarantinedRecord[];
};

export type ShuffledTrialQuestion = {
	readonly question: BenchmarkQuestion;
	readonly shuffledToOriginalKey: Readonly<Record<string, string>>;
};

export type SubmissionPayload = {
	readonly selected_choices: readonly string[];
};

/** Why a trial needed more than one inference. "none" marks a first-turn answer. */
export type RepairKind = "none" | "no_tool_call" | "wrong_tool" | "invalid_choice_labels" | "length" | "error";

/** Inferences allowed per trial: one answer attempt plus two repair rounds. */
export const MAX_TRIAL_TURNS = 3;
export type TrialTurns = 1 | 2 | 3;
export type ErrorTrialTurns = 0 | 1 | 2 | 3;

export type GradeResult = {
	readonly score: 0 | 1;
	readonly formatCompliant: boolean;
	readonly normalizedAnswer: readonly string[];
};

export type TrialUsage = {
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly reportedReasoningTokens: number | null;
	readonly cotCharLength: number;
};

export type TrialIdentity = {
	readonly trialKey: string;
	readonly trialId: string;
	readonly questionId: string;
} & (
	| { readonly taskKind: "base" | "variant"; readonly seed: null }
	| { readonly taskKind: "shuffled"; readonly seed: number }
);

export type TrialObservation = TrialIdentity &
	(
		| ({
				readonly status: "completed";
				readonly turns: TrialTurns;
				readonly usage: TrialUsage;
				/** True only when one inference answered correctly with no visible answer text and one submission. */
				readonly firstTurnCompliant: boolean;
				/** True when a repair round rescued a valid submission. */
				readonly repaired: boolean;
				readonly repairKind: RepairKind;
		  } & GradeResult)
		| { readonly status: "error"; readonly turns: ErrorTrialTurns; readonly error: string }
	);

export type RunProtocol = {
	readonly schemaVersion: "1.0.0";
	readonly piVersion: string;
	readonly nodeVersion: string;
	readonly datasetSha256: string;
	readonly systemPromptSha256: string;
	readonly toolSchemaSha256: string;
	readonly provider: string;
	readonly modelId: string;
	readonly api: string;
	readonly baseUrl: string;
	readonly modelConfigSha256: string;
	readonly thinkingLevel: string;
	readonly maxTurns: typeof MAX_TRIAL_TURNS;
	readonly shuffleSeeds: readonly number[];
	readonly trialSelection?: "variant-pairs";
	readonly protocolHash: string;
};
