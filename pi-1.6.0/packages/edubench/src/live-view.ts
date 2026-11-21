import {
	type Component,
	indexedColor,
	type KeybindingDefinitions,
	KeybindingsManager,
	ProcessTerminal,
	replaceControlCharacters,
	stripTerminalSequences,
	styleText,
	TUI_KEYBINDINGS,
	TuiAltScreen,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import type { RunProtocol, TrialIdentity, TrialObservation } from "./domain/types.ts";

type LiveViewOptions = {
	readonly runDirectory: string;
	readonly protocol: RunProtocol;
	readonly planned: number;
	readonly concurrency: number;
	readonly quarantined: number;
	readonly previous: ReadonlyMap<string, TrialObservation>;
};

type LiveView = {
	started(identity: TrialIdentity): void;
	recorded(trial: TrialObservation): void;
	close(): void;
};

type ActiveRow = { readonly kind: "active"; readonly identity: TrialIdentity; readonly startedAt: number };
type RecordedRow = { readonly kind: "recorded"; readonly identity: TrialObservation; readonly duration: number | null };
type TrialRow = ActiveRow | RecordedRow;

type LiveState = {
	readonly active: Map<string, ActiveRow>;
	readonly recent: RecordedRow[];
	pending: number;
	completed: number;
	errored: number;
	correct: number;
	formatIssues: number;
	errorsOnly: boolean;
	selectedKey?: string;
};

const DEFAULT_APP_KEYBINDINGS = {
	"edubench.live.filterErrors": { defaultKeys: "e", description: "Show recent errors" },
	"edubench.live.close": { defaultKeys: "q", description: "Close the live view" },
	"edubench.live.interrupt": { defaultKeys: "ctrl+c", description: "Interrupt the batch" },
} as const satisfies KeybindingDefinitions;

type LiveKeybindings = { [Key in keyof typeof DEFAULT_APP_KEYBINDINGS]: true };

declare module "@earendil-works/pi-tui" {
	interface Keybindings extends LiveKeybindings {}
}

const recentLimit = 40;
const refreshInterval = 1_000;
const terminalSignals: readonly NodeJS.Signals[] =
	process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];
const cyan = indexedColor(6);
const green = indexedColor(2);
const yellow = indexedColor(3);
const red = indexedColor(1);

export function startLiveView(options: LiveViewOptions): LiveView {
	const state: LiveState = {
		active: new Map(),
		recent: [],
		pending: options.planned,
		completed: 0,
		errored: 0,
		correct: 0,
		formatIssues: 0,
		errorsOnly: false,
	};
	for (const trial of options.previous.values()) {
		if (trial.status === "completed") {
			state.pending--;
			recordOutcome(state, trial, null);
		}
	}

	const beganAt = performance.now();
	const terminal = new ProcessTerminal();
	const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false });
	const keys = new KeybindingsManager({
		"tui.select.up": TUI_KEYBINDINGS["tui.select.up"],
		"tui.select.down": TUI_KEYBINDINGS["tui.select.down"],
		...DEFAULT_APP_KEYBINDINGS,
	});
	let closed = false;
	let interval: ReturnType<typeof setInterval> | undefined;

	const close = () => {
		if (closed) return;
		closed = true;
		clearInterval(interval);
		for (const signal of terminalSignals) process.off(signal, interrupt);
		tui.stop();
	};
	const interrupt = (signal: NodeJS.Signals) => {
		close();
		process.kill(process.pid, signal);
	};

	const panel: Component = {
		capturesViewportInput: true,
		invalidate() {},
		render(width) {
			return renderPanel(options, state, width, terminal.rows, performance.now() - beganAt);
		},
		handleInput(data) {
			if (keys.matches(data, "edubench.live.close")) {
				close();
				console.log("Live view closed. Batch continues.");
				return;
			}
			if (keys.matches(data, "edubench.live.interrupt")) {
				interrupt("SIGINT");
				return;
			}
			if (keys.matches(data, "edubench.live.filterErrors")) {
				state.errorsOnly = !state.errorsOnly;
				if (state.errorsOnly) {
					state.selectedKey = state.recent.find((row) => row.identity.status === "error")?.identity.trialKey;
				}
				tui.requestRender();
				return;
			}
			const step = keys.matches(data, "tui.select.up") ? -1 : keys.matches(data, "tui.select.down") ? 1 : 0;
			if (step === 0) return;
			const { active, recent, selected } = visibleTrials(state);
			const rows = [...active, ...recent];
			const index = selected ? rows.indexOf(selected) : -1;
			state.selectedKey = rows[Math.max(0, Math.min(rows.length - 1, index + step))]?.identity.trialKey;
			tui.requestRender();
		},
	};
	tui.setLayoutRoot(panel);
	tui.setFocus(panel);
	for (const signal of terminalSignals) process.on(signal, interrupt);
	try {
		tui.start();
	} catch (error) {
		close();
		throw error;
	}
	interval = setInterval(() => tui.requestRender(), refreshInterval).unref();

	return {
		started(identity) {
			if (closed) return;
			state.pending--;
			state.active.set(identity.trialKey, { kind: "active", identity, startedAt: performance.now() });
			tui.requestRender();
		},
		recorded(trial) {
			if (closed) return;
			const active = state.active.get(trial.trialKey);
			state.active.delete(trial.trialKey);
			recordOutcome(state, trial, active ? performance.now() - active.startedAt : null);
			tui.requestRender();
		},
		close,
	};
}

function recordOutcome(state: LiveState, trial: TrialObservation, duration: number | null): void {
	if (trial.status === "completed") {
		state.completed++;
		state.correct += trial.score;
		if (!trial.formatCompliant) state.formatIssues++;
	} else {
		state.errored++;
	}
	state.recent.unshift({ kind: "recorded", identity: trial, duration });
	if (state.recent.length > recentLimit) state.recent.pop();
}

function visibleTrials(state: LiveState): { active: TrialRow[]; recent: TrialRow[]; selected: TrialRow | undefined } {
	const active = [...state.active.values()];
	const recent = state.errorsOnly ? state.recent.filter((row) => row.identity.status === "error") : state.recent;
	const matches = (row: TrialRow) => row.identity.trialKey === state.selectedKey;
	const selected = active.find(matches) ?? recent.find(matches) ?? active[0] ?? recent[0];
	return { active, recent, selected };
}

function renderPanel(
	options: LiveViewOptions,
	state: LiveState,
	width: number,
	height: number,
	elapsed: number,
): string[] {
	const now = performance.now();
	const margin = width >= 46 ? "  " : "";
	const contentWidth = width - margin.length * 2;
	const brand = `${accent("EduBench", true)}  ${paint("LIVE", green, true)}  ${dim(timeLabel(elapsed))}`;
	const progress = progressLine(state.completed + state.errored, options.planned, contentWidth);
	const errors = paint(String(state.errored), state.errored ? red : green);
	const counts = `Running ${paint(String(state.active.size), cyan)}  Pending ${state.pending}  Completed ${paint(String(state.completed), green)}  Errors ${errors}`;
	const keys =
		contentWidth < 49
			? `↑↓  ${accent("e")} Filter  ${accent("q")} Close  ${accent("Ctrl+C")} Stop`
			: `↑↓ Select  ${accent("e")} ${state.errorsOnly ? "All" : "Errors"}  ${accent("q")} Close view  ${accent("Ctrl+C")} Stop`;
	const rule = dim("─".repeat(contentWidth));
	const { active, recent, selected } = visibleTrials(state);
	const model = safeText(`${options.protocol.provider}/${options.protocol.modelId}`);
	const compact = height < 15;
	const header = compact
		? [brand, progress, counts, `Model ${model}`]
		: [
				brand,
				`${dim("Model")} ${model}   ${dim("Thinking")} ${safeText(options.protocol.thinkingLevel)}   ${dim("Concurrency")} ${options.concurrency}`,
				`${dim("Run")}   ${safeText(options.runDirectory)}`,
				rule,
				progress,
				counts,
				dim(`Correct ${state.correct}   Format issues ${state.formatIssues}   Quarantined ${options.quarantined}`),
			];
	const detail = selected ? selectedLines(selected, now) : [dim("Select a trial to inspect it."), ""];
	const separator = compact ? [] : [rule];
	const tableRoom = height - header.length - detail.length - separator.length - 1;
	let lines: string[];
	if (tableRoom >= 4) {
		const table = renderTables(active, recent, selected, tableRoom, contentWidth, now, state.errorsOnly);
		lines = [...header, ...table, ...separator, ...detail, keys];
	} else {
		lines = height <= 1 ? [brand] : [...[...header, ...detail].slice(0, height - 1), keys];
	}
	return lines.map((line) => margin + truncateToWidth(line, contentWidth, "…"));
}

function renderTables(
	active: readonly TrialRow[],
	recent: readonly TrialRow[],
	selected: TrialRow | undefined,
	room: number,
	width: number,
	now: number,
	errorsOnly: boolean,
): string[] {
	const bodyRoom = room - 2;
	const activeRows = Math.min(Math.max(1, active.length), Math.max(1, Math.floor(bodyRoom / 3)));
	const recentRows = bodyRoom - activeRows;
	const recentTitle = errorsOnly ? "Recent errors" : "Recent results";
	return [
		accent(`Active trials  ${active.length}`, true),
		...sectionRows(active, selected, activeRows, width, now, "No active trials"),
		`${accent(recentTitle, true)}  ${dim(`${recent.length} / last ${recentLimit}`)}`,
		...sectionRows(recent, selected, recentRows, width, now, errorsOnly ? "No recent errors" : "Waiting for results"),
	];
}

function sectionRows(
	rows: readonly TrialRow[],
	selected: TrialRow | undefined,
	limit: number,
	width: number,
	now: number,
	empty: string,
): string[] {
	if (rows.length === 0) return [dim(`  ${empty}`)];
	const index = selected ? rows.indexOf(selected) : -1;
	const start = Math.max(0, Math.min(index - Math.floor(limit / 2), rows.length - limit));
	return rows.slice(start, start + limit).map((row) => trialLine(row, selected, width, now));
}

function trialLine(row: TrialRow, selected: TrialRow | undefined, width: number, now: number): string {
	const prefix = row === selected ? accent("› ", true) : "  ";
	const result = resultLabel(row);
	const id = safeText(row.identity.questionId);
	if (width < 56) return `${prefix}${result}  ${id}`;
	const duration = row.kind === "active" ? now - row.startedAt : row.duration;
	const time = duration === null ? "—" : timeLabel(duration);
	const resultWidth = 14;
	const kindWidth = 17;
	const idWidth = width - resultWidth - kindWidth - visibleWidth(time) - 6;
	return (
		prefix +
		truncateToWidth(result, resultWidth, "…", true) +
		"  " +
		truncateToWidth(id, idWidth, "…", true) +
		"  " +
		truncateToWidth(dim(taskLabel(row.identity)), kindWidth, "…", true) +
		dim(time)
	);
}

function selectedLines(row: TrialRow, now: number): [string, string] {
	const title = `${accent("Selected trial", true)}  ${safeText(row.identity.questionId)}  ${dim(taskLabel(row.identity))}`;
	if (row.kind === "active") {
		return [title, `${resultLabel(row)}  ${dim(`Elapsed ${timeLabel(now - row.startedAt)}`)}`];
	}
	const trial = row.identity;
	if (trial.status === "error") {
		const status = /^(?:HTTP\s+)?([45]\d{2})(?=\s|:|$)/i.exec(trial.error)?.[1];
		const diagnostics = status ? `HTTP ${status} · See trials.jsonl` : "See trials.jsonl for diagnostics";
		return [title, `${resultLabel(row)}  ${dim(diagnostics)}`];
	}
	const choices = trial.normalizedAnswer.map(safeText).join(", ") || "—";
	const reasoning = trial.usage.reportedReasoningTokens ?? "unreported";
	return [
		title,
		`${resultLabel(row)}  ${dim(`Answer ${choices}   Output ${trial.usage.outputTokens} tokens   Reasoning ${reasoning}`)}`,
	];
}

function resultLabel(row: TrialRow): string {
	if (row.kind === "active") return paint("Running", cyan);
	if (row.identity.status === "error") return paint("Error", red, true);
	if (!row.identity.formatCompliant) return paint("Format issue", yellow);
	return row.identity.score === 1 ? paint("Correct", green) : paint("Incorrect", yellow);
}

function taskLabel(identity: TrialIdentity): string {
	switch (identity.taskKind) {
		case "base":
			return "Base";
		case "variant":
			return "Variant";
		case "shuffled":
			return `Shuffle ${identity.seed}`;
	}
}

function progressLine(settled: number, planned: number, width: number): string {
	const progress = planned === 0 ? 1 : settled / planned;
	const label = `${settled}/${planned}  ${Math.floor(progress * 100)}%`;
	const barWidth = Math.min(30, width - visibleWidth(label) - 13);
	if (barWidth < 4) return `Progress ${label}`;
	const filled = Math.floor(progress * barWidth);
	const bar = accent("━".repeat(filled), true) + dim("─".repeat(barWidth - filled));
	return `Progress  ${bar}  ${label}`;
}

function timeLabel(milliseconds: number): string {
	const seconds = Math.floor(milliseconds / 1000);
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor(seconds / 60) % 60;
	const clock = `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
	return hours > 0 ? `${hours}:${clock}` : clock;
}

function safeText(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text)).replace(/\p{Bidi_Control}/gu, "");
}

function accent(text: string, bold = false): string {
	return paint(text, cyan, bold);
}

function paint(text: string, fg: ReturnType<typeof indexedColor>, bold = false): string {
	return styleText(text, { fg, bold }, "256color");
}

function dim(text: string): string {
	return styleText(text, { dim: true }, "256color");
}
