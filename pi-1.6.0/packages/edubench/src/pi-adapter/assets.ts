import { readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { BenchmarkQuestion } from "../domain/types.ts";

const IMAGE_MIME = new Map([
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".webp", "image/webp"],
	[".gif", "image/gif"],
]);

type ImageReference = {
	relativePath: string;
	choiceIds: Set<string>;
	include: boolean;
};

type ResolvedImage = ImageReference & { resolvedPath: string; mimeType: string };

export async function validateQuestionAssets(
	question: BenchmarkQuestion,
	datasetRoot: string,
): Promise<readonly { relativePath: string; resolvedPath: string }[]> {
	const images = await resolveQuestionImages(question, datasetRoot);
	return images.map(({ relativePath, resolvedPath }) => ({ relativePath, resolvedPath }));
}

export async function loadQuestionImages(
	question: BenchmarkQuestion,
	datasetRoot: string,
): Promise<{ images: ImageContent[]; labels: string[] }> {
	const references = (await resolveQuestionImages(question, datasetRoot)).filter(({ include }) => include);
	const entries = await Promise.all(
		references.map(async ({ relativePath, resolvedPath, mimeType, choiceIds }, index) => {
			const bytes = await readFile(resolvedPath);
			if (bytes.length === 0) throw new Error(`Empty image asset: ${relativePath}`);
			const choice = choiceIds.size > 0 ? `options ${[...choiceIds].sort().join(", ")}` : "the question";
			const content: ImageContent = { type: "image", data: bytes.toString("base64"), mimeType };
			return { content, label: `Image ${index + 1} accompanies ${choice}.` };
		}),
	);
	return { images: entries.map(({ content }) => content), labels: entries.map(({ label }) => label) };
}

async function resolveQuestionImages(question: BenchmarkQuestion, datasetRoot: string): Promise<ResolvedImage[]> {
	const references = new Map<string, ImageReference>();
	if (question.imgUrl !== null) {
		const otherRoles = question.assets.filter(({ path, type }) => path === question.imgUrl && type === "image");
		const include = otherRoles.length === 0 || otherRoles.some(({ role }) => role !== "explanation");
		references.set(question.imgUrl, { relativePath: question.imgUrl, choiceIds: new Set(), include });
	}
	for (const asset of question.assets) {
		if (asset.type !== "image") continue;
		const reference = references.get(asset.path) ?? {
			relativePath: asset.path,
			choiceIds: new Set<string>(),
			include: false,
		};
		if (asset.role !== "explanation") {
			reference.include = true;
			if (asset.choiceId !== null) reference.choiceIds.add(asset.choiceId);
		}
		references.set(asset.path, reference);
	}
	if (references.size === 0) return [];

	const root = await realpath(datasetRoot);
	return Promise.all(
		[...references.values()].map(async (reference) => {
			const path = reference.relativePath;
			const mimeType = IMAGE_MIME.get(extname(path).toLowerCase());
			if (!mimeType) throw new Error(`Unsupported image asset: ${path}`);
			const candidate = resolve(root, path);
			if (isAbsolute(path) || !withinRoot(root, candidate))
				throw new Error(`Image asset escapes dataset root: ${path}`);
			const resolvedPath = await realpath(candidate).catch((error: unknown) => {
				throw new Error(`Cannot resolve image asset: ${path}`, { cause: error });
			});
			if (!withinRoot(root, resolvedPath)) throw new Error(`Image asset escapes dataset root: ${path}`);
			const info = await stat(resolvedPath);
			if (!info.isFile() || info.size === 0) throw new Error(`Image asset is not a nonempty file: ${path}`);
			return { ...reference, resolvedPath, mimeType };
		}),
	);
}

function withinRoot(root: string, file: string): boolean {
	const path = relative(root, file);
	return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
