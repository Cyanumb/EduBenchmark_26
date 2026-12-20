/** Resolve explicit revisions and closed visible conclusions ahead of the historical v11 collector. */
import {
	blankCount,
	displayedBlankList,
	displayValue,
	literalChoiceKeys,
	literalFillValues,
} from "./answer-display.ts";
import { normalizeWidthTrim } from "./normalization.ts";
import {
	analyzeCompletionV10,
	analyzeCompletionV11,
	normalizeChoiceDisplayText,
	type PhaseBResult,
	phaseBCandidateOf,
	RECOVERY_VERSION_V10,
	RECOVERY_VERSION_V11,
	type RecoveryOutcomeV8,
	type V8Evidence,
	verifyPhaseBSubmission,
} from "./recovery-v8.ts";
import type { BlindQuestion, ParsedCompletion, TextProtocol } from "./types.ts";

export const RECOVERY_VERSION_V12 = "text-recover-v12";
export const RECOVERY_VERSION_V13 = "text-recover-v13";
export const RECOVERY_VERSION_V14 = "text-recover-v14";
export const RECOVERY_VERSION_V15 = "text-recover-v15";
export const RECOVERY_VERSION_V16 = "text-recover-v16";
export const RECOVERY_VERSION_V17 = "text-recover-v17";
export const RECOVERY_VERSION_V18 = "text-recover-v18";
export const RECOVERY_VERSION_V19 = "text-recover-v19";
export const RECOVERY_VERSION_V20 = "text-recover-v20";
export const RECOVERY_VERSION_V21 = "text-recover-v21";
type StatementRevision = "v16" | "v17" | "v18" | "v19" | "v20" | "v21";
type Revision = "v12" | "v13" | "v14" | StatementRevision;
type CompletionGate = { readonly partial?: boolean; readonly protocolErrors?: number };

type Claim = {
	start: number;
	end: number;
	payload: string;
	closed: boolean;
	final: boolean;
	natural?: boolean;
	positioned?: boolean;
	compound?: boolean;
	displayed?: readonly string[];
	slotLabel?: boolean;
	equation?: string;
	repeatedSubject?: boolean;
};
const HEADER =
	/^(?:(?:因此|所以|故|综上(?:所述)?|由此可知|那么|thus|therefore)[，,、:：\s]*)?(?:(?:本题|此题|我(?:们)?)(?:会|的)?\s*)?(?:(?:(?:最终|最后|正确)?的?答案|正确的?选项|最终选择|最终正确的?选项|最终结论|最终输出|最终填写内容|结论|选择题(?=[:：]))|(?:final[ _]+)?(?:answer(?: selection)?|choice|decision)|correct\s+(?:answer|option)|故填|应填|填入)\s*(?:(?:应当|应该|应)?(?:是|为|有|选择|选(?!项))|is\b|[：:])\s*[:：]?\s*/iu;
const SELECT =
	/^(?:(?:因此|所以|故|综上(?:所述)?|因此可知|thus|therefore)[，,、:：\s]*)?(?:(?:本题|此题|我(?:们)?)(?:会|的)?\s*)?(?:(?:最终|最后|应该|应当|应|就|决定)*(?:选择(?!题)|选(?!项|择|举|用|出|定|取|手|拔))(?:的是|为)?|(?:I\s+(?:(?:would|will)\s+)?)?(?:choose|select|pick)\b)\s*[:：]?\s*/iu;
const REVISE =
	/(?:^|[。；;！!，,\n]|[.]\s+)\s*(?:\*\*)?(?:(?:现在|我|答案)?(?:更正|纠正|修正|改正)(?:一下|为)?(?=[:：,，\s*]|最终|答案|$)|(?:但|我)?(?:最终)?改(?:为|成|选)|不对[，,]\s*(?:应该|应当|应)?选|correction\b|I\s+(?:change|revise)\s+my\s+answer\s+to\b)\s*[:：,，]?\s*(?:\*\*)?\s*/giu;
const RETRACTION =
	/(?:撤回|撤销|作废|取消提交|忽略(?:上|前|此)|刚才(?:说|选)?错|(?:答案|回答|结论)(?:是|存在)?有误|不对了|我错了|推翻(?:上述|前述|答案)|retract\b|withdraw\b|disregard\b)/iu;
const DOUBT =
	/(?:未确认|未完成|暂无|我不会|无法给出|推理到|以上步骤|不确定|无法(?:判断|确定|作答|回答)|不知道|不作答|放弃作答|未确定|尚未|不能确定|也许|可能(?:是|为|不|选)|有可能|或许|大概|猜测|我猜|暂定|暂选|待定|还需|重新考虑|等等|(?<!\p{L})(?:maybe|if|probably|perhaps|guess|wait|unsure|not sure|not certain|undetermined)\b)/iu;
const EXAMPLE = /(?:示例|样例|例子|举例|比如|例如|假设|假如|如果|假定|仅供参考|引用|草稿|for\s+example|\bexample\b)/iu;
const NEGATED =
	/(?:不是(?:我的)?(?:最终|正确)?答案|不是\s*[A-Z]\b|并非|不正确|答案错误|不能选|不应选|不要选|不成立|不是选项|(?:选项\s*)?[A-Z]\s*(?:是)?(?:不对|错误|是错的|错了)|\b(?:not|wrong|incorrect)\b)/iu;
const ALTERNATIVE = /(?:或(?:者)?|二选一|\bor\b)/iu;
const EXPLANATION =
	/[，,。；;]\s*(?:因为|由于|理由(?:是|为)?|原因(?:是|为)?|解析|解释|说明|分析|依据|根据|由题意|because\b|explanation\b)/iu;
const CONTEXT_CUE =
	/(?:示例|样例|例子|举例|例如|比如|格式示范|仅供参考|引用|草稿|example|for example|撤回以下答案|撤销|以下作废|如果.{0,30}可以写|^假设|^假如|^如果)[：:。.\s*]*$/iu;
// The following heading scopes bare values, fenced JSON and even apparent corrections inside the example.
const EXAMPLE_HEADING =
	/^[\t >#*_]*(?:(?:(?:here is|below is|this is)\s+)?(?:an?\s+)?(?:sample|example|illustrative|hypothetical|draft|mock)\s+(?:final\s+)?(?:answer|response|submission)|(?:以下是|下面是|仅供参考的|这是一个)?(?:示例|样例|示范|范例|假设)(?:作答|答案|回答|输出))[\t *_]*[：:]/imu;
const AFTERTHOUGHT =
	/(?:还要选|(?:实际上|其实)(?:我)?(?:选|不是)|不[，,]\s*应(?:该|当)?是|changed my mind|不是(?:我的)?(?:最终|正确)?答案|以上只是|我撤回|应改为)/iu;
const INCOMPLETE_FILL =
	/(?:未完成|未作答|暂无|推理到这里|以上步骤|我不会|未给出|尚未|无从判断|(?<!\*)[+*/^-]\s*$|\\(?:d?frac|tfrac)\s*\{[^{}]*\}\s*$)/iu;
const DISPLAY = /^(?:\$\$|\\\[|\\\(|\\(?:boxed|fbox)\s*\{|\*\*|__|`|\$)/u;

// A change of mind starts a new set of commitments. Merely saying "final" does not revoke an earlier one.
const CHANGE_OF_MIND =
	/(?:^|[。；;！!，,\n]|[.]\s+)\s*(?:(?:不(?:对)?|错了|说错了|no|sorry)[，,：:]\s*(?:(?:(?:应(?:该|当)?)?是|it (?:should be|is))\s*)?(?=(?:(?:我(?:们)?|最终|最后|应(?:当|该)?)*(?:选(?!项)|填(?!空)|改选)|(?:最终|最后|正确)?答案\s*[:：应为是选]|(?:the )?(?:correct |final )?answer\b|I (?:choose|pick|select)\b|[A-ZＡ-Ｚ](?![a-z])|[-+−\d]))|(?:再(?:次)?|最后|重新)(?:更正|修正|改正|改为|改成|改选)(?:为)?\s*[:：，,]?\s*)/iu;
const DIRECT_REVISION =
	/(?:^|[。；;！!，,\n]|[.]\s+)\s*(?:(?:我(?:们)?)?(?:现在|最终|最后)?(?:改填|改选|更正为|纠正为|改正为|修正为)|(?:我(?:们)?)?改变主意了?[，,：:\s]*(?:现在)?)\s*[:：]?\s*/iu;
const REVISION_V16 = new RegExp(
	`(?<replacement>${DIRECT_REVISION.source}|${CHANGE_OF_MIND.source})|${REVISE.source}`,
	"giu",
);
const SLOT_REVISION = /(?:^|[。；;！!，,\n]|[.]\s+)\s*(?:不(?:对)?|错了|no|sorry)[，,：:]\s*/iu;
const REVISION_V19 = new RegExp(`${REVISION_V16.source}|(?<slot>${SLOT_REVISION.source})`, "giu");
const DECLINED =
	/(?:不(?:会|能|想|愿|便|再)?(?:作答|回答|解答|提交)|(?:答|算|写|填|求|做|解)?不出来|无法(?:解题|求解|计算|填写|填入|提供|确认|得出|判断|回答|作答|确定)|不能确定|不清楚|尚无答案|放弃|弃答|拒答|未作答|待补|不知道|\b(?:cannot (?:answer|solve|determine)|no answer|I (?:do not|don't) know|undetermined|abstain)\b)/iu;
const SLOT_LABEL = /^第([一二三四五六七八九十\d]+)个?空\s*(?:应?填(?:写|入)?|是|为|[：:])\s*[:：]?\s*/u;
const SUBMISSION_HEADER =
	/^(?:(?:我(?:们)?|本题|此题|本人|最后|最终|填空(?:题)?|提交|给出|写出)的?\s*){0,4}(?:答(?:案)?|选择|作答)\s*(?:是|为|[：:])\s*[:：]?\s*/u;
const SUBMISSION_VERB =
	/^(?:(?:最终|最后)(?:我(?:们)?)?|我(?:们)?(?:最后|最终)?)(?:会|要|将)?(?:提交|作答|写入|写出|写)(?:的?(?:选项|答案))?(?:是|为)?\s*[:：]?\s*/u;
const WITHDRAWN =
	/(?:不选\s*[A-ZＡ-Ｚ]|[A-ZＡ-Ｚ]\s*项(?:是)?(?:不对|错|有误)|另一个可能的?(?:答案|选择)|以.{1,32}为准|不能作答|未想好|可能选|我放弃|无法(?:得出|算出|解答|解出)|不清楚|待补|未定|暂无答案|\b(?:unspecified|unknown|undecided|abstain)\b)/iu;
const STATEMENT_BOUNDARIES = /[。\n！!；;，,]|[.．](?=\s|$)/gu;
const LABEL_VERDICT =
	/\s*(?:(?:都|均|皆)(?:是|为)?|是)?正确(?:的)?(?:选项|答案)?$|\s+(?:is|are)\s+(?:both\s+|all\s+)?correct$/iu;
const EXPLICIT_FILL =
	/^(?:(?:所以|因此|故)[，,\s]*)?(?:(?:我(?:们)?|本题|此处|这里|最终|最后|应当|应该|应|决定|将)\s*)*(?:分别|依次)?(?:填(?:入|写)?(?!空)|所填的值)(?:的?(?:值|数值|答案|(?:关系|运算)?符号)(?=为|是|[：:]))?(?:的?是|为)?\s*[:：]?\s*/u;
export const TRANSCRIPTION_RULE = "v16_visible_payload";
export const TRANSCRIPTION_RULE_V19 = "v19_visible_payload";
export const TRANSCRIPTION_RULE_V20 = "v20_visible_payload";

function usesLayout(version: Revision): boolean {
	return version === "v20" || version === "v21";
}

// Versioned candidate tags bind the isolated B prompt and V to the grammar that selected the span.
const PAYLOAD_RULES = {
	v16: TRANSCRIPTION_RULE,
	v19: TRANSCRIPTION_RULE_V19,
	v20: TRANSCRIPTION_RULE_V20,
	v21: "v21_visible_payload",
} as const;
type PayloadVersion = keyof typeof PAYLOAD_RULES;
export function payloadVersion(rule: unknown): PayloadVersion | null {
	for (const key of ["v16", "v19", "v20", "v21"] as const) if (PAYLOAD_RULES[key] === rule) return key;
	return null;
}

function evidence(content: string, start: number, end: number, source: string): V8Evidence {
	return {
		channel: "content",
		source,
		span: { start, end },
		line: content.slice(0, start).split("\n").length,
		rules: [source],
		excerpt: content.slice(start, end).slice(0, 280),
	};
}

function blocked(detail: string, items: readonly V8Evidence[] = []): RecoveryOutcomeV8 {
	return { status: "parse_error", detail, evidence: items };
}

function markerAt(
	raw: string,
	kind: BlindQuestion["question_type"],
	version: Revision = "v12",
): { payload: string; final: boolean } | null {
	const text = raw
		.trim()
		.replace(/^(?:(?:#{2,6}|>|[-*])\s+)+/u, "")
		.replace(/^(?:the|my)\s+(?=(?:final\s+)?(?:answer|choice|decision)\b)/iu, "")
		.replace(/^(?:我认为|我觉得|在我看来)[，,\s]*/u, "")
		.replace(/^(?:\*\*|__)(?=(?:我的|最终|最后|正确)?(?:答案|最终答案)(?:是|为|选))/u, "");
	let heading = text
		.replace(/^(\*\*|__)((?:最终|最后|正确)?(?:选择|答案|结论)|answer selection)\1\s*[:：]\s*/iu, "$2：")
		.replace(/^(\*\*|__)([^*\n_]{1,25})\1\s*[:：]?\s*/u, (_whole, _mark: string, title: string) =>
			/(?:答案|结论|answer|choice|应填|故填|最终填写内容)/iu.test(title)
				? /[:：].+/u.test(title)
					? title
					: `${title.trim().replace(/[:：]$/u, "")}：`
				: _whole,
		);
	if (version !== "v12") {
		// Only normalize a label at the start of a declaration. Keep the right-hand side byte-for-byte.
		heading = heading.replace(/^参考答案(?=\s*[：:为是])/u, "答案");
		if (kind === "fill_blank") {
			heading = heading.replace(
				/^((?:(?:故|因此|所以|综上所述)[，, \t]*)?(?:最终|最后|正确)?)(?:填空(?:题|后)?的?|应填的|所填的|填写的)答案(?=\s*(?:[：:为是]|$))/u,
				"$1答案",
			);
		}
	}
	if (version === "v14" && kind !== "fill_blank") {
		heading = heading.replace(
			/^(?:(?:最终|本题|我)?(?:所选(?:择)?的?|选择的)?选项的?字母|所选选项)(?=\s*[:：是为])/u,
			"答案",
		);
	}
	if (/^(?:最终|最后|正确)?(?:答案|结论)$/u.test(heading)) return { payload: "", final: /最终|最后/u.test(heading) };
	const front = HEADER.exec(heading) ?? (kind === "fill_blank" ? null : SELECT.exec(heading));
	if (front) return { payload: heading.slice(front[0].length).trim(), final: /(?:最终|最后|final)/iu.test(front[0]) };
	if (kind !== "fill_blank") {
		const suffix =
			/^(?:选项\s*)?([A-Za-zＡ-Ｚａ-ｚ])\s*(?:选项)?\s*(?:是(?:唯一)?正确的?(?:答案|选项)|is (?:the )?correct (?:answer|option))[。.．]?$/iu.exec(
				heading,
			);
		if (suffix) return { payload: suffix[1], final: false };
	}
	return null;
}

// A slot may appear before the verb ("横线上填…") or after it ("填入横线上的值为…").
// Consume only the grammatical subject. Never strip a purported unit or prefix from the submitted value.
const SLOT_POSITION =
	/^(?:在)?(?:(?:这(?:一|个)?|该|此|本)?(?:空白(?:部分|处)?|空位|空格|横线)|(?:这一?|该|此|本|这个)空|空(?=中|内)|此处(?=的(?:值|数|结果|答案)))(?:中|内|上|里|处)?\s*/u;
const SLOT_OBJECT =
	/^的?(?:数值|数字|数|值|结果|内容|表达式|式子|答案|(?:运算|关系)?符号)(?=\s*(?:应(?:该|当)?)?[是为:：])/u;
const SLOT_TYPE =
	/^(?:(?:[一二两三四五六七八九十几]+(?:个|组|对|种)|若干)[\p{Script=Han}]{0,20}|(?:相应|对应|具体|适当|合适|恰当|正确)的?)(?:数值|数字|数|值|字|项|数据|式|符号|内容|结果|答案|字母|[和差积商])$/u;
const SLOT_INSTRUCTION =
	/^(?:一个|合适|正确的?|适当|相应|恰当|对应的|合理|怎样|什么|某个|待定|未知|任意|见上|见下|所需|如图|如下|填空|按要求|空白|请|待填|未填|不填|不详|暂时|没有给出|具体的|实际的?|下一个|上一题|题干|若干|中文数字|看题|随便|这[一二两三四五六七八九十]个|(?:an?|the)\s+[A-Za-z]|(?:it|possibly|something|any|nothing|blank|undetermined)\b)/iu;

function slotDescription(payload: string): boolean {
	// A count or discussion of the required answer format is not itself a value.
	// Do not ignore competing expressions or alternatives containing numbers, keys or formulae.
	if (payload.length > 160) return false;
	return (
		SLOT_TYPE.test(payload) ||
		(/^[\p{Script=Han}“”「」（），,() ]+$/u.test(payload) &&
			/[（(].*(?:通常|一般|格式|形式).*(?:或|也可)(?:者)?(?:填写|写|填).*(?:数值|符号|式子|内容|结果)[）)]$/u.test(
				payload,
			))
	);
}

function positionedFill(text: string): Pick<Claim, "payload" | "final" | "natural" | "positioned"> | null {
	text = text.replace(/^(\*\*|__)([^*_\n]{1,40}(?:是|为|填|填写|填入|[:：]))\1\s*/u, "$2 ");
	const english =
		/^(?:(?:the|this)\s+blank\s+(?:(?:should|must)\s+be\s+filled\s+(?:in\s+)?with|is)|the\s+(?:missing\s+value|value\s+of\s+the\s+blank)\s+is|I\s+(?:(?:will|would)\s+)?fill\s+in)\b\s*[:：]?\s*/iu.exec(
			text,
		);
	let rest = text;
	if (english) rest = text.slice(english[0].length);
	else {
		const prefix =
			/^(?:(?:所以|因此|故|我(?:们)?(?:认为|觉得|将|会|决定)?|本题的?|此题的?|这里|此处(?!的)|最后|最终)\s*){0,4}/u.exec(
				text,
			)?.[0] ?? "";
		rest = text.slice(prefix.length);
		const before = SLOT_POSITION.exec(rest);
		if (before) rest = rest.slice(before[0].length);
		if (before) rest = rest.replace(/^(?:分别|依次)\s*/u, "");
		const verb =
			/^(?:应当|应该|应|需要|需|要|所)?(?:填空(?:题)?(?=的?(?:结果|答案|内容))|填入|填写|填上|填进|填(?!空))\s*/u.exec(
				rest,
			);
		if (verb) rest = rest.slice(verb[0].length);
		const after = verb && !before && SLOT_POSITION.exec(rest);
		if (after) rest = rest.slice(after[0].length);
		const object = SLOT_OBJECT.exec(rest);
		if (object) rest = rest.slice(object[0].length);
		const site = before || after;
		if (!site && !(verb && (object || /认为|觉得/u.test(prefix)))) return null;
		const link = /^\s*(?:的?(?:应当|应该|应)?(?:是|为)|[:：])\s*[:：]?\s*/u.exec(rest);
		if (!verb && !link) return null;
		if (link) rest = rest.slice(link[0].length);
	}
	return {
		payload: rest.trim(),
		final: /最终|最后/u.test(text.slice(0, text.length - rest.length)),
		natural: true,
		positioned: true,
	};
}

type StatementMarker = Pick<Claim, "payload" | "final" | "natural" | "positioned" | "compound">;
const OUTER_LABEL =
	/^(?:(?:我的|本题的?)?(?:最后|最终|正确)?(?:答案|结论|选择|结果|作答|答复|回答)(?:如下)?|(?:(?:my|the)\s+)?(?:(?:final|correct)\s+)?(?:answers?|conclusion|choice|result|decision))\s*[:：]\s*/iu;
const CHOICE_SUBJECT =
	/^(?:(?:本题的?|我的?|我们(?:的)?)?(?:最后|最终|正确)?(?:所选(?:择)?|选择|答案|选项)(?:的?(?:选项|选择|字母|编号|答案)){1,2}\s*(?:(?:应(?:当|该)?)?(?:为|是)|[:：])|(?:(?:the|my)\s+)?(?:(?:correct|final)\s+)?(?:answer|choice|option)(?:\s+(?:choices?|options?|letters?|keys?)){1,2}\s*(?:is\b|are\b|[:：]))\s*[:：]?\s*/iu;

// A title is a container, not a competing answer. Read only contiguous labels at the
// start of this statement. A payload, even a malformed one, stops the scan.
function compoundStatement(raw: string, question: BlindQuestion): StatementMarker | null {
	const unwrap = (s: string) =>
		s
			.trim()
			.replace(/^(\*\*|__)([^*_\n]{1,36}[:：])\1\s*/u, "$2")
			.replace(/^(\*\*|__)([^*_\n]{1,36})\1(?=\s*[:：]|$)/u, "$2");
	let text = unwrap(raw);
	let depth = 0;
	let final = false;
	let resultTitle = false;
	for (; depth < 4; depth++) {
		const title = OUTER_LABEL.exec(text)?.[0];
		if (!title) break;
		final ||= /最终|最后|final/iu.test(title);
		resultTitle ||= /(?:最终|最后)结果|final\s+result|最后结论|答复|如下/iu.test(title);
		text = unwrap(text.slice(title.length));
	}
	if (question.question_type !== "fill_blank") {
		const subject = CHOICE_SUBJECT.exec(text);
		if (subject)
			return {
				payload: text.slice(subject[0].length),
				final: final || /最终|最后|final/iu.test(subject[0]),
				natural: true,
				compound: true,
			};
		if (depth && /^选项\s*(?:为|是|[:：])/u.test(text))
			return {
				payload: text.replace(/^选项\s*(?:为|是|[:：])\s*[:：]?\s*/u, ""),
				final,
				natural: true,
				compound: true,
			};
	}
	if (/^(?:(?:最后|最终)结果|final\s+result|最后结论)$/iu.test(text))
		return { payload: "", final: true, compound: true };
	const result = /^(?:(?:最终|最后)结果(?:是|为)|final\s+result\s+is\b)\s*[:：]?\s*/iu.exec(text);
	if (result) return { payload: text.slice(result[0].length), final: true, natural: true, compound: true };
	if (!depth) return null;
	// Never promote an isolated option judgment to a complete selection.
	const enclosed = statementMarker(text, question, false, "v20");
	if (enclosed && !/^(?:选项\s*)?[A-ZＡ-Ｚ]\s*(?:选项|项)?\s*(?:是)?(?:正确|错误|不正确)/u.test(text)) {
		return { ...enclosed, final: final || enclosed.final, natural: true, compound: true };
	}
	const namedConclusion =
		/^(?:final\s+)?conclusion\s*[:：]/iu.test(unwrap(raw)) &&
		(question.question_type === "fill_blank" ? literalFillValues(question, text) : literalChoiceKeys(question, text));
	if (resultTitle || depth > 1 || namedConclusion) return { payload: text, final, natural: true, compound: true };
	return null;
}

/** Parse a complete statement, preserving the original span. Local option analyses do not vote on a set. */
function statementMarker(
	raw: string,
	question: BlindQuestion,
	standalone: boolean,
	version: Revision = "v16",
): StatementMarker | null {
	const text = raw.trim().replace(/^(?:(?:#{2,6}|>|[-*])\s+)+/u, "");
	const kind = question.question_type;
	const heading = text
		.replace(/^(?:(?:实际上|补充|随后|后来|综上(?:所述)?|根据分析)[，,：:\s]*)/u, "")
		.replace(/^(?:最后|最终)(?=我(?:们)?(?:认为|觉得|确定|决定|确认))/u, "")
		.replace(/^(?:(?:最后|最终)我(?:们)?|我(?:们)?(?:最后|最终))(?:会|要|决定|将|应该)?(?=选|填)/u, "我最终")
		.replace(/^我(?:们)?(?:会|要|决定|将|选择)(?=填)/u, "我")
		.replace(/^(?:最后|最终)(?:的?结果)?(?:是|为)\s*/u, "最终答案：")
		.replace(/^((?:最后|最终|正确)?答案)\s+(?=[A-ZＡ-Ｚ\d])/iu, "$1：")
		.replace(/^(?:我(?:们)?(?:认为|觉得|确信)|在我看来)[，,\s]*(?:应(?:该|当)?)?(?:是|为)\s*/u, "答案：")
		.replace(/^我(?:们)?(?:认为|觉得)[，,\s]*(?:(?:这|本)题)?(?=选(?!项))/u, "我")
		.replace(/^我(?:们)?(?:认为|觉得)[，,\s]*(?=(?:选项\s*)?[A-ZＡ-Ｚ](?![a-z]))/iu, "答案：")
		.replace(/^我(?:确定|决定|确认)(?=选|填)/u, "我")
		.replace(/^我的(?:最终|最后)?选择(?:是|为|[：:])/u, "答案：")
		.replace(/^(我?(?:最后|最终)?选(?:择)?)了/u, "$1")
		.replace(/^I\s+(?:think|believe)\s+(?:(?:that\s+)?it\s+is\s+)?/iu, (m) => (/is\s+$/iu.test(m) ? "Answer: " : ""))
		.replace(/^(?:the|my)\s+(?=(?:(?:correct|final)\s+)?(?:answers?|choices?|options?)\b)/iu, "")
		.replace(/^both\s+(?=.+\s+are\s+correct$)/iu, "")
		.replace(/^((?:(?:final|correct)\s+)?(?:answer|option|choice))s\s+are\b/iu, "$1 is");
	if (version === "v21") {
		const combined = compoundStatement(heading, question);
		if (combined) return combined;
	}
	if ((version === "v19" || usesLayout(version)) && kind === "fill_blank") {
		if (usesLayout(version) && /^(?:\*\*)?(?:final[ _]+)?answers?(?:\*\*)?$/iu.test(heading))
			return { payload: "", final: /final/iu.test(heading) };
		const slot = positionedFill(heading);
		if (slot) return slot;
	}
	const parsed = markerAt(heading, kind, "v14");
	if (!parsed) {
		const header = SUBMISSION_HEADER.exec(heading) ?? SUBMISSION_VERB.exec(heading);
		if (header)
			return { payload: heading.slice(header[0].length), final: /最后|最终/u.test(header[0]), natural: true };
	}
	if (kind === "fill_blank") {
		const list = ORDERED_LIST.exec(heading);
		if (list?.index === 0 && blankCount(question) > 1) return { payload: list[1], final: true, natural: true };
		const verb = EXPLICIT_FILL.exec(heading);
		if (verb && !parsed) {
			const payload = heading.slice(verb[0].length);
			if (!/(?:我|最终|最后|[:：是为])/u.test(verb[0]) && /^[\u4e00-\u9fff]/u.test(payload)) return null;
			return { payload, final: /最终|最后/u.test(verb[0]), natural: true };
		}
	} else {
		const body = (parsed?.payload ?? heading).split(EXPLANATION, 1)[0].trim();
		const keys = body.replace(LABEL_VERDICT, "").trim();
		const labels = keys !== body ? literalChoiceKeys(question, keys) : null;
		if (labels) {
			const wholeSet = /(?:都|均|皆|\bare\b)/iu.test(body) || labels.length > 1;
			if (
				!/^(?:\*\*|__)?结论(?:\*\*|__)?[：:]/u.test(text) &&
				(parsed || wholeSet || (kind === "single_choice" && standalone))
			)
				return { payload: keys, final: parsed?.final ?? false, natural: true };
		}
		if (!parsed && EXPLANATION.test(heading) && literalChoiceKeys(question, body))
			return { payload: body, final: false, natural: true };
	}
	return parsed ? { ...parsed, natural: heading !== text } : null;
}

/** Remove only wrapper markers from the scan, preserving code-unit offsets into the saved response. */
function statementSurface(text: string): string {
	return text
		.replace(
			/(^|[。；！!，,;]|\.\s+)([ \t]*(?:#{2,6}\s+)?)(\*\*|__)([^\n*_]{1,320})\3(?=[ \t]*(?:[。!！．.]|$))/gmu,
			(_whole, before: string, prefix: string, mark: string, inner: string) =>
				before + " ".repeat(prefix.length + mark.length) + inner + " ".repeat(mark.length),
		)
		.replace(/^[ \t]*```(?:json|text|markdown|latex)?[ \t]*$/gimu, (line) => " ".repeat(line.length));
}

/** Empty, repeated or permuted slot labels cannot silently change the order of the values. */
function numberedBlanks(q: BlindQuestion, raw: string) {
	const parts = raw.split(/[，,；;、。\n]+\s*(?=第[一二三四五六七八九十\d]+个?空)/u);
	if (parts.length !== blankCount(q) || parts.length < 2) return null;
	const values = [];
	for (const [index, part] of parts.entries()) {
		const label = SLOT_LABEL.exec(part.trim());
		if (!label || (label[1] !== String(index + 1) && label[1] !== "一二三四五六七八九十"[index])) return null;
		values.push(part.trim().slice(label[0].length));
	}
	return literalFillValues(q, values.join("、"));
}

// A heading can be separated from the submitted value by a repeat of the format instruction.
// Never skip text containing a possible answer, example or alternative.
const FORMAT_INSTRUCTION =
	/^(?:填空题|本题|题目)?(?:要求|请|需要|应)?按(?:照)?(?:各)?空(?:位|格)?(?:的)?顺序(?:逐一|依次)?(?:写出|给出|填写|填入)(?:每个空(?:位)?的?)?(?:最终)?(?:答案|值|结果)(?:[，,]\s*(?:无需|不必|不要)(?:重复|填写|写出)?单位)?[：:]?$/u;
const ASSIGNMENT = /^([A-Za-z](?:\([A-Za-z]\))?)\s*=\s*([^=]+)$/u;
const CONDITIONAL_PREFIX = /^\s*(?:若|如果|假如|假设|倘若|if\b)[^，,]*[，,]\s*$/iu;

/** Preserve a submitted function or equation verbatim. Never derive a formula from the work above it. */
function declaredEquation(q: BlindQuestion, payload: string): string | undefined {
	if (blankCount(q) !== 1 || !/(?:解析式|表达式|关系式|等式|方程|函数式|\bequation\b|\bformula\b)/iu.test(q.question))
		return;
	const text = displayValue(payload);
	const m = text && ASSIGNMENT.exec(text);
	if (!m || /[，、；;]|未知|待求|未给出|\bor\b|或/iu.test(text) || !literalFillValues(q, m[2])) return;
	return text;
}

// A heading may introduce a worked solution or repeat the response instructions.
// Keep these spans for audit. A list marker or an instruction can never be the submitted value.
type LayoutSpan = { start: number; end: number; source: "v20_format_instruction" | "v20_step_heading" };
const BLANK_GUIDANCE =
	/^(?:请|(?:按(?:照)?|根据)(?:题目|题意|要求)|(?:填空题|[本该此]题|题目)(?:是|为|需|请|要|按|只|无|中)|(?:空格|空位|横线|填空处)[上下中内里]?请|(?:只|需要|直接|依次|分别|按空|按顺序|应|空位|填空处|填写答案时)).*(?:填空题?|给出|作答|回答|写出|填入|填写|单位|符号|数字|字母|数值|答案|一个数|应填)(?:即可)?$/u;
const BLANK_META =
	/^(?:(?:本题|该题|这里|此题|题目(?:中)?|此处|填空题)(?:一共|共|仅|只|总共)?(?:有|需(?:要)?填(?:写|入)?)?[一二三四五六七八九十两\d]+个?空(?:位|格|白处)?|(?:无需|不必|不要)(?:重复|填写|写出)?单位|(?:题面|空位后)?已有的?单位(?:无需|不必)重复|根据(?:以上)?计算结果|填空处(?:应|需)填(?:入|写)?的(?:值|数值|答案)|(?:please\s+)?(?:fill in|write|give)\s+(?:the\s+)?(?:blanks?|answers?|values?)(?:\s+in order)?)$/iu;

function formatOnly(question: BlindQuestion, text: string, sectionLabels = false): boolean {
	if (!text || text.length > 160) return false;
	return text.split(/[，,]/u).every((part) => {
		const cue = part
			.trim()
			.replace(/^\*\*([^*]+)\*\*$/u, "$1")
			.replace(/[：:]$/u, "")
			.replace(/^(?:所以|故|因此)/u, "");
		const location = /^(?:位于|即|位置(?:是|为))\s*[“「"]([^”」"]+[_＿]{2,}[^”」"]*)[”」"]$/u.exec(cue);
		if (location)
			return normalizeChoiceDisplayText(question.question).includes(normalizeChoiceDisplayText(location[1]));
		const unitNote = /^(?:题目|本题|题面)(?:未给(?:出)?|没有|未指定)单位(?:且[^，,。!?？\d:=：]{1,32}无量纲)?$/u.test(
			cue,
		);
		const compact = cue.replace(/[ \t]/gu, "");
		// Only remove a parenthetic label inside an instruction, never a value or a condition.
		const words = sectionLabels
			? compact.replace(/(?<=顺序)[（(](?:此处|本题|这里)(?:是|为|指)(?:最后|最终)?(?:结果|答案|数值)[)）]/u, "")
			: compact;
		if (sectionLabels && /^(?:根据|按照?)(?:题目|本题|题干)(?:的)?要求$/u.test(words)) return true;
		const instruction =
			/^\p{Script=Han}+$/u.test(words) &&
			(BLANK_GUIDANCE.test(words) ||
				/^(?:(?:请|应当|应该|只需|无需|不必|不要|依次|直接|分别|只|填写|写出|提供|给出|重复|带|填入){1,5}(?:正确|合适|最终|相应|填入的)?(?:答案|格式|数值|数|数字|内容|结果|值|单位|符号|字母|选项)(?:即可|如下)?|填空处应填的(?:数|数字)|(?:答案|结果|填写格式)如下)$/u.test(
					words,
				));
		return unitNote || FORMAT_INSTRUCTION.test(cue) || instruction || BLANK_META.test(words) || BLANK_META.test(cue);
	});
}

function stepHeading(value: string, delimiter: string, after: string): boolean {
	value = value
		.replace(/^[-*]\s+/u, "")
		.replace(/^\*\*([^*\n]{1,40})\*\*/u, "$1")
		.trim();
	if (
		/^(?:第[一二三四五六七八九十\d]+步|(?:step|part)\s+\d+|(?:计算|思考|分析|解题|解答|推导)(?:过程|步骤|思路))(?:是|为|\s|[：:]|$)/iu.test(
			value,
		)
	)
		return true;
	if (
		/^(?:(?:先|首先|接着|然后|继续|接下来|现在|开始|重新|再次|下面|正在|还在|准备|暂时|我(?:们)?(?:将|需要|先|再|要|想))\s*(?:是|进行|给出)?(?:详细)?(?:审题|分析|列式|求解|代入|计算|思考|推导|步骤|解答|检查|验证|更多信息)|(?:暂无|尚未|还未|没有)(?:思路|结论|解出|得出|算出|完成)|(?:I\s+(?:need|will|am going to)|let(?:'s| us))\s+|(?:analysis|solution|steps?|reasoning|explanation)\s*[:：]?$)/iu.test(
			value,
		)
	)
		return true;
	if (/^\d{1,3}[.．]\s+\S/u.test(value)) return true;
	if (/^(?:\d{1,3}[)）、]|[（(]\d{1,3}[)）])\s*(?=[*\p{L}])/u.test(value)) return true;
	if (!/^\d{1,3}$/u.test(value) || !/^[.．]$/u.test(delimiter)) return false;
	const continuation = after.split(/\r?\n/u, 1)[0].trim();
	return continuation
		? !/^(?:因为|理由|解释|说明|解析|because\b|explanation\b)/iu.test(continuation)
		: /^\s+\d{1,3}[.．、)）]\s/u.test(after);
}

// After numbered work, a final restatement must identify the complete subject of the
// blind blank. Compare only the label, never normalize or evaluate the right-hand side.
function terminalBlankValue(question: BlindQuestion, line: string): string | null {
	if (blankCount(question) !== 1) return null;
	const sentence = /^(?:所以|因此|故|由此可知|综上所述)?\s*(.{1,140}的值(?:为|是|等于))\s*[:：]?\s*(\S.*)$/u.exec(
		line.trim(),
	);
	if (!sentence) return null;
	const subject = question.question
		.split(/[_＿]{2,}/u, 1)[0]
		.split(/[，,。；;：:\n]/u)
		.at(-1)
		?.trim()
		.replace(/^(?:则|故|求|请问|求出)\s*/u, "");
	const label = (s: string) => s.replace(/\$([^$\n]+)\$/gu, "$1").replace(/\s+/gu, "");
	if (!subject || label(subject) !== label(sentence[1])) return null;
	const value = sentence[2];
	return (NUMBER_TOKEN.test(value) || DISPLAY.test(value)) && literalFillValues(question, value) ? value : null;
}

function collectClaims(
	text: string,
	offset: number,
	question: BlindQuestion,
	revised: boolean,
	version: Revision,
	layout: LayoutSpan[],
): Claim[] {
	const claims: Claim[] = [];
	// Split only at sentence boundaries, never inside decimals, labels, ordered lists or TeX fractions.
	const sections = version === "v18" || version === "v19" || usesLayout(version);
	const current = version === "v16" || version === "v17" || sections;
	const boundaries = current
		? STATEMENT_BOUNDARIES
		: /(?:[。\n！!]|[.．](?=\s|$)|[；;，,](?=\s*(?:最终答案|答案|我选|正确答案|final[ _]answer|answer)))/giu;
	let start = 0;
	let pending: number | null = null;
	let inSteps = false;
	for (const boundary of [...text.matchAll(boundaries), { index: text.length, 0: "" }]) {
		const end = boundary.index;
		let raw = current
			? text.slice(start, end).replace(/^[ \t]*#{2,6}[ \t]+/u, (heading) => " ".repeat(heading.length))
			: text.slice(start, end);
		const slot = current && question.question_type === "fill_blank" && SLOT_LABEL.test(raw.trim());
		if (slot && /[。\n；;，,]/u.test(boundary[0]) && SLOT_LABEL.test(text.slice(end + 1).trimStart())) continue;
		if (current && /[；;，,]/u.test(boundary[0])) {
			// A comma usually belongs to a list. Only a fresh statement starts another declaration.
			const next = text
				.slice(end + 1, end + 321)
				.split(/[。\n！!；;]/u, 1)[0]
				.trim();
			const separateBox = /^\\(?:boxed|fbox)\s*\{/u.test(next) && !/\\(?:boxed|fbox)\s*\{/u.test(raw);
			if (!separateBox && !statementMarker(next, question, true, version)) continue;
		}
		const originalStart = offset + start;
		start = end + 1;
		if (!raw.trim()) continue;
		if (sections) {
			raw = raw.replace(/^(\s*)[一二三四五六七八九十\d]+[、)）]\s*(?=(?:最后|最终)(?:答案|结论))/u, (x) =>
				" ".repeat(x.length),
			);
			if (pending !== null && !usesLayout(version) && FORMAT_INSTRUCTION.test(raw.trim())) continue;
		}
		// A copied blind stem with the blank still empty is not a submission. Leave the heading pending.
		if (
			(version === "v17" || sections) &&
			pending !== null &&
			question.question_type === "fill_blank" &&
			/[_＿]{2,}/u.test(raw) &&
			normalizeChoiceDisplayText(raw) === normalizeChoiceDisplayText(question.question)
		)
			continue;
		if (
			pending !== null &&
			question.question_type !== "fill_blank" &&
			/^(?:选择题)?请写出所选选项的字母[。；;]?\s*$/u.test(raw.trim())
		)
			continue;
		if (boundary[0] === "." && /^\s*[A-Z]$/u.test(raw) && /^\s+[×√✗✓]/u.test(text.slice(start))) {
			pending = null;
			continue;
		}
		let parsed: StatementMarker | null = current
			? statementMarker(
					raw,
					question,
					originalStart === offset ||
						pending !== null ||
						claims.length > 0 ||
						(!text.slice(start).trim() && !/(?:逐项|假设|假如|如果|示例|例如)/u.test(text.slice(0, end))),
					version,
				)
			: markerAt(raw, question.question_type, version);
		if (usesLayout(version) && question.question_type === "fill_blank") {
			const candidate = (parsed?.payload ?? raw).trim();
			if (pending !== null || parsed) {
				if (
					(!parsed && formatOnly(question, raw.trim(), version === "v21")) ||
					formatOnly(question, candidate, version === "v21")
				) {
					layout.push({ start: originalStart, end: offset + end, source: "v20_format_instruction" });
					continue;
				}
				if (stepHeading(candidate, boundary[0], text.slice(start, start + 200))) {
					layout.push({ start: pending ?? originalStart, end: offset + end, source: "v20_step_heading" });
					pending = null;
					inSteps = true;
					continue;
				}
			}
			if (!parsed && (inSteps || pending !== null) && !text.slice(start).trim()) {
				const value = terminalBlankValue(question, raw);
				if (value) parsed = { payload: value, final: true, natural: true };
			}
			if (inSteps && !parsed && !slot && pending === null && !/^\s*\\(?:boxed|fbox)\s*\{/u.test(raw)) continue;
			if (parsed) inSteps = false;
		}
		if (slot && (!text.slice(start).trim() || claims.length > 0)) {
			const displayed = numberedBlanks(question, raw.trim());
			claims.push({
				start: pending ?? originalStart,
				end: offset + end,
				payload: raw.trim(),
				natural: true,
				closed: !!boundary[0],
				final: true,
				displayed: displayed ?? undefined,
			});
			pending = null;
			continue;
		}
		if (
			current &&
			pending !== null &&
			!parsed &&
			/[，,]/u.test(boundary[0]) &&
			/^(?:根据|按照|依照|结合|由题意|综上)/u.test(raw.trim())
		)
			continue;
		if ((version === "v14" || current) && question.question_type === "fill_blank") {
			const list =
				/^(?:(?:所以|故|因此)[，,\s]*)?(?:最终|最后)?(?:[一二两三四五六七八九十\d]+个空|各空|答案)(?:分别|依次)(?:是|为)\s*[:：]?\s*(.+)$/u.exec(
					raw.trim(),
				);
			const payload = list?.[1] ?? parsed?.payload;
			const displayed = payload ? displayedBlankList(question, payload) : null;
			// A prose list eligible for B in isolation is also evidence against a competing declaration.
			if (current && list && !displayed && blankCount(question) > 1 && (claims.length || text.slice(start).trim())) {
				const values = literalFillValues(question, list[1].replace(/\s*(?:以及|和|与|及)\s*/gu, "、"));
				claims.push({
					start: pending ?? originalStart,
					end: offset + end,
					payload: list[1],
					natural: true,
					displayed: values ?? undefined,
					closed: !!boundary[0],
					final: true,
				});
				pending = null;
				continue;
			}
			if (displayed && payload) {
				claims.push({
					start: pending ?? originalStart,
					end: offset + end,
					payload,
					displayed,
					closed: true,
					final: true,
				});
				pending = null;
				continue;
			}
		}
		if (!parsed && pending === null && !(revised && claims.length === 0 && originalStart === offset)) {
			if (current) {
				// Account for a separate display or bare re-submission even after a valid declaration.
				const value = raw.trim();
				const previous = claims.at(-1)?.payload;
				const boxed = previous !== "\\[" && previous !== "$$" && /\\(?:boxed|fbox)\s*\{/u.test(value);
				const tail = !text.slice(start).trim();
				const isFill = question.question_type === "fill_blank";
				const numeric = isFill && NUMBER_TOKEN.test(value);
				const array = /^\[.*\]$/u.test(value);
				const bare = isFill
					? numeric || (DISPLAY.test(value) && !!literalFillValues(question, value))
					: !!literalChoiceKeys(question, value) || /^[A-ZＡ-Ｚ]$/u.test(value);
				const first = originalStart === offset && !revised;
				const answerDisplay = first && (numeric || (!isFill && DISPLAY.test(value)));
				if (
					array ||
					(boxed && (claims.length > 0 || tail || first)) ||
					(bare && ((tail && (claims.length > 0 || answerDisplay)) || (first && !tail && boundary[0] !== ".")))
				) {
					claims.push({
						start: originalStart,
						end: offset + end,
						payload: value,
						closed: !!boundary[0] || (DISPLAY.test(value) && !!displayValue(value)),
						final: false,
						natural: true,
					});
				}
			}
			continue;
		}
		let payload = (parsed?.payload ?? raw.trim())
			.split(EXPLANATION, 1)[0]
			.trim()
			.replace(/[（(](?:理由见上|原因见上|解析见上)[)）]$/u, "")
			.trim();
		const claimStart = pending ?? originalStart;
		if (pending !== null && question.question_type === "fill_blank") {
			const labeled = /^(?:(?:因式分解|化简|计算|运算)(?:后)?的?)?结果(?:是|为)\s*[:：]?\s*(.+)$/u.exec(payload);
			if (
				labeled &&
				(DISPLAY.test(labeled[1]) ||
					(sections &&
						/^[\d.+−\-*/^() xX]+$/u.test(labeled[1]) &&
						!INCOMPLETE_FILL.test(labeled[1]) &&
						literalFillValues(question, labeled[1])))
			)
				payload = labeled[1];
		}
		let slotLabel = false;
		let equation: string | undefined;
		let repeatedSubject = false;
		if (sections && question.question_type === "fill_blank" && blankCount(question) === 1) {
			// Match the entire echoed subject, including every numeral. Only presentation whitespace
			// is optional in that prefix. Do not normalize any character of the actual written value.
			const sentence = /^(.{2,150}(?:是|为|等于))\s*(\S.*)$/u.exec(payload);
			const stem = question.question.split(/[_＿]{2,}/u, 1)[0];
			if (
				sentence &&
				/[\u4e00-\u9fff]/u.test(sentence[1]) &&
				stem.length < question.question.length &&
				stem.replace(/\s+/gu, "").endsWith(sentence[1].replace(/\s+/gu, "")) &&
				(DISPLAY.test(sentence[2]) || NUMBER_TOKEN.test(sentence[2])) &&
				literalFillValues(question, sentence[2])
			) {
				payload = sentence[2];
				repeatedSubject = true;
			}
		}
		if (current && question.question_type === "fill_blank" && payload.includes("=")) {
			// A named blank can repeat its own label. A different label or an equality chain is not a value.
			const assignment = /^([A-Za-z])\s*=\s*([^=]+)$/u.exec(displayValue(payload) ?? payload);
			const name = /(?:^|[\s，。；:：,])([A-Za-z])\s*=\s*(?:_{2,}|＿{2,})/u.exec(question.question)?.[1];
			if (assignment && name === assignment[1] && blankCount(question) === 1) {
				payload = assignment[2].trim();
				slotLabel = true;
			}
			if (sections && !name && !slotLabel) equation = declaredEquation(question, payload);
		}
		if (/^[*]{2}[A-Z]$/u.test(payload) && boundary[0] === "." && /^[^。\n]*\*\*/u.test(text.slice(start)))
			payload = payload.slice(2);
		// "结论" is often a paragraph heading inside per-option analysis. Only a self-contained value is a claim.
		const prefix = text.slice(claimStart - offset, originalStart - offset + raw.length - payload.length);
		if (
			payload &&
			!equation &&
			!parsed?.compound &&
			/结论/u.test(prefix) &&
			(question.question_type === "fill_blank"
				? !literalFillValues(question, payload)
				: !literalChoiceKeys(question, payload))
		) {
			pending = null;
			continue;
		}
		if (!payload && parsed) {
			pending = originalStart;
			continue;
		}
		claims.push({
			start: pending ?? originalStart,
			end: offset + end,
			payload,
			closed:
				/[。．.!！\n]/u.test(boundary[0]) ||
				/[\]}]$/u.test(payload) ||
				(DISPLAY.test(payload) && displayValue(payload) !== null),
			final: parsed?.final ?? false,
			natural: parsed?.natural || slotLabel,
			positioned: parsed?.positioned,
			compound: parsed?.compound,
			slotLabel,
			equation,
			repeatedSubject,
		});
		pending = null;
	}
	if (pending !== null)
		claims.push({ start: pending, end: offset + text.length, payload: "", closed: false, final: true });
	return claims;
}

function literalClaim(q: BlindQuestion, claim: Claim): readonly string[] | null {
	if (claim.equation) return [claim.equation];
	if (claim.displayed) return claim.displayed;
	const raw = claim.payload.replace(/^选项\s*[:：]\s*/u, "");
	if (!raw || /[?？]/u.test(raw) || ALTERNATIVE.test(raw)) return null;
	if (raw.startsWith("[")) {
		// Keep lossless numeric JSON parsing in v11. Never coerce numbers through JS floats here.
		let array: unknown;
		try {
			array = JSON.parse(raw);
		} catch {
			return null;
		}
		if (
			!Array.isArray(array) ||
			!array.length ||
			!array.every((value): value is string => typeof value === "string" && !!value.trim())
		)
			return null;
		if (q.question_type !== "fill_blank") {
			if (!array.every((key) => /^[A-Za-zＡ-Ｚａ-ｚ]$/u.test(key))) return null;
			return literalChoiceKeys(q, array.join("、"));
		}
		if (blankCount(q) > 0 && array.length !== blankCount(q)) return null;
		if (array.some((value) => /[\u0000-\u001F]/u.test(value))) return null;
		const values = array.map(displayValue);
		return values.every((value): value is string => !!value) ? values : null;
	}
	return q.question_type === "fill_blank" ? literalFillValues(q, raw) : literalChoiceKeys(q, raw);
}

const PRIOR_CONCLUSION = "another conclusion precedes the transcription candidate";

function safeLegacyCandidate(
	question: BlindQuestion,
	completion: ParsedCompletion,
	outcome: RecoveryOutcomeV8,
): RecoveryOutcomeV8 {
	const candidate = phaseBCandidateOf(outcome);
	if (!candidate) return outcome;
	const beforeSpan = completion.content.slice(0, candidate.span.start);
	const prior = beforeSpan
		.split(/\r?\n/u)
		.some(
			(line) =>
				markerAt(line, question.question_type)?.payload || /(?:答案|各空|个空)(?:分别|依次)(?:是|为)/u.test(line),
		);
	if (prior) return blocked(PRIOR_CONCLUSION, outcome.evidence);
	const span = completion.content.slice(candidate.span.start, candidate.span.end);
	const after = completion.content.slice(candidate.span.end).trim();
	const before = completion.content.slice(0, candidate.span.start).trimEnd().split("\n").at(-1) ?? "";
	if (
		candidate.channel !== "content" ||
		!span.trim() ||
		after ||
		EXAMPLE.test(before) ||
		RETRACTION.test(before) ||
		[EXAMPLE, RETRACTION, DOUBT, NEGATED, ALTERNATIVE, /[?？]/u].some((re) => re.test(span)) ||
		(question.question_type !== "fill_blank" &&
			[...normalizeWidthTrim(span).matchAll(/(?<![A-Za-z])[A-Z](?![A-Za-z])/gu)].some(
				(hit) => !Object.hasOwn(question.choices, hit[0]),
			))
	) {
		return blocked("candidate is not a unique, unretracted visible conclusion", outcome.evidence);
	}
	return outcome;
}

function crossCheckChoice(question: BlindQuestion, completion: ParsedCompletion): RecoveryOutcomeV8 {
	const filtered = completion.content.replace(
		/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?结论(?:\*\*)?[：:][ \t]*(?:\*\*)?(?:选项[ \t]*)?[A-Z][ \t]*(?:选项)?[ \t]*(?:是)?(?:正确|错误)的?(?:\*\*)?[。.]?(?:\*\*)?[ \t]*$/gmu,
		(line) => " ".repeat(line.length),
	);
	return analyzeCompletionV11(
		question,
		filtered === completion.content ? completion : { ...completion, content: filtered },
	);
}

/** Keep exclusions in a rationale separate from the declaration, but never overlook a denial of the selected key. */
function negatedDeclaration(question: BlindQuestion, last: Claim, context: string): boolean {
	const denial = NEGATED.test(context) || /(?:这个|这一|所选)(?:选项|项)(?:是)?(?:错误|错|不正确)/u.test(context);
	if (!denial || question.question_type === "fill_blank") return denial;
	const rationale = EXPLANATION.exec(context);
	const selected = literalClaim(question, last);
	if (!rationale || !selected || NEGATED.test(context.slice(0, rationale.index))) return true;
	const explanation = normalizeWidthTrim(context.slice(rationale.index + rationale[0].length));
	if (/(?:这个|这[一项]|所选|上述|答案|\b(?:this|my answer|it)\b)/iu.test(explanation)) return true;
	const mentions = [...explanation.matchAll(/(?<![A-Za-z])[A-Za-z](?![A-Za-z])/gu)].map((m) => m[0].toUpperCase());
	if (mentions.some((key) => selected.includes(key))) return true;
	return (
		!mentions.some((key) => Object.hasOwn(question.choices, key)) &&
		!/(?:其余|其他|其它|剩余|\bothers?\b|\b(?:is|are|does|do|was|were)\s+not\b)/iu.test(explanation)
	);
}

// "结论" can introduce a checklist. Recognize the structure only when every option has its
// own local judgment and a separate selection follows. No option is inferred from the judgments.
function optionChecklist(question: BlindQuestion, content: string, claim: Claim, selection: Claim): boolean {
	if (!/^[\s#*_]*(?:最终|最后)?结论[\t ：:*_]*\r?\n\s*[A-Z]$/u.test(content.slice(claim.start, claim.end)))
		return false;
	const lines = content
		.slice(claim.end - 1, selection.start)
		.trim()
		.split(/\r?\n/u);
	const pending = new Set(Object.keys(question.choices));
	if (lines.length !== pending.size || pending.size < 2) return false;
	for (const line of lines) {
		const verdict = /^\s*([A-Z])[.．、]\s*(?:\*\*)?(?:正确|错误|不正确|错|对)(?:\*\*)?(?:[。．.（(\s]|$)/u.exec(line);
		if (!verdict || !pending.delete(verdict[1])) return false;
	}
	return true;
}

const EMPTY_EXPLANATION =
	/^[。．.!！]?[ \t]*\r?\n\s*#{2,6}[ \t]+(?:详细)?(?:解答|解析|解题|说明|推导)(?:步骤|过程)?(?:总结)?[：:]?\s*(?:1[.、）)])?\s*$/u;

/** Preserve original offsets, channels, completion reason and ambiguity. Only explicit corrections supersede claims. */
function analyzeDeclarations(
	version: Revision,
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	const original = completion.content;
	const sections = version === "v18" || version === "v19" || usesLayout(version);
	const current = version === "v16" || version === "v17" || sections;
	const interrupted = gate?.partial === true || completion.finishReason === "length";
	if (gate?.protocolErrors || /�/u.test(original)) return blocked("stream contains damaged or missing frames");
	if (
		!["stop", "tool_calls", "length", "unknown"].includes(completion.finishReason) ||
		(completion.finishReason === "unknown" && !interrupted)
	)
		return analyzeCompletionV11(question, completion, gate);
	const incomplete: RecoveryOutcomeV8 = {
		status: "truncated",
		truncated: true,
		evidence: [],
		detail: "partial or length-limited response has no closed, unambiguous visible final answer",
	};
	if (interrupted && (completion.toolCalls.length || !original.trim())) return incomplete;
	// Some templates put <think> in content. Do not allow intermediate claims to vote or leak into B.
	const hidden = /^(?:(?:\s*<think>)?[\s\S]*?<\/think>\s*)/iu.exec(original);
	const visibleStart = hidden?.[0].length ?? 0;
	const visible = original.slice(visibleStart);
	if (/<\/?think>/iu.test(visible) || (hidden && !visible.trim()))
		return blocked("unclosed or empty visible thinking boundary");
	const example = version !== "v12" ? EXAMPLE_HEADING.exec(visible) : null;
	if (example)
		return blocked("illustrative answer block", [
			evidence(original, visibleStart + example.index, original.length, "v13_example_heading"),
		]);
	if (version !== "v12" && !visible.trim() && EXAMPLE_HEADING.test(completion.reasoningContent ?? ""))
		return blocked("example in reasoning is not a submission");
	if (current && /^\s*(?:请(?:写(?:出)?|作答|填写)|示范|格式|例子|示例)\s*[:：]/iu.test(visible))
		return blocked("quoted instruction is not a submission");
	const surface = current ? statementSurface(visible) : visible;
	const revisionPattern =
		(version === "v19" || usesLayout(version)) && question.question_type === "fill_blank"
			? REVISION_V19
			: current
				? REVISION_V16
				: REVISE;
	const revisions = [...surface.matchAll(revisionPattern)].filter((match) => {
		const follow = visible.slice(match.index + match[0].length);
		if (revisionPattern === REVISION_V19 && positionedFill(follow.trimStart())) return true;
		if (match.groups?.slot) return false;
		// A model may revise a step ("修正思路") without withdrawing its submission.
		return (
			!!match.groups?.replacement ||
			!follow.trim() ||
			/(?:改为|改成|改选)/u.test(match[0]) ||
			/^(?:\*\*|__|[:：]\s*)?(?:最终|正确|最后|答案|选择|我选|应选|final|answer|[A-ZＡ-Ｚ](?![a-z])|[+\-−\d\\[])/iu.test(
				follow,
			) ||
			/(?:答案|final[ _]answer|我选)/iu.test(visible.slice(Math.max(0, match.index - 70), match.index))
		);
	});
	const revision = revisions.at(-1);
	let offset = visibleStart + (revision ? revision.index + revision[0].length : 0);
	// In "更正：**横线上应填：** …" the first stars open the new label. Keep them in its span.
	if (revision && (revisionPattern === REVISION_V19 || version === "v21") && /^[^*]*\*\*\s*$/u.test(revision[0])) {
		const labelStart = visibleStart + revision.index + revision[0].indexOf("**");
		const rest = original.slice(labelStart);
		if (
			/^\*\*[^*\n]{1,40}\*\*/u.test(rest) &&
			(positionedFill(rest) ||
				(version === "v21" && statementMarker(rest.split(/\r?\n/u, 1)[0], question, true, version)))
		)
			offset = labelStart;
	}
	const text = original.slice(offset);
	const revised = !!revision;
	const revisionEvidence = revision
		? [evidence(original, visibleStart + revision.index, offset, "v12_explicit_correction")]
		: [];
	if (
		revision &&
		(/(?:示例|样例|例如|example|假设|如果)/iu.test(
			visible.slice(0, revision.index).trimEnd().split("\n").at(-1) ?? "",
		) ||
			!text.trim() ||
			completion.toolCalls.length)
	)
		return blocked("no independently usable correction", revisionEvidence);
	const legacy = () => analyzeCompletionV11(question, completion, gate);
	if (/```/u.test(visible)) {
		if (
			interrupted ||
			revised ||
			visible.split("```").length % 2 === 0 ||
			/```(?:python|js|ts|bash|sh)\b/iu.test(visible)
		)
			return blocked("incomplete or non-answer fence");
		if (!current) return safeLegacyCandidate(question, completion, legacy());
	}
	const layout: LayoutSpan[] = [];
	const allClaims = collectClaims(surface.slice(offset - visibleStart), offset, question, revised, version, layout);
	const finalClaim = allClaims.at(-1);
	const declaredKeys =
		(version === "v17" || sections) && finalClaim && question.question_type !== "fill_blank"
			? literalClaim(question, finalClaim)
			: null;
	const exclusions: V8Evidence[] = layout.map((x) => evidence(original, x.start, x.end, x.source));
	if (layout.length && (!finalClaim?.payload || finalClaim.end <= layout[layout.length - 1].end))
		return blocked("answer section contains steps or formatting but no subsequent submission", exclusions);
	const claims = allClaims.filter((claim, i) => {
		const next = allClaims[i + 1];
		// "Select all" cannot create a set. It can corroborate a later submission that
		// literally names every available option, but never a subset or a missing answer.
		if (
			version === "v21" &&
			question.question_type === "multiple_choice" &&
			claim !== finalClaim &&
			declaredKeys?.length === Object.keys(question.choices).length &&
			/^(?:all|全部|所有选项)$/iu.test(claim.payload) &&
			/(?:select|choose|选(?:择)?)\s*(?:all|全部|所有选项)$/iu.test(original.slice(claim.start, claim.end))
		) {
			exclusions.push(evidence(original, claim.start, claim.end, "v21_confirmed_all"));
			return false;
		}
		// Count-only instructions can precede one answer. Less definite prose about the
		// expected format needs repeated independent declarations, all checked below.
		if (
			claim.positioned &&
			!claim.final &&
			next &&
			finalClaim &&
			literalClaim(question, finalClaim) &&
			(SLOT_TYPE.test(claim.payload) || (next !== finalClaim && next.final && literalClaim(question, next))) &&
			slotDescription(claim.payload)
		) {
			exclusions.push(evidence(original, claim.start, claim.end, "v19_blank_format"));
			return false;
		}
		if (
			(version === "v19" || usesLayout(version)) &&
			next &&
			declaredKeys &&
			optionChecklist(question, original, claim, next)
		) {
			exclusions.push(evidence(original, claim.start, next.start, "v19_option_checklist"));
			return false;
		}
		if (sections && finalClaim?.final && claim !== finalClaim && declaredKeys) {
			// A conditional branch may describe a different question. Only an independent, unqualified
			// final submission can supersede such a branch. Other actual answers remain in the comparison.
			const scope =
				original
					.slice(Math.max(offset, claim.start - 240), claim.start)
					.split(/[。！!\n；;]/u)
					.at(-1) ?? "";
			if (CONDITIONAL_PREFIX.test(scope)) {
				exclusions.push(evidence(original, claim.start, claim.end, "v18_conditional_branch"));
				return false;
			}
		}
		// "Answer C is incorrect" describes one excluded option. Never infer the remaining set,
		// or ignore the contradiction if the independently submitted set includes that same key.
		if (declaredKeys && claim !== finalClaim) {
			const verdict = /^(?:选项\s*)?([A-Z])\s*(?:选项|项)?\s*(?:是)?(?:错误|不正确|错)的?$/u.exec(
				normalizeWidthTrim(claim.payload),
			);
			if (verdict && Object.hasOwn(question.choices, verdict[1])) {
				if (declaredKeys.includes(verdict[1])) return true;
				exclusions.push(evidence(original, claim.start, claim.end, "v17_excluded_option"));
				return false;
			}
		}
		// Discussion of the requested form has no value to submit, even if phrased as "the answer should be ...".
		if (
			current &&
			i < allClaims.length - 1 &&
			question.question_type === "fill_blank" &&
			/^(?:一个|一组)(?:关于.{1,32}的)?(?:代数式|式子|数值|表达式|整数|小数)$/u.test(claim.payload)
		)
			return false;
		if (current && claim.natural) return true;
		if (i < allClaims.length - 1 && /[?？]$/u.test(claim.payload)) return false;
		if (i < allClaims.length - 1 && /(?:填空题的答案通常|直接填入表达式|填空题请按空位)/u.test(claim.payload))
			return false;
		if (question.question_type === "fill_blank" || i === allClaims.length - 1 || literalClaim(question, claim))
			return true;
		// Analytical headings and descriptions are not declarations, but short malformed key lists still veto.
		return /^[\s[\]"'A-ZＡ-Ｚa-zａ-ｚ*_$、，,和与及或?？]+$/u.test(claim.payload) && claim.payload.length < 32;
	});
	if (
		question.question_type === "fill_blank" &&
		!claims.length &&
		DISPLAY.test(text.trim()) &&
		!text.trim().startsWith("```") &&
		!interrupted &&
		!revision &&
		!completion.toolCalls.length
	) {
		const payload = text
			.trim()
			.replace(/[。．]$/u, "")
			.trim();
		if (displayValue(payload) !== null)
			claims.push({ start: offset, end: original.length, payload, closed: true, final: false });
	}
	const displayTail =
		/(?:^|\n)([ \t]*(?:\\\[[\s\S]{1,260}?\\\]|\$\$[^$]{1,260}\$\$|\\boxed\{[^\n]{1,240}\})[ \t]*)[。．]?\s*$/u.exec(
			text,
		);
	if (displayTail && (claims.length === 0 || claims.at(-1)?.payload === "\\[" || claims.at(-1)?.payload === "$$")) {
		const payload = displayTail[1].trim();
		const start = offset + displayTail.index;
		const prior = claims.at(-1);
		const standalone = start === offset || /\\boxed\{/u.test(payload);
		if ((standalone || prior) && (!interrupted || prior) && displayValue(payload) !== null) {
			if (prior) claims.pop();
			claims.push({ start: prior?.start ?? start, end: original.length, payload, closed: true, final: true });
		}
	}
	const first = claims[0];
	if (!first) {
		if (
			version === "v21" &&
			question.question_type === "multiple_choice" &&
			/(?:^|\n)[ \t#*_]*结论[ \t*_：:]+(?:选项\s*)?[A-Z]\s*(?:选项|项)?\s*(?:是)?(?:正确|错误|不正确)[。．.*_\s]*$/u.test(
				text,
			)
		)
			return blocked("a local option judgment is not a submitted set", [
				evidence(original, offset, original.length, "v21_local_option"),
			]);
		if (interrupted) return incomplete;
		if (revised || hidden)
			return blocked("no visible final declaration after revision or thinking boundary", revisionEvidence);
		const result = legacy();
		if (
			result.status === "valid" &&
			(RETRACTION.test(visible.slice(-60)) ||
				(question.question_type === "fill_blank" && result.prediction.some((p) => INCOMPLETE_FILL.test(p))) ||
				/(?:不对|更正|改为|修正|不确定|[?？])\s*[。.!！]?\s*$/iu.test(visible))
		)
			return blocked("withdrawn or questioned declaration", result.evidence);
		return safeLegacyCandidate(question, completion, result);
	}
	const items = [
		...revisionEvidence,
		...exclusions,
		...claims.map((c) =>
			evidence(
				original,
				c.start,
				c.end,
				c.compound
					? "v21_compound_declaration"
					: c.positioned
						? "v19_blank_declaration"
						: c.repeatedSubject
							? "v18_repeated_blank_subject"
							: c.equation
								? "v18_literal_equation"
								: c.slotLabel
									? "v16_question_slot_label"
									: c.natural
										? "v16_visible_declaration"
										: "v12_visible_declaration",
			),
		),
	];
	if (
		claims.some(
			(c) =>
				c.positioned && (SLOT_INSTRUCTION.test(displayValue(c.payload) ?? c.payload) || slotDescription(c.payload)),
		)
	)
		return blocked("blank instruction is not a submitted value", items);
	const tail = original.slice(claims[claims.length - 1].start);
	const finalContext = tail.split(
		/\n\s*(?:#{2,6}\s*)?(?:\*{1,2})?[（(]?(?:解析|解答过程|分析过程|推导过程|解题过程|step.by.step|analysis)[:：*\s]/iu,
		1,
	)[0];
	const previous =
		original
			.slice(offset, claims[claims.length - 1].start)
			.trimEnd()
			.split("\n")
			.at(-1) ?? "";
	const uncertain =
		claims.some(
			(c) =>
				ALTERNATIVE.test(c.payload) ||
				(question.question_type !== "fill_blank" && /[A-Z]\s*[/|]\s*[A-Z]/iu.test(c.payload)) ||
				(question.question_type === "fill_blank" && INCOMPLETE_FILL.test(displayValue(c.payload) ?? c.payload)),
		) || /[?？]/u.test(claims[claims.length - 1].payload);
	if (current && DECLINED.test(finalContext))
		return { status: "missing_prediction", detail: "explicit abstention", evidence: items };
	if (
		uncertain ||
		(sections &&
			(CONDITIONAL_PREFIX.test(previous.split(/[。！!；;]/u).at(-1) ?? "") ||
				/(?:另(?:写|填|提交|给出|一(?:个|种))|再次提交)(?:一个|一种)?(?:最终)?(?:答案|选择|结果)/u.test(tail))) ||
		(current ? negatedDeclaration(question, claims[claims.length - 1], finalContext) : NEGATED.test(finalContext)) ||
		(current && RETRACTION.test(original.slice(first.start))) ||
		(current && (WITHDRAWN.test(tail) || /(?:我认为|我觉得)是(?:这个|那个|一个|某个|一种)/u.test(tail))) ||
		(current &&
			/[，,；;]\s*$/u.test(previous) &&
			[DOUBT, EXAMPLE, NEGATED].some((r) => r.test(previous.split(/[。！!]/u).at(-1) ?? ""))) ||
		AFTERTHOUGHT.test(tail) ||
		RETRACTION.test(tail) ||
		CONTEXT_CUE.test(previous) ||
		/(?:如果|假如|假设|例如|举例|示例|可能|也许|\bif\b|\bexample\b)[^。!！\n]*[，,]\s*$/iu.test(previous) ||
		[DOUBT, EXAMPLE, RETRACTION, /(?:更正|改为|改成|修正|不对|重新检查|再想想|重新判断|\bcorrection\b)/iu].some(
			(re) => re.test(finalContext),
		)
	) {
		if (/^(?:最终)?答案[:：]\s*(?:无法确定|不知道|不作答|无法作答)[。.]?$/u.test(tail.trim()))
			return { status: "missing_prediction", detail: "explicit abstention", evidence: items };
		return blocked("ambiguous, negated, illustrative or withdrawn answer", items);
	}
	if (completion.toolCalls.length || completion.finishReason === "tool_calls") {
		const tool = legacy();
		if (
			current &&
			(tool.status !== "valid" ||
				claims.some((c) => JSON.stringify(literalClaim(question, c)) !== JSON.stringify(tool.prediction)))
		)
			return blocked("visible declaration and tool submission do not agree", items);
		return tool;
	}
	const values = claims.map((c) => literalClaim(question, c));
	const last = claims[claims.length - 1];
	const prediction = values[0];
	if (prediction && question.question_type !== "fill_blank") {
		for (const claim of claims) {
			const rest = original.slice(claim.end);
			const labelContinuation = /^[.．][ \t]*([^\r\n。]+)(?:。|\n|$)/u.exec(rest);
			if (
				labelContinuation &&
				prediction.length === 1 &&
				!/^(?:理由|解析|原因|解释|因为|because\b|the\s+|my\s+|I\s+)/iu.test(labelContinuation[1])
			) {
				const option = normalizeChoiceDisplayText(question.choices[prediction[0]]);
				const annotated = normalizeChoiceDisplayText(labelContinuation[1].replace(/\*\*$/u, ""));
				// Distinguish the period ending an English selection sentence from a labelled option.
				// Require a second matching submission. Never waive a mismatch with an actual option text.
				if (
					declaredKeys &&
					claim !== last &&
					JSON.stringify(prediction) === JSON.stringify(declaredKeys) &&
					/^\s*I\s+(?:(?:would|will)\s+)?(?:choose|select|pick)\b/iu.test(
						original.slice(claim.start, claim.end),
					) &&
					/^[.]\s+(?:If|Since|When|Given|Although|However|Based on)\s+.+[.!?]\s*$/u.test(
						labelContinuation[0].trimEnd(),
					) &&
					!Object.values(question.choices).some((choice) => normalizeChoiceDisplayText(choice) === annotated)
				)
					continue;
				if (annotated !== option && !markerAt(labelContinuation[1], question.question_type))
					return blocked("label and option text do not match", items);
			}
		}
	}
	if (prediction && original.slice(last.end).trim()) {
		const trailing = original
			.slice(last.end)
			.trim()
			.replace(/^[.。．!！]\s*/u, "")
			.trim();
		for (const line of trailing.split(/\r?\n/u)) {
			const bare = line.trim();
			if (!bare) continue;
			const explicitOther =
				bare.startsWith("[") ||
				(question.question_type !== "fill_blank" && /^(?:\*\*)?[A-Z](?:[、,A-Z ]*[A-Z])?(?:\*\*)?$/u.test(bare));
			if (!explicitOther) continue;
			const other = literalClaim(question, { ...last, displayed: undefined, equation: undefined, payload: bare });
			if (!other || JSON.stringify(other) !== JSON.stringify(prediction))
				return blocked("trailing submission conflicts with declaration", items);
		}
	}
	if (!prediction || values.some((v) => !v)) {
		if (interrupted) return incomplete;
		if (
			sections &&
			question.question_type === "fill_blank" &&
			blankCount(question) === 1 &&
			ASSIGNMENT.test(displayValue(last.payload) ?? "")
		)
			return blocked("unverified equation or incompatible blank label", items);
		if (current && question.question_type === "fill_blank" && ORDERED_LIST.test(tail) && !revised && !hidden) {
			// Earlier ordered lists or assignments may veto a transcription even when the final line is clean.
			const preceding = original.slice(offset, last.start);
			if (
				/(?:各空|个空|答案)(?:分别|依次)(?:是|为|填)|第\S{1,3}空\s*(?:应?填|是|为|[：:])|(?:^|\s)[a-z]\s*=\s*\S+\s*[，,；;]\s*[a-z]\s*=/imu.test(
					preceding,
				)
			)
				return corroboratedList(question, original) ?? blocked(PRIOR_CONCLUSION, items);
		}
		if (
			current &&
			claims.length === 1 &&
			!original
				.slice(last.end)
				.replace(/^[。．.!！]/u, "")
				.trim()
		) {
			const fragment = original.slice(last.start).trim();
			const grammar = version === "v21" || version === "v20" || version === "v19" ? version : "v16";
			if (transcriptionPayload(question, fragment, grammar)) {
				const start = original.indexOf(fragment, last.start);
				return {
					status: "needs_reformat",
					detail: "transcribe the sole visible answer span",
					evidence: items,
					candidate: {
						kind: question.question_type === "fill_blank" ? "fill" : "choice",
						channel: "content",
						span: { start, end: start + fragment.length },
						fragment,
						line: original.slice(0, start).split("\n").length,
						rule: PAYLOAD_RULES[grammar],
						candidateKeys: null,
						candidateValues: null,
					},
				};
			}
		}
		if (current && claims.length > 1) return blocked("unresolved competing declarations", items);
		if (version === "v21" && first.compound)
			return blocked("compound declaration has no complete literal value", items);
		if (revised || hidden || !last.payload) return blocked("unresolved final declaration", items);
		if (claims.length > 1) {
			const old = legacy();
			if (
				old.status === "valid" &&
				values.every((v, index) =>
					v ? JSON.stringify(v) === JSON.stringify(old.prediction) : claims[index].payload.length > 10,
				)
			)
				return old;
			return blocked("unresolved final declaration", items);
		}
		const fallback = legacy();
		if (
			fallback.status === "valid" &&
			fallback.rules.some((rule) => /sentence_terminal_value|suffix_sentence/u.test(rule))
		)
			return fallback;
		if (
			/(?:\\boxed|\\fbox|\$|\\\[|\\\(|\*\*|__)/u.test(first.payload) &&
			displayValue(first.payload) === null &&
			question.question_type === "fill_blank" &&
			!/^\[/u.test(first.payload)
		)
			return blocked("incomplete or ambiguous display", items);
		if (
			fallback.status === "valid" &&
			/(?:[?？]|或|不正确|(?:^|[、，,和与])\s*[A-Z]\s*(?:和|与|及|、|,|，)\s*$)/u.test(first.payload)
		)
			return blocked("unsupported answer suffix", items);
		return safeLegacyCandidate(question, completion, fallback);
	}
	if (values.some((v) => JSON.stringify(v) !== JSON.stringify(prediction)))
		return { status: "conflict", detail: "incompatible final declarations without a correction", evidence: items };
	if (interrupted) {
		const suffix = original.slice(last.end);
		// A visibly complete selection remains closed if generation ends at an empty explanation
		// heading. Never ignore any explanation text, a restarted submission or an actual lost socket.
		const emptyExplanation =
			(version === "v19" || usesLayout(version)) &&
			!gate?.partial &&
			completion.finishReason === "length" &&
			question.question_type !== "fill_blank" &&
			last.closed &&
			EMPTY_EXPLANATION.test(suffix);
		const completeKey =
			last.final && question.question_type === "single_choice" && /^[A-Za-zＡ-Ｚａ-ｚ]$/u.test(last.payload);
		if (
			(!last.closed && !completeKey) ||
			(question.question_type === "fill_blank" && /^\d/u.test(last.payload) && suffix.trim() === ".") ||
			(!emptyExplanation && !/^([。!！.．\s]*|[。．.]\s*(?:解释|解析|说明|理由)[:：][^?？]*)$/u.test(suffix)) ||
			EXPLANATION.test(original.slice(last.start, last.end))
		)
			return incomplete;
	}
	if (!revised && !interrupted && !hidden) {
		// Local per-option judgments are not a submitted set. Remove only those lines, retaining offsets.
		// Never assemble an answer from these judgments: the model must also state its own full set.
		const old = question.question_type === "multiple_choice" ? crossCheckChoice(question, completion) : legacy();
		// A legacy marker can retain presentation characters. Only waive its disagreement when
		// every marker is the exact span of an already compared, literally identical submission.
		const sameMarkers =
			(version === "v19" || usesLayout(version)) &&
			question.question_type === "fill_blank" &&
			old.status === "conflict" &&
			prediction.length === 1 &&
			claims.length > 1 &&
			claims.some((c) => c.payload !== prediction[0]) &&
			old.evidence.length === claims.length &&
			old.evidence.every(
				(e, i) =>
					["v8_visible_marker", "r1_generic_marker", "r1_content_marker"].includes(e.source) &&
					e.channel === "content" &&
					e.span?.start === claims[i].start &&
					e.span.end === claims[i].end &&
					displayValue(claims[i].payload) === prediction[0],
			);
		if (
			(old.status === "conflict" && !sameMarkers) ||
			(old.status === "invalid_format" &&
				claims.length === 1 &&
				!last.natural &&
				question.question_type !== "fill_blank" &&
				!/\\(?:boxed|text)|选项/u.test(last.payload) &&
				!(question.question_type === "multiple_choice" && prediction.length > 1 && /[、,，]/u.test(last.payload)))
		)
			return old;
		if (
			old.status === "valid" &&
			JSON.stringify(old.prediction) === JSON.stringify(prediction) &&
			old.evidence.length > 0 &&
			!((version === "v19" || usesLayout(version)) && (exclusions.length || claims.some((c) => c.positioned)))
		)
			return old;
		// Keep established question-bound unit/left-hand-side handling and veto a second, independent submission.
		if (
			old.status === "valid" &&
			!layout.length &&
			old.rules.some((rule) => /suffix_unit|question_matched_rhs|md_blockquote/u.test(rule))
		)
			return old;
		if (
			old.status === "valid" &&
			question.question_type !== "fill_blank" &&
			JSON.stringify(old.prediction) !== JSON.stringify(prediction)
		)
			return { status: "conflict", detail: "other declarations disagree", evidence: [...items, ...old.evidence] };
	}
	const source = interrupted
		? "v12_closed_interrupted"
		: revised
			? "v12_corrected"
			: last.displayed
				? "v14_displayed_blank_list"
				: last.natural
					? "v16_visible_declaration"
					: "v12_visible_declaration";
	return {
		status: "valid",
		source,
		channel: "content",
		prediction,
		rawPrediction: last.payload,
		legacyPreserved: false,
		recoveredFromReasoning: false,
		rules: [source, ...(revised ? ["v12_explicit_correction"] : [])],
		evidence: items,
	};
}

/** Keep the first streaming reliability pilots readable with their recorded declaration grammar. */
export function analyzeCompletionV12(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return analyzeDeclarations("v12", question, completion, gate);
}

/** Also recognize explicit fill labels and exclude bilingual sample-answer blocks. */
export function analyzeCompletionV13(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return analyzeDeclarations("v13", question, completion, gate);
}

/** Resolve marked option letters and explicitly grouped blanks, keeping previous seals on their own grammar. */
export function analyzeCompletionV14(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return analyzeDeclarations("v14", question, completion, gate);
}

const ORDERED_LIST =
	/(?:最终|最后)?(?:[一二两三四五六七八九十\d]+个空|各空|答案)(?:分别|依次)(?:是|为)\s*[:：]?\s*(.+)$/u;
const NUMBER_TOKEN = /^[+\-−]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

function explicitNumbers(text: string, count: number): string[] | null {
	const parts = text.split(/\s*(?:、|和|与|以及|,|，|;|；)\s*/u);
	return parts.length === count && parts.every((p) => NUMBER_TOKEN.test(p)) ? parts : null;
}

/** Repeated declarations must reproduce the entire ordered list. A quoted format is not an earlier submission. */
function corroboratedList(question: BlindQuestion, content: string): RecoveryOutcomeV8 | null {
	const count = blankCount(question);
	if (
		count < 2 ||
		count > 16 ||
		[EXAMPLE, DOUBT, NEGATED, RETRACTION, AFTERTHOUGHT, ALTERNATIVE, /[?？]|更正|改为|修正|```/u].some((r) =>
			r.test(content),
		)
	)
		return null;
	const lines = Array.from(content.matchAll(/[^\r\n]+/gu)).filter((m) => m[0].trim());
	const last = lines.at(-1);
	if (!last) return null;
	const raw = last[0]
		.trim()
		.replace(/[。．.]$/u, "")
		.trim();
	const line = raw.replace(/^(?:[-*]\s+)?第[一二三四五六七八九十\d]+行(?:（填空）|\(填空\))?[:：]\s*/u, "");
	const marker = ORDERED_LIST.exec(line);
	const heading = lines.at(-2)?.[0].trim() ?? "";
	const bare = /^(?:提交格式|最终答案|最终提交)[:：]$/u.test(heading);
	if (!(marker?.index === 0 || bare)) return null;
	const values = explicitNumbers(marker?.[1] ?? line, count);
	if (!values) return null;
	const proof: V8Evidence[] = [];
	const slots = new Set<number>();
	const same = (other: string[] | null) => other?.every((value, i) => value === values[i]);
	for (const row of lines.slice(0, -1)) {
		const full = row[0]
			.trim()
			.replace(/[。．.]$/u, "")
			.trim();
		// Ignore only quoted, non-numeric instructions. Never skip a quoted competing numeric answer.
		const text = /(?:题目|要求|格式|语序)/u.test(full) ? full.replace(/[“"「][^“”"「」\d\n]*[”"」]/gu, "") : full;
		let matches = false;
		const list = ORDERED_LIST.exec(text);
		if (list) {
			if (!same(explicitNumbers(list[1], count))) return null;
			matches = true;
		} else if (/(?:最终|正确|最后)?答案\s*(?:[：:]|应?为|是)\s*\S|FINAL_ANSWER\s*:/iu.test(text)) return null;
		const slot =
			/第([一二三四五六七八九十\d]+)个?空(?:（[^（）]*）|\([^()]*\))?\s*(?:应?填(?:入)?|为|是)\s*[:：]?\s*(.+)$/u.exec(
				text,
			);
		if (slot) {
			const index = /^\d+$/u.test(slot[1]) ? Number(slot[1]) - 1 : "一二三四五六七八九十".indexOf(slot[1]);
			const token = displayValue(slot[2].replace(/^["“]([^"”]+)["”]$/u, "$1"));
			if (index < 0 || index >= count || token !== values[index]) return null;
			slots.add(index);
			matches = true;
		}
		// A complete assignment list can confirm an explicit final list, but can never supply one.
		const assignments = text.replace(/^(?:[-*]\s+)?(?:因此|故|所以|即)[，,\s]*/u, "").split(/[，,；;]/u);
		if (assignments.length === count && assignments.every((part) => /^\s*[a-z]\s*=\s*\S+$/iu.test(part))) {
			if (!same(assignments.map((part) => part.slice(part.indexOf("=") + 1).trim()))) return null;
			matches = true;
		}
		if (matches) proof.push(evidence(content, row.index, row.index + row[0].length, "v15_prior_values"));
	}
	if (!proof.length || (slots.size && slots.size !== count)) return null;
	const source = "v15_repeated_ordered_values";
	proof.push(evidence(content, last.index, last.index + last[0].length, source));
	return {
		status: "valid",
		source,
		channel: "content",
		prediction: values,
		rawPrediction: raw,
		recoveredFromReasoning: false,
		rules: [source, "v15_prior_values"],
		evidence: proof,
		legacyPreserved: false,
	};
}

/** Restrict the fallback to normal, visible, previously blocked multi-blank conclusions. */
export function analyzeCompletionV15(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return checkOrderedValues(question, completion, analyzeCompletionV14(question, completion, gate), gate);
}

/** Scan the whole visible response, then validate any ordered multi-blank evidence as in v15. */
export function analyzeCompletionV16(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return collectSubmission("v16", question, completion, gate);
}

/** Separate local judgments and explanations from independently confirmed submissions. */
export function analyzeCompletionV17(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return collectSubmission("v17", question, completion, gate);
}

/** Recognize a visible result after format guidance and isolate earlier hypothetical option branches. */
export function analyzeCompletionV18(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return collectSubmission("v18", question, completion, gate);
}

/** Compare declarations naming a blank with the same evidence and conflict checks as ordinary answers. */
export function analyzeCompletionV19(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return collectSubmission("v19", question, completion, gate);
}

/** Distinguish a heading followed by steps or instructions from an actual submission. */
export function analyzeCompletionV20(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return collectSubmission("v20", question, completion, gate);
}

/** Treat multiple labels for one visible answer as one claim, before deciding whether to transcribe. */
export function analyzeCompletionV21(
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	return collectSubmission("v21", question, completion, gate);
}

// A legacy paragraph fallback cannot turn a refusal, a pointer to other text or
// multiple incompatible renderings into the literal value of a single blank.
function unsupportedBlank(raw: string): boolean {
	const value = normalizeWidthTrim(raw)
		.replace(/[。.]$/u, "")
		.replace(/^(?:答|回答|答复|答案|结论|最终答案|最终结果|final answer)\s*[:：]\s*/iu, "")
		.trim();
	const pointer =
		/^(?:(?:请|答案|我|已|已经|详|参|如|见|参见|参考|请看|写在|在|写|给出|填在|列在|如前|回答){0,4}(?:上[文面]?|前[面文]|下[文面]?|解析|题解|上面的|前面的)(?:已经|已|给出|给过|写过|写|了|的|结论|答案|说明|解析|所述){0,4}|如下|见上文|see (?:above|below|previous answer))$/iu;
	if (
		pointer.test(value) ||
		/^(?:(?:本人|我)?拒绝(?:回答|作答|提交|提供)|(?:暂时|暂且|暂)?(?:略过|跳过|未解出|略|未作答|待计算|待求解)|未知|无答案|无法提供|n\/a|tbd|unavailable|unknown|undetermined|not (?:available|answered))$/iu.test(
			value,
		)
	)
		return true;
	return (
		/^(?:[一二两三四五六七八九十\d]+个?答案(?:都|也|均)?(?:可以|行|对|正确)|填(?:写|入)?一个(?:数|数字|数值|符号))$/u.test(
			value,
		) ||
		/[\d$}]\s*(?:和|与|以及|及)\s*[$+\-−\d\\]|(?:注|说明)\s*[:：]/u.test(value) ||
		[DOUBT, EXAMPLE, RETRACTION].some((rule) => rule.test(value))
	);
}

function collectSubmission(
	version: StatementRevision,
	question: BlindQuestion,
	completion: ParsedCompletion,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	const result = checkOrderedValues(
		question,
		completion,
		analyzeDeclarations(version, question, completion, gate),
		gate,
	);
	const candidate = phaseBCandidateOf(result);
	if (
		version === "v21" &&
		question.question_type === "fill_blank" &&
		((result.status === "valid" && result.prediction.some(unsupportedBlank)) ||
			(candidate &&
				blankCount(question) === 1 &&
				unsupportedBlank(candidate.fragment.trim().split(/\r?\n/u).at(-1) ?? "")))
	)
		return blocked("no independent literal blank value", result.evidence);
	if (
		version === "v21" &&
		result.status === "valid" &&
		question.question_type === "fill_blank" &&
		result.source === "v10_terminal_conclusion_value" &&
		result.prediction.some(
			(value) =>
				!displayValue(value) ||
				[
					DOUBT,
					EXAMPLE,
					ALTERNATIVE,
					RETRACTION,
					INCOMPLETE_FILL,
					/[（(]注[：:]|(?:因为|原因是|还需|可以是|不选|再计算|重新计算|需要计算)/u,
				].some((rule) => rule.test(value)) ||
				formatOnly(question, value),
		)
	)
		return blocked("terminal paragraph is not a literal submission", result.evidence);
	if (
		(result.status === "valid" && result.prediction.some((value) => DECLINED.test(value))) ||
		(candidate && DECLINED.test(candidate.fragment))
	)
		return blocked("no submitted answer", result.evidence);
	return result;
}

function checkOrderedValues(
	question: BlindQuestion,
	completion: ParsedCompletion,
	prior: RecoveryOutcomeV8,
	gate?: CompletionGate,
): RecoveryOutcomeV8 {
	if (
		question.question_type !== "fill_blank" ||
		blankCount(question) < 2 ||
		completion.finishReason !== "stop" ||
		completion.toolCalls.length ||
		gate?.partial ||
		gate?.protocolErrors ||
		/<\/?think>/iu.test(completion.content)
	)
		return prior;
	if (prior.status === "valid") {
		const last =
			completion.content
				.trim()
				.split(/\r?\n/u)
				.at(-1)
				?.trim()
				.replace(/[。．.]$/u, "") ?? "";
		const ordered = ORDERED_LIST.exec(last);
		if (ordered?.index === 0) {
			const declared = explicitNumbers(ordered[1], blankCount(question));
			if (declared && JSON.stringify(declared) !== JSON.stringify(prior.prediction))
				return blocked("conflicting ordered list after submission", prior.evidence);
		}
		if (prior.prediction.length === 1 && /^提交格式[:：]$/u.test(prior.prediction[0]))
			return (
				corroboratedList(question, completion.content) ??
				blocked("format heading without a corroborated submission")
			);
		return prior;
	}
	if (
		prior.status !== "parse_error" ||
		![PRIOR_CONCLUSION, "candidate is not a unique, unretracted visible conclusion"].includes(prior.detail) ||
		EXAMPLE_HEADING.test(completion.content)
	)
		return prior;
	return corroboratedList(question, completion.content) ?? prior;
}

// Older v10/v11 seals predate the inference metadata. Keep admission and replay on the same registry.
const COLLECTORS = new Map<string, { collect: typeof analyzeCompletionV12; inference: boolean }>([
	[RECOVERY_VERSION_V10, { collect: analyzeCompletionV10, inference: false }],
	[RECOVERY_VERSION_V11, { collect: analyzeCompletionV11, inference: false }],
	[RECOVERY_VERSION_V12, { collect: analyzeCompletionV12, inference: true }],
	[RECOVERY_VERSION_V13, { collect: analyzeCompletionV13, inference: true }],
	[RECOVERY_VERSION_V14, { collect: analyzeCompletionV14, inference: true }],
	[RECOVERY_VERSION_V15, { collect: analyzeCompletionV15, inference: true }],
	[RECOVERY_VERSION_V16, { collect: analyzeCompletionV16, inference: true }],
	[RECOVERY_VERSION_V17, { collect: analyzeCompletionV17, inference: true }],
	[RECOVERY_VERSION_V18, { collect: analyzeCompletionV18, inference: true }],
	[RECOVERY_VERSION_V19, { collect: analyzeCompletionV19, inference: true }],
	[RECOVERY_VERSION_V20, { collect: analyzeCompletionV20, inference: true }],
	[RECOVERY_VERSION_V21, { collect: analyzeCompletionV21, inference: true }],
]);

export function streamingRecovery(version: unknown) {
	return typeof version === "string" ? COLLECTORS.get(version) : undefined;
}

/** Use the same collector when validating the persisted B request and making the live decision. */
export function collectorFor(protocol: Pick<TextProtocol, "recovery_version">): typeof analyzeCompletionV12 {
	const collector = COLLECTORS.get(protocol.recovery_version);
	if (!collector) throw new Error("Unknown streaming recovery version");
	return collector.collect;
}

/** B may disambiguate list notation. V must independently consume the full declared payload, in order. */
function transcriptionPayload(q: BlindQuestion, fragment: string, version: PayloadVersion): readonly string[] | null {
	if (fragment.length > 300 || DECLINED.test(fragment) || /[\r\n?？]|(?:可能|假设|不对|改为|更正|或)/u.test(fragment))
		return null;
	const text = fragment.replace(/[。．.]$/u, "");
	const annotated = text
		.replace(/[（(]\s*(?:详见解析|见上文|见解析|见上|如上所述|理由略|解析略)\s*[)）]$/u, "")
		.trim();
	const marker = statementMarker(annotated, q, true, version);
	if (!marker?.payload || EXPLANATION.test(fragment)) return null;
	if (q.question_type !== "fill_blank") {
		const wrapped = normalizeWidthTrim(marker.payload);
		const count = /\s*(?:这|共)?([一二两三四五六七八九十\d])项$/u.exec(wrapped);
		if (!count && !/[【(「]/u.test(wrapped) && annotated === text) return null;
		const keys = literalChoiceKeys(
			q,
			wrapped.slice(0, count?.index).replace(/【([A-Z])】|\(([A-Z])\)|「([A-Z])」/gu, "$1$2$3"),
		);
		if (count && keys) {
			const expected = Number(count[1]) || "一二三四五六七八九十".indexOf(count[1].replace("两", "二")) + 1;
			if (expected !== keys.length) return null;
		}
		return keys;
	}
	const pieces = marker.payload.split(/\s*(?:以及|和|与|及)\s*/u);
	if (
		marker.positioned &&
		pieces.some((part) => SLOT_INSTRUCTION.test(displayValue(part) ?? part) || slotDescription(part))
	)
		return null;
	if (pieces.length === 1 && annotated !== text) return literalFillValues(q, marker.payload);
	if (
		pieces.length < 2 ||
		pieces.length !== blankCount(q) ||
		pieces.some((part) => !part || INCOMPLETE_FILL.test(part))
	)
		return null;
	return literalFillValues(q, pieces.join("、"));
}

/** Active V must account for the entire answer payload, even if it contains spaces, braces or units. */
export function verifyTranscription(input: Parameters<typeof verifyPhaseBSubmission>[0]): PhaseBResult {
	const candidate = phaseBCandidateOf(input.dOutcome);
	const grammar = payloadVersion(candidate?.rule);
	const anchored = grammar !== null && input.submission.kind === "prediction";
	const verified = anchored ? null : verifyPhaseBSubmission(input);
	if (verified && verified.status !== "accepted") return verified;
	const reject: PhaseBResult = {
		status: "rejected",
		detail: "V: transcription must reproduce a complete visible final payload",
	};
	if (
		!candidate ||
		candidate.channel !== "content" ||
		input.phaseA.finishReason !== "stop" ||
		input.phaseA.toolCalls.length
	)
		return reject;
	const text = input.phaseA.content;
	const span = text.slice(candidate.span.start, candidate.span.end);
	if (
		span !== candidate.fragment ||
		text.slice(candidate.span.end).trim() ||
		[RETRACTION, EXAMPLE, NEGATED, DOUBT, ALTERNATIVE, /[?？]/u].some((re) => re.test(span))
	)
		return reject;
	const payload = span
		.trim()
		.replace(/[。．.]$/u, "")
		.replace(/[（(]\s*(?:详见解析|见上文|见解析|见上|如上所述)\s*[)）]$/u, "")
		.trim();
	if (!verified) {
		// The historical token-boundary heuristic cannot distinguish adjacent Chinese connectors from units.
		// Rebuild the candidate from the whole answer and require a lossless match of all submitted values.
		const b = input.phaseB;
		if (
			input.submission.kind !== "prediction" ||
			(b && (b.partial || b.finishReason !== "stop" || b.reasoningContent?.trim()))
		)
			return reject;
		if (!grammar) return reject;
		const original = phaseBCandidateOf(collectSubmission(grammar, input.question, input.phaseA));
		if (
			!original ||
			original.rule !== candidate.rule ||
			original.span.start !== candidate.span.start ||
			original.span.end !== candidate.span.end ||
			original.kind !== candidate.kind
		)
			return reject;
		const values = transcriptionPayload(input.question, span, grammar);
		return values && JSON.stringify(values) === JSON.stringify(input.submission.prediction)
			? { status: "accepted", prediction: values, gate: "V_verified" }
			: reject;
	}
	const marked = markerAt(payload, input.question.question_type);
	if (candidate.kind === "choice") {
		const keys = marked && literalChoiceKeys(input.question, marked.payload);
		return keys && JSON.stringify(keys) === JSON.stringify(verified.prediction) ? verified : reject;
	}
	const count = blankCount(input.question);
	if (count !== verified.prediction.length) return reject;
	const list =
		/^(?:最终|最后)?(?:[一二两三四五六七八九十\d]+个空|各空|答案)?\s*(?:分别|依次)(?:是|为)\s*[:：]?\s*(.+)$/u.exec(
			payload,
		);
	// A bare paragraph is only eligible when it follows a short explicit end-of-analysis cue.
	if (
		candidate.rule === "v10_phase_b_standalone_value" &&
		count === 1 &&
		/^(?:推导|计算|解答)(?:过程)?(?:略|完毕|结束)[。.]?$/u.test(text.slice(0, candidate.span.start).trim()) &&
		literalFillValues(input.question, payload)?.[0] === verified.prediction[0]
	)
		return verified;
	const parts = list || marked ? (list?.[1] ?? marked?.payload ?? "").split(/\s*(?:和|与|以及|及|、|；|;)\s*/u) : [];
	if (
		parts.length !== count ||
		parts.some(
			(part, i) =>
				displayValue(part) !== verified.prediction[i] ||
				INCOMPLETE_FILL.test(part) ||
				/(?:详见|不是答案|未给出|过程|推理|选项|因为|没有答案|不回答|无法|待补)/u.test(part),
		)
	)
		return reject;
	return verified;
}
