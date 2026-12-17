# llama.cpp b11669 tool_choice behaviour probe
- Recorded request with tool_choice="required", tools=[submit_answer], and a multimodal user message.
- Simple string-message request: finish_reason=tool_calls, one tool call.
- Content-array message (text parts only, no images): finish_reason=length, no tool call.
- Content-array with image parts: finish_reason=length, no tool call (also with named function choice and parallel_tool_calls=false).
- Splitting images into a separate message does not help.
Conclusion: this build applies the tool_choice grammar only when every message content is a plain string. Image questions therefore rely on a voluntary tool call.
Evidence: the recorded wire body and probe transcripts stayed in the local workspace and are not committed. Reproduce by sending the same request through `recording-proxy.mjs` (content array vs plain string) and comparing `finish_reason`.
