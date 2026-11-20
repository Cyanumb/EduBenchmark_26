# Prompt and tools

Prompt and tools lets a user submit prompts, stream model responses, and have Pi execute built-in tools (`write`, `read`, `bash`) in interactive TUI, print mode, and JSON event-stream mode.

## Sub-features

- `prompt-print` sends a one-shot prompt with `--print` and writes the final assistant text to stdout.
- `prompt-json` streams LF-delimited session events (`session`, `agent_start`, `message_update`, `agent_end`, `agent_settled`) with `--mode json`.
- `prompt-tui` submits a prompt in the interactive TUI and renders the streamed reply.
- `tool-write` executes the `write` tool call to create a file in `$WORK_DIR` and sends the tool result back for a follow-up turn.
- `tool-read` executes the `read` tool call against an existing file in `$WORK_DIR`.
- `tool-bash` executes a `bash` tool call in `$WORK_DIR` and returns stdout to the model.

## How to get to it (user POV)

- Run `pi --print "<prompt>"` or `pi --mode json "<prompt>"` from a terminal.
- Type a prompt in the interactive TUI editor and press `Enter`.

## Driving it with pi CLI and tmux

Preconditions:

- Follow [Launch](../SKILL.md) with `--with-mock --tmux-session pi` and start the TUI. All CLI commands start in the same scratch work directory through `RUN_PI`.
- `scripts/doctor.sh --run-dir "$RUN_DIR"` reports `DOCTOR PASS`.
- `$EVIDENCE_DIR` exists.

- **One-shot print prompt.** Run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --print "hello print" </dev/null > "$EVIDENCE_DIR/print.stdout.txt" 2> "$EVIDENCE_DIR/print.stderr.txt"`. Exit code is `0` and `print.stdout.txt` contains `MOCK_REPLY_OK: hello print`.
- **JSON event stream with `write` tool call.** Run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --mode json "[TRIGGER_WRITE:probe.txt:created-by-pi]" </dev/null > "$EVIDENCE_DIR/write-tool.events.jsonl" 2> "$EVIDENCE_DIR/write-tool.stderr.txt"`. Exit code is `0`. Parse every stdout line as JSON. Require `session` first, `tool_execution_start` and `tool_execution_end` for `write` with `isError: false` on the end event, `TOOL_RESULT_ACK` in the assistant reply, and `agent_settled` with `aborted: false`.
- **Verify `write` side effect and `read` tool call.** Run `printf 'created-by-pi' | cmp - "$WORK_DIR/probe.txt"` and copy the file to `$EVIDENCE_DIR`. Repeat the JSON command with prompt `[TRIGGER_READ:probe.txt]`. Require a successful `read` tool end event and `TOOL_RESULT_ACK: created-by-pi`.
- **JSON event stream with `bash` tool call.** Run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --mode json "[TRIGGER_BASH:echo bash-tool-verified]" </dev/null > "$EVIDENCE_DIR/bash-tool.events.jsonl" 2> "$EVIDENCE_DIR/bash-tool.stderr.txt"`. Exit code is `0`, `bash` finishes with `isError: false`, and `TOOL_RESULT_ACK` contains `bash-tool-verified`.
- **Interactive TUI prompt.** Capture `$EVIDENCE_DIR/tui-before.txt`. Send `"${RUN_TMUX[@]}" send-keys -t "$TMUX_SESSION" -l "hello tui"`, then send `Enter`. Poll `"${RUN_TMUX[@]}" capture-pane -t "$TMUX_SESSION" -p` until `MOCK_REPLY_OK: hello tui` appears, save `$EVIDENCE_DIR/tui-after.txt`, then send `/quit` and `Enter`.
- **Verify provider boundary log.** Copy `$RUN_DIR/mock-requests.jsonl` to `$EVIDENCE_DIR/mock-requests.jsonl`. Confirm eight requests in order with `lastRole` values `user`, `user`, `tool`, `user`, `tool`, `user`, `tool`, `user`. Copy the native session JSONL files and confirm they contain the corresponding user turns and assistant replies.

## Gotchas

- Without `--provider local-mock --model mock-model` (or another configured credential), `--print` and `--mode json` exit `1` with `No models available`.
- Tool calls execute real filesystem/shell actions in `$WORK_DIR`. Always run tool journeys inside `$WORK_DIR` (`$RUN_DIR/cwd`), never inside `$REPO_ROOT`.
- Never use Node.js `readline` to parse `--mode json` output because `U+2028` and `U+2029` are valid inside JSON strings; split strictly on `\n`.
