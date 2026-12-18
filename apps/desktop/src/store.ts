import { batch, setColorScheme, signal } from "nsh";
import { LilaHost } from "lila-code-native";
import { toast } from "nsh-longbridge";
import { api, CORE_PORT, CORE_TOKEN, startEventLoop } from "./api";
import type {
  AccessLevel,
  AgentProfile,
  ArtifactDiffResponse,
  ArtifactSummary,
  ArtifactVersion,
  EventEnvelope,
  GateStatus,
  GitDiffResponse,
  HumanGate,
  LocalAgentStatus,
  ModelProviderView,
  Project,
  ProviderKind,
  ProviderTestResult,
  QuotaSnapshot,
  RuntimePathsResponse,
  SkillSummary,
  StreamEntry,
  Task,
  UsageRange,
  UsageSummary,
  WorkerSession,
  WorkerStatus,
} from "./types";

export type AppMode = "workspace" | "settings";
export type SettingsTab = "models" | "usage" | "skills" | "appearance";
export type RightTab = "artifacts" | "diff" | "whiteboard";
export type ThemeChoice = "system" | "light" | "dark";

let entryCounter = 1;
const nextEntryId = () => `e-${entryCounter++}`;

export const appMode = signal<AppMode>("workspace");
export const settingsTab = signal<SettingsTab>("models");
export const sidebarOpen = signal<boolean>(true);
export const rightPaneOpen = signal<boolean>(false);
export const rightTab = signal<RightTab>("artifacts");
export const themeChoice = signal<ThemeChoice>("dark");
export const showThoughts = signal<boolean>(false);

export const coreConnected = signal<boolean>(false);
export const coreBootNote = signal<string>("正在启动本地 Core…");
export const latestSeq = signal<number>(0);

export const projects = signal<Project[]>([]);
export const selectedProjectId = signal<string | null>(null);
export const tasks = signal<Task[]>([]);
export const selectedTaskId = signal<string | null>(null);

export const workers = signal<WorkerSession[]>([]);
export const selectedWorkerId = signal<string | null>(null);
export const workerStreams = signal<Record<string, StreamEntry[]>>({});

export const artifacts = signal<ArtifactSummary[]>([]);
export const selectedArtifactName = signal<string | null>(null);
export const selectedArtifactVersion = signal<ArtifactVersion | null>(null);
export const selectedArtifactDiff = signal<ArtifactDiffResponse | null>(null);
export const showArtifactDiff = signal<boolean>(false);
export const gitDiff = signal<GitDiffResponse | null>(null);

export const gates = signal<HumanGate[]>([]);
export const skills = signal<SkillSummary[]>([]);
export const mcpTools = signal<Array<{ name: string; description: string }>>([]);

export const profiles = signal<AgentProfile[]>([]);
export const providers = signal<ModelProviderView[]>([]);
export const providerTestResults = signal<Record<string, ProviderTestResult>>({});
export const localAgents = signal<LocalAgentStatus[]>([]);
export const localAgentsLoading = signal<boolean>(false);
export const runtimePaths = signal<RuntimePathsResponse | null>(null);

export const quota = signal<QuotaSnapshot | null>(null);
export const quotaLoading = signal<boolean>(false);
export const usageRange = signal<UsageRange>("days7");
export const usageSummary = signal<UsageSummary | null>(null);

export const selectedComposerProfileId = signal<string>("neon-architect");
export const attachedSkill = signal<string | null>(null);

let stopWs: (() => void) | null = null;

export function applyThemeChoice(choice: ThemeChoice) {
  themeChoice.set(choice);
  setColorScheme(choice);
}

export async function bootApp() {
  setColorScheme(themeChoice());
  coreBootNote.set("正在检查本地 lila-core 服务…");

  const bootRes = LilaHost.ensureCore(CORE_PORT, CORE_TOKEN);
  if (bootRes.startsWith("error:")) {
    coreBootNote.set(bootRes.slice(6));
    toast(bootRes.slice(6));
  } else {
    coreBootNote.set(bootRes === "started" ? "已自动启动本地 Core" : "已连接本地 Core");
  }

  await refreshBootstrap();

  if (stopWs) stopWs();
  stopWs = startEventLoop(
    () => latestSeq(),
    () => {
      coreConnected.set(true);
      coreBootNote.set("Core 在线");
      void refreshBootstrap();
    },
    (reason) => {
      coreConnected.set(false);
      coreBootNote.set(`离线 · ${reason}`);
    },
    (env) => handleCoreEvent(env),
  );
}

export async function refreshBootstrap() {
  try {
    const [projs, tsks, profs, provs, sks, gts, paths, toolsResp] = await Promise.all([
      api.listProjects(),
      api.listTasks(),
      api.listProfiles(),
      api.listProviders(),
      api.listSkills(),
      api.listGates(undefined, false),
      api.getRuntimePaths().catch(() => null),
      api.listMcpTools().catch(() => ({ tools: [] })),
    ]);

    batch(() => {
      coreConnected.set(true);
      projects.set(projs);
      tasks.set(tsks);
      profiles.set(profs);
      providers.set(provs);
      skills.set(sks);
      gates.set(gts);
      if (paths) runtimePaths.set(paths);
      mcpTools.set(toolsResp.tools);

      if (!selectedProjectId() && projs.length > 0) {
        selectedProjectId.set(projs[0].id);
      }
      if (!selectedTaskId() && tsks.length > 0) {
        selectedTaskId.set(tsks[0].id);
      }
      if (profs.length > 0 && !profs.some((p) => p.id === selectedComposerProfileId())) {
        selectedComposerProfileId.set(profs[0].id);
      }
    });

    const tid = selectedTaskId();
    if (tid) {
      await loadTaskDetails(tid);
    }

    // Background-load slower external probes (quota, local agents, usage)
    void refreshQuota(false);
    void refreshLocalAgents(false);
    void refreshUsage(usageRange());
  } catch (err) {
    coreConnected.set(false);
    coreBootNote.set(err instanceof Error ? err.message : String(err));
  }
}

export async function loadTaskDetails(taskId: string) {
  try {
    const [ws, arts, gts, diff] = await Promise.all([
      api.listWorkers(taskId),
      api.listArtifacts(taskId),
      api.listGates(undefined, false),
      api.taskGitDiff(taskId).catch(() => null),
    ]);

    if (selectedTaskId() !== taskId) return;

    batch(() => {
      workers.set(ws);
      artifacts.set(arts);
      gates.set(gts);
      gitDiff.set(diff);

      const curWid = selectedWorkerId();
      if (!curWid || !ws.some((w) => w.id === curWid)) {
        selectedWorkerId.set(ws.length > 0 ? ws[0].id : null);
      }
    });

    const curArt = selectedArtifactName();
    const target =
      (curArt && arts.find((a) => a.name === curArt)) ?? (arts.length > 0 ? arts[0] : null);
    if (target) {
      await selectArtifact(taskId, target.name, target.latest_version);
    } else {
      batch(() => {
        selectedArtifactName.set(null);
        selectedArtifactVersion.set(null);
        selectedArtifactDiff.set(null);
      });
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function selectArtifact(taskId: string, name: string, latestVersion: number) {
  selectedArtifactName.set(name);
  try {
    const ver = await api.readArtifact(taskId, name);
    const diff =
      latestVersion > 1
        ? await api.diffArtifact(taskId, name, latestVersion - 1, latestVersion).catch(() => null)
        : null;
    batch(() => {
      selectedArtifactVersion.set(ver);
      selectedArtifactDiff.set(diff);
    });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function refreshQuota(force: boolean) {
  quotaLoading.set(true);
  try {
    const snap = await api.getQuota(force);
    quota.set(snap);
  } catch {
    // ignore transient quota failure
  } finally {
    quotaLoading.set(false);
  }
}

export async function refreshLocalAgents(force: boolean) {
  localAgentsLoading.set(true);
  try {
    const list = await api.listLocalAgents(force);
    localAgents.set(list);
  } catch {
    // ignore
  } finally {
    localAgentsLoading.set(false);
  }
}

export async function refreshUsage(range: UsageRange) {
  usageRange.set(range);
  try {
    const summary = await api.getUsage(range);
    usageSummary.set(summary);
  } catch {
    // ignore
  }
}

export async function pickAndAddProject(): Promise<Project | null> {
  const folder = LilaHost.pickFolder();
  if (!folder) return null;
  return addProjectPath(folder);
}

export async function addDefaultRepoProject(): Promise<Project | null> {
  const path = LilaHost.defaultRepoPath();
  if (!path) return null;
  return addProjectPath(path);
}

export async function addProjectPath(rootPath: string): Promise<Project | null> {
  try {
    const proj = await api.createProject(rootPath);
    projects.set([proj, ...projects().filter((p) => p.id !== proj.id)]);
    selectedProjectId.set(proj.id);
    const sks = await api.listSkills(proj.id).catch(() => skills());
    skills.set(sks);
    toast(`已关联仓库 ${proj.name}`);
    return proj;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function createNewTask(title: string, projectId?: string): Promise<Task | null> {
  let pid = projectId ?? selectedProjectId() ?? projects()[0]?.id;
  if (!pid) {
    const created = await addDefaultRepoProject();
    if (!created) return null;
    pid = created.id;
  }
  try {
    const t = await api.createTask(pid, title.trim() || "新协作任务", attachedSkill() ?? undefined);
    batch(() => {
      tasks.set([t, ...tasks()]);
      selectedTaskId.set(t.id);
      workers.set([]);
      selectedWorkerId.set(null);
      appMode.set("workspace");
    });
    await loadTaskDetails(t.id);
    return t;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function ensureAndSendPrompt(rawPrompt: string, steer = false) {
  const text = rawPrompt.trim();
  if (!text) return;

  let tid = selectedTaskId();
  if (!tid) {
    const autoTitle = text.replace(/^\/\S+\s*/, "").slice(0, 28) || "新协作任务";
    const created = await createNewTask(autoTitle);
    if (!created) return;
    tid = created.id;
  }

  const skillPrefix = attachedSkill() ? `/${attachedSkill()} ` : "";
  const fullPrompt = `${skillPrefix}${text}`;
  attachedSkill.set(null);

  let wid = selectedWorkerId();
  const desiredProfile = selectedComposerProfileId();
  const currentWorker = wid ? workers().find((w) => w.id === wid) : undefined;

  // Auto-spawn a worker for the chosen profile if none active or user switched profile before first message
  if (!currentWorker || (currentWorker.profile_id !== desiredProfile && !steer)) {
    const matchingExisting = workers().find(
      (w) => w.profile_id === desiredProfile && w.status !== "closed" && w.status !== "failed",
    );
    if (matchingExisting) {
      wid = matchingExisting.id;
      selectedWorkerId.set(wid);
    } else {
      try {
        const spawned = await api.spawnWorker(tid, desiredProfile);
        workers.set([...workers(), spawned]);
        wid = spawned.id;
        selectedWorkerId.set(wid);
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err));
        return;
      }
    }
  }

  if (!wid) return;

  // Optimistically show user message
  const map = { ...workerStreams() };
  const list = [...(map[wid] ?? [])];
  list.push({ id: nextEntryId(), role: "user", text: fullPrompt, isThought: false, isTool: false });
  map[wid] = list;
  workerStreams.set(map);

  try {
    await api.sendPrompt(wid, fullPrompt, steer);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function interruptActiveWorker() {
  const wid = selectedWorkerId();
  if (!wid) return;
  try {
    await api.interruptWorker(wid);
    toast("已发送停止信号");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function resolveHumanGate(
  gate: HumanGate,
  status: GateStatus,
  option: string,
  comment?: string,
) {
  try {
    await api.resolveGate(gate.id, gate.version, status, option, comment);
    toast(status === "approved" ? "已批准继续" : "已打回");
    const tid = selectedTaskId();
    if (tid) await loadTaskDetails(tid);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function addModelProvider(input: {
  name: string;
  kind: ProviderKind;
  base_url?: string;
  api_key: string;
  default_model: string;
}): Promise<boolean> {
  try {
    const created = await api.createProvider(input);
    const [provs, profs] = await Promise.all([api.listProviders(), api.listProfiles()]);
    batch(() => {
      providers.set(provs);
      profiles.set(profs);
    });
    toast(`已添加服务商 ${created.name}`);
    return true;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export async function removeModelProvider(id: string) {
  try {
    await api.deleteProvider(id);
    const [provs, profs] = await Promise.all([api.listProviders(), api.listProfiles()]);
    batch(() => {
      providers.set(provs);
      profiles.set(profs);
    });
    toast("已删除模型服务商");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function testModelProvider(id: string) {
  try {
    const res = await api.testProvider(id);
    providerTestResults.set({ ...providerTestResults(), [id]: res });
    toast(res.ok ? `测试成功 · ${res.latency_ms} ms` : res.message);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function saveProfile(profile: {
  id: string;
  display_name: string;
  runtime: "agy" | "codex" | "api-provider";
  provider_id?: string | null;
  model: string;
  default_access: AccessLevel;
  description: string;
}) {
  try {
    await api.upsertProfile(profile);
    profiles.set(await api.listProfiles());
    toast(`已保存角色 ${profile.display_name}`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function saveRuntimePaths(agyBin: string, codexBin: string) {
  try {
    const updated = await api.updateRuntimePaths(agyBin, codexBin);
    runtimePaths.set(updated);
    toast("已保存 CLI 路径，正在重新检测…");
    await Promise.all([refreshLocalAgents(true), refreshQuota(true)]);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

function handleCoreEvent(env: EventEnvelope) {
  if (env.seq > latestSeq()) {
    latestSeq.set(env.seq);
  }
  const p = env.payload;
  switch (p.type) {
    case "quota_updated": {
      if (p.snapshot) quota.set(p.snapshot as QuotaSnapshot);
      break;
    }
    case "worker_status_changed": {
      const wid = String(p.worker_id ?? "");
      const st = p.status as WorkerStatus;
      workers.set(
        workers().map((w) =>
          w.id === wid
            ? {
                ...w,
                status: st,
                native_session_id: (p.native_session_id as string | null) ?? w.native_session_id,
              }
            : w,
        ),
      );
      break;
    }
    case "worker_message_delta": {
      const wid = String(p.worker_id ?? "");
      const role = String(p.role ?? "assistant");
      const chunk = String(p.chunk ?? "");
      const isThought = Boolean(p.is_thought);
      const map = { ...workerStreams() };
      const list = [...(map[wid] ?? [])];
      const last = list[list.length - 1];
      if (last && last.role === role && last.isThought === isThought && !last.isTool) {
        list[list.length - 1] = { ...last, text: last.text + chunk };
      } else {
        list.push({ id: nextEntryId(), role, text: chunk, isThought, isTool: false });
      }
      map[wid] = list;
      workerStreams.set(map);
      break;
    }
    case "worker_tool_activity": {
      const wid = String(p.worker_id ?? "");
      const toolName = String(p.tool_name ?? "tool");
      const status = String(p.status ?? "");
      const map = { ...workerStreams() };
      const list = [...(map[wid] ?? [])];
      list.push({
        id: nextEntryId(),
        role: "tool",
        text: `${toolName} · ${status}`,
        isThought: false,
        isTool: true,
      });
      map[wid] = list;
      workerStreams.set(map);
      break;
    }
    case "worker_turn_completed": {
      const tid = selectedTaskId();
      if (tid) void loadTaskDetails(tid);
      void refreshUsage(usageRange());
      void refreshQuota(true);
      break;
    }
    case "worker_created":
    case "artifact_updated":
    case "gate_created":
    case "gate_resolved": {
      const tid = selectedTaskId();
      if (tid && String(p.task_id ?? "") === tid) {
        void loadTaskDetails(tid);
      }
      break;
    }
    case "task_created":
    case "task_updated": {
      void refreshBootstrap();
      break;
    }
  }
}
