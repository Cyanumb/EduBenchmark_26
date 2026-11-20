#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

RUN_DIR=""
while [[ $# -gt 0 ]]; do
	case "$1" in
		--run-dir)
			RUN_DIR="${2:?--run-dir needs a path}"
			shift 2
			;;
		-h|--help)
			cat <<'EOF'
Usage: cleanup.sh --run-dir <path>

Tears down only the tmux session, mock server PID, and scratch directory
created for the given run. Never deletes .artifacts/verify-pi/ evidence.
EOF
			exit 0
			;;
		*)
			echo "Unknown argument: $1" >&2
			exit 2
			;;
	esac
done

if [[ -z "$RUN_DIR" ]]; then
	echo "Error: --run-dir is required" >&2
	exit 2
fi

if [[ ! -d "$RUN_DIR" ]]; then
	echo "Nothing to clean (missing dir): $RUN_DIR"
	exit 0
fi

if [[ -L "$RUN_DIR" || ! -f "$RUN_DIR/.verify-pi-owned" ]]; then
	echo "Refusing to remove unverified directory: $RUN_DIR" >&2
	exit 1
fi

if [[ -f "$RUN_DIR/state.env" ]]; then
	# shellcheck disable=SC1090
	source "$RUN_DIR/state.env"

	if [[ -S "$RUN_DIR/tmux.sock" ]] && tmux -S "$RUN_DIR/tmux.sock" list-sessions >/dev/null 2>&1; then
		tmux -S "$RUN_DIR/tmux.sock" kill-server
		echo "Stopped tmux server for $RUN_DIR"
	fi

	if [[ -n "${MOCK_PID:-}" ]]; then
		owns_mock() {
			local command
			command="$(ps -ww -p "$MOCK_PID" -o command=)" || return 1
			[[ "$command" == *" $SCRIPT_DIR/mock-openai-server.mjs --run-dir $RUN_DIR" ]]
		}
		if owns_mock; then
			kill "$MOCK_PID"
			for _ in {1..20}; do
				owns_mock || break
				sleep 0.1
			done
			if owns_mock; then
				echo "Mock server still running (PID $MOCK_PID). Kept $RUN_DIR for another cleanup attempt." >&2
				exit 1
			fi
			echo "Stopped mock server pid: $MOCK_PID"
		fi
	fi
fi

rm -rf -- "$RUN_DIR"
echo "Removed scratch run dir: $RUN_DIR (proof artifacts in .artifacts/verify-pi/ preserved)"
