import { normalizeChoiceKey } from "./schema.ts";
import type { BenchmarkQuestion, ShuffledTrialQuestion } from "./types.ts";

export function shuffleChoices(question: BenchmarkQuestion, seed: number): ShuffledTrialQuestion {
	const labels = Object.keys(question.choices).sort();
	const permuted = [...labels];
	const random = mulberry32(seed);
	for (let index = permuted.length - 1; index > 0; index--) {
		const next = Math.floor(random() * (index + 1));
		[permuted[index], permuted[next]] = [permuted[next], permuted[index]];
	}
	const choices: [string, string][] = [];
	const mapping: [string, string][] = [];
	const originalToShuffled = new Map<string, string>();
	const answers: string[] = [];
	const correct = new Set(question.answers);
	for (const [index, label] of labels.entries()) {
		const original = permuted[index];
		const choice = question.choices[original].replace(/!\[([^\]\r\n]*)\](?=\()/gu, (markup, alt: string) =>
			normalizeChoiceKey(alt.trimStart().replace(/^(?:选项|option)\s*/iu, "")) === original ? "![选项图]" : markup,
		);
		choices.push([label, choice]);
		mapping.push([label, original]);
		originalToShuffled.set(original, label);
		if (correct.has(original)) answers.push(label);
	}
	const assets = question.assets.map((asset) =>
		asset.choiceId === null ? asset : { ...asset, choiceId: originalToShuffled.get(asset.choiceId)! },
	);
	return {
		question: { ...question, choices: Object.fromEntries(choices), answers, assets },
		shuffledToOriginalKey: Object.fromEntries(mapping),
	};
}

export function unmapSubmittedKeys(
	keys: readonly string[],
	shuffledToOriginalKey: Readonly<Record<string, string>>,
): readonly string[] | null {
	const originalKeys: string[] = [];
	for (const key of keys) {
		const label = normalizeChoiceKey(key);
		if (!Object.hasOwn(shuffledToOriginalKey, label)) return null;
		originalKeys.push(shuffledToOriginalKey[label]);
	}
	return originalKeys.sort();
}

function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let mixed = Math.imul(state ^ (state >>> 15), state | 1);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 0x100000000;
	};
}
