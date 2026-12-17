# MiniCPM-V 4.7 1B protocol probe (smoke-16 text question hub-da29f417afb65bc6e4)
- llama-server b11669 does parse this model's tool call: finish_reason=tool_use, and the transcript carries a submit_answer toolCall part.
- The model fills selected_choices with all four option texts ("A. 3﹣2i", "B. 3+2i", ...) instead of labels.
- The tool rejects with "Valid option labels for this question are: A, B, C, D", and the model repeats the identical call on turns 2 and 3.
- Root cause: protocol/schema adherence, not XML parsing. The unified system prompt already carries a ["A"] example; the plan forbids per-model prompt changes.
Evidence: local one-question probe run (not committed); the same behaviour shows in the smoke run summarized in `edubench-env/reports/smoke-16-metrics.json`.
