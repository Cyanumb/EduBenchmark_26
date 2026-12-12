import shutil, vllm.parser.gemma4 as g
p = g.__file__
t = open(p).read()
shutil.copy(p, p + ".bak")
old = """def _parse_gemma4_args(args_str: str, *, partial: bool = False) -> dict:
    return _parse_gemma4_fields(args_str, partial=partial)[0]"""
new = '''def _clean_ascii_quoted(value):
    if isinstance(value, str):
        if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
            return value[1:-1]
        return value
    if isinstance(value, list):
        return [_clean_ascii_quoted(v) for v in value]
    if isinstance(value, dict):
        return {k: _clean_ascii_quoted(v) for k, v in value.items()}
    return value


def _parse_gemma4_args(args_str: str, *, partial: bool = False) -> dict:
    return _clean_ascii_quoted(_parse_gemma4_fields(args_str, partial=partial)[0])'''
assert old in t
open(p, "w").write(t.replace(old, new, 1))
print("parser patched")
