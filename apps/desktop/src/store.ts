import { batch, Clipboard, computed, Notifications, setColorScheme, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { LilaHost } from "lila-code-native";
import { toast } from "nsh-longbridge";
import { api, CORE_PORT, setCoreToken, startEventLoop } from "./api";
import type {
  AccessLevel,
  AgentProfile,
  ArtifactDiffResponse,
  ArtifactSummary,
  ArtifactVersion,
  ArtifactVersionSummary,
  EventEnvelope,
  GateStatus,
  GitDiffResponse,
  HumanGate,
  LocalAgentStatus,
  ModelFamily,
  ModelOption,
  ModelProviderView,
  Project,
  ProviderKind,
  ProviderTestResult,
  QuotaSnapshot,
  RuntimePathsResponse,
  SkillContentResponse,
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
export const inspectorWidth = signal<number>(380);
export const commandPaletteOpen = signal<boolean>(false);
export const themeChoice = signal<ThemeChoice>("system");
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
export const selectedArtifactVersions = signal<ArtifactVersionSummary[]>([]);
export const artifactCompareFrom = signal<number | null>(null);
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

export const selectedModelKey = signal<string>("");
export const selectedEffort = signal<string>("high");
export const selectedFastMode = signal<boolean>(false);
export const selectedAccessLevel = signal<AccessLevel>("workspace");
export const attachedSkill = signal<string | null>(null);

const EFFORT_RANK: Record<string, number> = {
  low: 0,
  medium: 1,
  high: 2,
  xhigh: 3,
  max: 4,
  ultra: 5,
};

export function sortEfforts(list: string[]): string[] {
  const unique = Array.from(new Set(list.map((e) => e.toLowerCase())));
  return unique.sort((a, b) => (EFFORT_RANK[a] ?? 99) - (EFFORT_RANK[b] ?? 99));
}

export function formatEffortShort(effort: string): string {
  switch (effort.toLowerCase()) {
    case "low":
      return "低";
    case "medium":
      return "中";
    case "high":
      return "高";
    case "xhigh":
      return "极高";
    case "max":
      return "最强";
    case "ultra":
      return "极限";
    default:
      return effort;
  }
}

export function formatEffortBadge(effort: string): string {
  switch (effort.toLowerCase()) {
    case "low":
      return "Low";
    case "medium":
      return "Med";
    case "high":
      return "High";
    case "xhigh":
      return "XHigh";
    case "max":
      return "Max";
    case "ultra":
      return "Ultra";
    default:
      return effort;
  }
}

export function formatEffortDescription(effort: string): string {
  switch (effort.toLowerCase()) {
    case "low":
      return "Low · 快速轻量";
    case "medium":
      return "Medium · 速度与深度均衡";
    case "high":
      return "High · 深度推理";
    case "xhigh":
      return "XHigh · 超深推理";
    case "max":
      return "Max · 最大深度";
    case "ultra":
      return "Ultra · 极限推理与自主拆解";
    default:
      return effort;
  }
}

const AGY_EFFORT_RE = /^(.*?)\s*\((Low|Medium|High|XHigh|Max|Ultra)\)\s*$/i;

export const modelFamilies = computed<ModelFamily[]>(() => {
  const out: ModelFamily[] = [];
  for (const agent of localAgents()) {
    if (!agent.available) continue;
    if (agent.runtime === "agy") {
      const grouped = new Map<string, ModelFamily>();
      for (const m of agent.models) {
        const display = m.display_name || m.id;
        const match = display.match(AGY_EFFORT_RE);
        if (match) {
          const baseName = match[1].trim();
          const effort = match[2].toLowerCase();
          const familyKey = `agy:${baseName}`;
          let fam = grouped.get(familyKey);
          if (!fam) {
            fam = {
              key: familyKey,
              runtime: "agy",
              displayName: baseName,
              description: null,
              groupLabel: "Antigravity",
              providerId: null,
              efforts: [],
              defaultEffort: null,
              effortToModelId: {},
              baseModelId: m.id,
              supportsFast: false,
              fastServiceTier: null,
            };
            grouped.set(familyKey, fam);
            out.push(fam);
          }
          fam.effortToModelId[effort] = m.id;
          fam.efforts.push(effort);
        } else {
          out.push({
            key: `agy:${m.id}`,
            runtime: "agy",
            displayName: display,
            description: m.description ?? null,
            groupLabel: "Antigravity",
            providerId: null,
            efforts: [],
            defaultEffort: null,
            effortToModelId: {},
            baseModelId: m.id,
            supportsFast: false,
            fastServiceTier: null,
          });
        }
      }
      for (const fam of grouped.values()) {
        fam.efforts = sortEfforts(fam.efforts);
        fam.defaultEffort = fam.efforts.includes("high")
          ? "high"
          : fam.efforts.includes("medium")
            ? "medium"
            : (fam.efforts[0] ?? null);
        if (fam.defaultEffort && fam.effortToModelId[fam.defaultEffort]) {
          fam.baseModelId = fam.effortToModelId[fam.defaultEffort];
        }
      }
    } else if (agent.runtime === "codex") {
      for (const m of agent.models) {
        const efforts = sortEfforts(m.supported_efforts ?? []);
        const defaultEff =
          m.default_effort && efforts.includes(m.default_effort.toLowerCase())
            ? m.default_effort.toLowerCase()
            : efforts.includes("medium")
              ? "medium"
              : (efforts[0] ?? null);
        out.push({
          key: `codex:${m.id}`,
          runtime: "codex",
          displayName: m.display_name || m.id,
          description: m.description ?? null,
          groupLabel: "Codex",
          providerId: null,
          efforts,
          defaultEffort: defaultEff,
          effortToModelId: {},
          baseModelId: m.id,
          supportsFast: Boolean(m.supports_fast),
          fastServiceTier: m.fast_service_tier ?? (m.supports_fast ? "priority" : null),
        });
      }
    }
  }
  for (const prov of providers()) {
    if (!prov.enabled) continue;
    out.push({
      key: `api:${prov.id}:${prov.default_model}`,
      runtime: "api-provider",
      displayName: `${prov.name} · ${prov.default_model}`,
      description: prov.base_url || null,
      groupLabel: "API 服务商",
      providerId: prov.id,
      efforts: [],
      defaultEffort: null,
      effortToModelId: {},
      baseModelId: prov.default_model,
      supportsFast: false,
      fastServiceTier: null,
    });
  }
  return out;
});

function findFamilyByKeyOrModel(list: ModelFamily[], key: string): ModelFamily | null {
  if (!key) return list[0] ?? null;
  const direct = list.find((f) => f.key === key);
  if (direct) return direct;
  // Backward compatibility if a concrete model key like "agy:gemini-4-neon-high" was persisted
  const sep = key.indexOf(":");
  if (sep > 0) {
    const rt = key.slice(0, sep);
    const mid = key.slice(sep + 1);
    const byModel = list.find(
      (f) =>
        f.runtime === rt &&
        (f.baseModelId === mid || Object.values(f.effortToModelId).includes(mid)),
    );
    if (byModel) return byModel;
  }
  return list[0] ?? null;
}

export const selectedModelFamily = computed<ModelFamily | null>(() => {
  return findFamilyByKeyOrModel(modelFamilies(), selectedModelKey());
});

export const effectiveEffort = computed<string | null>(() => {
  const fam = selectedModelFamily();
  if (!fam || fam.efforts.length === 0) return null;
  const cur = selectedEffort().toLowerCase();
  if (fam.efforts.includes(cur)) return cur;
  // Pick closest rank if switching between models with different effort ladders
  const targetRank = EFFORT_RANK[cur] ?? 2;
  let best = fam.defaultEffort ?? fam.efforts[0];
  let bestDist = 999;
  for (const e of fam.efforts) {
    const d = Math.abs((EFFORT_RANK[e] ?? 2) - targetRank);
    if (d < bestDist) {
      bestDist = d;
      best = e;
    }
  }
  return best;
});

export const effectiveFastMode = computed<boolean>(() => {
  const fam = selectedModelFamily();
  return Boolean(fam?.supportsFast && selectedFastMode());
});

export const selectedModelOption = computed<ModelOption | null>(() => {
  const fam = selectedModelFamily();
  if (!fam) return null;
  const eff = effectiveEffort();
  const concreteModel =
    eff && fam.effortToModelId[eff] ? fam.effortToModelId[eff] : fam.baseModelId;
  const fast = effectiveFastMode();
  const serviceTier = fam.supportsFast
    ? fast
      ? (fam.fastServiceTier ?? "priority")
      : "default"
    : null;
  return {
    key: `${fam.runtime}:${concreteModel}`,
    familyKey: fam.key,
    runtime: fam.runtime,
    model: concreteModel,
    displayName: eff && fam.runtime === "agy" ? `${fam.displayName} (${formatEffortBadge(eff)})` : fam.displayName,
    baseDisplayName: fam.displayName,
    effort: eff,
    fastMode: fast,
    serviceTier,
    groupLabel: fam.groupLabel,
    providerId: fam.providerId ?? null,
  };
});

export const availableModels = computed<ModelOption[]>(() => {
  return modelFamilies().map((fam) => {
    const eff = fam.defaultEffort;
    const concreteModel =
      eff && fam.effortToModelId[eff] ? fam.effortToModelId[eff] : fam.baseModelId;
    return {
      key: fam.key,
      familyKey: fam.key,
      runtime: fam.runtime,
      model: concreteModel,
      displayName: fam.displayName,
      baseDisplayName: fam.displayName,
      effort: eff,
      fastMode: false,
      serviceTier: null,
      groupLabel: fam.groupLabel,
      providerId: fam.providerId ?? null,
    };
  });
});

function familyOwnsWorker(fam: ModelFamily, w: WorkerSession): boolean {
  if (w.runtime !== fam.runtime) return false;
  if (w.model === fam.baseModelId) return true;
  return Object.values(fam.effortToModelId).includes(w.model);
}

export function selectModelByKey(key: string) {
  const fam = findFamilyByKeyOrModel(modelFamilies(), key);
  const nextKey = fam?.key ?? key;
  selectedModelKey.set(nextKey);
  void Storage.setItem("lila.modelKey", nextKey).catch(() => {});
  if (fam) {
    // Keep current effort if supported; otherwise snap gracefully to family default
    if (fam.efforts.length > 0 && !fam.efforts.includes(selectedEffort().toLowerCase())) {
      const nextEff = fam.defaultEffort ?? fam.efforts[0];
      selectedEffort.set(nextEff);
      void Storage.setItem("lila.effort", nextEff).catch(() => {});
    }
    const existing = workers().find(
      (w) => familyOwnsWorker(fam, w) && w.status !== "closed" && w.status !== "failed",
    );
    if (existing) selectedWorkerId.set(existing.id);
  }
}

export function setReasoningEffort(effort: string) {
  const clean = effort.toLowerCase();
  selectedEffort.set(clean);
  void Storage.setItem("lila.effort", clean).catch(() => {});
}

export function setFastMode(enabled: boolean) {
  selectedFastMode.set(enabled);
  void Storage.setItem("lila.fastMode", enabled ? "1" : "0").catch(() => {});
}

export function selectWorker(worker: WorkerSession) {
  selectedWorkerId.set(worker.id);
  selectedAccessLevel.set(worker.access_level);
  const matching = modelFamilies().find((f) => familyOwnsWorker(f, worker));
  if (matching) {
    selectedModelKey.set(matching.key);
    for (const [eff, mid] of Object.entries(matching.effortToModelId)) {
      if (mid === worker.model) {
        selectedEffort.set(eff);
        break;
      }
    }
  }
}

let stopWs: (() => void) | null = null;

export function applyThemeChoice(choice: ThemeChoice) {
  themeChoice.set(choice);
  setColorScheme(choice);
  void Storage.setItem("lila.theme", choice).catch(() => {});
}

export async function copyToClipboard(text: string, label = "已复制到剪贴板") {
  try {
    await Clipboard.writeText(text);
    toast(label);
  } catch {
    toast("复制失败");
  }
}

function updateDockBadge(gateList: HumanGate[]) {
  const pendingCount = gateList.filter((g) => g.status === "pending").length;
  void Notifications.setBadge(pendingCount).catch(() => {});
}

async function notifyIfBackground(id: string, title: string, body: string, critical = false) {
  try {
    const win = Window.get("main");
    const focused = win?.state()?.focused ?? true;
    if (focused) return;
    win?.requestAttention({ critical });
    const perm = await Notifications.permission().catch(() => "unavailable");
    if (perm === "granted") {
      await Notifications.show({ id, title, body });
    }
  } catch {
    // Notifications unavailable in headless test runner
  }
}

export async function requestNotificationPermissionIfNeeded() {
  try {
    const perm = await Notifications.permission();
    if (perm === "default") {
      await Notifications.requestPermission();
    }
  } catch {
    // ignore in unsigned/headless runs
  }
}

export async function bootApp() {
  const [savedTheme, savedModel, savedEffort, savedFast] = await Promise.all([
    Storage.getItem("lila.theme").catch(() => null),
    Storage.getItem("lila.modelKey").catch(() => null),
    Storage.getItem("lila.effort").catch(() => null),
    Storage.getItem("lila.fastMode").catch(() => null),
  ]);
  if (savedTheme === "system" || savedTheme === "light" || savedTheme === "dark") {
    themeChoice.set(savedTheme);
  }
  if (savedModel) {
    selectedModelKey.set(savedModel);
  }
  if (savedEffort) {
    selectedEffort.set(savedEffort);
  }
  if (savedFast === "1") {
    selectedFastMode.set(true);
  }
  setColorScheme(themeChoice());
  coreBootNote.set("正在检查本地 lila-core 服务…");

  const token = LilaHost.getAuthToken();
  setCoreToken(token);

  const bootRes = LilaHost.ensureCore(CORE_PORT, token);
  if (bootRes.startsWith("error:")) {
    coreBootNote.set(bootRes.slice(6));
    toast(bootRes.slice(6));
  } else {
    coreBootNote.set(bootRes === "started" ? "已自动启动本地 Core" : "已连接本地 Core");
  }

  await refreshBootstrap();

  // Anchor WS stream at current health.latest_seq after initial transcript hydration
  // so old historical token chunks are not replayed twice over WebSocket.
  if (latestSeq() === 0) {
    const h = await api.health().catch(() => null);
    if (h && typeof h.latest_seq === "number") {
      latestSeq.set(h.latest_seq);
    }
  }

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
      updateDockBadge(gts);
      if (paths) runtimePaths.set(paths);
      mcpTools.set(toolsResp.tools);

      if (!selectedProjectId() && projs.length > 0) {
        selectedProjectId.set(projs[0].id);
      }
      if (!selectedTaskId() && tsks.length > 0) {
        selectedTaskId.set(tsks[0].id);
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
    const [ws, arts, gts, diff, transcript] = await Promise.all([
      api.listWorkers(taskId),
      api.listArtifacts(taskId),
      api.listGates(undefined, false),
      api.taskGitDiff(taskId).catch(() => null),
      api.getTaskTranscript(taskId).catch(() => []),
    ]);

    if (selectedTaskId() !== taskId) return;

    const hydratedByWorker: Record<string, StreamEntry[]> = {};
    let maxSeq = latestSeq();
    for (const item of transcript) {
      if (item.seq > maxSeq) maxSeq = item.seq;
      const arr = hydratedByWorker[item.worker_id] ?? [];
      arr.push({
        id: item.id,
        seq: item.seq,
        role: item.role,
        text: item.text,
        isThought: item.is_thought,
        isTool: item.is_tool,
        isError: item.is_error,
        toolDetail: item.tool_detail ?? null,
      });
      hydratedByWorker[item.worker_id] = arr;
    }

    batch(() => {
      workers.set(ws);
      artifacts.set(arts);
      gates.set(gts);
      updateDockBadge(gts);
      gitDiff.set(diff);
      if (maxSeq > latestSeq()) latestSeq.set(maxSeq);

      // Hydrate worker streams from persisted transcript
      const nextStreams = { ...workerStreams() };
      for (const w of ws) {
        nextStreams[w.id] = hydratedByWorker[w.id] ?? [];
      }
      workerStreams.set(nextStreams);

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

export async function selectArtifact(
  taskId: string,
  name: string,
  targetVersion?: number,
) {
  selectedArtifactName.set(name);
  try {
    const [ver, versions] = await Promise.all([
      api.readArtifact(taskId, name, targetVersion),
      api.listArtifactVersions(taskId, name).catch(() => []),
    ]);
    const fromVer = ver.version > 1 ? ver.version - 1 : null;
    const diff =
      fromVer !== null
        ? await api.diffArtifact(taskId, name, fromVer, ver.version).catch(() => null)
        : null;
    batch(() => {
      selectedArtifactVersion.set(ver);
      selectedArtifactVersions.set(versions);
      artifactCompareFrom.set(fromVer);
      selectedArtifactDiff.set(diff);
    });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function compareArtifactWithVersion(fromVersion: number) {
  const tid = selectedTaskId();
  const name = selectedArtifactName();
  const cur = selectedArtifactVersion();
  if (!tid || !name || !cur || fromVersion === cur.version) return;
  try {
    const diff = await api.diffArtifact(tid, name, fromVersion, cur.version);
    batch(() => {
      artifactCompareFrom.set(fromVersion);
      selectedArtifactDiff.set(diff);
      showArtifactDiff.set(true);
    });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function saveHumanArtifactEdit(
  name: string,
  content: string,
  changeSummary?: string,
): Promise<boolean> {
  const tid = selectedTaskId();
  if (!tid) return false;
  try {
    const res = await api.writeArtifact(
      tid,
      name,
      content,
      "human",
      changeSummary?.trim() || "人工编辑修订",
    );
    const arts = await api.listArtifacts(tid);
    artifacts.set(arts);
    await selectArtifact(tid, name, res.version.version);
    showArtifactDiff.set(false);
    toast(`已保存 ${name} v${res.version.version}`);
    return true;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export async function readSkillPreview(name: string): Promise<SkillContentResponse | null> {
  try {
    return await api.readSkill(name, selectedProjectId() ?? undefined);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function cloneAndOpenSkill(
  name: string,
  scope: "user_global" | "repository",
) {
  try {
    const res = await api.cloneSkill(name, scope, selectedProjectId());
    const sks = await api.listSkills(selectedProjectId() ?? undefined).catch(() => skills());
    skills.set(sks);
    openProjectPathInIde(res.path);
    toast(`已复制到 ${scope === "repository" ? "当前仓库" : "全局目录"} 并打开`);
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
    // Ensure a valid discovered model family is selected once local agents load
    const cur = selectedModelKey();
    const families = modelFamilies();
    if (families.length > 0 && !findFamilyByKeyOrModel(families, cur)) {
      selectedModelKey.set(families[0].key);
    }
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
  const desiredModel = selectedModelOption();
  const desiredFamily = selectedModelFamily();
  if (!desiredModel || !desiredFamily) {
    toast("暂未检测到可用模型，请先在设置中确认 agy / codex 已登录或配置 API 服务商");
    return;
  }
  const desiredAccess = selectedAccessLevel();
  const currentWorker = wid ? workers().find((w) => w.id === wid) : undefined;

  // Reuse an active worker of the same model family & access level (updating effort / Fast live on turn!)
  const needsSwitch =
    !currentWorker ||
    (!steer &&
      (!familyOwnsWorker(desiredFamily, currentWorker) ||
        currentWorker.access_level !== desiredAccess));

  if (needsSwitch) {
    const matchingExisting = workers().find(
      (w) =>
        familyOwnsWorker(desiredFamily, w) &&
        w.access_level === desiredAccess &&
        w.status !== "closed" &&
        w.status !== "failed",
    );
    if (matchingExisting) {
      wid = matchingExisting.id;
      selectedWorkerId.set(wid);
    } else {
      try {
        const spawned = await api.spawnWorker(tid, {
          runtime: desiredModel.runtime,
          model: desiredModel.model,
          effort: desiredModel.effort,
          service_tier: desiredModel.serviceTier,
          provider_id: desiredModel.providerId ?? null,
          profile_id: desiredModel.familyKey,
          access_level: desiredAccess,
          title: desiredModel.baseDisplayName,
        });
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

  void requestNotificationPermissionIfNeeded();
  try {
    await api.sendPrompt(wid, fullPrompt, steer, {
      model: desiredModel.model,
      effort: desiredModel.effort,
      service_tier: desiredModel.serviceTier,
    });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export function openActiveProjectInIde() {
  const activeTask = tasks().find((t) => t.id === selectedTaskId());
  const activeProject = projects().find((p) => p.id === (activeTask?.project_id ?? selectedProjectId()));
  const targetPath = activeTask?.workspace_path ?? activeProject?.root_path;
  if (!targetPath) {
    toast("请先选择代码仓库");
    return;
  }
  const res = LilaHost.openInIde(targetPath);
  if (res.startsWith("error:")) {
    toast(res.slice(6));
  } else if (res.startsWith("opened:")) {
    toast(`已在 ${res.slice(7)} 中打开`);
  }
}

export async function renameTask(taskId: string, title: string) {
  const clean = title.trim();
  if (!clean) return;
  try {
    const updated = await api.updateTask(taskId, { title: clean });
    tasks.set(tasks().map((t) => (t.id === taskId ? updated : t)));
    toast("已重命名任务");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function removeProject(projectId: string) {
  try {
    await api.deleteProject(projectId);
    const remProjects = projects().filter((p) => p.id !== projectId);
    const remTasks = tasks().filter((t) => t.project_id !== projectId);
    batch(() => {
      projects.set(remProjects);
      tasks.set(remTasks);
      if (selectedProjectId() === projectId) {
        selectedProjectId.set(remProjects[0]?.id ?? null);
      }
      if (selectedTaskId() && !remTasks.some((t) => t.id === selectedTaskId())) {
        selectedTaskId.set(remTasks[0]?.id ?? null);
        workers.set([]);
        selectedWorkerId.set(null);
      }
    });
    const nextTid = selectedTaskId();
    if (nextTid) {
      await loadTaskDetails(nextTid);
    }
    toast("已移除代码仓库");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export function openProjectPathInIde(path: string) {
  const res = LilaHost.openInIde(path);
  if (res.startsWith("error:")) {
    toast(res.slice(6));
  } else if (res.startsWith("opened:")) {
    toast(`已在 ${res.slice(7)} 中打开`);
  }
}

export async function removeTask(taskId: string) {
  try {
    await api.deleteTask(taskId);
    const remaining = tasks().filter((t) => t.id !== taskId);
    batch(() => {
      tasks.set(remaining);
      if (selectedTaskId() === taskId) {
        selectedTaskId.set(remaining[0]?.id ?? null);
        workers.set([]);
        selectedWorkerId.set(null);
      }
    });
    const nextTid = selectedTaskId();
    if (nextTid) {
      await loadTaskDetails(nextTid);
    }
    toast("已删除任务");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

export async function editModelProvider(
  id: string,
  patch: {
    name?: string;
    base_url?: string;
    api_key?: string;
    default_model?: string;
    enabled?: boolean;
  },
): Promise<boolean> {
  try {
    await api.updateProvider(id, patch);
    const [provs, profs] = await Promise.all([api.listProviders(), api.listProfiles()]);
    batch(() => {
      providers.set(provs);
      profiles.set(profs);
    });
    toast("已更新模型服务商");
    return true;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    return false;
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
      if (
        last &&
        last.role === role &&
        last.isThought === isThought &&
        !last.isTool &&
        !last.isError &&
        role !== "user"
      ) {
        list[list.length - 1] = { ...last, seq: env.seq, text: last.text + chunk };
      } else {
        list.push({
          id: `ev-${env.seq}-${nextEntryId()}`,
          seq: env.seq,
          role,
          text: chunk,
          isThought,
          isTool: false,
          isError: false,
        });
      }
      map[wid] = list;
      workerStreams.set(map);
      break;
    }
    case "worker_tool_activity": {
      const wid = String(p.worker_id ?? "");
      const toolName = String(p.tool_name ?? "tool");
      const status = String(p.status ?? "");
      const detailObj = p.detail as Record<string, unknown> | undefined;
      let toolDetail: string | null = null;
      if (detailObj && typeof detailObj === "object") {
        const item = detailObj.item as Record<string, unknown> | undefined;
        const raw =
          item?.command ??
          item?.path ??
          item?.name ??
          detailObj.command ??
          detailObj.rawInput;
        if (typeof raw === "string" && raw.trim()) {
          toolDetail = raw.trim().slice(0, 240);
        } else if (raw && typeof raw === "object") {
          toolDetail = JSON.stringify(raw).slice(0, 240);
        }
      }
      const map = { ...workerStreams() };
      const list = [...(map[wid] ?? [])];
      list.push({
        id: `ev-${env.seq}-${nextEntryId()}`,
        seq: env.seq,
        role: "tool",
        text: `${toolName} · ${status}`,
        isThought: false,
        isTool: true,
        isError: false,
        toolDetail,
      });
      map[wid] = list;
      workerStreams.set(map);
      break;
    }
    case "worker_error": {
      const wid = String(p.worker_id ?? "");
      const message = String(p.message ?? "执行出错");
      const map = { ...workerStreams() };
      const list = [...(map[wid] ?? [])];
      list.push({
        id: `ev-${env.seq}-${nextEntryId()}`,
        seq: env.seq,
        role: "error",
        text: message,
        isThought: false,
        isTool: false,
        isError: true,
      });
      map[wid] = list;
      workerStreams.set(map);
      toast(message);
      break;
    }
    case "worker_turn_completed": {
      const tid = selectedTaskId();
      if (tid) void loadTaskDetails(tid);
      void refreshUsage(usageRange());
      void refreshQuota(true);
      const taskTitle = tasks().find((t) => t.id === String(p.task_id ?? ""))?.title ?? "协作任务";
      void notifyIfBackground(
        `turn-${String(p.worker_id ?? env.seq)}`,
        "Lila Code · 本轮执行完成",
        taskTitle,
        false,
      );
      break;
    }
    case "gate_created": {
      const tid = selectedTaskId();
      if (tid && String(p.task_id ?? "") === tid) {
        void loadTaskDetails(tid);
      } else {
        void api.listGates(undefined, false).then((gts) => {
          gates.set(gts);
          updateDockBadge(gts);
        }).catch(() => {});
      }
      void notifyIfBackground(
        `gate-${String(p.gate_id ?? env.seq)}`,
        "Lila Code · 等待你的确认",
        String(p.title ?? "Agent 发起了一项人工审批或权限确认"),
        true,
      );
      break;
    }
    case "worker_created":
    case "artifact_updated":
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
