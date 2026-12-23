import { connect as wsConnect, type WebSocketConnection } from "websocket";
import type {
  ArtifactDiffResponse,
  ArtifactSummary,
  ArtifactVersion,
  ArtifactVersionSummary,
  AttachmentRef,
  ChatRole,
  CloneSkillResponse,
  ContextUsage,
  EventEnvelope,
  GateStatus,
  GitDiffResponse,
  GroupMessage,
  HumanGate,
  LocalAgentStatus,
  Project,
  QueuedMessage,
  QuotaSnapshot,
  RepoFileEntry,
  RuntimePathsResponse,
  SkillContentResponse,
  SkillSummary,
  SpaceProject,
  Task,
  TaskStatus,
  TranscriptEntry,
  UsageRange,
  UsageSummary,
  WorkerSession,
  WorkspaceSnapshot,
} from "./types";

export const CORE_PORT = 47910;
export const CORE_BASE_URL = `http://127.0.0.1:${CORE_PORT}`;

let runtimeAuthToken = "";

export function setCoreToken(token: string) {
  runtimeAuthToken = token;
}

export function getCoreToken(): string {
  return runtimeAuthToken;
}

export function attachmentUrl(id: string): string {
  const tok = runtimeAuthToken ? `?token=${encodeURIComponent(runtimeAuthToken)}` : "";
  return `${CORE_BASE_URL}/v1/attachments/${encodeURIComponent(id)}${tok}`;
}

async function req<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (runtimeAuthToken) {
    headers.Authorization = `Bearer ${runtimeAuthToken}`;
  }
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
    let msg = txt;
    try {
      const parsed = JSON.parse(txt) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      // keep raw text
    }
    throw new Error(msg || `${init.method ?? "GET"} ${path} (${resp.status})`);
  }
  return (await resp.json()) as T;
}

export const api = {
  workspace: () => req<WorkspaceSnapshot>("/v1/workspace"),
  search: (q: string) =>
    req<Array<[string, string]>>(`/v1/workspace/search?q=${encodeURIComponent(q)}`),
  addProject: (name?: string, root_path?: string, create_if_missing = false) =>
    req<SpaceProject>("/v1/workspace/projects", {
      method: "POST",
      body: { name, root_path, create_if_missing },
    }),
  renameProject: (id: string, name: string) =>
    req<Project>(`/v1/projects/${id}`, { method: "PATCH", body: { name } }),
  deleteProject: (id: string) =>
    req<{ deleted: string }>(`/v1/projects/${id}`, { method: "DELETE" }),

  listRoles: () => req<ChatRole[]>("/v1/roles"),
  saveRole: (body: ChatRole) => req<ChatRole>("/v1/roles", { method: "POST", body }),
  deleteRole: (roleId: string) => req<null>(`/v1/roles/${roleId}`, { method: "DELETE" }),
  setMember: (pid: string, role: string, add: boolean) =>
    req<null>(`/v1/projects/${pid}/members/${role}`, { method: add ? "PUT" : "DELETE" }),

  chat: (id: string, body: GroupMessage) =>
    req<null>(`/v1/tasks/${id}/chat`, { method: "POST", body }),
  stopChat: (id: string) => req<null>(`/v1/tasks/${id}/chat`, { method: "DELETE" }),

  listQueue: (taskId: string) => req<QueuedMessage[]>(`/v1/tasks/${taskId}/queue`),
  deleteQueueItem: (taskId: string, itemId: string) =>
    req<null>(`/v1/tasks/${taskId}/queue/${itemId}`, { method: "DELETE" }),
  sendQueueItem: (taskId: string, itemId: string) =>
    req<null>(`/v1/tasks/${taskId}/queue/${itemId}/send`, { method: "POST", body: {} }),

  spawnSubtask: (
    parentTaskId: string,
    body: { title?: string; summary: string; source_message_id?: string; goal?: string },
  ) => req<Task>(`/v1/tasks/${parentTaskId}/spawn-subtask`, { method: "POST", body }),

  getContextUsage: (taskId: string) => req<ContextUsage>(`/v1/tasks/${taskId}/context`),
  clearContext: (taskId: string) =>
    req<null>(`/v1/tasks/${taskId}/context/clear`, { method: "POST", body: {} }),
  compactContext: (taskId: string) =>
    req<ContextUsage>(`/v1/tasks/${taskId}/context/compact`, { method: "POST", body: {} }),

  uploadAttachment: (taskId: string, body: { name: string; mime: string; data_base64: string }) =>
    req<AttachmentRef>(`/v1/tasks/${taskId}/attachments`, { method: "POST", body }),

  listTaskFiles: (taskId: string, q = "") =>
    req<RepoFileEntry[]>(`/v1/tasks/${taskId}/files?q=${encodeURIComponent(q)}`),

  health: () => req<{ status: string; version: string; latest_seq: number }>("/health"),
  updateTask: (
    taskId: string,
    patch: { title?: string; status?: TaskStatus; active_skill?: string | null },
  ) => req<Task>(`/v1/tasks/${taskId}`, { method: "PATCH", body: patch }),
  deleteTask: (taskId: string) =>
    req<{ deleted: string }>(`/v1/tasks/${taskId}`, { method: "DELETE" }),
  getTaskTranscript: (taskId: string, workerId?: string) =>
    req<TranscriptEntry[]>(
      workerId
        ? `/v1/tasks/${taskId}/transcript?worker_id=${encodeURIComponent(workerId)}`
        : `/v1/tasks/${taskId}/transcript`,
    ),

  listWorkers: (taskId: string) => req<WorkerSession[]>(`/v1/tasks/${taskId}/workers`),
  interruptWorker: (workerId: string) =>
    req<{ status: string }>(`/v1/workers/${workerId}/interrupt`, { method: "POST", body: {} }),

  listArtifacts: (taskId: string) => req<ArtifactSummary[]>(`/v1/tasks/${taskId}/artifacts`),
  listArtifactVersions: (taskId: string, name: string) =>
    req<ArtifactVersionSummary[]>(
      `/v1/tasks/${taskId}/artifacts/${encodeURIComponent(name)}/versions`,
    ),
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
    allow_scope?: "once" | "task_pattern",
  ) =>
    req<HumanGate>(`/v1/gates/${gateId}/resolve`, {
      method: "POST",
      body: {
        expected_version,
        status,
        decision_option: decision_option ?? null,
        decision_comment: decision_comment ?? null,
        allow_scope: allow_scope ?? null,
      },
    }),

  listSkills: (projectId?: string) =>
    req<SkillSummary[]>(projectId ? `/v1/skills?project_id=${projectId}` : "/v1/skills"),
  readSkill: (name: string, projectId?: string) =>
    req<SkillContentResponse>(
      projectId
        ? `/v1/skills/${encodeURIComponent(name)}?project_id=${encodeURIComponent(projectId)}`
        : `/v1/skills/${encodeURIComponent(name)}`,
    ),
  cloneSkill: (name: string, scope: "user_global" | "repository", project_id?: string | null) =>
    req<CloneSkillResponse>(`/v1/skills/${encodeURIComponent(name)}/clone`, {
      method: "POST",
      body: { scope, project_id: project_id ?? null },
    }),
  listMcpTools: () => req<{ tools: Array<{ name: string; description: string }> }>("/v1/mcp/tools"),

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
        const tokenParam = encodeURIComponent(runtimeAuthToken);
        const url = `ws://127.0.0.1:${CORE_PORT}/v1/ws?after_seq=${afterSeq}&token=${tokenParam}`;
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
