// Native shell fixture. Never launch a daemon, probe accounts or contact a model.
import { mount } from "nsh";
import { api } from "../src/api";
import { Shell } from "../src/Shell";
import {
  coreConnected,
  gates,
  localAgents,
  projects,
  roles,
  selectedProjectId,
  selectedTaskId,
  tasks,
} from "../src/store";
import type { HumanGate, Task, TranscriptEntry } from "../src/types";

const project = {
  id: "project",
  chat_id: "chat",
  name: "示例项目",
  members: ["1", "2"],
  root_path: "/demo",
  managed: false,
  overview: false,
  is_git_repo: true,
  branch: "main",
  default_lead_profile: "0",
  created_at: "",
  updated_at: "",
};

const initialTasks: Task[] = [
  {
    id: "chat",
    project_id: "project",
    title: project.name,
    kind: "main_chat",
    status: "active",
    workspace_path: "/demo",
    branch: "main",
    created_at: "",
    updated_at: "",
    whiteboard: { decisions: [], open_questions: [] },
  },
  {
    id: "sub-1",
    project_id: "project",
    title: "审批卡片精修",
    kind: "subtask",
    parent_task_id: "chat",
    status: "waiting_human",
    workspace_path: "/demo",
    branch: "main",
    created_at: "",
    updated_at: "",
    whiteboard: {
      goal: "统一消息流与审阅抽屉的审批操作",
      decisions: ["文档在抽屉内保持只读"],
      open_questions: [],
    },
  },
];

const initialRoles = [
  {
    id: "0",
    name: "Lila",
    prompt: "整理当前对话并协调成员。",
    model: { runtime: "codex" as const, model: "gpt-5.4", effort: "high", service_tier: null, provider_id: null },
    revision: 1,
    lead: true,
    max_access: "workspace" as const,
  },
  {
    id: "1",
    name: "工程师",
    prompt: "实现改动并运行测试。",
    model: { runtime: "codex" as const, model: "gpt-5.4", effort: "high", service_tier: null, provider_id: null },
    revision: 1,
    lead: false,
    max_access: "workspace" as const,
  },
  {
    id: "2",
    name: "审查员",
    prompt: "按严重程度审查问题。",
    model: { runtime: "agy" as const, model: "gemini-3-pro", effort: "high", service_tier: null, provider_id: null },
    revision: 1,
    lead: false,
    max_access: "read-only" as const,
  },
];

const initialGates: HumanGate[] = [
  {
    id: "gate-1",
    task_id: "sub-1",
    worker_id: "w-1",
    kind: "human_review",
    title: "审阅架构方案 v1",
    summary: "请确认只读审阅与统一审批交互方案。",
    artifact_refs: ["spec.md"],
    metadata: { artifact_versions: { "spec.md": 1 } },
    options: ["Approve", "Revise", "Reject"],
    status: "pending",
    version: 1,
    created_at: "",
  },
];

projects.set([project]);
tasks.set(initialTasks);
roles.set(initialRoles);
gates.set(initialGates);
localAgents.set([
  {
    runtime: "codex",
    display_name: "Codex",
    binary_path: "codex",
    installed: true,
    available: true,
    version: "0.99",
    plan_label: "Plus",
    models: [{ id: "gpt-5.4", display_name: "GPT-5.4", supported_efforts: ["low", "medium", "high"], default_effort: "high", supports_fast: true }],
    install_hint: "",
    checked_at: "",
  },
]);
selectedProjectId.set(project.id);
selectedTaskId.set(project.chat_id);
coreConnected.set(true);

api.workspace = async () => ({
  projects: projects(),
  roles: roles(),
  tasks: tasks(),
  failures: {},
  relays: {},
  activity: {},
  queues: {},
  pending_gates: gates().filter((g) => g.status === "pending"),
});
api.listSkills = async () => [
  { name: "dual-model-arch-flow", description: "双模型架构与评审编排", scope: "built_in", path: "/skills/dual-model-arch-flow/SKILL.md" },
];
api.listArtifacts = async (id) =>
  id === "sub-1"
    ? [{ id: "a-1", task_id: "sub-1", name: "spec.md", latest_version: 2, latest_author: "Lila", updated_at: "" }]
    : [];
api.listArtifactVersions = async () => [
  { version: 2, author: "Lila", change_summary: "补充细节", created_at: "" },
  { version: 1, author: "Lila", change_summary: "初稿", created_at: "" },
];
api.readArtifact = async (_tid, name, ver) => ({
  id: `v-${ver ?? 2}`,
  artifact_id: "a-1",
  version: ver ?? 2,
  content: `# ${name} v${ver ?? 2}\n\n只读方案正文。`,
  author: "Lila",
  created_at: "",
});
api.diffArtifact = async (_tid, name, from, to) => ({
  name,
  from_version: from,
  to_version: to,
  unified_diff: `--- ${name}@v${from}\n+++ ${name}@v${to}\n@@ -1 +1,2 @@\n # ${name}\n+补充细节\n`,
});
api.listGates = async () => gates();
api.resolveGate = async (gateId, _ver, status, option, comment) => {
  const next = gates().map((g) =>
    g.id === gateId
      ? { ...g, status, decision_option: option ?? null, decision_comment: comment ?? null, version: g.version + 1 }
      : g,
  );
  gates.set(next);
  return next.find((g) => g.id === gateId)!;
};
api.listWorkers = async (id) =>
  id === "sub-1"
    ? [
        {
          id: "w-1",
          task_id: id,
          profile_id: "chat:0",
          runtime: "codex",
          model: "gpt-5.4",
          access_level: "workspace",
          status: "idle",
          title: "Lila",
          created_at: "",
          updated_at: "",
        },
      ]
    : [];
api.getTaskTranscript = async (id): Promise<TranscriptEntry[]> =>
  id === "sub-1"
    ? [
        { id: "m-1", worker_id: "w-1", role: "user", seq: 1, text: "检查审批卡片结构", is_tool: false, is_error: false, is_thought: false },
        { id: "m-2", worker_id: "w-1", role: "tool", seq: 2, text: "read_file · completed", tool_detail: "GateCard.tsx", is_tool: true, is_error: false, is_thought: false },
        { id: "m-3", worker_id: "w-1", role: "assistant", seq: 3, text: "已梳理完成，请确认方案。", is_tool: false, is_error: false, is_thought: false },
        { id: "m-4", worker_id: "w-1", role: "user", seq: 4, text: "顺便检查暗色主题阴影", is_tool: false, is_error: false, is_thought: false },
      ]
    : [];
api.listQueue = async () => [];
api.getContextUsage = async () => ({ used_tokens: 12000, max_tokens: 400000, ratio: 0.03, model: "gpt-5.4" });
api.listTaskFiles = async () => [{ path: "src/Shell.tsx", name: "Shell.tsx", dir: "src" }];
api.taskGitDiff = async (id) => ({
  branch: "main",
  status_short: id === "sub-1" ? " M src/Shell.tsx\n" : "",
  unified_diff:
    id === "sub-1"
      ? "diff --git a/src/Shell.tsx b/src/Shell.tsx\n--- a/src/Shell.tsx\n+++ b/src/Shell.tsx\n@@ -1 +1,2 @@\n const a = 1;\n+const b = 2;\n"
      : "",
});
api.search = async () => [["sub-1", "检查审批卡片结构"]];
api.spawnSubtask = async (parentId, body) => {
  const created: Task = {
    id: "sub-new",
    project_id: "project",
    title: body.title ?? "拆出的任务",
    kind: "subtask",
    parent_task_id: parentId,
    status: "active",
    workspace_path: "/demo",
    branch: "main",
    created_at: "",
    updated_at: "",
    whiteboard: { goal: body.goal ?? null, decisions: [], open_questions: [] },
  };
  tasks.set([created, ...tasks()]);
  return created;
};

mount(() => <Shell />);
