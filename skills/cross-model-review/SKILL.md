---
name: cross-model-review
description: 双模型并行交叉代码审查：拉起独立的只读 Neon 与 Astra 审阅者对当前工作区变更进行多视角审计并合并报告。
---

# Cross-Model Code Review

适用于已完成代码改动、希望通过异构模型互补视角发现盲区与隐藏缺陷的场景。

## 执行步骤

1. 了解当前工作区改动范围与背景，必要时更新 `lila_whiteboard_update`。
2. 先调用 `lila_list_profiles` 确认可用模型，再调用 `lila_parallel_agents` 并行拉起两个 `fresh` + `read-only` 审阅者（均可通过 `lila_git_diff` 只读获取完整工作区变更）：
   - `runtime="agy"`（`title="架构审阅"`）：聚焦设计合理性、模块边界、数据流一致性与长期可维护性。
   - `runtime="codex"`（`title="质量审阅"`）：聚焦逻辑 Bug、空值/并发边界、安全隐患、性能退化与测试覆盖。
3. 合并去重双方意见，按严重级别（Blocker / Major / Minor / Suggestion）写入 `code-review.md`，并通过 `lila_request_human_review` 呈现给人类决定是否自动修复。
