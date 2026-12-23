import { batch, Clipboard, computed, Notifications, setColorScheme, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { LilaHost } from "lila-code-native";
import { toast } from "nsh-longbridge";
import { api, CORE_PORT, setCoreToken, startEventLoop } from "./api";
import type { SettingsTab } from "./settings";
import type {
  AccessLevel,
  ArtifactDiffResponse,
  ArtifactSummary,
  ArtifactVersion,
  ArtifactVersionSummary,
  ChatRole,
  ContextUsage,
  DraftAttachment,
  EventEnvelope,
  GateStatus,
  GitDiffResponse,
  HumanGate,
  LocalAgentStatus,
  MessageQuote,
  ModelFamily,
  ModelOption,
  Project,
  QueuedMessage,
  QuotaSnapshot,
  RelayFailure,
  RelayProgress,
  RepoFileEntry,
  RuntimePathsResponse,
  SkillContentResponse,
  SkillSummary,
  SpaceProject,
  StreamEntry,
  Task,
  UsageRange,
  UsageSummary,
  WorkerSession,
  WorkerStatus,
} from "./types";

export type AppMode = "workspace" | "settings";
export type RightTab = "members" | "review";
export type ThemeChoice = "system" | "light" | "dark";

let entryCounter = 1;
const nextEntryId = () => `e-${entryCounter++}`;

export const appMode = signal<AppMode>("workspace");
export const settingsTab = signal<SettingsTab>("models");
export const settingsDirty = signal<boolean>(false);
export const settingsUnsavedAction = signal<(() => void) | null>(null);

export function guardSettingsLeave(action: () => void) {
  if (settingsDirty()) {
    settingsUnsavedAction.set(() => action);
    return;
  }
  action();
}

export function openSettings(tab: SettingsTab) {
  const go = () => {
    batch(() => {
      settingsTab.set(tab);
      appMode.set("settings");
    });
  };
  if (appMode() === "settings" && settingsTab() !== tab) {
    guardSettingsLeave(go);
  } else {
    go();
  }
}

export function closeSettings() {
  guardSettingsLeave(() => {
    appMode.set("workspace");
  });
}

export const sidebarOpen = signal<boolean>(true);
export const rightPaneOpen = signal<boolean>(false);
export const rightTab = signal<RightTab>("review");
export const commandPaletteOpen = signal<boolean>(false);
export const findBarOpen = signal<boolean>(false);
export const findQuery = signal<string>("");
export const themeChoice = signal<ThemeChoice>("system");
export const defaultNewTaskAccess = signal<AccessLevel>("workspace");
export const showThoughts = signal<boolean>(false);

export const coreConnected = signal<boolean>(false);
export const coreBootNote = signal<string>("正在启动本地 Core…");
export const latestSeq = signal<number>(0);

export const projects = signal<SpaceProject[]>([]);
export const roles = signal<ChatRole[]>([]);
export const tasks = signal<Task[]>([]);
export const relays = signal<Record<string, RelayProgress>>({});
export const failures = signal<Record<string, RelayFailure>>({});
export const activity = signal<Record<string, WorkerStatus>>({});
export const queues = signal<Record<string, QueuedMessage[]>>({});

export const selectedProjectId = signal<string | null>(null);
export const selectedTaskId = signal<string | null>(null);
export const focusGate = signal("");
export const focusMessageId = signal("");

// Composer per-task draft state
export const draftText = signal("");
export const draftResponderId = signal<string | null>(null);
export const attachedSkill = signal<string | null>(null);
export const draftReferences = signal<string[]>([]);
export const draftAttachments = signal<DraftAttachment[]>([]);
export const draftQuote = signal<MessageQuote | null>(null);
export const selectedAccessLevel = signal<AccessLevel>("workspace");
export const composerRevision = signal<number>(0);

interface SavedDraft {
  text: string;
  responderId: string | null;
  skill: string | null;
  references: string[];
  attachments: DraftAttachment[];
  quote: MessageQuote | null;
  access: AccessLevel;
}
const drafts = new Map<string, SavedDraft>();

// Per-task UI memory (whiteboard collapse, scroll offset, review comments)
export const whiteboardOpenByTask = signal<Record<string, boolean>>({});
export const scrollOffsetByTask = new Map<string, number>();
export const reviewModalGate = signal<HumanGate | null>(null);
export const reviewModalArtifactName = signal<string | null>(null);
export const lightboxState = signal<{ items: Array<{ name: string; src: string }>; index: number } | null>(null);
export const diffFocusFile = signal<string | null>(null);

export type DialogKind =
  | "project"
  | "renameProject"
  | "removeProject"
  | "renameTask"
  | "removeTopic"
  | "pending"
  | "fullAccessConfirm";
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
  rightTab.set(members ? "members" : "review");
  rightPaneOpen.set(true);
  const id = selectedTaskId();
  if (id && !members) void loadTaskDetails(id);
}

export const workers = signal<WorkerSession[]>([]);
export const workerStreams = signal<Record<string, StreamEntry[]>>({});
export const systemEntries = signal<StreamEntry[]>([]);

export const artifacts = signal<ArtifactSummary[]>([]);
export const selectedArtifactName = signal<string | null>(null);
export const selectedArtifactVersion = signal<ArtifactVersion | null>(null);
export const selectedArtifactVersions = signal<ArtifactVersionSummary[]>([]);
export const artifactCompareFrom = signal<number | null>(null);
export const selectedArtifactDiff = signal<ArtifactDiffResponse | null>(null);
export const showArtifactDiff = signal<boolean>(false);
export const gitDiff = signal<GitDiffResponse | null>(null);
export const taskFiles = signal<RepoFileEntry[]>([]);
export const contextUsage = signal<ContextUsage | null>(null);

export const gates = signal<HumanGate[]>([]);
export const skills = signal<SkillSummary[]>([]);
export const mcpTools = signal<Array<{ name: string; description: string }>>([]);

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

export const activeProject = computed(() => projects().find((p) => p.id === selectedProjectId()));
export const activeTask = computed(() => tasks().find((t) => t.id === selectedTaskId()) ?? null);
export const pending = computed(() => gates().filter((g) => g.status === "pending"));
export const failedTaskIds = computed(() => {
  const ids = new Set<string>();
  for (const [tid] of Object.entries(failures())) ids.add(tid);
  for (const [tid, st] of Object.entries(activity())) {
    if (st === "failed") ids.add(tid);
  }
  return Array.from(ids).filter((id) =>
    tasks().some((t) => t.id === id && t.status !== "archived"),
  );
});
export const attentionCount = computed(() => pending().length + failedTaskIds().length);
export const draftKey = computed(() => selectedTaskId() ?? "empty");
export const currentQueue = computed(() => queues()[selectedTaskId() ?? ""] ?? []);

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
      return "Ultra · 极限推理";
    default:
      return effort;
  }
}

const AGY_EFFORT_RE = /^(.*?)\s*\((Low|Medium|High|XHigh|Max|Ultra)\)\s*$/i;

// Strictly local coding agents only (codex / agy) — zero bare API providers.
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
  return out;
});

function findFamilyByKeyOrModel(list: ModelFamily[], key: string): ModelFamily | null {
  if (!key) return list[0] ?? null;
  const direct = list.find((f) => f.key === key);
  if (direct) return direct;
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
    providerId: null,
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
      providerId: null,
    };
  });
});

export function selectModelByKey(key: string) {
  const fam = findFamilyByKeyOrModel(modelFamilies(), key);
  const nextKey = fam?.key ?? key;
  selectedModelKey.set(nextKey);
  void Storage.setItem("lila.modelKey", nextKey).catch(() => {});
  if (fam) {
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

export function setDefaultNewTaskAccess(access: AccessLevel) {
  defaultNewTaskAccess.set(access);
  void Storage.setItem("lila.defaultAccess", access).catch(() => {});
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
    // ignore
  }
}

export async function bootApp() {
  const [savedTheme, savedModel, savedEffort, savedFast, savedAccess] = await Promise.all([
    Storage.getItem("lila.theme").catch(() => null),
    Storage.getItem("lila.modelKey").catch(() => null),
    Storage.getItem("lila.effort").catch(() => null),
    Storage.getItem("lila.fastMode").catch(() => null),
    Storage.getItem("lila.defaultAccess").catch(() => null),
  ]);
  if (savedTheme === "system" || savedTheme === "light" || savedTheme === "dark") {
    themeChoice.set(savedTheme);
  }
  if (savedModel) selectedModelKey.set(savedModel);
  if (savedEffort) selectedEffort.set(savedEffort);
  if (savedFast === "1") selectedFastMode.set(true);
  if (savedAccess === "read-only" || savedAccess === "workspace" || savedAccess === "full") {
    defaultNewTaskAccess.set(savedAccess);
    selectedAccessLevel.set(savedAccess);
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

let snapshotVersion = 0;
let navigationVersion = 0;
let detailsVersion = 0;
let documentVersion = 0;
let pinned = false;
const lastBoundary = new Map<string, number>();

function acceptGates(all: HumanGate[]) {
  const ids = new Set(tasks().map((t) => t.id));
  gates.set(all.filter((g) => ids.has(g.task_id)));
  updateDockBadge(all);
}

export async function syncWorkspace(targetTaskId?: string) {
  const navigating = !!targetTaskId;
  const nav = navigating ? ++navigationVersion : navigationVersion;
  const version = ++snapshotVersion;
  const [data, gts] = await Promise.all([api.workspace(), api.listGates(undefined, false)]);
  if (nav !== navigationVersion || (!navigating && version !== snapshotVersion)) return;
  if (navigating) snapshotVersion++;

  const visibleProjects = data.projects.filter((p) => !p.overview);
  const preferred =
    visibleProjects.find((p) => p.id === selectedProjectId()) ?? visibleProjects[0] ?? null;
  const current = selectedTaskId();
  const currentValid =
    !!current && data.tasks.some((t) => t.id === current && t.status !== "archived");

  batch(() => {
    roles.set(data.roles);
    projects.set(visibleProjects);
    tasks.set(data.tasks);
    failures.set(data.failures ?? {});
    relays.set(data.relays ?? {});
    activity.set(data.activity ?? {});
    queues.set(data.queues ?? {});
    acceptGates(gts);
    if (visibleProjects.length === 0) {
      selectedProjectId.set(null);
      selectedTaskId.set(null);
    } else if (targetTaskId) {
      openChat(targetTaskId);
    } else if (!currentValid && preferred) {
      openChat(preferred.chat_id);
    }
  });
}

function saveCurrentDraft() {
  const key = draftKey();
  if (!key || key === "empty") return;
  drafts.set(key, {
    text: draftText(),
    responderId: draftResponderId(),
    skill: attachedSkill(),
    references: [...draftReferences()],
    attachments: [...draftAttachments()],
    quote: draftQuote(),
    access: selectedAccessLevel(),
  });
}

function navigate(pid: string, tid: string) {
  if (selectedTaskId() === tid && appMode() === "workspace") return;
  saveCurrentDraft();
  const saved = drafts.get(tid);
  const access = saved?.access ?? failures()[tid]?.access ?? defaultNewTaskAccess();
  detailsVersion++;
  documentVersion++;
  pinned = false;
  lastBoundary.clear();
  focusGate.set("");
  focusMessageId.set("");
  batch(() => {
    appMode.set("workspace");
    modal.set(null);
    findBarOpen.set(false);
    findQuery.set("");
    rightPaneOpen.set(false);
    selectedProjectId.set(pid);
    selectedTaskId.set(tid);
    workers.set([]);
    workerStreams.set({});
    systemEntries.set([]);
    selectedArtifactName.set(null);
    selectedArtifactVersion.set(null);
    selectedArtifactVersions.set([]);
    artifacts.set([]);
    gitDiff.set(null);
    taskFiles.set([]);
    contextUsage.set(null);
    selectedArtifactDiff.set(null);
    showArtifactDiff.set(false);
    selectedAccessLevel.set(access);
    draftText.set(saved?.text ?? "");
    draftResponderId.set(saved?.responderId ?? null);
    attachedSkill.set(saved?.skill ?? null);
    draftReferences.set(saved?.references ?? []);
    draftAttachments.set(saved?.attachments ?? []);
    draftQuote.set(saved?.quote ?? null);
    composerRevision.set(composerRevision() + 1);
    skills.set([]);
  });
  void api
    .listSkills(pid)
    .then((s) => {
      if (selectedProjectId() === pid) skills.set(s);
    })
    .catch(report);
  void loadTaskDetails(tid);
}

export function openChat(id: string, gateId = "") {
  const t = tasks().find((item) => item.id === id);
  if (!t) return;
  navigate(t.project_id, id);
  if (gateId) focusGate.set(gateId);
}

export function clearDraft(key: string, expectedText?: string) {
  if (key === draftKey()) {
    if (expectedText === undefined || draftText() === expectedText) {
      batch(() => {
        draftText.set("");
        attachedSkill.set(null);
        draftReferences.set([]);
        draftAttachments.set([]);
        draftQuote.set(null);
        composerRevision.set(composerRevision() + 1);
      });
    }
  } else {
    const saved = drafts.get(key);
    if (saved && (expectedText === undefined || saved.text === expectedText)) {
      drafts.delete(key);
    }
  }
}

export async function refreshBootstrap() {
  try {
    const [paths, toolsResp] = await Promise.all([
      api.getRuntimePaths().catch(() => null),
      api.listMcpTools().catch(() => ({ tools: [] })),
    ]);
    batch(() => {
      coreConnected.set(true);
      if (paths) runtimePaths.set(paths);
      mcpTools.set(toolsResp.tools);
    });
    await syncWorkspace();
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
    const [ws, arts, gts, diff, transcript, ctx, queueList, files] = await Promise.all([
      api.listWorkers(taskId),
      api.listArtifacts(taskId),
      api.listGates(undefined, false),
      api.taskGitDiff(taskId).catch(() => null),
      api.getTaskTranscript(taskId),
      api.getContextUsage(taskId).catch(() => null),
      api.listQueue(taskId).catch(() => []),
      api.listTaskFiles(taskId).catch(() => []),
    ]);

    if (selectedTaskId() !== taskId || version !== detailsVersion) return;

    const hydratedByWorker: Record<string, StreamEntry[]> = {};
    const sysItems: StreamEntry[] = [];

    for (const item of transcript) {
      const entry: StreamEntry = {
        id: item.id,
        seq: item.seq,
        workerId: item.worker_id || undefined,
        role: item.role,
        text: item.text,
        isThought: item.is_thought,
        isTool: item.is_tool,
        isError: item.is_error,
        toolDetail: item.tool_detail ?? null,
        entryKind: item.entry_kind ?? null,
        metadata: item.metadata ?? null,
      };
      if (
        !item.worker_id ||
        item.entry_kind === "task_card" ||
        item.entry_kind === "context_cleared"
      ) {
        sysItems.push(entry);
      } else {
        const arr = hydratedByWorker[item.worker_id] ?? [];
        arr.push(entry);
        hydratedByWorker[item.worker_id] = arr;
      }
    }

    batch(() => {
      workers.set(ws);
      artifacts.set(arts);
      acceptGates(gts);
      gitDiff.set(diff);
      contextUsage.set(ctx);
      taskFiles.set(files);
      queues.set({ ...queues(), [taskId]: queueList });
      systemEntries.set(sysItems);

      const nextStreams = { ...workerStreams() };
      for (const w of ws) {
        const saved = hydratedByWorker[w.id] ?? [];
        const current = nextStreams[w.id] ?? [];
        if ((current[current.length - 1]?.seq ?? 0) <= (saved[saved.length - 1]?.seq ?? 0)) {
          nextStreams[w.id] = saved;
        }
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
        if (version === detailsVersion && selectedArtifactName() === target.name) {
          selectedArtifactVersions.set(versions);
        }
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

export async function addProjectPath(
  rootPath: string,
  name?: string,
  createIfMissing = false,
): Promise<Project | null> {
  try {
    const p = await api.addProject(name, rootPath, createIfMissing);
    await syncWorkspace(p.chat_id);
    return p;
  } catch (err) {
    report(err);
    return null;
  }
}

export function openActiveProjectInIde() {
  const curTask = tasks().find((t) => t.id === selectedTaskId());
  const curProj = projects().find((p) => p.id === (curTask?.project_id ?? selectedProjectId()));
  const targetPath = curTask?.workspace_path ?? curProj?.root_path;
  if (!targetPath) {
    toast("请先选择项目");
    return;
  }
  openProjectPathInIde(targetPath);
}

export function openProjectPathInIde(path: string) {
  const res = LilaHost.openInIde(path);
  if (res.startsWith("error:")) {
    toast(res.slice(6));
  } else if (res.startsWith("opened:")) {
    toast(`已在 ${res.slice(7)} 中打开`);
  }
}

export async function resolveHumanGate(
  gate: HumanGate,
  status: GateStatus,
  option: string,
  comment?: string,
  allowScope?: "once" | "task_pattern",
) {
  try {
    const decision = await api.resolveGate(
      gate.id,
      gate.version,
      status,
      option,
      comment,
      allowScope,
    );
    status = decision.status;
    toast(
      status === "approved"
        ? allowScope === "task_pattern"
          ? "已批准并在本话题允许同类命令"
          : "已批准并继续"
        : status === "revision_requested"
          ? "已提交修改建议"
          : "已拒绝",
    );
    if (reviewModalGate()?.id === gate.id) {
      reviewModalGate.set(null);
    }
    await syncWorkspace();
    const tid = selectedTaskId();
    if (tid) await loadTaskDetails(tid);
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
  if (p.type === "space_changed" || p.type === "task_created") {
    void syncWorkspace().catch(report);
    return;
  }
  if (p.type === "queue_changed") {
    if (taskId === selectedTaskId()) {
      void api
        .listQueue(taskId)
        .then((list) => queues.set({ ...queues(), [taskId]: list }))
        .catch(() => {});
    } else {
      void syncWorkspace().catch(() => {});
    }
    return;
  }
  if (p.type === "context_cleared" || p.type === "task_card_created") {
    if (taskId === selectedTaskId()) {
      void loadTaskDetails(taskId);
    }
    return;
  }
  if (p.type === "user_message_meta") {
    if (taskId === selectedTaskId()) {
      void loadTaskDetails(taskId);
    }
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
        void syncWorkspace().catch(report);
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
          workerId: wid,
          role,
          text: chunk,
          isThought,
          isTool: false,
          isError: false,
          entryKind: isThought ? "thought" : "message",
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
        workerId: wid,
        role: "tool",
        text: `${toolName} · ${status}`,
        isThought: false,
        isTool: true,
        isError: false,
        toolDetail,
        entryKind: "tool",
        metadata: detailObj ?? null,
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
        workerId: wid,
        role: "error",
        text: message,
        isThought: false,
        isTool: false,
        isError: true,
        entryKind: "error",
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
      if (["cancelled", "interrupted", "failed", "error"].includes(String(p.summary))) break;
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
          .then((gts) => acceptGates(gts))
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
      void syncWorkspace().catch(report);
      break;
    }
  }
}
