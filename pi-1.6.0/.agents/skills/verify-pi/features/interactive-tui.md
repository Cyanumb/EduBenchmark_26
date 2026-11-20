# Interactive TUI

Interactive TUI lets a user launch Pi in a terminal, resolve project trust when `.pi/` is present, run built-in slash commands, execute inline shell commands with `!` and `!!`, and exit cleanly.

## Sub-features

- `tui-trust-prompt` prompts `Trust project folder?` when starting inside a directory with `.pi/` resources unless `--approve` or `--no-approve` is supplied.
- `tui-startup` renders the version banner, keybinding hint line, editor, and status footer.
- `tui-slash-session` renders session metadata (`Session Info`, `ID:`, `Messages`) via `/session`.
- `tui-slash-settings-hotkeys` opens `/settings` (dismissed with `Escape`) and prints `/hotkeys`.
- `tui-bang-command` runs inline shell commands with `!` and `!!`.
- `tui-quit` exits cleanly via `/quit` or `Ctrl+D` on an empty editor.

## How to get to it (user POV)

- Run `./pi-test.sh` (or `pi`) in an interactive terminal inside a working directory. Exit with `/quit` or `Ctrl+D` on an empty editor.
- Type `/session`, `/hotkeys`, `/settings`, or `/quit` in the editor and press `Enter`.
- Prefix a shell command with `!` (added to context) or `!!` (excluded from context) and press `Enter`.

## Driving it with tmux

Preconditions:

- Follow [Launch](../SKILL.md) with `--tmux-session pi`, omitting `--with-mock`. Set `PI_FLAGS=(--no-approve --no-extensions --no-skills)` and start the main TUI.
- Run `doctor.sh --run-dir "$RUN_DIR"` with the main TUI running and require `DOCTOR PASS`.
- `$EVIDENCE_DIR` exists for saving pane captures.

- **Verify project trust modal.** Run `"${RUN_TMUX[@]}" new-session -d -s pi-trust -x 100 -y 30 "${RUN_PI[@]}" --cwd "$REPO_ROOT" -- --no-session`. Poll `"${RUN_TMUX[@]}" capture-pane -t pi-trust -p` for `Trust project folder?` and save `$EVIDENCE_DIR/trust-prompt.txt`. Send `Escape` to `pi-trust`. If the session remains open, stop it with `"${RUN_TMUX[@]}" kill-session -t pi-trust`.
- **Start clean interactive TUI.** Capture `$TMUX_SESSION` with `"${RUN_TMUX[@]}" capture-pane -t "$TMUX_SESSION" -p`. Save `$EVIDENCE_DIR/tui-initial.txt` when it shows the Pi version banner and editor.
- **Run `/session`.** Send `"/session"` literally via `"${RUN_TMUX[@]}" send-keys -t "$TMUX_SESSION" -l "/session"`, then send `Enter`. Wait for `Session Info` in the pane. Save `$EVIDENCE_DIR/tui-session.txt`.
- **Open and dismiss `/settings`.** Send `/settings` and `Enter`, wait for settings menu text, capture `$EVIDENCE_DIR/tui-settings.txt`, then send `"${RUN_TMUX[@]}" send-keys -t "$TMUX_SESSION" Escape` and confirm the editor returns.
- **Run `/hotkeys`.** Send `/hotkeys` and `Enter` and wait for shortcut rows in `"${RUN_TMUX[@]}" capture-pane -t "$TMUX_SESSION" -p`. Save `$EVIDENCE_DIR/tui-hotkeys.txt`.
- **Run inline shell commands.** Send `!echo verify-bang-ok` and `Enter`, wait until `verify-bang-ok` appears under `$ echo verify-bang-ok`, then send `!!echo verify-excluded-ok` and `Enter` and wait for `verify-excluded-ok`. Save `$EVIDENCE_DIR/tui-bang.txt`. If verifying model context, follow each command with an assistant turn in a mocked run and inspect the persisted `bashExecution` messages and their `excludeFromContext` values.
- **Quit cleanly.** Send `/quit` and `Enter`. Confirm `"${RUN_TMUX[@]}" has-session -t "$TMUX_SESSION"` returns nonzero within five seconds. Relaunch and repeat with `C-d` on the empty editor.

## Gotchas

- Launching `./pi-test.sh` inside `$REPO_ROOT` without `--approve` or `--no-approve` blocks on the `Trust project folder?` selector because `pi-1.6.0/.pi/` contains project resources.
- Use the run’s `RUN_TMUX` command for every key. Basic keys work with the private server’s default settings.
- Running `Ctrl+C` once clears the editor; pressing `Escape` closes selectors. Use `/quit` for deterministic exit.
