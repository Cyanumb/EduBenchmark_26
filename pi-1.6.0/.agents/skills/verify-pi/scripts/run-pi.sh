#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd -P)"

if [[ "${1:-}" != --run-dir || ! -f "${2:-}/.verify-pi-owned" ]]; then
	echo "Usage: run-pi.sh --run-dir <path> [--cwd <path>] -- [pi options]" >&2
	exit 2
fi
source "$2/state.env"
shift 2

cwd="$WORK_DIR"
if [[ "${1:-}" == --cwd ]]; then
	cwd="${2:?--cwd needs a path}"
	shift 2
fi
[[ "${1:-}" == -- ]] || { echo "Expected -- before Pi options" >&2; exit 2; }
shift

cd "$cwd"
exec env -i PATH="$PATH" HOME="$HOME_DIR" TMPDIR="$RUN_DIR/tmp" \
	TERM="${TERM:-dumb}" LANG=en_US.UTF-8 PI_CODING_AGENT_DIR="$AGENT_DIR" \
	"$REPO_ROOT/pi-test.sh" --offline --session-dir "$SESSION_DIR" "$@"
