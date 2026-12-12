import glob
src = glob.glob("/content/hf/hub/models--google--gemma-4-12B-it-qat-w4a16-ct/snapshots/*/chat_template.jinja")[0]
t = open(src).read()
anchor = "    {%- if tools -%}\n        {%- for tool in tools %}"
assert anchor in t, "tools anchor missing"
directive = (
    "    {%- if tools -%}\n"
    "        {{- '\\n\\nMANDATORY: reply with nothing but one ' + tools[0]['function']['name'] + ' tool call. "
    "No explanation, no reasoning text, no text before or after the call. "
    "Put the labels only in selected_choices; leave reasoning_summary empty.' -}}\n"
    "        {%- for tool in tools %}"
)
open("/content/gemma4_strict.jinja", "w").write(t.replace(anchor, directive, 1))
print("template ok")
