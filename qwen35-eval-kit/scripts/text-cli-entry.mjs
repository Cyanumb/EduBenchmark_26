// Lightweight text-only CLI entry for the Qwen3.5 evaluation kit.
// Loads only packages/edubench/src/text-eval/cli.ts so it does not require legacy Pi commands
// or generated provider model data. Works both in the repository checkout and the extracted kit.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, "..", "..", "pi-1.6.0", "packages", "edubench", "src", "text-eval", "cli.ts");
const { runTextCommand } = await import(pathToFileURL(cliPath).href);

const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
	console.error("usage: node qwen35-eval-kit/scripts/text-cli-entry.mjs <text-run|seal-run|score|compare-predictions> [options]");
	process.exit(2);
}
process.exitCode = await runTextCommand(command, args);
