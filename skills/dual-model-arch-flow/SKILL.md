---
name: dual-model-arch-flow
description: 双模型对抗架构研发流：由主控架构模型（如 Neon）输出方案，只读评审模型（如 Astra）审核挑刺，主控修订并经人类 Gate 确认后交给实施模型落地，最终并行双模型联合验收。
---

# Dual-Model Architecture & Delivery Flow

这是一个运行在 `lila-code` 多 Agent 编排底座上的标准协作 Skill。它不依赖任何硬编码界面流程，而是通过平台提供的 Lila MCP 工具完成跨模型协同与人机裁决。

## 角色约定（可通过 `lila_list_profiles` 查看实际配置）
- **Architect / Lead**：默认当前主控（推荐 `neon-architect`）
- **Plan Reviewer**：`astra-reviewer`（强制 `read-only`）
- **Builder**：`astra-builder`（`workspace` 写权限）
- **Dual Verifiers**：`neon-verifier`（`fresh` + `read-only`）与 `astra-verifier`（`fresh` + `read-only`）

## 执行步骤

1. **需求分析与初版方案（Design）**
   - 调研目标仓库代码与约束，使用 `lila_whiteboard_update` 记录任务目标与关键约束。
   - 使用 `lila_artifact_write(name="spec.md")` 写入清晰、可执行的初版架构与实施计划（v1）。

2. **对抗式方案审核（Plan Review）**
   - 调用 `lila_invoke_agent(profile="astra-reviewer", access_level="read-only", artifact_refs=["spec.md"], session_mode="fresh")`。
   - 要求评审者聚焦：架构漏洞、边界条件、并发/安全风险、与现有代码的冲突、可测试性缺口，并将结构化意见写入 `plan-review.md`。

3. **方案修订与人类拍板（Revise & Gate）**
   - 读取 `plan-review.md`，逐条评估审核意见：采纳合理建议、明确标注不同意之处与理由。
   - 使用 `lila_artifact_write(name="spec.md")` 写入修订版（v2），在 `change_summary` 中说明采纳与驳回要点。
   - 调用 `lila_request_human_review`，附上 `spec.md` 与 `plan-review.md` 以及分歧摘要，等待人类开发者确认或补充意见。若人类要求继续打磨，回到步骤 2/3。

4. **代码实施（Implement）**
   - 方案锁定后，调用 `lila_invoke_agent(profile="astra-builder", access_level="workspace", artifact_refs=["spec.md"], session_mode="fresh")`。
   - 要求实施者严格按定稿 `spec.md` 编写代码、补充测试并执行验证命令，汇报变更摘要与测试结果。

5. **双模型并行联合验收（Dual Verify）**
   - 调用 `lila_parallel_agents` 同时拉起：
     - `neon-verifier`（`fresh`, `read-only`）：对照 `spec.md` 与当前 `git diff`，重点核查架构一致性、需求覆盖度与是否存在偏离。
     - `astra-verifier`（`fresh`, `read-only`）：对照当前 `git diff` 与测试输出，重点核查代码质量、边界 Bug、错误处理与回归风险。
   - 汇总双方结论写入 `acceptance.md`。如发现阻断级问题，向人类汇报并可打回 `astra-builder` 修复后复验。
