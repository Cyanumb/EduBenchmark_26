import { normalizeChoiceKey } from "./schema.ts";
import type { BenchmarkQuestion, GradeResult, SubmissionPayload } from "./types.ts";

export function gradeChoiceSubmission(question: BenchmarkQuestion, submission: SubmissionPayload): GradeResult {
	const selected = submission.selected_choices.map(normalizeChoiceKey);
	const normalizedAnswer = [...new Set(selected)].sort();
	const formatCompliant =
		selected.length > 0 &&
		selected.length === normalizedAnswer.length &&
		(question.questionType !== "single_choice" || selected.length === 1) &&
		normalizedAnswer.every((key) => Object.hasOwn(question.choices, key));
	const correct =
		formatCompliant &&
		normalizedAnswer.length === question.answers.length &&
		normalizedAnswer.every((key) => question.answers.includes(key));
	return { score: correct ? 1 : 0, formatCompliant, normalizedAnswer };
}
