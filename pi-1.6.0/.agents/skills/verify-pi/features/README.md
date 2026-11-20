# Pi verification map

This directory is the maintained source for verifying the user-facing behavior of Pi (`packages/coding-agent`). Read this index before driving the app, then follow the matching feature file.

## Baseline preconditions

- Work from the Pi source root with dependencies installed and provider data hydrated. Follow [Launch and Doctor](../SKILL.md) for the run variables and helper commands.
- Provision a scratch run with `launch-env.sh`. Pass `--with-mock` for prompts, tool calls, or model selection, and `--tmux-session pi` for TUI journeys.
- Use `RUN_PI` and the flags from Launch. Use `RUN_TMUX` for every terminal action so all sessions belong to that run.
- Put proof artifacts in `$EVIDENCE_DIR` under `.artifacts/verify-pi/` and never delete them during cleanup.
- Run `scripts/doctor.sh --run-dir "$RUN_DIR"` before driving and verify `DOCTOR PASS`.
- Never drive a `tmux` session or mock server PID that was not created by the current run.

## Driving conventions

- Start each feature recipe from a clean `RUN_DIR` unless its preconditions build on a prior step (such as `--continue` or `--fork`).
- Poll with a deadline for concrete terminal text (version banner, model footer, `MOCK_REPLY_OK`) or JSONL records (`agent_settled`, response with matching `id`).
- In RPC and JSON modes, split stdout strictly on LF (`\n`), never Node.js `readline` (which splits on `U+2028` / `U+2029` inside JSON strings).
- Use `cleanup.sh --run-dir "$RUN_DIR"` after the proof files have been copied to `$EVIDENCE_DIR`.

## Proof and skip reporting

- Capture both the action and the resulting state, not only the final screen.
- TUI proof includes before/after `tmux capture-pane -p` text transcripts (and resulting file/session side effects).
- CLI/JSON/RPC proof includes the exact command, stdin payloads (for RPC), stdout/stderr logs, and exit code.
- Side-effect proof checks saved `.jsonl` session files in `$SESSION_DIR`, exported `.html` files, files created/read in `$WORK_DIR`, or request records in `$RUN_DIR/mock-requests.jsonl`.
- Report any unreachable path with the attempted command and unmet precondition; never report a skipped entry point as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing user-visible behavior, followed by exactly four H2 sections in this order:

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with <harness>` starts with `Preconditions:` and uses labeled bullets pairing each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

## Features

- [Interactive TUI](./interactive-tui.md) covers `tmux` startup, project trust prompt vs `--no-approve`, slash commands (`/session`, `/hotkeys`, `/settings`, `/quit`), and inline `!` / `!!` shell commands.
- [Prompt and tools](./prompt-and-tools.md) covers sending prompts and executing built-in tools (`write`, `read`, `bash`) across interactive TUI, `--print`, and `--mode json`.
- [Sessions and export](./sessions-and-export.md) covers naming (`--name`, `/name`), inspecting (`/session`), resuming (`--continue`, `--session-id`), forking (`--fork`), and HTML export (`/export`, `--export`).
- [RPC control](./rpc-control.md) covers bidirectional JSONL `--mode rpc` commands (`get_state`, `prompt`, `abort`, error responses, `new_session`) and stdin-EOF shutdown.
- [Models and config](./models-and-config.md) covers `--list-models`, `--provider`/`--model`/`--thinking`, custom `models.json` endpoints, and `/model` / `/thinking` in TUI.
