import { computed, signal } from "nsh";
import { toast } from "nsh-longbridge";
import { api } from "./api";
import type { AccessLevel, ChatModel, ChatRole, ChatSendMode, GroupMessage } from "./types";
import {
  activeProject,
  attachedSkill,
  clearDraft,
  composerRevision,
  coreConnected,
  draftAttachments,
  draftKey,
  draftQuote,
  draftReferences,
  draftResponderId,
  draftText,
  failures,
  loadTaskDetails,
  openChat,
  relays,
  report,
  requestNotificationPermissionIfNeeded,
  roles,
  selectedAccessLevel,
  selectedModelOption,
  selectedTaskId,
  syncWorkspace,
  workers,
} from "./store";

export const lead = computed(() => roles().find((r) => r.lead) ?? roles()[0]);

export const activeResponder = computed<ChatRole | undefined>(() => {
  const id = draftResponderId();
  if (id) {
    const found = roles().find((r) => r.id === id);
    if (found) return found;
  }
  return lead();
});

export function modelFor(role?: ChatRole): ChatModel | null {
  if (role?.model) return role.model;
  const m = selectedModelOption();
  return m
    ? {
        model: m.model,
        runtime: m.runtime,
        effort: m.effort ?? null,
        provider_id: null,
        service_tier: m.serviceTier,
      }
    : null;
}

export function describeRoleModel(role?: ChatRole): string {
  const m = modelFor(role);
  return m ? [m.model, m.effort].filter(Boolean).join(" · ") : "未配置模型";
}

export function accessLabel(level: AccessLevel): string {
  if (level === "read-only") return "只读";
  if (level === "full") return "完全权限";
  return "工作区可写";
}

export function effectiveAccess(turn: AccessLevel, role?: ChatRole): AccessLevel {
  const rank: Record<AccessLevel, number> = { "read-only": 0, workspace: 1, full: 2 };
  const cap = role?.max_access ?? "workspace";
  return rank[turn] <= rank[cap] ? turn : cap;
}

export function selectResponder(roleId: string, notifyReplace = false) {
  const prev = draftResponderId();
  const nextRole = roles().find((r) => r.id === roleId);
  if (!nextRole) return;
  if (notifyReplace && prev && prev !== roleId) {
    toast(`本轮响应角色已切换为 @${nextRole.name}`);
  }
  draftResponderId.set(roleId);
}

export function setSkillChoice(skillName: string | null, notifyReplace = false) {
  const prev = attachedSkill();
  if (notifyReplace && prev && skillName && prev !== skillName) {
    toast(`本轮技能已替换为 /${skillName}`);
  }
  attachedSkill.set(skillName);
}

export function addReference(refLabel: string) {
  const clean = refLabel.trim();
  if (!clean) return;
  if (!draftReferences().includes(clean)) {
    draftReferences.set([...draftReferences(), clean]);
  }
}

export function removeReference(refLabel: string) {
  draftReferences.set(draftReferences().filter((r) => r !== refLabel));
}

export const job = computed(() => relays()[selectedTaskId() ?? ""]);
export const activeWorker = computed(() =>
  workers().find((w) =>
    job()?.worker_id
      ? w.id === job().worker_id
      : ["running", "starting", "waiting_approval"].includes(w.status),
  ),
);
export const busy = computed(() => !!job() || !!activeWorker());

const submitting = signal<string[]>([]);
export const sending = computed(() => submitting().includes(draftKey()));
export const failure = computed(() => failures()[selectedTaskId() ?? ""]?.message ?? "");

export function retryFailed() {
  const tid = selectedTaskId();
  if (!tid) return;
  const last = failures()[tid];
  if (!last) return;
  draftText.set(last.text);
  if (last.remaining[0]) draftResponderId.set(last.remaining[0]);
  attachedSkill.set(last.skill);
  selectedAccessLevel.set(last.access);
  composerRevision.set(composerRevision() + 1);
}

export async function stop() {
  const id = selectedTaskId();
  if (!id) return;
  try {
    if (job()) await api.stopChat(id);
    else if (activeWorker()) await api.interruptWorker(activeWorker()!.id);
  } catch (e) {
    report(e);
  }
}

export async function submit(modeOverride?: ChatSendMode) {
  const tid = selectedTaskId();
  const project = activeProject();
  const key = draftKey();
  const rawText = draftText();
  const text = rawText.trim();
  const atts = draftAttachments();

  if (!tid || !project || !coreConnected() || sending()) return;
  if (!text && atts.length === 0) return;

  const responder = activeResponder();
  if (!responder) {
    toast("未找到响应角色");
    return;
  }
  const model = modelFor(responder);
  if (!model) {
    toast("请先在设置中配置可用模型，草稿已保留");
    return;
  }

  const mode: ChatSendMode = modeOverride ?? (busy() ? "enqueue" : "send");

  submitting.set([...submitting(), key]);
  try {
    // Upload any pending local attachments first
    const uploadedIds: string[] = [];
    for (const att of atts) {
      if (att.id) {
        uploadedIds.push(att.id);
      } else if (att.dataBase64) {
        const res = await api.uploadAttachment(tid, {
          name: att.name,
          mime: att.mime,
          data_base64: att.dataBase64,
        });
        uploadedIds.push(res.id);
      }
    }

    const request: GroupMessage = {
      text,
      responder: {
        id: responder.id,
        revision: responder.revision,
        model,
        endpoint: null,
      },
      access: selectedAccessLevel(),
      skill: attachedSkill(),
      mode,
      references: draftReferences(),
      attachments: uploadedIds,
      quote: draftQuote(),
    };

    await api.chat(tid, request);
    clearDraft(tid, rawText);
    if (mode === "enqueue") {
      toast("已加入待发送队列");
    } else if (mode === "steer") {
      toast("已立即补充到当前回合");
    }
    void requestNotificationPermissionIfNeeded();
    await syncWorkspace();
    await loadTaskDetails(tid);
  } catch (e) {
    report(e);
  } finally {
    submitting.set(submitting().filter((x) => x !== key));
  }
}

export async function sendQueuedItem(itemId: string) {
  const tid = selectedTaskId();
  if (!tid) return;
  try {
    await api.sendQueueItem(tid, itemId);
    await syncWorkspace();
    await loadTaskDetails(tid);
  } catch (e) {
    report(e);
  }
}

export async function cancelQueuedItem(itemId: string) {
  const tid = selectedTaskId();
  if (!tid) return;
  try {
    await api.deleteQueueItem(tid, itemId);
    await syncWorkspace();
    await loadTaskDetails(tid);
  } catch (e) {
    report(e);
  }
}

export async function spawnSubtaskFromMessage(summary: string, sourceMessageId?: string) {
  const tid = selectedTaskId();
  if (!tid) return;
  try {
    const clean = summary.trim();
    const firstLine =
      clean
        .split("\n")
        .map((l) => l.replace(/^#+\s*/, "").trim())
        .find((l) => l.length > 0) ?? "专项任务";
    const title = Array.from(firstLine).slice(0, 28).join("");
    const subtask = await api.spawnSubtask(tid, {
      title,
      summary: clean.slice(0, 240),
      source_message_id: sourceMessageId,
      goal: clean.slice(0, 400),
    });
    await syncWorkspace(subtask.id);
    toast(`已拆为专项任务「${subtask.title}」`);
  } catch (e) {
    report(e);
  }
}

export async function clearCurrentContext() {
  const tid = selectedTaskId();
  if (!tid || busy()) return;
  try {
    await api.clearContext(tid);
    await loadTaskDetails(tid);
    toast("上下文已清空，历史记录与文档已保留");
  } catch (e) {
    report(e);
  }
}

export async function compactCurrentContext() {
  const tid = selectedTaskId();
  if (!tid || busy()) return;
  try {
    await api.compactContext(tid);
    await loadTaskDetails(tid);
    toast("上下文已压缩并重置会话");
  } catch (e) {
    report(e);
  }
}

export async function archiveTopic(id: string, restore = false) {
  try {
    const t = await api.updateTask(id, { status: restore ? "active" : "archived" });
    if (selectedTaskId() === id && !restore) {
      const proj = activeProject();
      if (proj) openChat(proj.chat_id);
    }
    await syncWorkspace(restore ? t.id : undefined);
    toast(restore ? "已恢复专项任务" : "已归档到「项目与归档」");
  } catch (e) {
    report(e);
  }
}
