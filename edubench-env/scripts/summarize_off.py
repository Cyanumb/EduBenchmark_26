import json, os, glob

W = "/Users/elecore/ClassExp/shixun/midResearch/work"
DS = "/Users/elecore/ClassExp/shixun/midResearch/pack/EduBench-Team-Pack-2026-11-23-variants/题库/questions.jsonl"

questions = {}
for line in open(DS, encoding="utf-8"):
    q = json.loads(line)
    questions[q["id"]] = bool(q.get("img_url") or (q.get("metadata", {}).get("assets")))

def load_run(pat):
    rs = [r for r in glob.glob(pat) if ".lock" not in r]
    if not rs:
        return None
    run = rs[0]
    rep = json.load(open(os.path.join(run, "report.json")))
    rows = {}
    for line in open(os.path.join(run, "trials.jsonl"), encoding="utf-8"):
        line = line.strip()
        if line.endswith("}"):
            r = json.loads(line)
            rows[r["trialKey"]] = r
    return run, rep, list(rows.values())

def summarize(pat, key):
    got = load_run(pat)
    if not got:
        return None
    run, rep, trials = got
    comp = [t for t in trials if t.get("status") == "completed" and t.get("taskKind") == "base"]
    text = [t for t in comp if not questions.get(t["questionId"], False)]
    image = [t for t in comp if questions.get(t["questionId"], False)]
    def acc(ts):
        return round(sum(1 for t in ts if t.get("score") == 1) / len(ts), 4) if ts else None
    return {
        "model": key,
        "runDir": run,
        "coverage": rep["coverage"],
        "overallAccuracy": rep["layer1"]["overallAccuracy"],
        "byQuestionType": rep["layer1"]["byQuestionType"],
        "byKnowledgePoint": rep["layer1"]["byKnowledgePoint"],
        "textAccuracy": acc(text), "textCount": len(text),
        "imageAccuracy": acc(image), "imageCount": len(image),
        "formatComplianceRate": rep["layer3"]["formatComplianceRate"],
        "formatFailCount": sum(1 for t in comp if t.get("formatCompliant") is False),
        "layer2": rep["layer2"],
    }

out = {
    "sensenova": summarize(W + "/runs/sensenova/01-full-v4/run-*", "SenseNova-Loop-9B-AWQ"),
    "gemma4": summarize(W + "/runs/gemma4/01-full-v2/run-*", "Gemma 4 12B IT (QAT W4A16)"),
}
json.dump(out, open(W + "/off_metrics.json", "w"), ensure_ascii=False, indent=2)

lines = ["# EduBench thinking-off 结果（批次 01-full）", ""]
for k, v in out.items():
    if not v:
        continue
    c = v["coverage"]
    lines += [
        f"## {v['model']}", "",
        f"- Run: `{v['runDir']}`",
        f"- 覆盖: planned {c['planned']} / completed {c['completed']} / errored {c['errored']} / complete {c['complete']}",
        f"- 总体准确率: {v['overallAccuracy']:.4f}",
        f"- 纯文本题: {v['textAccuracy']} ({v['textCount']} 题)；含图题: {v['imageAccuracy']} ({v['imageCount']} 题)",
        f"- 单选: {v['byQuestionType']['single_choice']['accuracy']:.4f} ({v['byQuestionType']['single_choice']['completed']})；"
        f"多选: {v['byQuestionType']['multiple_choice']['accuracy']:.4f} ({v['byQuestionType']['multiple_choice']['completed']})",
        f"- 格式遵循率: {v['formatComplianceRate']:.4f}（格式失败 {v['formatFailCount']}）",
        f"- 平均总 Token: {v['layer2']['overallAvgTotalTokens']:.1f}；平均输出: {v['layer2']['overallAvgOutputTokens']:.1f}",
        f"- 上报 reasoning tokens: {v['layer2']['reportedReasoningTokens']}",
        "",
    ]
open(W + "/FINAL_OFF_SUMMARY.md", "w").write("\n".join(lines))
print("summary written")
