// Native shell fixture. Never launch a daemon, probe accounts or contact a model.
import { mount } from "nsh";
import { Shell } from "../src/Shell";
import {
  coreConnected,
  projects,
  roles,
  selectedProjectId,
  selectedTaskId,
  spaces,
  tasks,
} from "../src/store";
import { api } from "../src/api";

spaces.set([
  { id: "work", name: "工作空间" },
  { id: "personal", name: "个人生活" },
]);
const project = {
  id: "project",
  chat_id: "chat",
  name: "示例项目",
  members: ["1", "2"],
  root_path: "/demo",
  managed: false,
  overview: false,
  default_lead_profile: "0",
  created_at: "",
  updated_at: "",
};
projects.set([
  { ...project, id: "overview", chat_id: "summary", overview: true, name: "空间概览", members: [] },
  project,
]);
selectedProjectId.set(project.id);
selectedTaskId.set(project.chat_id);
tasks.set(
  [
    { id: "chat", project_id: "project", title: project.name },
    { id: "old", project_id: "project", title: "原有话题" },
    { id: "summary", project_id: "overview", title: "空间概览" },
  ].map((task) => ({
    ...task,
    status: "active" as const,
    workspace_path: "/demo",
    created_at: "",
    updated_at: "",
    whiteboard: { decisions: [], open_questions: [] },
  })),
);
roles.set(
  ["Lila", "工程师", "审查员"].map((name, i) => ({
    name,
    id: String(i),
    prompt: "描述",
    model: {
      runtime: "codex",
      model: "GPT",
      effort: "high",
      service_tier: null,
      provider_id: null,
    },
    revision: 1,
    lead: i === 0,
  })),
);
coreConnected.set(true);
api.listSkills = api.listArtifacts = api.listGates = async () => [];
api.listWorkers = async (id) =>
  id === "old"
    ? [
        {
          id: "worker",
          task_id: id,
          profile_id: "0",
          runtime: "codex",
          model: "GPT",
          access_level: "read-only",
          status: "completed",
          title: "Lila",
          created_at: "",
          updated_at: "",
        },
      ]
    : [];
api.getTaskTranscript = async (id) =>
  id === "old"
    ? [
        {
          id: "message",
          worker_id: "worker",
          role: "user",
          seq: 1,
          text: "检查项目结构",
          is_tool: false,
          is_error: false,
          is_thought: false,
        },
      ]
    : [];
const work = { projects: projects(), tasks: tasks(), roles: roles() };
api.snapshot = async (id) => ({
  failures: {},
  relays: {},
  activity: {},
  ...(id === "personal"
    ? {
        projects: [{ ...work.projects[0], id: "personal-overview", chat_id: "personal-summary" }],
        tasks: [{ ...work.tasks[2], id: "personal-summary", project_id: "personal-overview" }],
        roles: [{ ...work.roles[0], model: null }],
      }
    : work),
});
api.taskGitDiff = async () => ({ branch: "main", status_short: "", unified_diff: "" });
mount(() => <Shell />);
