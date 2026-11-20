---
name: verify-pi
description: Verify Pi coding agent user flows through its interactive terminal, print and JSON CLI modes, or RPC. Use to reproduce user-facing behavior and collect evidence for Pi prompts, tools, sessions, export, and model selection.
---

# Verify Pi

Drive the checkout's `./pi-test.sh` through a real terminal or subprocess. Read the [feature map](features/README.md) and use each entry point listed for the requested journey. Pi Roam (`apps/p3`), the experimental `apps/p2` server, and the supporting library APIs have separate entry points.

## Launch

Run from the Pi source root containing `pi-test.sh`. Use Bash for the snippets. Node 22.19 or later and tmux are required. If dependencies or the provider data manifest are missing, provision the checkout first.

```bash
npm ci --ignore-scripts
npm run hydrate:model-data
```

Create fresh scratch state and a separate evidence directory. Use `--with-mock` for prompts, tool calls, or model selection. Omit `--tmux-session` for subprocess-only runs. Use separate runs for separate journeys that need a clean session history.

```bash
REPO_ROOT="$(pwd -P)"
SKILL_SCRIPTS="$REPO_ROOT/.agents/skills/verify-pi/scripts"
mkdir -p "$REPO_ROOT/.artifacts/verify-pi"
EVIDENCE_DIR="$(mktemp -d "$REPO_ROOT/.artifacts/verify-pi/run.XXXXXX")"
RUN_DIR="$("$SKILL_SCRIPTS/launch-env.sh" --with-mock --tmux-session pi 2> "$EVIDENCE_DIR/launch.stderr.txt")"
source "$RUN_DIR/state.env"
RUN_PI=("$SKILL_SCRIPTS/run-pi.sh" --run-dir "$RUN_DIR")
RUN_TMUX=(tmux -S "$RUN_DIR/tmux.sock" -f /dev/null)
PI_FLAGS=(--no-approve --no-extensions --no-skills --provider local-mock --model mock-model)
```

The mock binds an OS-assigned loopback port and defines `local-mock/mock-model` in the scratch `models.json`. A sandbox must allow binding and connecting to `127.0.0.1` for model-backed journeys. On failure, keep the launch error with the evidence and use the host's approval workflow if available. An unmocked run uses an empty agent directory and requires no network for offline TUI commands.

Start a TUI inside the run's private tmux server.

```bash
"${RUN_TMUX[@]}" new-session -d -s "$TMUX_SESSION" -x 100 -y 30 \
  "${RUN_PI[@]}" -- "${PI_FLAGS[@]}"
"${RUN_TMUX[@]}" capture-pane -t "$TMUX_SESSION" -p
```

Poll the capture for the version banner, editor, and `mock-model` footer before entering text. For offline commands without a model, omit the provider and model flags and wait for the version banner and editor. For a short-lived print or JSON run, the invocation in the feature recipe both starts and drives Pi. JSON starts with a `session` record and a successful prompt settles with `agent_settled` and a zero exit code. For RPC, wait for a successful correlated `get_state` response before sending prompts.

## Doctor

```bash
"$SKILL_SCRIPTS/doctor.sh" --run-dir "$RUN_DIR"
```

Require `DOCTOR PASS` before interacting with the launched TUI or starting a subprocess, and rerun the check on failures. It checks the checkout's launcher and version, isolated state, the named session on the run's socket if requested, and the local model config and HTTP health PID if mocked. For prerequisites alone, invoke `doctor.sh` without arguments.

## Drive

- **TUI.** Use `"${RUN_TMUX[@]}" send-keys -t "$TMUX_SESSION" -l "/session"` for literal text, then `"${RUN_TMUX[@]}" send-keys -t "$TMUX_SESSION" Enter`. Capture before and after with `capture-pane -p`. See the [TUI recipe](features/interactive-tui.md) for trust, settings, and shell commands.
- **Print and JSON.** Invoke `"${RUN_PI[@]}" -- --no-approve --no-extensions --no-skills --provider local-mock --model mock-model --mode json "hello"`. Use `--print` for the one-shot text interface.
- **RPC.** Spawn the same wrapper with `--mode rpc`, send LF-terminated JSON commands, and retain the correlation IDs and event ordering. Use the [RPC recipe](features/rpc-control.md).

The wrapper starts in the run's scratch cwd with an allowlisted process environment, scratch Pi config and session storage, and `--offline`. Keep `--no-env` out of protocol invocations because `pi-test.sh` prints a plain-text banner for that flag.

## Evidence

Save the command and input, stdout or before/after panes, stderr where available, and subprocess exit status under `$EVIDENCE_DIR`. Confirm effects from a second view, such as the native session JSONL, an exported HTML file, or the exact contents of a file created with `write`. For model-backed runs copy `$RUN_DIR/mock-requests.jsonl` before cleanup and assert the expected user/tool request sequence and resulting Pi events. Only the external provider endpoint is mocked. For offline or dry-run behavior, inspect the effects relevant to what the mode claims to suppress. Report unmet preconditions with the command attempted and the observed error.

## Cleanup

Run on success and failure after copying the proof.

```bash
"$SKILL_SCRIPTS/cleanup.sh" --run-dir "$RUN_DIR"
test ! -e "$RUN_DIR"
ls -l "$EVIDENCE_DIR"
```

The helper stops the run's private tmux server and its mock process, then removes scratch state. Evidence lives under `.artifacts/verify-pi/` outside scratch. Check that the named proof files still exist after cleanup.

## Helpers

- [launch-env.sh](scripts/launch-env.sh) takes `[--with-mock] [--tmux-session <name>] [--run-dir <new-path>]`. It prints the absolute scratch path and writes `state.env`.
- [run-pi.sh](scripts/run-pi.sh) takes `--run-dir <path> [--cwd <path>] -- [pi options]`. Use `--cwd` for journeys about project-local behavior.
- [doctor.sh](scripts/doctor.sh) takes `[--run-dir <path>]` and performs read-only checks.
- [cleanup.sh](scripts/cleanup.sh) takes `--run-dir <path>`.
- [mock-openai-server.mjs](scripts/mock-openai-server.mjs) takes `--run-dir <path>`. `launch-env.sh --with-mock` starts it and records its PID and port for the run.
