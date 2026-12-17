import { createHash } from "node:crypto";
import type { Api, Model, ProviderHeaders } from "@earendil-works/pi-ai";
import { VERSION } from "@earendil-works/pi-coding-agent";
import type { RunProtocol } from "../domain/types.ts";
import { MAX_TRIAL_TURNS } from "../domain/types.ts";
import { BENCHMARK_SYSTEM_PROMPT, SUBMIT_ANSWER_PARAMETERS, SUBMIT_ANSWER_TOOL_NAME } from "./extension.ts";

type RunProtocolInput = Pick<
	RunProtocol,
	"datasetSha256" | "provider" | "modelId" | "api" | "baseUrl" | "thinkingLevel" | "shuffleSeeds" | "trialSelection"
> & { readonly model?: Model<Api>; readonly effectiveHeaders?: ProviderHeaders };

export function createRunProtocol(input: RunProtocolInput): RunProtocol {
	const endpoint = new URL(input.baseUrl);
	endpoint.username = "";
	endpoint.password = "";
	endpoint.hash = "";
	const model = input.model;
	const modelConfigSha256 = sha256(
		canonicalJson({
			baseUrl: endpoint.href,
			modelHeaders: routingHeaders({ ...model?.headers, ...input.effectiveHeaders }),
			input: model?.input,
			inputLimits: model?.inputLimits,
			reasoning: model?.reasoning,
			thinkingLevelMap: model?.thinkingLevelMap,
			promptCache: model?.promptCache,
			contextWindow: model?.contextWindow,
			maxTokens: model?.maxTokens,
			samplingParams: model?.samplingParams,
			samplingParamsByThinkingLevel: model?.samplingParamsByThinkingLevel,
			compat: model?.compat,
		}),
	);
	endpoint.search = "";
	const protocol = {
		schemaVersion: "1.0.0",
		piVersion: VERSION,
		nodeVersion: process.version,
		datasetSha256: input.datasetSha256,
		systemPromptSha256: sha256(BENCHMARK_SYSTEM_PROMPT),
		toolSchemaSha256: sha256(JSON.stringify({ name: SUBMIT_ANSWER_TOOL_NAME, parameters: SUBMIT_ANSWER_PARAMETERS })),
		provider: input.provider,
		modelId: input.modelId,
		api: input.api,
		baseUrl: endpoint.href,
		modelConfigSha256,
		thinkingLevel: input.thinkingLevel,
		maxTurns: MAX_TRIAL_TURNS,
		shuffleSeeds: Object.freeze([...input.shuffleSeeds]),
		...(input.trialSelection === undefined ? {} : { trialSelection: input.trialSelection }),
	} satisfies Omit<RunProtocol, "protocolHash">;
	return Object.freeze({ ...protocol, protocolHash: hashRunProtocol(protocol) });
}

export function hashRunProtocol(protocol: Omit<RunProtocol, "protocolHash">): string {
	return sha256(canonicalJson(Object.fromEntries(Object.entries(protocol).filter(([key]) => key !== "protocolHash"))));
}

function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_key, item: unknown) =>
		typeof item === "object" && item !== null && !Array.isArray(item)
			? Object.fromEntries(
					Object.entries(item).sort(([left], [right]) => (left < right ? -1 : Number(left > right))),
				)
			: item,
	);
}

function routingHeaders(headers: ProviderHeaders): ProviderHeaders | undefined {
	const credentialName =
		/(?:^|[-_])(?:authorization|cookie|token|secret|credentials?|api[-_]?key|signature)(?:$|[-_])/i;
	const entries = Object.entries(headers)
		.filter(([name]) => !credentialName.test(name))
		.map(([name, value]) => [name.toLowerCase(), value] as const);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function sha256(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}
