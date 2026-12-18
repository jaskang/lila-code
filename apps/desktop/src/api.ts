import { connect as wsConnect, type WebSocketConnection } from "websocket";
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
  RuntimeKind,
  RuntimePathsResponse,
  SkillSummary,
  Task,
  UsageRange,
  UsageSummary,
  WorkerSession,
} from "./types";

export const CORE_PORT = 47910;
export const CORE_BASE_URL = `http://127.0.0.1:${CORE_PORT}`;
export const CORE_TOKEN = "lila-local-dev-token";

async function req<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${CORE_TOKEN}`,
  };
  let bodyStr: string | undefined;
  if (init.body !== undefined) {
    headers["Content-Type"] = "application/json";
    bodyStr = JSON.stringify(init.body);
  }
  const resp = await fetch(`${CORE_BASE_URL}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: bodyStr,
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`${init.method ?? "GET"} ${path} (${resp.status}): ${txt}`);
  }
  return (await resp.json()) as T;
}

export const api = {
  health: () => req<{ status: string; version: string; latest_seq: number }>("/health"),
  listProjects: () => req<Project[]>("/v1/projects"),
  createProject: (root_path: string, name?: string) =>
    req<Project>("/v1/projects", {
      method: "POST",
      body: { root_path, name: name ?? null, default_lead_profile: "neon-architect" },
    }),

  listTasks: (projectId?: string) =>
    req<Task[]>(projectId ? `/v1/tasks?project_id=${projectId}` : "/v1/tasks"),
  createTask: (project_id: string, title: string, active_skill?: string) =>
    req<Task>("/v1/tasks", {
      method: "POST",
      body: { project_id, title, active_skill: active_skill ?? null, goal: null },
    }),

  listWorkers: (taskId: string) => req<WorkerSession[]>(`/v1/tasks/${taskId}/workers`),
  spawnWorker: (
    taskId: string,
    profile_id: string,
    access_level?: AccessLevel,
    title?: string,
  ) =>
    req<WorkerSession>(`/v1/tasks/${taskId}/workers`, {
      method: "POST",
      body: {
        profile_id,
        title: title ?? null,
        parent_worker_id: null,
        access_level: access_level ?? null,
        resume_native_session_id: null,
        initial_prompt: null,
      },
    }),
  sendPrompt: (workerId: string, prompt: string, steer = false) =>
    req<{ status: string }>(`/v1/workers/${workerId}/prompt`, {
      method: "POST",
      body: { prompt, steer },
    }),
  interruptWorker: (workerId: string) =>
    req<{ status: string }>(`/v1/workers/${workerId}/interrupt`, {
      method: "POST",
      body: {},
    }),

  listArtifacts: (taskId: string) => req<ArtifactSummary[]>(`/v1/tasks/${taskId}/artifacts`),
  readArtifact: (taskId: string, name: string, version?: number) =>
    req<ArtifactVersion>(
      version
        ? `/v1/tasks/${taskId}/artifacts/${encodeURIComponent(name)}?version=${version}`
        : `/v1/tasks/${taskId}/artifacts/${encodeURIComponent(name)}`,
    ),
  diffArtifact: (taskId: string, name: string, from: number, to: number) =>
    req<ArtifactDiffResponse>(
      `/v1/tasks/${taskId}/artifacts/${encodeURIComponent(name)}/diff?from=${from}&to=${to}`,
    ),
  taskGitDiff: (taskId: string) => req<GitDiffResponse>(`/v1/tasks/${taskId}/diff`),

  listGates: (taskId?: string, pendingOnly = false) => {
    const q = taskId
      ? `?task_id=${taskId}&pending_only=${pendingOnly}`
      : `?pending_only=${pendingOnly}`;
    return req<HumanGate[]>(`/v1/gates${q}`);
  },
  resolveGate: (
    gateId: string,
    expected_version: number,
    status: GateStatus,
    decision_option?: string,
    decision_comment?: string,
  ) =>
    req<HumanGate>(`/v1/gates/${gateId}/resolve`, {
      method: "POST",
      body: {
        expected_version,
        status,
        decision_option: decision_option ?? null,
        decision_comment: decision_comment ?? null,
      },
    }),

  listSkills: (projectId?: string) =>
    req<SkillSummary[]>(projectId ? `/v1/skills?project_id=${projectId}` : "/v1/skills"),
  listMcpTools: () => req<{ tools: Array<{ name: string; description: string }> }>("/v1/mcp/tools"),

  listProfiles: () => req<AgentProfile[]>("/v1/profiles"),
  upsertProfile: (profile: {
    id: string;
    display_name: string;
    runtime: RuntimeKind;
    provider_id?: string | null;
    model: string;
    effort?: string | null;
    mode?: string | null;
    default_access: AccessLevel;
    description: string;
  }) => req<AgentProfile>("/v1/profiles", { method: "POST", body: profile }),
  deleteProfile: (id: string) =>
    req<{ deleted: string }>(`/v1/profiles/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listProviders: () => req<ModelProviderView[]>("/v1/providers"),
  createProvider: (body: {
    name: string;
    kind: ProviderKind;
    base_url?: string;
    api_key: string;
    default_model: string;
  }) => req<ModelProviderView>("/v1/providers", { method: "POST", body }),
  deleteProvider: (id: string) =>
    req<{ deleted: string }>(`/v1/providers/${id}`, { method: "DELETE" }),
  testProvider: (id: string) =>
    req<ProviderTestResult>(`/v1/providers/${id}/test`, { method: "POST", body: {} }),

  listLocalAgents: (refresh = false) =>
    req<LocalAgentStatus[]>(refresh ? "/v1/local-agents?refresh=true" : "/v1/local-agents"),
  getRuntimePaths: () => req<RuntimePathsResponse>("/v1/settings/runtime-paths"),
  updateRuntimePaths: (agy_bin?: string, codex_bin?: string) =>
    req<RuntimePathsResponse>("/v1/settings/runtime-paths", {
      method: "PUT",
      body: { agy_bin: agy_bin || null, codex_bin: codex_bin || null },
    }),

  getQuota: (refresh = false) =>
    req<QuotaSnapshot>(refresh ? "/v1/quota?refresh=true" : "/v1/quota"),
  getUsage: (range: UsageRange) => req<UsageSummary>(`/v1/usage?range=${range}`),
};

export function startEventLoop(
  getAfterSeq: () => number,
  onConnected: () => void,
  onDisconnected: (reason: string) => void,
  onEvent: (env: EventEnvelope) => void,
): () => void {
  let stopped = false;
  let activeConn: WebSocketConnection | null = null;

  (async () => {
    while (!stopped) {
      try {
        const afterSeq = getAfterSeq();
        const url = `ws://127.0.0.1:${CORE_PORT}/v1/ws?after_seq=${afterSeq}&token=${CORE_TOKEN}`;
        const conn = await wsConnect(url);
        activeConn = conn;
        onConnected();

        while (!stopped) {
          const msg = await conn.read();
          if (msg === null) break;
          if (typeof msg === "string") {
            try {
              const env = JSON.parse(msg) as EventEnvelope;
              onEvent(env);
            } catch {
              // ignore malformed frame
            }
          }
        }
        onDisconnected("连接已断开");
      } catch (err) {
        onDisconnected(err instanceof Error ? err.message : String(err));
      } finally {
        activeConn = null;
      }
      if (!stopped) {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  })();

  return () => {
    stopped = true;
    if (activeConn) {
      void activeConn.close().catch(() => {});
    }
  };
}
