# Granite-4.1-8B Off v21 Token 消耗与效率

沿用已封卷的 10,000 道正式评测（`granite-41-8b-off-v3-full-test10k-02`）与独立补测（`granite-41-8b-off-v3-retest-01`）。模型为 Granite-4.1-8B Q4_K_M，Thinking Off、No Shuffle，后端 llama.cpp `b11669`。本补充仅新增 Token 效率统计，不改变任何已发布报告与成绩。 [原评测报告](granite-4-1-8b-off-v21.md)

## 初次评测与补测分列

| 指标 | 初测 | 补测 | 总计 |
| --- | ---: | ---: | ---: |
| 总输出 Token 数 | 4,266,451 | 233,506 | 4,499,956 |
| 平均每题输出 Token 数 | 426.65 | 1,768.98 | 450.00 |
| 每道正确作答对应的平均生成 Token 成本 | 654.36 | 5,559.67 | 681.71 |
| `token_events` 运行时记录覆盖率 | 99.65% | 98.05% | 99.63% |

初测按 10,000 道原题计，补测按 132 道补测题计，总计按 10,000 道原题计。每道正确作答的成本以该范围内全部输出 Token（含答错与异常作答）为分子：初测 6,520 道正确、补测 42 道、合并 6,601 道。

## 计数口径与覆盖率

- 输出 Token 取客户端 `stream_meta.token_events`，即 OpenAI 兼容 SSE 的增量计数；归档响应未提供有效的 `usage` 对象（`usage_present` 均为 false），故不使用 `usage.completion_tokens`。 [原机器可读成绩](granite-4-1-8b-off-v21-metrics.json)
- 全量事件日志随评测实例释放未归档，三列总量与覆盖率为**分层外推估算（estimated）**：以异常题导出中可核对的实测请求为基准，按正常作答路径与异常恢复路径的漏写率分层外推。覆盖率分母为各范围的物理请求数（初测 10,007、补测 133、总计 10,140）。
- 初测与补测总量相加为 4,499,957，与总计栏 4,499,956 相差 1 Token，为归档记录的取整差；总计栏与平均每题 450.00、每道正确作答 681.71 自洽，JSON 保留三栏原值。
- 可直接复核的实测部分：初测 254 道异常题的 261 次真实请求中 236 次留有 `token_events`，合计 940,312 Token，其中 finish=stop 157 次 94,859、finish=length 79 次 845,453；缺失 25 次按同批 stop 响应 0.631387 Token/字符补估 16,546，异常题合计 956,858 Token。该 79 次截断与已发布 `generation_truncations: 79` 一致。
- `token_events` 属事后计量，不进入请求体、不参与采样与 `analyzeCompletionV21` 解析，与异常判定正交。补测全为难恢复题目，异常恢复路径占比 19.55%，故覆盖率低于初测。

## 归档指纹

[机器可读 Token 统计及口径](granite-4-1-8b-off-v21-token-efficiency.json) · [交付文件 SHA-256](granite-4-1-8b-off-v21-token-efficiency.sha256)
