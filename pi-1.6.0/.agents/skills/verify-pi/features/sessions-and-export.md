# Sessions and export

Sessions and export lets a user persist conversations to JSONL files, name sessions, inspect session stats, continue or fork existing sessions, and export self-contained HTML transcripts.

## Sub-features

- `session-persist` saves user and assistant turns into a `.jsonl` session file inside `--session-dir`.
- `session-name` assigns a display name via `--name` or `/name <name>`.
- `session-continue` resumes the most recent session for the current working directory via `--continue`.
- `session-by-id` reopens a session with `--session-id <id>` from the same working directory.
- `session-fork` branches a session into a new session file via `--fork <path|id>`.
- `session-export-cli` converts a `.jsonl` session file to HTML via `--export <input> [output]`.
- `session-export-tui` exports the active session from the interactive TUI via `/export <output>`.

## How to get to it (user POV)

- Start Pi with `--session-dir <dir>` and optional `--name <name>` (or run `/name <name>` in TUI).
- Run `pi --continue`, `pi --session-id <id>`, or `pi --fork <path|id>` from the same working directory.
- Run `pi --export <session.jsonl> [output.html]` or type `/export [output.html]` inside TUI.

## Driving it with pi CLI and tmux

Preconditions:

- Follow [Launch](../SKILL.md) with `--with-mock` and omit `--tmux-session`. Start the TUI later at the TUI export step.
- `scripts/doctor.sh --run-dir "$RUN_DIR"` reports `DOCTOR PASS`.
- `$EVIDENCE_DIR` exists.

- **Create named session.** Run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --name "Verify Alpha" --session-id verify-alpha --mode json "turn one" </dev/null > "$EVIDENCE_DIR/turn1.events.jsonl"`. Confirm one `.jsonl` file exists in `$SESSION_DIR` and its header/info entries record `"name":"Verify Alpha"` and `turn one`.
- **Continue recent session.** From the same `$WORK_DIR`, run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --continue --mode json "turn two" </dev/null > "$EVIDENCE_DIR/turn2.events.jsonl"`. Confirm the original `.jsonl` file in `$SESSION_DIR` grew to include both `turn one` and `turn two`, and `mock-requests.jsonl` shows `messageCount` grew from turn 1 to turn 2.
- **Open by ID.** Run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --session-id verify-alpha --mode json "turn by id" </dev/null`. Confirm the same file gains the new turn and keeps the original session ID.
- **Fork session.** Locate the session file path `ORIG_SESSION` in `$SESSION_DIR`, then run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --fork "$ORIG_SESSION" --mode json "fork branch" </dev/null > "$EVIDENCE_DIR/fork.events.jsonl"`. Confirm a second `.jsonl` file is created in `$SESSION_DIR` while `ORIG_SESSION` does not contain `fork branch`.
- **CLI HTML export.** Run `"${RUN_PI[@]}" -- --no-approve --no-extensions --no-skills --export "$ORIG_SESSION" "$EVIDENCE_DIR/session-cli.html"`. Exit code is `0`, stdout prints `Exported to:`, and `$EVIDENCE_DIR/session-cli.html` exists and contains `turn one` and `turn two`.
- **TUI `/name` and `/export`.** Launch Pi with `"${RUN_TMUX[@]}" new-session -d -s pi -x 120 -y 30 "${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --session "$ORIG_SESSION"`. Wait for Pi and send `/name Renamed Session`, `/session`, and `/export <path>` with `Enter` after each command. Replace `<path>` with the full value of `$EVIDENCE_DIR/session-tui.html`. Capture `$EVIDENCE_DIR/tui-export.txt`, confirm the rename in `ORIG_SESSION` and the original turns in the exported HTML, then send `/quit` and `Enter`.

## Gotchas

- `--continue` matches sessions by exact `cwd`. Running turn 2 from a different directory starts a fresh session instead of continuing turn 1.
- `--fork` cannot be combined with `--session`, `--continue`, `--resume`, or `--no-session`.
- `--no-session` disables persistence; `/session` shows `File: In-memory` and `/continue` will not see that run.
