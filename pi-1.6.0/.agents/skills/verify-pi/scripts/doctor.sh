#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd -P)"

RUN_DIR=""
while [[ $# -gt 0 ]]; do
	case "$1" in
		--run-dir)
			RUN_DIR="${2:?--run-dir needs a path}"
			shift 2
			;;
		-h|--help)
			cat <<'EOF'
Usage: doctor.sh [--run-dir <path>]

Read-only check that Pi is runnable from source and, when --run-dir is given,
that the isolated verification instance (tmux session, mock server, data dirs)
is alive and owned by that run.
EOF
			exit 0
			;;
		*)
			echo "Unknown argument: $1" >&2
			exit 2
			;;
	esac
done

fail() {
	echo "DOCTOR FAIL: $1" >&2
	exit 1
}

[[ -f "$REPO_ROOT/package.json" && -x "$REPO_ROOT/pi-test.sh" ]] || fail "Not at pi repo root: $REPO_ROOT"
command -v node >/dev/null 2>&1 || fail "node is not on PATH"
command -v tmux >/dev/null 2>&1 || fail "tmux is not on PATH"

node -e '
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) {
	console.error(`Node >= 22.19.0 required, found ${process.version}`);
	process.exit(1);
}
' || fail "Unsupported Node version: $(node -v)"

[[ -d "$REPO_ROOT/node_modules" ]] || fail "Missing node_modules (run: cd $REPO_ROOT && npm ci --ignore-scripts)"
[[ -f "$REPO_ROOT/packages/ai/src/providers/data/.manifest.json" ]] || fail "Missing hydrated model data (run: cd $REPO_ROOT && npm run hydrate:model-data)"

EXPECTED_VERSION="$(node -e 'const fs=require("fs"); console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).version);' "$REPO_ROOT/packages/coding-agent/package.json")"
ACTUAL_VERSION="$(cd "$REPO_ROOT" && env -i PATH="$PATH" ./pi-test.sh --offline --version)" \
	|| fail "Source launcher failed"
[[ "$ACTUAL_VERSION" == "$EXPECTED_VERSION" ]] || fail "Version mismatch: expected $EXPECTED_VERSION, got $ACTUAL_VERSION"

echo "repo: ok ($REPO_ROOT, pi v$ACTUAL_VERSION, node $(node -v), tmux $(tmux -V))"

if [[ -n "$RUN_DIR" ]]; then
	[[ -d "$RUN_DIR" && -f "$RUN_DIR/.verify-pi-owned" ]] || fail "Run dir missing or not owned by verify-pi: $RUN_DIR"
	[[ -f "$RUN_DIR/state.env" ]] || fail "Missing $RUN_DIR/state.env"
	# shellcheck disable=SC1090
	source "$RUN_DIR/state.env"

	[[ -d "${AGENT_DIR:-}" ]] || fail "Missing AGENT_DIR: ${AGENT_DIR:-unset}"
	[[ -d "${HOME_DIR:-}" ]] || fail "Missing HOME_DIR: ${HOME_DIR:-unset}"
	[[ -d "${WORK_DIR:-}" && -d "${SESSION_DIR:-}" && -d "$RUN_DIR/tmp" ]] || fail "Missing scratch directories"

	if [[ -n "${TMUX_SESSION:-}" ]]; then
		tmux -S "$RUN_DIR/tmux.sock" has-session -t "=$TMUX_SESSION" 2>/dev/null || fail "tmux session not running: $TMUX_SESSION"
		echo "tmux: ok ($TMUX_SESSION)"
	fi

	if [[ -n "${MOCK_PID:-}" ]]; then
		kill -0 "$MOCK_PID" 2>/dev/null || fail "Mock server PID not alive: $MOCK_PID"
		[[ -n "${MOCK_PORT:-}" ]] || fail "MOCK_PORT unset while MOCK_PID=$MOCK_PID"
		node -e '
const [port, pid, modelConfig] = process.argv.slice(1);
const endpoint = `http://127.0.0.1:${port}`;
const provider = JSON.parse(require("node:fs").readFileSync(modelConfig, "utf8")).providers["local-mock"];
if (provider.baseUrl !== `${endpoint}/v1` || provider.api !== "openai-completions" ||
	!provider.apiKey || !provider.models.some(model => model.id === "mock-model")) {
	throw new Error("Unexpected local-mock configuration");
}
fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(2000) })
	.then(async (r) => {
		if (!r.ok) process.exit(1);
		const j = await r.json();
		if (!j.ok || String(j.pid) !== pid) process.exit(1);
	})
	.catch(() => process.exit(1));
' "$MOCK_PORT" "$MOCK_PID" "$AGENT_DIR/models.json" || fail "Mock provider config or health check failed on 127.0.0.1:$MOCK_PORT (expected pid $MOCK_PID)"
		echo "mock: ok (http://127.0.0.1:$MOCK_PORT/v1, pid=$MOCK_PID)"
	fi
fi

echo "DOCTOR PASS"
