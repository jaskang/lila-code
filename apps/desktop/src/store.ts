import { batch, Clipboard, computed, Notifications, setColorScheme, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { LilaHost } from "lila-code-native";
import { toast } from "nsh-longbridge";
import { api, CORE_PORT, setCoreToken, startEventLoop } from "./api";
import type { SettingsTab } from "./settings";
import type {
  AccessLevel,
  ChatRole,
  RelayFailure,
  Space,
  SpaceProject,
  RelayProgress,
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
export type RightTab = "members" | "artifacts" | "diff" | "whiteboard";
export type ThemeChoice = "system" | "light" | "dark";

let entryCounter = 1;
const nextEntryId = () => `e-${entryCounter++}`;

export const appMode = signal<AppMode>("workspace");
export const settingsTab = signal<SettingsTab>("models");
export function openSettings(tab: SettingsTab) {
  batch(() => {
    settingsTab.set(tab);
    appMode.set("settings");
  });
}

export const sidebarOpen = signal<boolean>(true);
export const rightPaneOpen = signal<boolean>(false);
export const rightTab = signal<RightTab>("artifacts");
export const commandPaletteOpen = signal<boolean>(false);
export const themeChoice = signal<ThemeChoice>("system");
export const showThoughts = signal<boolean>(false);

export const coreConnected = signal<boolean>(false);
export const coreBootNote = signal<string>("正在启动本地 Core…");
export const latestSeq = signal<number>(0);

export const spaceId = signal("work");
export const spaces = signal<Space[]>([]);
export const projects = signal<SpaceProject[]>([]);
export const roles = signal<ChatRole[]>([]);
export const relays = signal<Record<string, RelayProgress>>({});
export const failures = signal<Record<string, RelayFailure>>({});
export const activity = signal<Record<string, WorkerStatus>>({});
export const overview = computed(() => projects().find((p) => p.overview));
export const focusGate = signal("");
export const draftText = signal("");
export const mentions = signal<string[]>([]);
export const transferTo = signal("");
const drafts = new Map<
  string,
  { text: string; ids: string[]; skill: string | null; transfer: string; access: AccessLevel }
>();
export type DialogKind =
  | "space"
  | "project"
  | "roles"
  | "role"
  | "removeRole"
  | "archive"
  | "removeProject"
  | "removeTopic"
  | "rename"
  | "pending"
  | "share"
  | "quote";
export const modal = signal<DialogKind | null>(null);
export const dialogId = signal("");
export function dialog(kind: DialogKind, id = "") {
  dialogId.set(id);
  modal.set(kind);
}
export function report(err: unknown) {
  toast(err instanceof Error ? err.message : String(err));
}
export function togglePanel(members = false) {
  if (rightPaneOpen() && (rightTab() === "members") === members) {
    rightPaneOpen.set(false);
    return;
  }
  rightTab.set(members ? "members" : "artifacts");
  rightPaneOpen.set(true);
  const id = selectedTaskId();
  if (id && !members) void loadTaskDetails(id);
}

export const selectedProjectId = signal<string | null>(null);
export const tasks = signal<Task[]>([]);
export const selectedTaskId = signal<string | null>(null);

export const workers = signal<WorkerSession[]>([]);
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

export const activeProject = computed(() => projects().find((p) => p.id === selectedProjectId()));
export const pending = computed(() => gates().filter((g) => g.status === "pending"));
export const draftKey = computed(() => selectedTaskId() ?? "new-" + selectedProjectId());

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
    displayName:
      eff && fam.runtime === "agy"
        ? `${fam.displayName} (${formatEffortBadge(eff)})`
        : fam.displayName,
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

let snapshotVersion = 0,
  navigationVersion = 0,
  detailsVersion = 0,
  documentVersion = 0;
let pinned = false;
const lastBoundary = new Map<string, number>();
function acceptGates(all: HumanGate[]) {
  const ids = new Set(tasks().map((t) => t.id));
  gates.set(all.filter((g) => ids.has(g.task_id)));
  updateDockBadge(all);
}

export async function syncSpace(id = spaceId(), target?: string) {
  const navigating = id !== spaceId() || !!target;
  const nav = navigating ? ++navigationVersion : navigationVersion;
  const version = ++snapshotVersion;
  const [data, gts] = await Promise.all([api.snapshot(id), api.listGates(undefined, false)]);
  if (
    nav !== navigationVersion ||
    (!navigating && (version !== snapshotVersion || id !== spaceId()))
  )
    return;
  if (navigating) snapshotVersion++;
  const changed = id !== spaceId();
  const preferred =
    data.projects.find((p) => p.id === selectedProjectId()) ??
    data.projects.find((p) => !p.overview) ??
    data.projects[0];
  const current = selectedTaskId();
  const needOpen =
    changed ||
    !!target ||
    (current
      ? !data.tasks.some((t) => t.id === current && t.status !== "archived")
      : !data.projects.some((p) => p.id === selectedProjectId()));
  batch(() => {
    spaceId.set(id);
    roles.set(data.roles);
    projects.set(data.projects);
    tasks.set(data.tasks);
    failures.set(data.failures ?? {});
    relays.set(data.relays);
    activity.set(data.activity);
    acceptGates(gts);
    if (needOpen && preferred) openChat(target ?? preferred.chat_id);
  });
}

function navigate(pid: string, tid: string | null) {
  const old = draftKey();
  drafts.set(old, {
    text: draftText(),
    ids: mentions(),
    skill: attachedSkill(),
    transfer: transferTo(),
    access: selectedAccessLevel(),
  });
  const draft = drafts.get(tid ?? "new-" + pid);
  const access =
    draft?.access ?? (tid ? failures()[tid]?.access : undefined) ?? selectedAccessLevel();
  detailsVersion++;
  documentVersion++;
  pinned = false;
  lastBoundary.clear();
  focusGate.set("");
  batch(() => {
    appMode.set("workspace");
    modal.set(null);
    rightPaneOpen.set(false);
    selectedProjectId.set(pid);
    selectedTaskId.set(tid);
    workers.set([]);
    workerStreams.set({});
    selectedArtifactName.set(null);
    selectedArtifactVersion.set(null);
    selectedArtifactVersions.set([]);
    artifacts.set([]);
    gitDiff.set(null);
    selectedArtifactDiff.set(null);
    showArtifactDiff.set(false);
    selectedAccessLevel.set(access);
    draftText.set(draft?.text ?? "");
    mentions.set(draft?.ids ?? []);
    attachedSkill.set(draft?.skill ?? null);
    transferTo.set(draft?.transfer ?? "");
    skills.set([]);
  });
  void api
    .listSkills(pid)
    .then((s) => {
      if (selectedProjectId() === pid) skills.set(s);
    })
    .catch(report);
  if (tid) void loadTaskDetails(tid);
}

export function openChat(id: string, gateId = "") {
  const t = tasks().find((t) => t.id === id);
  if (!t) return;
  navigate(t.project_id, id);
  focusGate.set(gateId);
}

export function newTopic(pid = selectedProjectId(), quote = "") {
  if (!pid || pid === overview()?.id) {
    dialog("project");
    return;
  }
  navigate(pid, null);
  if (quote) draftText.set((draftText() ? draftText() + "\n" : "") + "引用消息\n" + quote + "\n\n");
}

export function clearDraft(key: string, text: string) {
  if (key === draftKey()) {
    if (draftText() === text) {
      draftText.set("");
      mentions.set([]);
      attachedSkill.set(null);
      transferTo.set("");
    }
  } else if (drafts.get(key)?.text === text) drafts.delete(key);
}

export async function refreshBootstrap() {
  try {
    const [all, profs, provs, paths, toolsResp] = await Promise.all([
      api.spaces(),
      api.listProfiles(),
      api.listProviders(),
      api.getRuntimePaths().catch(() => null),
      api.listMcpTools().catch(() => ({ tools: [] })),
    ]);
    batch(() => {
      coreConnected.set(true);
      spaces.set(all);
      profiles.set(profs);
      providers.set(provs);
      if (paths) runtimePaths.set(paths);
      mcpTools.set(toolsResp.tools);
    });
    await syncSpace();
    const tid = selectedTaskId();
    if (tid) await loadTaskDetails(tid);
    void refreshQuota(false);
    void refreshLocalAgents(false);
    void refreshUsage(usageRange());
  } catch (err) {
    coreConnected.set(false);
    coreBootNote.set(err instanceof Error ? err.message : String(err));
  }
}

export async function loadTaskDetails(taskId: string) {
  if (taskId !== selectedTaskId()) return;
  const version = ++detailsVersion;
  try {
    const [ws, arts, gts, diff, transcript] = await Promise.all([
      api.listWorkers(taskId),
      api.listArtifacts(taskId),
      api.listGates(undefined, false),
      api.taskGitDiff(taskId).catch(() => null),
      api.getTaskTranscript(taskId),
    ]);

    if (selectedTaskId() !== taskId || version !== detailsVersion) return;

    const hydratedByWorker: Record<string, StreamEntry[]> = {};

    for (const item of transcript) {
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
      acceptGates(gts);
      gitDiff.set(diff);

      // Hydrate worker streams from persisted transcript
      const nextStreams = { ...workerStreams() };
      for (const w of ws) {
        const saved = hydratedByWorker[w.id] ?? [],
          current = nextStreams[w.id] ?? [];
        if ((current[current.length - 1]?.seq ?? 0) <= (saved[saved.length - 1]?.seq ?? 0))
          nextStreams[w.id] = saved;
      }
      workerStreams.set(nextStreams);
    });

    const curArt = selectedArtifactName();
    const target =
      (curArt ? arts.find((a) => a.name === curArt) : null) ?? (arts.length > 0 ? arts[0] : null);
    if (target) {
      if (
        curArt !== target.name ||
        (!pinned && selectedArtifactVersion()?.version !== target.latest_version)
      ) {
        await selectArtifact(taskId, target.name, target.latest_version);
      } else if (pinned) {
        const versions = await api.listArtifactVersions(taskId, target.name);
        if (version === detailsVersion && selectedArtifactName() === target.name)
          selectedArtifactVersions.set(versions);
      }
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
  pin = false,
) {
  if (selectedTaskId() === taskId) pinned = pin;
  if (selectedTaskId() !== taskId) return;
  const ticket = ++documentVersion;
  selectedArtifactName.set(name);
  selectedArtifactVersion.set(null);
  selectedArtifactDiff.set(null);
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
      if (ticket !== documentVersion || selectedTaskId() !== taskId) return;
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
      if (cur !== selectedArtifactVersion()) return;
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
  baseVersion?: number,
): Promise<boolean> {
  const tid = selectedTaskId();
  if (!tid) return false;
  try {
    if (baseVersion && artifacts().find((a) => a.name === name)?.latest_version !== baseVersion) {
      toast("文档已更新，请复制草稿后打开最新版再合并");
      return false;
    }
    const res = await api.writeArtifact(
      tid,
      name,
      content,
      "human",
      changeSummary?.trim() || "人工编辑修订",
      baseVersion,
    );
    const arts = await api.listArtifacts(tid);
    if (tid !== selectedTaskId()) return true;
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

export async function cloneAndOpenSkill(name: string, scope: "user_global" | "repository") {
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

export async function addProjectPath(rootPath: string): Promise<Project | null> {
  const sid = spaceId();
  try {
    const p = await api.addProject(sid, undefined, rootPath);
    if (spaceId() === sid) await syncSpace(sid, p.chat_id);
    return p;
  } catch (err) {
    report(err);
    return null;
  }
}

export function openActiveProjectInIde() {
  const activeTask = tasks().find((t) => t.id === selectedTaskId());
  const activeProject = projects().find(
    (p) => p.id === (activeTask?.project_id ?? selectedProjectId()),
  );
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

export function openProjectPathInIde(path: string) {
  const res = LilaHost.openInIde(path);
  if (res.startsWith("error:")) {
    toast(res.slice(6));
  } else if (res.startsWith("opened:")) {
    toast(`已在 ${res.slice(7)} 中打开`);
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

export async function resolveHumanGate(
  gate: HumanGate,
  status: GateStatus,
  option: string,
  comment?: string,
) {
  try {
    const decision = await api.resolveGate(gate.id, gate.version, status, option, comment);
    status = decision.status;
    toast(
      status === "approved"
        ? "已记录批准"
        : status === "revision_requested"
          ? "已要求修改"
          : "已拒绝",
    );
    await syncSpace();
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
  const taskId = String(p.task_id ?? env.task_id ?? "");
  if (p.type === "space_changed") {
    if (!p.space_id || p.space_id === spaceId()) void syncSpace().catch(report);
    if (!p.space_id)
      void api
        .spaces()
        .then((all) => spaces.set(all))
        .catch(report);
    return;
  }
  if (p.type === "task_created") {
    void syncSpace().catch(report);
    return;
  }
  if (taskId && !tasks().some((t) => t.id === taskId)) return;
  if (
    taskId !== selectedTaskId() &&
    ["worker_message_delta", "worker_tool_activity", "worker_error"].includes(p.type)
  )
    return;
  if (["worker_message_delta", "worker_tool_activity", "worker_error"].includes(p.type)) {
    const entries = workerStreams()[String(p.worker_id)] ?? [];
    if ((entries[entries.length - 1]?.seq ?? 0) >= env.seq) return;
  }
  switch (p.type) {
    case "relay_changed": {
      const jobs = { ...relays() };
      if (p.progress) jobs[taskId] = p.progress as RelayProgress;
      else delete jobs[taskId];
      relays.set(jobs);

      if (!p.progress) {
        void syncSpace().catch(report);
        if (taskId === selectedTaskId()) void loadTaskDetails(taskId);
      }
      break;
    }
    case "quota_updated": {
      if (p.snapshot) quota.set(p.snapshot as QuotaSnapshot);
      break;
    }
    case "worker_status_changed": {
      const wid = String(p.worker_id ?? "");
      const st = p.status as WorkerStatus;
      activity.set({ ...activity(), [taskId]: st });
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
      if (role === "user") for (const worker of workers()) lastBoundary.set(worker.id, env.seq);
      const chunk = String(p.chunk ?? "");
      const isThought = Boolean(p.is_thought);
      const map = { ...workerStreams() };
      const list = [...(map[wid] ?? [])];
      const last = list[list.length - 1];
      if (
        last &&
        (last.seq ?? 0) > (lastBoundary.get(wid) ?? 0) &&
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
          item?.command ?? item?.path ?? item?.name ?? detailObj.command ?? detailObj.rawInput;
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
      lastBoundary.set(String(p.worker_id), env.seq);
      const tid = selectedTaskId();
      if (tid) void loadTaskDetails(tid);
      void refreshUsage(usageRange());
      void refreshQuota(false);
      const job = relays()[taskId];
      if (
        (job && job.index + 1 < job.names.length) ||
        ["cancelled", "interrupted", "failed", "error"].includes(String(p.summary))
      )
        break;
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
        void api
          .listGates(undefined, false)
          .then((gts) => {
            acceptGates(gts);
          })
          .catch(() => {});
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
      if (taskId === selectedTaskId())
        void api
          .listWorkers(taskId)
          .then((ws) => {
            if (taskId === selectedTaskId()) workers.set(ws);
          })
          .catch(report);
      break;
    case "artifact_updated":
    case "gate_resolved": {
      const tid = selectedTaskId();
      if (tid && String(p.task_id ?? "") === tid) {
        void loadTaskDetails(tid);
      }
      break;
    }
    case "task_updated": {
      void syncSpace().catch(report);
      break;
    }
  }
}
