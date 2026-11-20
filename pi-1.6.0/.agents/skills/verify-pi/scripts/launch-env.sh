#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

WITH_MOCK=false
TMUX_SESSION=""
RUN_DIR=""

while [[ $# -gt 0 ]]; do
	case "$1" in
		--with-mock)
			WITH_MOCK=true
			shift
			;;
		--tmux-session)
			TMUX_SESSION="${2:?--tmux-session needs a name}"
			shift 2
			;;
		--run-dir)
			RUN_DIR="${2:?--run-dir needs a new directory path}"
			shift 2
			;;
		-h|--help)
			cat <<'EOF'
Usage: launch-env.sh [--with-mock] [--tmux-session <name>] [--run-dir <path>]

Creates an isolated scratch run directory for verify-pi, optionally starts
mock-openai-server.mjs on 127.0.0.1:0 and configures models.json, writes
state.env, and prints the RUN_DIR path to stdout. A custom path must not exist.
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
	RUN_DIR="$(mktemp -d /tmp/pi-verify.XXXXXX)"
else
	mkdir -- "$RUN_DIR"
fi
RUN_DIR="$(cd "$RUN_DIR" && pwd -P)"

MOCK_PID=""
rollback() {
	if [[ -n "$MOCK_PID" ]]; then
		kill "$MOCK_PID" 2>/dev/null || true
		wait "$MOCK_PID" 2>/dev/null || true
	fi
	rm -rf -- "$RUN_DIR"
}
trap rollback EXIT

touch "$RUN_DIR/.verify-pi-owned"
AGENT_DIR="$RUN_DIR/agent"
HOME_DIR="$RUN_DIR/home"
SESSION_DIR="$RUN_DIR/sessions"
WORK_DIR="$RUN_DIR/cwd"
mkdir "$AGENT_DIR" "$HOME_DIR" "$SESSION_DIR" "$WORK_DIR" "$RUN_DIR/tmp"

MOCK_PORT=""
if [[ "$WITH_MOCK" == "true" ]]; then
	node "$SCRIPT_DIR/mock-openai-server.mjs" --run-dir "$RUN_DIR" >/dev/null 2>"$RUN_DIR/mock-server.stderr.log" &
	MOCK_PID=$!
	for _ in $(seq 1 50); do
		if [[ -s "$RUN_DIR/mock.port" ]]; then
			MOCK_PORT="$(cat "$RUN_DIR/mock.port")"
			break
		fi
		kill -0 "$MOCK_PID" 2>/dev/null || {
			echo "Mock server exited early" >&2
			cat "$RUN_DIR/mock-server.stderr.log" >&2
			exit 1
		}
		sleep 0.1
	done
	[[ -n "$MOCK_PORT" ]] || {
		echo "Timed out waiting for mock.port in $RUN_DIR" >&2
		cat "$RUN_DIR/mock-server.stderr.log" >&2
		exit 1
	}

	cat > "$AGENT_DIR/models.json" <<EOF
{
  "providers": {
    "local-mock": {
      "baseUrl": "http://127.0.0.1:$MOCK_PORT/v1",
      "api": "openai-completions",
      "apiKey": "verify-dummy-key",
      "models": [
        {
          "id": "mock-model",
          "name": "Mock Model",
          "reasoning": true
        }
      ]
    }
  }
}
EOF
fi

printf '%s=%q\n' \
	RUN_DIR "$RUN_DIR" AGENT_DIR "$AGENT_DIR" HOME_DIR "$HOME_DIR" \
	SESSION_DIR "$SESSION_DIR" WORK_DIR "$WORK_DIR" TMUX_SESSION "$TMUX_SESSION" \
	MOCK_PID "$MOCK_PID" MOCK_PORT "$MOCK_PORT" > "$RUN_DIR/state.env"

trap - EXIT
echo "$RUN_DIR"
