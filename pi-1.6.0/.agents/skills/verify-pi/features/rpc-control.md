# RPC control

RPC control runs Pi as a long-lived headless subprocess (`--mode rpc`) driven by LF-delimited JSONL commands on stdin, emitting correlated responses and streaming session events on stdout.

## Sub-features

- `rpc-get-state` queries current session ID, file, model, and streaming state via `get_state`.
- `rpc-prompt` submits a prompt with a correlation `id`, receives `disposition: "started"`, and streams until `agent_settled`.
- `rpc-abort` cancels an active run and responds once idle.
- `rpc-new-session` resets to a fresh session via `new_session`.
- `rpc-invalid-command` returns `success: false` for malformed JSON or unknown models (`set_model`).
- `rpc-eof-shutdown` triggers orderly process exit when stdin is closed.

## How to get to it (user POV)

- Spawn `pi --mode rpc` (or `./pi-test.sh --mode rpc`) with piped stdin/stdout from a host program or script.

## Driving it with JSONL subprocess

Preconditions:

- `RUN_DIR` provisioned via `scripts/launch-env.sh --with-mock`.
- `scripts/doctor.sh --run-dir "$RUN_DIR"` reports `DOCTOR PASS`.
- `$EVIDENCE_DIR` exists.

- **Spawn RPC process and query `get_state`.** Start a Node driver script in `/tmp` (removed after run) that spawns the command `"${RUN_PI[@]}" -- "${PI_FLAGS[@]}" --mode rpc` with pipes on stdin, stdout, and stderr, writes `{"id":"req-state","type":"get_state"}\n`, and splits stdout bytes strictly on `\n`. Confirm `{"id":"req-state","type":"response","command":"get_state","success":true,...}` arrives with `data.model.id === "mock-model"`.
- **Send `prompt` and wait for `agent_settled`.** Write `{"id":"req-prompt","type":"prompt","message":"hello rpc"}\n` to stdin. Confirm response `{"id":"req-prompt","type":"response","command":"prompt","success":true,"data":{"disposition":"started"}}`, followed by `agent_start`, `message_end` containing `MOCK_REPLY_OK: hello rpc`, `agent_end`, and `{"type":"agent_settled","aborted":false}`.
- **Abort active work.** Prompt with `[TRIGGER_BASH:sleep 10]`. After `tool_execution_start` for `bash`, send `{"id":"req-abort","type":"abort"}\n`. Require a successful response, `agent_settled` with `aborted: true`, and a subsequent `get_state` with `isStreaming: false`.
- **Verify error handling.** Send a malformed line such as `{\n` and await a response with `command: "parse"` and `success: false`. Then write `{"id":"req-bad-model","type":"set_model","provider":"local-mock","modelId":"does-not-exist"}\n` and confirm `success: false` response without crashing the process.
- **Verify `new_session`.** Write `{"id":"req-new","type":"new_session"}\n` and confirm `success: true`, followed by `get_state` showing `messageCount: 0` and a new `sessionId`.
- **Orderly shutdown on EOF.** Close child stdin and confirm the process exits cleanly with code `0` without `SIGKILL`. Save the input and output separately to `$EVIDENCE_DIR/rpc.stdin.jsonl` and `$EVIDENCE_DIR/rpc.stdout.jsonl`, plus stderr and exit status. Verify the prompt and reply also exist in the native session file referenced by `get_state` before `new_session`.

## Gotchas

- RPC mode rejects `@file` positional arguments with exit code `1`.
- Never use Node.js `readline` to read RPC stdout; split raw UTF-8 chunks on `\n` (LF) only, as documented in `packages/coding-agent/docs/rpc.md`.
- Sending `prompt` while streaming without `"streamingBehavior": "steer"` or `"followUp"` returns `success: false`.
- Keep draining stdout and stderr. Put a deadline on each expected response and on EOF shutdown. If the child hangs, terminate that child before tearing down the run.
