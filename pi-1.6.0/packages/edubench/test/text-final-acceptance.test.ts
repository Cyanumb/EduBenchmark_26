import { describe, expect, test } from "vitest";
import { buildPhaseBMessages } from "../src/text-eval/prompts-v2.ts";
import { parsePhaseBSubmission, phaseBCandidateOf } from "../src/text-eval/recovery-v8.ts";
import {
	analyzeCompletionV21 as analyze,
	analyzeCompletionV15,
	collectorFor,
	verifyTranscription,
} from "../src/text-eval/recovery-v12.ts";
import type { BlindQuestion } from "../src/text-eval/types.ts";
import { fillQuestion, multipleQuestion, parsedCompletion, singleQuestion, toolCall } from "./text-fixtures.ts";

const single = singleQuestion("s");
const multiple = multipleQuestion("m");
const fill = fillQuestion("f");
const pair = fillQuestion("p", { question: "PRIVATE_STEM ____，再填 ____。" });
const variable = fillQuestion("v", { question: "请填入数值，k = ____。" });
type Case = readonly [BlindQuestion, string, string[] | null];
const cases: Case[] = [
	[single, "答案：A。不，应该选 B。", ["B"]],
	[single, "答案：A。更正：最终答案：B。最终我选 C。", null],
	[fill, "最终答案：42。最后填写43。", null],
	[fill, "最终答案：42。\n\\boxed{43}", null],
	[single, "我认为是 A。", ["A"]],
	[single, "选项 A 正确。", ["A"]],
	[single, "A，因为2+2=4。", ["A"]],
	[single, "The correct answer is A.", ["A"]],
	[multiple, "最终答案：A、C 都正确。", ["A", "C"]],
	[single, "不，正确答案应该选 D。", ["D"]],
	[single, "我原本选 C。不对，我最后选择 B。", ["B"]],
	[single, "Answer: C. No, I choose A.", ["A"]],
	[single, "The correct option is **D**.", ["D"]],
	[single, "I think the answer is C.", ["C"]],
	[single, "B, because two is even.", ["B"]],
	[single, "我觉得是选项 Ｃ。", ["C"]],
	[single, "我认为，正确选项应为 B。", ["B"]],
	[single, "推导完毕。\n最后我选择的是 **D**。", ["D"]],
	[single, "Option D is correct.", ["D"]],
	[single, "答案：A。不，应该选 B。再更正：我选 D。", ["D"]],
	[single, "我选 B。更正：应该选 C。最终我选 C。", ["C"]],
	[single, "答案：A。更正：B。最后我选择 C。", null],
	[single, "选项 B 正确。最后我选择 C。", null],
	[single, "我认为是 A。The correct answer is D.", null],
	[single, "答案：B。\\boxed{C}", null],
	[single, "答案：B。\nC。", null],
	[single, "答案：A，最后我选 B。", null],
	[single, "答案：B。更正：A，再更正：尚未想好。", null],
	[single, "答案：A。不，应该选 B 或 C。", null],
	[single, "答案：A。不，应该选", null],
	[single, "答案：C。这个答案不对。", null],
	[single, "示例：答案：A。不，应该选 B。", null],
	[single, "如果我认为是 A，那么应该选 B。", null],
	[single, "我认为是 A 或者 B。", null],
	[single, "我认为是 A 吗？", null],
	[single, "选项 A 不正确。", null],
	[single, "选项 A 正确吗？", null],
	[single, "A，因为我还不确定。", null],
	[single, "A，因为可能是 B。", null],
	[single, "The correct answer is not B.", null],
	[single, "The correct answer is B or C.", null],
	[single, "For example, the correct answer is B.", null],
	[single, "I think the answer is D?", null],
	[single, "我认为是 Z。", null],
	[single, "选项 A、C 都正确。", null],
	[single, "答案：B。最后我选 Z。", null],
	[single, "答案：B。最终我选 C 或 D。", null],
	[single, '答案：A。\n```json\n["B"]\n```', null],
	[multiple, "我认为是 B 和 D。", ["B", "D"]],
	[multiple, "选项 Ｄ、Ａ 均正确。", ["A", "D"]],
	[multiple, "The correct answers are B and D.", ["B", "D"]],
	[multiple, "A、D，因为其余两项不符合。", ["A", "D"]],
	[multiple, "答案：A 和 C。不，应选 B、C。", ["B", "C"]],
	[multiple, "选项 A 正确。\n选项 B 错误。\n选项 C 正确。\n最终答案为 A、C。", ["A", "C"]],
	[multiple, "选项 A 正确。\n选项 D 不正确。", null],
	[multiple, "最终答案：A 和 B 都正确。\n\\boxed{B}", null],
	[multiple, "最终答案：A、C 都正确，但也可能选 D。", null],
	[multiple, "最终答案：A 或 C 都正确。", null],
	[multiple, "最终答案：A、Z 都正确。", null],
	[multiple, "答案为 C、D。最终我选 A、C。", null],
	[multiple, "最后我选择 A、B 和", null],
	[fill, "我认为是 -0.50。", ["-0.50"]],
	[fill, "最后填入 -12.00。", ["-12.00"]],
	[fill, "最终我填写的是 x + y。", ["x + y"]],
	[fill, "答案：-3。不，应填 +4。", ["+4"]],
	[fill, "最终答案：42。最后填写42。", ["42"]],
	[fill, "最终答案：42。\n\\boxed{42}", ["42"]],
	[fill, "最终答案：-1。最后填入 1。", null],
	[fill, "最终答案：42。随后另起一行输出 \\boxed{43}", null],
	[fill, "最终答案：42。\n$$\\boxed{43}$$", null],
	[fill, "答案：42。\n\\[\n\\boxed{43}\n\\]", null],
	[fill, "答案：42。最后填写", null],
	[fill, "答案：42。最后填写 42 或 43。", null],
	[fill, "答案：42。\n\\boxed{43", null],
	[fill, "答案：42。\n43", null],
	[fill, "答案：42。\n$43$", null],
	[fill, "答案：3。改为 -4。最后填写 +4。", null],
	[fill, "这里是假设：最后填写43。", null],
	[fill, "我认为是一个整数，但无法确定。", null],
	[fill, "最终答案：我不知道。", null],
	[fill, "最终答案：还需要继续计算。", null],
	[pair, "答案：3、-7。不，应该填写 -7、3。", ["-7", "3"]],
	[pair, "最终答案：1、2。最后我填 2、1。", null],
	[pair, "答案：1、2。更正：应该填写 2、1。最后填写1、2。", null],
	[pair, "最终两个空分别是 4 和 9。最后填写 9、4。", null],
	[single, "答案：C。不选 C。", null],
	[single, "我选 A。以 B 为准。", null],
	[single, "答案：A。选项 B 正确。", null],
	[single, "答案：B。最后我认为是 C。", null],
	[single, "答案：A。后来我选了 B。", null],
	[single, "答案：D。另一个可能的答案是 B。", null],
	[single, "答案：B。不，是 C。", ["C"]],
	[single, "Answer: C. No, it should be D.", ["D"]],
	[single, "我认为 A 是正确的。", ["A"]],
	[single, "我觉得选项 C 正确。", ["C"]],
	[single, "我认为这题选 A。", ["A"]],
	[single, "我认为A。", ["A"]],
	[single, "I think it is B.", ["B"]],
	[multiple, "我认为选项 B 和 C 正确。", ["B", "C"]],
	[multiple, "最终答案 A、C 都正确。", ["A", "C"]],
	[multiple, "最终选择 A、C。其实 A 项错了。", null],
	[multiple, "**结论**：选项 A 正确。\n**结论**：选项 C 正确。\n正确选项为 A、C。", ["A", "C"]],
	[multiple, "No, it's a conditional.\n**最终答案**：AC\n```markdown\nA. x\nC. y\n```\n最终答案：A、C。", ["A", "C"]],
	[fill, "不，我需要再检查推导。\n**Final Answer:** 0", ["0"]],
	[fill, "填入最简分式是标准的解题习惯。\n**答案：**\n$x+y$", ["x+y"]],
	[fill, "填入最简分式是标准的解题习惯。", null],
	[fill, "最终答案：无法算出。", null],
	[fill, "答案：我放弃。", null],
	[fill, "答案：待补。", null],
	[fill, "答案：不清楚。", null],
	[fill, "最后填写未定。", null],
	[fill, "答案：无解。", ["无解"]],
	[fill, "答案：42。补充：填写43。", null],
	[fill, "答案：42。最后是43。", null],
	[fill, "答案：42。此处填写43。", null],
	[fill, "答案：42。最后改为-4。", ["-4"]],
	[variable, "### 最终答案\n\nk = **-8.00**", ["-8.00"]],
	[variable, "答案：k = 3 = 9。", null],
	[variable, "答案：y = 3。", null],
	[variable, "答案：k = -3。最后填写 3。", null],
	[variable, "最终答案：k = 8。", ["8"]],
	[variable, "我认为是 -3。最后填写k = -3。", ["-3"]],
	[single, "我的选择是 C。", ["C"]],
	[single, "我确定选 B。", ["B"]],
	[single, "$A$。", ["A"]],
	[single, "\\boxed{A}\n最终答案：B。", null],
	[single, "A。\n最后我选 B。", null],
	[fill, "\\boxed{42}\n最终答案：-3。", null],
	[fill, "答案：3。最后填写4。答案：3。", null],
	[fill, "答案：42。最后填写43，最终我填42。", null],
	[fill, "答案：42。最后填写43。更正：最终填写-4。", ["-4"]],
	[fill, "答案：42。最后填写43。更正：最终填写-4。最后填入4。", null],
	[multiple, "我选 A、C，选项 B、D 都正确。", null],
	[multiple, "我选 A、C，\\boxed{BD}。", null],
	[multiple, "我选 \\boxed{A}，\\boxed{C}。", ["A", "C"]],
	[fill, "最终答案：-1.2，+2.3。", null],
	[pair, "最终答案：-1.2，+2.3。", ["-1.2", "+2.3"]],
	[single, "我觉得是 C。后面还有一个例子：选择 D。", null],
	[single, "我还不确定，应该选择 B。", null],
	[single, "假设这个条件成立，应该选择 B。", null],
	[single, "我选 A，不，应该选 B。", ["B"]],
	[single, "答案：A。更正：B；我选择 C。", null],
	[multiple, "答案：A 和 C。最后我选 A 和 C。", ["A", "C"]],
	[fill, "最后填写：-3。", ["-3"]],
	[fill, "请写：答案为7。", null],
	[fill, "答案：2。未确认。", null],
	[fill, "-43.00。", ["-43.00"]],
	[fill, "**解题步骤：**\n先整理公式。\n**最终答案：**\n2", ["2"]],
	[fill, "**分析：**\n根据题意，应填入小于号。\n**答案：**\n<", ["<"]],
	[fill, "**最终答案**：\n根据空位顺序和题意，应填入的关系符号为 $<$。", ["<"]],
	[fill, "最后填入光合作用。", ["光合作用"]],
	[fill, "我认为是这个原因。", null],
	[fill, "我认为是一个解。", null],
	[single, "No, it's just an example.\n最终答案：D。", null],
	[fill, "题目要求一个值，因此填入数值本身。最后我填 1.250。", ["1.250"]],
	[fill, "若有未知数，那么答案应该是一个关于 x 的式子。\n答案：-7。", ["-7"]],
	[fill, "答案：$x+1$。\n答案：-7。", null],
	[fill, "我认为是这个数。", null],
	[fill, "我认为是某个奇数。", null],
	[fill, "最终答案：0。最后填写1或2。", null],
	[single, "我选 A。最后我确定选 B。", null],
	[single, "我认为是 A。最终我会选 B。", null],
	[fill, "我认为是 42。最后我会填写 43。", null],
	[fill, "答案：42。最后改填43。", ["43"]],
	[single, "答案：A。实际上应该选 B。", null],
	[single, "答案：A。更正为B。", ["B"]],
	[single, "我认为是 A。我改变主意了，现在选择 B。", ["B"]],
	[single, "答案：A。不，应该选 B。\n**最终答案：C。**", null],
	[single, "**最终答案：C。**\n我最终选择的是【D】。", null],
	[single, "答案：A。**我最后会选择 B。**", null],
	[single, "推导完毕。\n选项 A 正确。", ["A"]],
	[single, "A，因为 B、C、D 都不正确。", ["A"]],
	[single, "我认为是 A，因为其他选项均不正确。", ["A"]],
	[single, "The correct answer is A, because 4 is not odd.", ["A"]],
	[single, "A，因为 A 不正确。", null],
	[single, "A，因为这个选项是错误的。", null],
	[single, "The correct answer is A, because A is wrong.", null],
	[single, "A，因为我不能选 A。", null],
	[single, "A，因为这一项可能不对。", null],
	[single, "The correct answer is A, because this is wrong.", null],
	[single, '我选 A。\n```json\n["B"]\n```', null],
	[single, '```json\n["A"]\n```\n最终我选 C。', null],
	[single, '```json\n["A"]\n```\n最终我选 A。', ["A"]],
	[multiple, "我认为是 A、B。**最终答案：B、D 都正确。**", null],
	[multiple, "我会选 C 和 D，因为 A、B 都不正确。", ["C", "D"]],
	[multiple, "A、C，因为其中 A 是错的。", null],
	[fill, "我认为是 42。**最后填写43。**", null],
	[fill, "最后填写不出来。", null],
	[fill, "最后填写暂时无法解题。", null],
	[fill, "最后填写 我答不出来。", null],
	[fill, "最后填写 我答不出来（见上）。", null],
	[fill, "最后填写 放弃。", null],
	[fill, "最后填写 不回答（见上）。", null],
	[fill, "最后填写 我不回答。", null],
	[fill, "最后填写 无法求解。", null],
	[fill, "最终答案：没有实数解。", ["没有实数解"]],
	[pair, "我认为是 1、2。第一空为3，第二空为4。", null],
	[pair, "我认为是 1、2。第一空填2，第二空填1。", null],
	[pair, "最终答案是 1、2。\n第一空：3\n第二空：4", null],
	[pair, "第一空填30，第二空填42。", ["30", "42"]],
	[pair, "第一个空填 -3，第二个空填 +4。", ["-3", "+4"]],
	[pair, "第一空填 30，第三空填 42。", null],
	[pair, "第二空填 30，第一空填 42。", null],
	[pair, "我认为是 1、2。第一空填 1，第二空填 2。", ["1", "2"]],
	[pair, "第一空填 30，第二空不确定。", null],
	[single, "我最终的选择是 B。", ["B"]],
	[single, "我最后提交 B。", ["B"]],
	[fill, "答：43。", ["43"]],
	[fill, "最后我写 43。", ["43"]],
	[fill, "我提交的答案是 43。", ["43"]],
	[fill, "填空的最终答案为 43。", ["43"]],
	[multiple, "Both B and D are correct.", ["B", "D"]],
	[single, "答案：A。我最终的选择是 B。", null],
	[single, "我认为是 A。**我提交的答案是 B**。", null],
	[single, "我认为是 A。最后我会选 B。", null],
	[fill, "我认为是 42。**答：43**。", null],
	[fill, "答案：42。最后我写43。", null],
	[fill, "答案：42。最后的答案：43。", null],
	[multiple, "我认为是 A、C。Both B and D are correct.", null],
];

describe("visible commitments and conflicting submissions", () => {
	test("a display wrapper cannot hide an incompatible answer from either D or B", () => {
		for (const [q, first, second] of [
			[single, "A", "我最后会选 B"],
			[single, "A", "B"],
			[single, "A", "The correct answer is B"],
			[multiple, "A、C", "选项 B、D 都正确"],
			[multiple, "A、C", "我认为是 B、D"],
			[fill, "42", "最后填写 43"],
			[fill, "42", "43"],
			[pair, "1、2", "第一空填2，第二空填1"],
		] as const) {
			for (const wrapper of ["**", "__"]) {
				for (const body of [
					`${wrapper + second}。${wrapper}`,
					`${wrapper + second + wrapper}。`,
					wrapper + second + wrapper,
					`### ${second}`,
				]) {
					for (const prefix of [`答案：${first}。`, `答案：D。更正：我认为是 ${first}。\n`]) {
						const content = prefix + body;
						const result = analyze(q, parsedCompletion({ content }));
						expect(result.status, content).not.toBe("valid");
						expect(phaseBCandidateOf(result), content).toBeNull();
					}
				}
			}
		}
	});
	test("the same answer grammar applies before and after corrections and across delimiters", () => {
		const groups = [
			[
				single,
				"A",
				"C",
				["答案：", "我选 ", "我的选择是 ", "我认为是 ", "The correct answer is ", "最终我选择 ", "我确定选 "],
				["选项 C 正确", "C，因为其余不符", "\\boxed{C}"],
			],
			[
				multiple,
				"A、C",
				"B、D",
				["我会选 ", "正确选项为 ", "我认为是 ", "最终答案：", "应选 ", "最后我选了 "],
				["选项 B、D 都正确", "\\boxed{BD}"],
			],
			[
				fill,
				"42",
				"-43.0",
				["答案：", "最终我填 ", "应该填入 ", "填空题答案为 ", "应填：", "最后填写 ", "Answer: "],
				["\\boxed{-43.0}"],
			],
		] as const;
		let checked = 0;
		for (const [question, a, b, labels, displays] of groups) {
			for (const label of labels) {
				for (const separator of ["。", "\n", "。\n\n", "；", "，"]) {
					for (const next of [...labels.map((l) => l + b), ...displays]) {
						for (const prefix of ["", `答案：${b}。更正：`]) {
							const content = `${prefix + label + a + separator + next}。`;
							const result = analyze(question, parsedCompletion({ content }));
							expect(result.status, content).not.toBe("valid");
							expect(phaseBCandidateOf(result), content).toBeNull();
							checked++;
						}
					}
				}
			}
		}
		expect(checked).toBe(1740);
	});
	for (const [question, content, expected] of cases) {
		test(content, () => {
			const result = analyze(question, parsedCompletion({ content }));
			if (expected === null) {
				expect(result.status).not.toBe("valid");
				expect(phaseBCandidateOf(result)).toBeNull();
			} else {
				expect(result).toMatchObject({ status: "valid", prediction: expected });
				expect(result.evidence.some((e) => e.span && content.slice(e.span.start, e.span.end).trim())).toBe(true);
			}
		});
	}
	test("audit omissions, substitutions and unsupported answers separately", () => {
		for (const recover of [analyzeCompletionV15, analyze]) {
			const errors = { missed: 0, wrong: 0, unsupported: 0 };
			for (const [q, content, expected] of cases) {
				const outcome = recover(q, parsedCompletion({ content }));
				if (outcome.status !== "valid") {
					if (expected) errors.missed++;
				} else if (!expected) errors.unsupported++;
				else if (JSON.stringify(expected) !== JSON.stringify(outcome.prediction)) errors.wrong++;
			}
			console.log(recover.name, { count: cases.length, positive: cases.filter((c) => c[2]).length, ...errors });
			if (recover === analyze) expect(errors).toEqual({ missed: 0, wrong: 0, unsupported: 0 });
		}
	});
	test("v15 retains its original interpretation and new evidence refers to the visible replacement", () => {
		const content = "<think>我选 D。</think>\r\n答案：A。不，应该选 B。";
		const old = collectorFor({ recovery_version: "text-recover-v15" });
		expect(old(single, parsedCompletion({ content }))).toMatchObject({ status: "valid", prediction: ["A"] });
		const corrected = analyze(single, parsedCompletion({ content }));
		expect(corrected).toMatchObject({ status: "valid", prediction: ["B"] });
		expect(
			corrected.evidence.some(
				(e) => e.span && e.line === 2 && content.slice(e.span.start, e.span.end).includes("B"),
			),
		).toBe(true);
	});
	test("a competing tool payload, protocol damage, or truncated list cannot become a new answer", () => {
		for (const result of [
			analyze(
				single,
				parsedCompletion({
					content: "我认为是 A。",
					tool_calls: [toolCall("submit_answer", { prediction: ["B"] })],
				}),
			),
			analyze(single, parsedCompletion({ content: "选项 A 正确。" }), { protocolErrors: 1 }),
			analyze(multiple, parsedCompletion({ content: "最终答案：B、", finish_reason: "length" })),
			analyze(fill, parsedCompletion({ content: "最后填写-23", finish_reason: "length" })),
			analyze(fill, parsedCompletion({ content: "最终答案：12。最后填写1", finish_reason: "unknown" }), {
				partial: true,
			}),
		]) {
			expect(result.status).not.toBe("valid");
			expect(phaseBCandidateOf(result)).toBeNull();
		}
	});
});

describe("separate local analysis from an independently confirmed full submission", () => {
	const labeled = singleQuestion("label", {
		choices: { A: "Cat", B: "Dog", C: "If the claim were true, it would follow.", D: "Duck" },
	});
	const echoed = fillQuestion("echo", { question: "写出一式：n²+3 = ____．" });
	const probes: Case[] = [
		[multiple, "**答案 C 错误**。\n**答案**：A, B。\n答案：**AB**", ["A", "B"]],
		[multiple, "答案 D 是错误的。\n正确选项是 B 和 C。", ["B", "C"]],
		[single, "答案 A 错误。\n最终答案：C。", ["C"]],
		[multiple, "答案 C 错误。\n答案：A、C。", null],
		[multiple, "答案 C 错误。", null],
		[multiple, "答案 C 错误。最终答案：A、B。最终答案：A。", null],
		[multiple, "答案 C 错误。更正：我选择 A 和 C。", ["A", "C"]],
		[multiple, "I will select B. If forced to choose multiple, I would keep B.\n最终答案：B", ["B"]],
		[single, "I choose D. Since the other statements are false, this is my pick.\n答案：D。", ["D"]],
		[single, "I choose C. If I had to choose again, I would select C.\n答案：A。", null],
		[labeled, "I choose A. Dog\n最终答案：A。", null],
		[labeled, "I choose A. If the claim were true, it would follow.\n最终答案：A。", null],
		[labeled, "答案：A. Dog", null],
		[echoed, "### 最终答案\n写出一式：$n^2+3 =$ ____．\n\n**n + 3**", ["n + 3"]],
		[echoed, "### 最终答案\n写出一式：$n^2+3 =$ ____．", null],
		[echoed, "### 最终答案\n写出一式：$n^2+3 =$ ____．\n**-3**\n最后填写4。", null],
	];
	for (const [q, content, expected] of probes)
		test(content, () => {
			const outcome = analyze(q, parsedCompletion({ content }));
			if (expected) expect(outcome).toMatchObject({ status: "valid", prediction: expected });
			else {
				expect(outcome.status).not.toBe("valid");
				expect(phaseBCandidateOf(outcome)).toBeNull();
			}
		});
});

describe("scope of a visible final section", () => {
	const repeated = fillQuestion("repeated", { question: "请统计，从中抽到编号是 3 的倍数的概率是 ____。" });
	const expression = fillQuestion("expr", { question: "请写出一个函数的解析式，可以是 ____。" });
	const named = fillQuestion("named", { question: "函数值 k = ____。" });
	const probes: Case[] = [
		[fill, "### 4. 最终结论\n填空题要求按空位顺序写出答案，无需单位。\n\n**2/9**", ["2/9"]],
		[fill, "**三、最终答案**\n请按空位顺序写出最终答案。\n$-4.00$", ["-4.00"]],
		[fill, "### 最终结论\n\n计算结果为 0。", ["0"]],
		[fill, "### 最终结论\n化简后的结果是 -1/3。", ["-1/3"]],
		[fill, "答案：2。\n### 最终结论\n计算结果为 4。", null],
		[fill, "最终结论\n按空位顺序写出答案，示例：17。", null],
		[fill, "### 最终结论\n计算结果为 1 或 2。", null],
		[fill, "### 最终结论\n计算结果为 1 +。", null],
		[fill, "### 最终结论\n计算结果为 1，2，3。", null],
		[fill, "### 最终结论\n计算结果为不知道。", null],
		[fill, "### 最终结论\n计算结果为 2。更正：", null],
		[expression, "因此有多种写法。\n答案：**$y=x^2+1$**", ["y=x^2+1"]],
		[expression, "最后答案：$g(t) = -2t + 3$", ["g(t) = -2t + 3"]],
		[expression, "最终答案：\\boxed{y = \\frac{4}{x}}。", ["y = \\frac{4}{x}"]],
		[expression, "答案：$y=x+1$。最终答案：$y=x-1$。", null],
		[expression, "答案：x=1=3。", null],
		[expression, "答案：$y=x+$", null],
		[expression, "计算过程：\ny=x+1\n还要比较两种情况。", null],
		[expression, "答案：y=1 或 y=2。", null],
		[expression, "最终答案：y=未知。", null],
		[named, "答案：$y=3$", null],
		[named, "答案：$k=-2.00$", ["-2.00"]],
		[
			single,
			"如果问的是前一种情况，答案应该是 A 或 D。\n如果选择多项，答案应该是 A 和 D。\n正确选项是 D。\n**Final Answer:** D",
			["D"],
		],
		[single, "若题目改为另一种问法，答案是 B。\n最终答案：C。", ["C"]],
		[single, "If the rule changed, the answer would be A.\nFinal answer: B.", ["B"]],
		[single, "如果满足条件，答案是 A。", null],
		[single, "若改成多选，最终答案是 A。", null],
		[repeated, "**最终答案**\n抽到编号是 3 的倍数的概率是 **2/7**。", ["2/7"]],
		[repeated, "最终答案：抽到编号是3的倍数的概率是 $-0.70$。", ["-0.70"]],
		[repeated, "最终答案：抽到编号是4的倍数的概率是 **2/7**。", null],
		[repeated, "最终答案：抽到编号是3的倍数的概率是 **2/7** 或 3/7。", null],
		[repeated, "最终答案：抽到编号是3的倍数的概率是 **2/7**。最后填写4/7。", null],
		[repeated, "最终答案：抽到编号是3的倍数的概率是 **2/7**。我撤回答案。", null],
		[repeated, "如果这样计算，最终答案：抽到编号是3的倍数的概率是 **2/7**。", null],
		[single, "倘若改题，最终答案是 B。", null],
		[single, "如果改用另一种约定，答案是 A。\n若改成第三种，最终答案是 B。", null],
		[expression, "最终答案：y=1。接着另写答案 y=2。", null],
		[expression, "答案：$y=1$。\\boxed{y=2}", null],
		[expression, '答案：$g(x)=x+1$。\n["g(x)=x-1"]', null],
		[expression, "最终答案：y=x+\\frac{1}", null],
		[expression, "最终答案：$x=\\frac{1}{3}$ 或 $x=0.3$。", null],
		[fill, "### 最终答案\n填空题要求按空位顺序写出答案，无需单位。\n\n$-4.50$", ["-4.50"]],
		[fill, "最终结论\n计算结果为 -3。\n最后填写4。", null],
		[fill, "### 最终答案\n填空题要求按空位顺序写出答案，无需单位。\n\n$1.1$\n$1.2$", null],
		[single, "答案是 A。\n如果改条件，最终答案是 B。", null],
		[single, "答案是 A。\n如果改条件，答案是 A。\n最终答案是 B。", null],
		[single, "如果选择 A，答案是 B。最终答案是 C 或 D。", null],
		[single, "我选 B。假设 A 成立，答案是 B。我最后选 C。", null],
		[single, "如果明天下雨，答案是 C。更正：我选 A。", null],
		[multiple, "假如要求选出错误的项，答案是 A 和 B。\n我的最终答案是 C 和 D。", ["C", "D"]],
		[multiple, "答案是 B 和 C。最后答案为 A 和 D。", null],
	];
	for (const [q, content, expected] of probes)
		test(content, () => {
			const outcome = analyze(q, parsedCompletion({ content }));
			if (expected) expect(outcome).toMatchObject({ status: "valid", prediction: expected });
			else {
				expect(outcome.status).not.toBe("valid");
				expect(phaseBCandidateOf(outcome)).toBeNull();
			}
		});
});

describe("complete slot declarations and option-by-option analysis", () => {
	const positions = [
		"横线上填入",
		"空白处应填写",
		"在空格里应该填",
		"这一空应填",
		"空位中填写",
		"这里应填入的数是",
		"填入空格内的值为",
		"应该填入的内容是",
		"我认为应填入",
		"本题最终填写的结果是",
		"填空结果为",
		"所填的数字为",
		"空格的数值是",
		"该空应为",
		"最后应填写的表达式为",
		"此空所填的符号是",
		"最终填入空位的值为",
		"The blank should be filled with",
		"I would fill in",
		"The missing value is",
		"本题的空白处需填写",
		"**横线上应填：**",
		"填在空位里的数字为",
		"此处的值为",
	];
	for (const label of positions) {
		test(label, () => {
			for (const [value, other] of [
				["-7.30", "7.3"],
				["2(x + 3)", "2(x+3)"],
				["<", ">"],
			] as const) {
				const claim = `${label} $${value}$`;
				const repeated = `${claim}。\n答案：${value}。`;
				for (const content of [`${claim}。`, repeated, `答案：${other}。更正：${claim}。`]) {
					const result = analyze(fill, parsedCompletion({ content }));
					expect(result, content).toMatchObject({ status: "valid", prediction: [value] });
					expect(
						result.evidence.some((e) => e.span && content.slice(e.span.start, e.span.end).includes(value)),
					).toBe(true);
				}
				for (const separator of ["。", "\n", "；", "，"]) {
					for (const content of [`答案：${other}${separator}${claim}`, `${claim + separator}答案：${other}`]) {
						const result = analyze(fill, parsedCompletion({ content }));
						expect(result.status, content).not.toBe("valid");
						expect(phaseBCandidateOf(result), content).toBeNull();
					}
				}
			}
		});
	}
	for (const content of [
		"答案：5。空白处应填 6。",
		"答案：5。应填入的数为：6。",
		"答案：5。横线上填写 5 或 6。",
		"空白处应填一个数。",
		"空位应填什么？",
		"空白处应填写一个合适的数值。",
		"应填入的结果是待定。",
		"空白处应填写的是我不知道。",
		"示例：横线上应填 11。",
		"例如，空位的值是 4。",
		"如果成立，横线上填入 2。",
		"在空格中填入合适的符号。",
		"空格中填入正确的值。",
		"横线上填入 4 吗？",
		"答案：3。空格中应填入",
		"不应填入的数字是 23。",
		"答案：7。填入空白处的值为 8。答案：7。",
		"The blank should be filled with 4 or 8.",
		"空格中应填写 -2。更正：暂时不确定。",
		"横线上应该填入（未完成）。",
		"空白处要填写适当的数字。",
	]) {
		test(content, () => {
			const r = analyze(fill, parsedCompletion({ content }));
			expect(r.status).not.toBe("valid");
			expect(phaseBCandidateOf(r)).toBeNull();
		});
	}
	test("old runs do not acquire the new position grammar", () => {
		const content = "答案：5。空白处应填 6。";
		expect(collectorFor({ recovery_version: "text-recover-v18" })(fill, parsedCompletion({ content }))).toMatchObject(
			{ status: "valid", prediction: ["5"] },
		);
	});
	test("positioned statements accept a retraction only for a fresh commitment", () => {
		for (const content of [
			"横线上填入 9。不，横线上填入 6。",
			"横线上应填 9。更正：空白处填入 6。",
			"答案：9。不，空格中应填写 6。",
			"空位应填写 9。更正：应该填入的结果为 6。",
			"答案：9。更正：空格中应填入 6。最终答案：6。",
		]) {
			expect(analyze(fill, parsedCompletion({ content })), content).toMatchObject({
				status: "valid",
				prediction: ["6"],
			});
		}
		for (const content of [
			"答案：9。不，空格中应填 6。答案：7。",
			"横线上填 9。更正：空格中填入 6 或 8。",
			"横线上填 9。更正：空格中应填写",
		]) {
			const result = analyze(fill, parsedCompletion({ content }));
			expect(result.status, content).not.toBe("valid");
			expect(phaseBCandidateOf(result)).toBeNull();
		}
	});
	test("only compare display forms when all older conflict spans are accounted for", () => {
		for (const value of ["-17.0", "3(a + b)", "a(a-2)"]) {
			const content = `答案：$${value}$\n最终答案：${value}`;
			expect(analyze(fill, parsedCompletion({ content }))).toMatchObject({ status: "valid", prediction: [value] });
			expect(analyze(fill, parsedCompletion({ content: `${content}\n\\boxed{6}` })).status).not.toBe("valid");
		}
	});
	test("instructions are not submitted values", () => {
		for (const target of [
			"两个数的差",
			"一组数据",
			"对应的数字",
			"合理的内容",
			"若干个字",
			"具体的值",
			"适当的符号",
			"the answer",
			"a number",
			"an integer",
			"possibly 4",
			"something",
		]) {
			const content = `空位应填写 ${target}。`;
			const decision = analyze(fill, parsedCompletion({ content }));
			expect(decision.status, content).not.toBe("valid");
			expect(phaseBCandidateOf(decision)).toBeNull();
		}
		for (const content of [
			"此处应是指题目中显示的数字 26。\n答案：8。",
			"空格中需填入对应的数值。\n答案：8。",
			"此空应填一个整数。\n最终答案：8。",
		]) {
			expect(analyze(fill, parsedCompletion({ content }))).toMatchObject({ status: "valid", prediction: ["8"] });
		}
	});
	test("a new decimal, number, formula or concrete alternative always vetoes a competing answer", () => {
		for (const other of ["4", "7.0", "甲（或者乙）", "-2（或者填另一个整数）", "a*b", "\\boxed{4}"]) {
			const content = `空白处应填入的数值是 ${other}。答案：7。最终答案：7。`;
			const decision = analyze(fill, parsedCompletion({ content }));
			expect(decision.status, content).not.toBe("valid");
			expect(phaseBCandidateOf(decision)).toBeNull();
		}
	});
	test("an ambiguous discussion of form cannot on its own supply an answer", () => {
		const discussion = "空格中要填写单位（一般写单位名称或者填单位符号）。";
		for (const content of [discussion, `${discussion}答案：5。`, `${discussion}最终答案：5。答案：6。`]) {
			const d = analyze(fill, parsedCompletion({ content }));
			expect(d.status).not.toBe("valid");
			expect(phaseBCandidateOf(d)).toBeNull();
		}
		const content = `${discussion}最终答案：5。答案：5。`;
		const result = analyze(fill, parsedCompletion({ content }));
		expect(result).toMatchObject({ status: "valid", prediction: ["5"] });
		expect(result.evidence.some((e) => e.source === "v19_blank_format")).toBe(true);
	});
	test("slot lists must name exactly the available values and respect the order", () => {
		for (const [q, content] of [
			[fill, "空格中应填入 3 和 7。"],
			[pair, "空白处依次填入 3 和 7 和 8。"],
			[pair, "答案：8、7。空格中依次填入 7 和 8。"],
			[pair, "横线上依次填入 10 和待填。"],
			[pair, "空格中应填 2，3 或者 4。"],
		] as const) {
			const d = analyze(q, parsedCompletion({ content }));
			expect(d.status, content).not.toBe("valid");
			expect(phaseBCandidateOf(d), content).toBeNull();
		}
	});
	test("only the separately submitted key set counts after a full option checklist", () => {
		const list = "**最终结论：**\nA. 正确。\nB. 错误。\nC. **正确**（见上）。\nD. 错误。";
		for (const [q, keys] of [
			[single, "B"],
			[multiple, "BD"],
		] as const) {
			const content = `${list}\n\n答案：${keys}。`;
			expect(analyze(q, parsedCompletion({ content: `${content}最终答案：${keys}。` }))).toMatchObject({
				status: "valid",
				prediction: [...keys],
			});
			expect(analyze(q, parsedCompletion({ content }))).toMatchObject({ status: "valid", prediction: [...keys] });
			for (const body of [
				list,
				`答案：A。\n${content}`,
				`${content}答案：A。`,
				`${list.replace("A. 正确。", "A. 另一个选项。")}\n答案：${keys}`,
			]) {
				const x = analyze(q, parsedCompletion({ content: body }));
				expect(x.status, body).not.toBe("valid");
				expect(phaseBCandidateOf(x)).toBeNull();
			}
		}
	});
	test("an empty explanation heading does not reopen a closed choice on length", () => {
		const answer = "最终答案：BD。";
		const body = `${answer}\n\n### 解答步骤\n1.`;
		expect(analyze(multiple, parsedCompletion({ content: body, finish_reason: "length" }))).toMatchObject({
			status: "valid",
			prediction: ["B", "D"],
		});
		for (const content of [
			`${body} 重新判断`,
			`${body} C`,
			`${answer}\n### 最终答案\n1.`,
			`${answer}\n1.`,
			`答案：A。\n${body}`,
		]) {
			expect(analyze(multiple, parsedCompletion({ content, finish_reason: "length" })).status).not.toBe("valid");
		}
		expect(
			analyze(multiple, parsedCompletion({ content: body, finish_reason: "unknown" }), { partial: true }).status,
		).not.toBe("valid");
	});
});

describe("headings are not proof that the next number is an answer", () => {
	const quantity = fillQuestion("expression", { question: "已知条件成立，则 p+q 的值为______。" });
	for (const heading of [
		"### 最终答案",
		"**最终答案：**",
		"答案：",
		"### 最终结论",
		"Final answer:",
		"### Final Answer",
	]) {
		for (const prose of [
			"1. 先分析条件。\n2. 再计算。",
			"2. **代入公式**：还需要检查。",
			"1. First, identify the variables.\n2. Substitute.",
			"1． 列出等式。\n2． 代入。",
			"填空题需要按空位顺序给出数值。",
			"填空题按空位顺序给出每个空的最终答案。这里只需要填一个空。",
			"本题只有一个空。",
			"请按空格顺序填写正确答案，无需重复单位。",
			"- 1. 分析。\n- 2. 验算。",
			"1. \n2. 待确认",
			"**1**. 首先列式。",
			"题目要求填写使条件成立的符号。",
			"请填入一个数。",
			"只填写数字即可。",
			"按题目要求填写数值。",
		]) {
			test(`${heading} / ${prose.slice(0, 20)}`, () => {
				const prefix = `${heading}\n\n${prose}`;
				for (const content of [prefix, `答案：68。\n${prefix}`]) {
					const noValue = analyze(quantity, parsedCompletion({ content }));
					expect(noValue.status, content).not.toBe("valid");
					expect(phaseBCandidateOf(noValue)).toBeNull();
				}
				const content = `${prefix}\n\n最终答案：-28.00。`;
				const r = analyze(quantity, parsedCompletion({ content }));
				expect(r, content).toMatchObject({ status: "valid", prediction: ["-28.00"] });
				expect(r.evidence.some((e) => e.span && content.slice(e.span.start, e.span.end).includes("-28.00"))).toBe(
					true,
				);
			});
		}
	}
	for (const [body, value] of [
		["### 最终答案\n1. 列式。\n2. 验算。\n故 $p+q$ 的值为 **81**。", "81"],
		["### 最终答案\n1. 列式。\n2. 验算。\n所以 p+q 的值为 **1**。", "1"],
		["### 最终答案\n填空题需要按空位顺序给出数值。这里有一个空。\n最终填入值为：+17", "+17"],
		["### 最终结论\n填空题按空位顺序给出每个空的最终答案。此处只有一个空。\n\n**$k(k+2)$**", "k(k+2)"],
		["### 最终答案\n1.25", "1.25"],
		["### 最终答案\n1.", "1"],
		["答案：1. 因为理由见前文。", "1"],
		["答案：3.1415。", "3.1415"],
		["最终答案：\n**1**", "1"],
		["最终答案：\n-0.50", "-0.50"],
		["最终答案：\n无解", "无解"],
		["### 最终答案\n1. 列出公式。\n2. 化简。\n\n答案：\\boxed{37}", "37"],
	]) {
		test(body, () => {
			const r = analyze(quantity, parsedCompletion({ content: body }));
			expect(r).toMatchObject({ status: "valid", prediction: [value] });
			const spans = r.evidence.filter((e) => e.span && body.slice(e.span.start, e.span.end).includes(value));
			expect(spans.some((e) => e.span && e.span.end > body.lastIndexOf(value))).toBe(true);
		});
	}
	for (const content of [
		"最终答案：\n1. 列出条件。\n2. 验算。\n故 $p-q$ 的值为 **81**。",
		"最终答案：\n1. 列出条件。\n2. 验算。\n故 $q$ 的值为 **81**。",
		"最终答案：\n1. 列出条件。\n2. 验算。\n故 $p+q$ 的值为 **81** 或 82。",
		"最终答案：\n1. 列式。\n下一步待定。",
		"最终答案：\n1. 列式。\n答案为 56。最终答案：38。",
		"答案：21。\n### 最终结论\n填空题按空位顺序写出答案。\n\n**22**",
		"最终答案：\n1. 所求量的值是 5 还是 6？",
		"最终答案：\n根据计算结果，填空处应填的值。",
		"最终答案：\n此处只有一个空。",
		"最终答案：\n1. 首先列式，\n2. 接下来",
		"最终答案：1. 先整理问题，2. 接下来计算",
		"最终答案：\n1) 分析条件。\n2) 代入题目。",
		"最终答案：\n第一步",
	]) {
		test(content, () => {
			const result = analyze(quantity, parsedCompletion({ content }));
			expect(result.status).not.toBe("valid");
			expect(phaseBCandidateOf(result)).toBeNull();
		});
	}
	test("the earlier grammar is still available for historical seals", () => {
		const content = "### 最终答案\n1. 列出步骤。\n2. 代入验算。\n故 $p+q$ 的值为 **97**。";
		const v19 = collectorFor({ recovery_version: "text-recover-v19" });
		expect(v19(quantity, parsedCompletion({ content }))).toMatchObject({ status: "valid", prediction: ["1"] });
	});
	test("only the actual submission after an echoed blank counts", () => {
		for (const note of [
			"本题只有一个空，位于“p+q 的值为______”",
			"该题只有一个空，位于“p+q 的值为______”",
			"题面未指定单位，故直接填写数字",
			"题目未给单位且公式无量纲，故直接填写数值",
		]) {
			const lead = `### 最终答案\n填空题需要按空位顺序给出数值。${note}。`;
			expect(analyze(quantity, parsedCompletion({ content: lead })).status).not.toBe("valid");
			expect(analyze(quantity, parsedCompletion({ content: `${lead}\n答案：86。` })), lead).toMatchObject({
				status: "valid",
				prediction: ["86"],
			});
		}
	});
	test("instruction words do not absorb an actual written value", () => {
		for (const content of ["空位中填写甲。", "空位应填甲。", "最后填入甲。", "答案：甲。"]) {
			expect(analyze(quantity, parsedCompletion({ content }))).toMatchObject({
				status: "valid",
				prediction: ["甲"],
			});
			const conflicting = `答案：乙。${content}答案：乙。`;
			const r = analyze(quantity, parsedCompletion({ content: conflicting }));
			expect(r.status).not.toBe("valid");
			expect(phaseBCandidateOf(r)).toBeNull();
		}
	});
	test("format comments never cancel an explicit competing answer", () => {
		for (const body of [
			"空位应填入 5。",
			"请按顺序给出数值。答案：7。",
			"应该填写的数字是 31。",
			"题目未给单位，最终答案：11。",
		]) {
			const content = `最终答案：\n${body}\n最后填写 12。`;
			const r = analyze(quantity, parsedCompletion({ content }));
			expect(r.status, body).not.toBe("valid");
			expect(phaseBCandidateOf(r)).toBeNull();
		}
	});
});

describe("nested and compound declarations share a complete answer boundary", () => {
	for (const head of [
		"结论：我选 ",
		"**结论**：正确答案是 ",
		"结论：我认为是 ",
		"最后结论：我选择 ",
		"最终答案选项为 ",
		"我的答案选项是 ",
		"选择的字母为 ",
		"所选的选项是 ",
		"最终答案字母为 ",
		"选择的选项是 ",
		"最终选择的选项为 ",
		"结论：应选 ",
		"答案：正确选项是 ",
		"最终结论：本题选择 ",
		"**最终结果**：",
		"最终结果：正确答案为 ",
		"最终答案：选项为 ",
		"结论：最终选择的字母是 ",
		"The correct option letter is ",
		"Conclusion: I select ",
		"Final answer: my choice is ",
		"The final answer choice is ",
		"Conclusion: ",
		"我的答案如下：",
		"结论如下：",
		"答复：",
	]) {
		test(head, () => {
			for (const [q, value, keys] of [
				[single, "**D**", ["D"]],
				[multiple, "A、D", ["A", "D"]],
			] as const) {
				const text = `${head + value}。`;
				for (const content of [text, `答案：B。更正：${text}`]) {
					const res = analyze(q, parsedCompletion({ content }));
					expect(res, content).toMatchObject({ status: "valid", prediction: keys });
					expect(res.evidence.some((e) => e.span && content.slice(e.span.start, e.span.end).includes("D"))).toBe(
						true,
					);
				}
				for (const sep of ["。", "\n", "；", "，"]) {
					for (const content of [
						`答案：B${sep}${text}`,
						`${head + value + sep}答案：B。`,
						`答案：A。更正：我选B${sep}${text}`,
					]) {
						const r = analyze(q, parsedCompletion({ content }));
						expect(r.status, content).not.toBe("valid");
						expect(phaseBCandidateOf(r), content).toBeNull();
					}
				}
			}
		});
	}
	for (const [q, content] of [
		[single, "答案：A。结论：我选B或C。"],
		[single, "结论：我选 D。这个选择不对。"],
		[single, "举例，结论：正确答案是 C。"],
		[single, "如果成立，最后结论：我选 A。"],
		[single, "正确答案选项为 Z。"],
		[single, "结论：最后我选择 B 吗？"],
		[single, "最后结论：我选择不回答。"],
		[single, "最终结果：选项 A 和 B。"],
		[single, "答案：A。最终答案字母为 D 或 B。"],
		[multiple, "结论：选项 A 正确。"],
		[multiple, "结论：我选 A、C 和。"],
		[multiple, "结论：我选 A、C。答案选项为 B、C。"],
		[fill, "### 最终结果\n我猜是5"],
		[fill, "### 最终结果\n$9$ 和 $10$"],
		[fill, "### 最终结果\n此处只有一个空"],
		[fill, "### 最终结果\n选择 10 的原因是它更大"],
		[fill, "### 最终结果\n我选择B不选A"],
		[fill, "### 最终结果\n$p$ 的值可以是 **9** （注：其他值也可）"],
		[fill, "最终结果：12。结论：最后我填13。"],
		[fill, "答案：5。最终结果：6。"],
		[fill, "最终结果：\n1. 先讨论方法。\n2. 再继续。"],
		[fill, "最终结果：需要重新计算。"],
	] as const) {
		test(content, () => {
			const r = analyze(q, parsedCompletion({ content }));
			expect(r.status).not.toBe("valid");
			expect(phaseBCandidateOf(r)).toBeNull();
		});
	}
	for (const [q, content, keys] of [
		[fill, "### 最终结果\n**-9.50**", ["-9.50"]],
		[fill, "最终结果：\\boxed{13}", ["13"]],
		[fill, "结论：最后我填写 -16。", ["-16"]],
		[fill, "**最终结果**\n无解", ["无解"]],
		[fill, "Final result: $9.8$", ["9.8"]],
		[single, "结论：正确答案是 D。更正：结论：我选 C。", ["C"]],
		[multiple, "结论：正确答案是 A、C。最终选择的选项为 C、A。", ["A", "C"]],
	] as const)
		test(content, () =>
			expect(analyze(q, parsedCompletion({ content }))).toMatchObject({ status: "valid", prediction: keys }),
		);
	test("all is never used to construct an answer set", () => {
		const prior = "Final decision: Select all.";
		for (const content of [prior, `${prior}\n答案：A、C。`, `${prior}\n答案：A、C。最后答案：ABCD。`]) {
			const r = analyze(multiple, parsedCompletion({ content }));
			expect(r.status, content).not.toBe("valid");
			expect(phaseBCandidateOf(r)).toBeNull();
		}
		const content = `${prior}\n答案：D、B、A、C。`;
		expect(analyze(multiple, parsedCompletion({ content }))).toMatchObject({
			status: "valid",
			prediction: ["A", "B", "C", "D"],
		});
	});
	test("a labeled order instruction cannot provide an independent fill", () => {
		const prefix = "**最终结果：**\n根据题目要求，按空位顺序（这里指最终答案）填入数值。";
		expect(analyze(fill, parsedCompletion({ content: prefix })).status).not.toBe("valid");
		expect(analyze(fill, parsedCompletion({ content: `${prefix}\n答案：56。` }))).toMatchObject({
			status: "valid",
			prediction: ["56"],
		});
	});
	test("the prior seal verifier retains its original behavior", () => {
		const phaseA = parsedCompletion({ content: "**结论**：正确答案是 D。" });
		const dOutcome = collectorFor({ recovery_version: "text-recover-v20" })(single, phaseA);
		expect(phaseBCandidateOf(dOutcome)).not.toBeNull();
		expect(
			verifyTranscription({
				question: single,
				phaseA,
				dOutcome,
				submission: { kind: "prediction", prediction: ["D"] },
			}).status,
		).toBe("rejected");
	});
});

describe("the final value guard also applies to older fallbacks", () => {
	const noSubmission = [
		"我拒绝回答",
		"参考前面的结论",
		"答案已经写在前面",
		"已在上文给出",
		"前面已经给出",
		"前面写过了",
		"待计算",
		"未解出",
		"未知",
		"见上文",
		"见上",
		"如下",
		"暂时略过",
		"请看解析",
		"填一个数",
		"两个答案都可以",
		"我猜是5",
		"如果填3",
		"可能为12",
		"$31$ 与 $52$",
		"10（注：假设这样）",
		"13 和 14",
		"See above",
		"N/A",
		"unavailable",
		"TBD",
	];
	for (const prefix of ["最终答案：", "### 最终结果\n", "**最终结论**\n", "Final Answer:\n", "答："]) {
		test(prefix, () => {
			for (const body of noSubmission) {
				const content = prefix + body;
				const d = analyze(fill, parsedCompletion({ content }));
				expect(d.status, content).not.toBe("valid");
				expect(phaseBCandidateOf(d), content).toBeNull();
			}
			for (const value of ["-1.00", "无解", "不存在", "0", "1/2"]) {
				const content = prefix + value;
				expect(analyze(fill, parsedCompletion({ content })), content).toMatchObject({
					status: "valid",
					prediction: [value],
				});
			}
		});
	}
	test("a candidate cannot promote a conflicting or hypothetical nested choice", () => {
		for (const suffix of ["结论：我选（B）。", "答复：正确答案是【C】。", "最终选择的字母为（A）和（B）。"]) {
			const q = suffix.includes("和") ? multiple : single;
			const phaseA = parsedCompletion({ content: suffix });
			const dOutcome = analyze(q, phaseA);
			expect(phaseBCandidateOf(dOutcome)).not.toBeNull();
			const prediction = suffix.includes("和") ? ["A", "B"] : suffix.includes("C") ? ["C"] : ["B"];
			for (const prefix of ["我选D。", "示例：", "假设换题，"]) {
				const other = parsedCompletion({ content: prefix + suffix });
				expect(analyze(q, other).status).not.toBe("valid");
				expect(
					verifyTranscription({
						question: q,
						phaseA: other,
						dOutcome,
						submission: { kind: "prediction", prediction },
					}).status,
				).toBe("rejected");
			}
		}
	});
});

describe("transcription of an explicit, isolated conclusion", () => {
	for (const [q, fragment, values] of [
		[single, "我最终选择的是【D】。", ["D"]],
		[multiple, "最后我选（C）和（A）。", ["A", "C"]],
		[pair, "最终我填写的是 -3.00 和 +12。", ["-3.00", "+12"]],
		[pair, "我最后填写的是 1/2 和 3/4。", ["1/2", "3/4"]],
		[pair, "最终填写30和42。", ["30", "42"]],
		[pair, "最终两个空分别是30和42。", ["30", "42"]],
		[pair, "所以应该依次填入 30 和 42。", ["30", "42"]],
		[pair, "最后分别填入-3.00和+12。", ["-3.00", "+12"]],
		[pair, "答案为 -3.00 和 +12（见上）。", ["-3.00", "+12"]],
		[single, "我认为是 B（详见解析）。", ["B"]],
		[single, "结论：我选【D】。", ["D"]],
		[single, "最终答案选项为（B）。", ["B"]],
		[multiple, "**结论**：正确答案是【B】与【C】。", ["B", "C"]],
		[pair, "最终结果：最后填写 +1.50 和 9。", ["+1.50", "9"]],
		[single, "我的最终答案是「B」。", ["B"]],
		[single, "The correct answer is (B).", ["B"]],
		[single, "我会选择 B 这一项。", ["B"]],
		[multiple, "最终答案：A、C 两项。", ["A", "C"]],
		[multiple, "我选择的是 A 和 C 这两项。", ["A", "C"]],
		[fill, "最后填写 42（见上文）。", ["42"]],
		[fill, "横线上应填入 61（见上文）。", ["61"]],
		[pair, "空格中依次填入 -17.00 和 +6。", ["-17.00", "+6"]],
		[pair, "本题的空白处应该填入 56 与 93。", ["56", "93"]],
	] as const) {
		test(fragment, () => {
			const content = `PRIVATE_ANALYSIS。${fragment}`;
			const phaseA = parsedCompletion({ content });
			const dOutcome = analyze(q, phaseA);
			const candidate = phaseBCandidateOf(dOutcome);
			if (!candidate) throw new Error(`missing evidence ${JSON.stringify(dOutcome)}`);
			expect(candidate.fragment).toEqual(fragment);
			const request = JSON.stringify(buildPhaseBMessages({ question: q, phaseA, candidate }));
			expect(request).not.toMatch(/PRIVATE_STEM|PRIVATE_ANALYSIS/);
			const verify = (answers: readonly string[]) =>
				verifyTranscription({
					question: q,
					phaseA,
					dOutcome,
					submission: parsePhaseBSubmission(q, JSON.stringify({ status: "answered", answers })),
				});
			expect(verify(values)).toMatchObject({ status: "accepted", prediction: values });
			for (const phaseB of [
				{ finishReason: "length" },
				{ finishReason: "stop", partial: true },
				{ finishReason: "stop", reasoningContent: "extra" },
			]) {
				expect(
					verifyTranscription({
						question: q,
						phaseA,
						dOutcome,
						submission: { kind: "prediction", prediction: values },
						phaseB,
					}).status,
				).toBe("rejected");
			}
			for (const fake of [
				["A"],
				["C"],
				["D", "A"],
				["3.00", "+12"],
				["-3.00", "12"],
				["+12", "-3.00"],
				["1/2", "3"],
				["2", "3/4"],
				["+6", "-17.00"],
				["-17", "+6"],
				["93", "56"],
				...(q.question_type === "multiple_choice" ? [["B"]] : []),
				["C", "D"],
				["1.50", "9"],
			])
				expect(verify(fake).status).not.toBe("accepted");
		});
	}
});
