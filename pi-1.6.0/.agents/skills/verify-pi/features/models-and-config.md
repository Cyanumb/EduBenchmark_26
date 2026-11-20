# Models and config

Models and config lets a user inspect available models, define custom OpenAI-compatible endpoints in `models.json`, choose a model and thinking level from CLI flags or TUI slash commands, and run offline.

## Sub-features

- `models-list-empty` reports no usable models from a run with no provider config or credentials.
- `models-custom-provider` loads custom provider and model definitions from `$PI_CODING_AGENT_DIR/models.json`.
- `models-list-filter` filters `--list-models <search>` to matching provider/model entries.
- `models-cli-thinking` selects `--provider`, `--model`, and `--thinking <level>` (or `<model>:<thinking>` shorthand).
- `models-tui-picker` opens `/model` and selects a configured model. `models-tui-thinking` changes the thinking level via `/thinking`.

## How to get to it (user POV)

- Run `pi --list-models [search]` from a terminal.
- Edit `models.json` in `PI_CODING_AGENT_DIR` (default `~/.pi/agent/models.json`).
- Pass `--provider`, `--model`, `--models`, or `--thinking` at startup, or run `/model` and `/thinking` inside the TUI.

## Driving it with pi CLI and tmux

Preconditions:

- Follow [Launch](../SKILL.md) with `--with-mock --tmux-session pi` and start the TUI.
- `scripts/doctor.sh --run-dir "$RUN_DIR"` reports `DOCTOR PASS`.
- `$EVIDENCE_DIR` exists.

- **Empty credentials check.** Create a second run with `EMPTY_RUN="$("$SKILL_SCRIPTS/launch-env.sh")"`. Run `"$SKILL_SCRIPTS/doctor.sh" --run-dir "$EMPTY_RUN"`, then `"$SKILL_SCRIPTS/run-pi.sh" --run-dir "$EMPTY_RUN" -- --no-approve --no-extensions --no-skills --list-models`. Save stdout, stderr, and exit status. Confirm exit `0` and `No models available`. Clean this run with `"$SKILL_SCRIPTS/cleanup.sh" --run-dir "$EMPTY_RUN"`, including on failure.
- **Custom `models.json` discovery.** Run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --list-models local-mock > "$EVIDENCE_DIR/list-mock.stdout.txt"`. Exit code is `0` and stdout includes `local-mock` and `mock-model`.
- **CLI model and thinking selection.** Run `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --no-session --thinking high --mode json "check thinking" </dev/null > "$EVIDENCE_DIR/thinking-high.events.jsonl"`. Confirm `agent_end` assistant message records `"provider":"local-mock"`, `"model":"mock-model"`, and `"thinkingLevel":"high"`.
- **TUI `/thinking` and `/model`.** Send `/thinking low` and `Enter`. Capture `$EVIDENCE_DIR/tui-thinking.txt` when the footer shows level `low`. Send `/model` and `Enter`. Capture the selector showing `mock-model`, choose it with `Enter`, and confirm the footer shows `mock-model`. Exit with `/quit` and `Enter`.

## Gotchas

- `--provider <name>` without `--model <pattern>` fails startup with an error diagnostic.
- `run-pi.sh` starts with a minimal environment and reads config and auth from the scratch agent directory.
- Passing `--thinking` to a model whose `reasoning` is `false` clamps thinking level to `off`; `launch-env.sh --with-mock` sets `"reasoning": true` so thinking transitions are observable.
