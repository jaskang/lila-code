import { computed, signal, Storage } from "nsh";
import { toast } from "nsh-longbridge";
import { api } from "./api";
import type { ChatModel, ChatRole, GroupMessage } from "./types";
import {
  activeProject,
  attachedSkill,
  clearDraft,
  dialog,
  draftKey,
  draftText,
  failures,
  mentions,
  modal,
  openChat,
  providers,
  relays,
  report,
  requestNotificationPermissionIfNeeded,
  roles,
  selectedAccessLevel,
  selectedModelOption,
  selectedProjectId,
  selectedTaskId,
  spaceId,
  syncSpace,
  tasks,
  transferTo,
  workers,
} from "./store";

export const members = computed(() =>
  roles().filter((r) => r.lead || activeProject()?.members.includes(r.id)),
);
export const lead = computed(() => roles().find((r) => r.lead));
export function modelFor(role?: ChatRole): ChatModel | null {
  if (role?.model) return role.model;
  const m = selectedModelOption();
  return m
    ? {
        model: m.model,
        runtime: m.runtime,
        effort: m.effort ?? null,
        provider_id: m.providerId ?? null,
        service_tier: m.serviceTier,
      }
    : null;
}
export function describe(role?: ChatRole) {
  const m = modelFor(role);
  return m ? [m.model, m.effort].filter(Boolean).join(" · ") : "待选择模型";
}

export const targets = computed(() => {
  const ids = mentions().length ? [...mentions()] : [lead()?.id];
  if (transferTo()) ids.push(transferTo());
  return ids.map((id) => roles().find((r) => r.id === id)).filter((r): r is ChatRole => !!r);
});
export const mentionQuery = computed(() =>
  activeProject()?.overview
    ? null
    : (draftText().match(/(?:^|[\s，。！？、：:])@([^\s@，。！？、：:]*)$/)?.[1] ?? null),
);
export function addMention(id: string) {
  if (!mentions().includes(id)) mentions.set([...mentions(), id]);
  transferTo.set("");
  if (mentionQuery() !== null) draftText.set(draftText().slice(0, draftText().lastIndexOf("@")));
}
export function changeText(value: string) {
  if (!activeProject()?.overview) {
    value = value.replace(
      /(^|[\s，。！？、：:])@([^\s@，。！？、：:]+)(?=[\s，。！？、：:])/g,
      (match, prefix, name) => {
        const role = roles().find((r) => r.name === name);
        if (!role) return match;
        if (!mentions().includes(role.id)) mentions.set([...mentions(), role.id]);
        transferTo.set("");
        return prefix;
      },
    );
  }
  draftText.set(mentions().length ? value.replace(/^\s*[：:，、]\s*/, "") : value);
}
export function moveFirst(id: string) {
  mentions.set([id, ...mentions().filter((x) => x !== id)]);
  transferTo.set("");
}
export function removeMention(id: string) {
  mentions.set(mentions().filter((x) => x !== id));
  transferTo.set("");
}
export async function membership(id: string, join: boolean) {
  const project = activeProject();
  if (!project) return;
  try {
    await api.setMember(project.id, id, join);
    if (!join && project.id === selectedProjectId()) removeMention(id);
    await syncSpace();
  } catch (e) {
    report(e);
  }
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
export const shareNotice = signal("");
const confirmed = new Map<string, string>();

export const failure = computed(() => failures()[selectedTaskId() ?? ""]?.message ?? "");

export function restoreFailed() {
  const last = failures()[draftKey()];
  if (!last) return;
  if (draftText().trim()) {
    toast("请先处理当前草稿");
    return;
  }
  draftText.set(last.text);
  transferTo.set("");
  mentions.set(last.remaining);
  attachedSkill.set(last.skill);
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
export async function submit(confirmedNotice = "") {
  const project = activeProject(),
    key = draftKey(),
    sid = spaceId(),
    value = draftText(),
    text = value.trim();
  if (!text || !project || sending() || busy()) return;
  if (!project.overview && /(^|[\s，。！？、：:])@/.test(value)) {
    toast("找不到这个角色，请从 @ 列表选择");
    return;
  }
  const list = targets();
  if (!list.length || list.length !== (mentions().length || 1) + (transferTo() ? 1 : 0)) {
    toast("有角色已移除，请重新选择");
    mentions.set([]);
    transferTo.set("");
    return;
  }
  const request: GroupMessage = {
    text,
    access: selectedAccessLevel(),
    recipients: [],
    skill: attachedSkill(),
    handoff: !!transferTo(),
    share_confirmed: true,
  };
  const destinations: { key: string; signature: string; label: string; api: boolean }[] = [];
  for (const role of list) {
    const model = modelFor(role);
    if (!model) {
      toast("先在设置里接入一个模型，草稿会保留");
      return;
    }
    const prov = providers().find((p) => p.id === model.provider_id);
    if (model.runtime === "api-provider" && !prov?.enabled) {
      toast("服务商不可用，请检查角色配置");
      return;
    }
    request.recipients.push({
      id: role.id,
      model,
      revision: role.revision,
      endpoint: prov?.base_url ?? null,
    });
    const signature = JSON.stringify([
      model.runtime,
      model.model,
      model.provider_id,
      prov?.base_url,
    ]);
    destinations.push({
      key: "lila.destination." + role.id,
      signature,
      label:
        role.name +
        " · " +
        (prov ? prov.name + " / " + prov.base_url : model.runtime) +
        " · " +
        model.model,
      api: !!prov,
    });
  }
  submitting.set([...submitting(), key]);
  let tid = selectedTaskId();
  try {
    const checks = await Promise.all(
      destinations.map(async (d) => {
        const dest = d.key + "." + key;
        const old = confirmed.get(dest) ?? (await Storage.getItem(dest).catch(() => null));
        return (d.api && !confirmed.has(dest)) || (old && old !== d.signature) ? d.label : "";
      }),
    );
    if (
      draftKey() !== key ||
      draftText() !== value ||
      request.access !== selectedAccessLevel() ||
      busy()
    )
      return;
    const notice = checks.filter(Boolean).join("\n");
    if (notice && notice !== confirmedNotice) {
      shareNotice.set(notice);
      dialog("share");
      return;
    }
    modal.set(null);
    if (!tid) {
      const title =
        text
          .replace(/^引用消息\s*/, "")
          .split("\n")[0]
          .trim() || text;
      const created = await api.createTask(project.id, Array.from(title).slice(0, 28).join(""));
      tid = created.id;
      if (sid === spaceId()) {
        tasks.set([created, ...tasks().filter((t) => t.id !== tid)]);
        if (key === draftKey()) {
          const ids = mentions(),
            transfer = transferTo();
          clearDraft(key, value);
          openChat(tid);
          draftText.set(mentions().length ? value.replace(/^\s*[：:，、]\s*/, "") : value);
          mentions.set(ids);
          transferTo.set(transfer);
          attachedSkill.set(request.skill);
        }
      }
    }
    submitting.set([...submitting(), tid]);
    await api.chat(tid, request);
    clearDraft(tid, value);
    if (key !== tid) clearDraft(key, value);
    for (const d of destinations) {
      const dest = d.key + "." + tid;
      confirmed.set(dest, d.signature);
      void Storage.setItem(dest, d.signature).catch(() => {});
    }
    void requestNotificationPermissionIfNeeded();
    if (sid === spaceId()) await syncSpace();
  } catch (e) {
    report(e);
  } finally {
    submitting.set(submitting().filter((x) => x !== key && x !== tid));
  }
}

export async function steer() {
  const w = activeWorker(),
    text = draftText(),
    key = draftKey();
  if (
    !text.trim() ||
    w?.runtime !== "codex" ||
    w.status !== "running" ||
    sending() ||
    mentions().length ||
    attachedSkill()
  )
    return;
  submitting.set([...submitting(), key]);
  try {
    await api.sendPrompt(w.id, text, true);
    clearDraft(key, text);
  } catch (e) {
    report(e);
  } finally {
    submitting.set(submitting().filter((x) => x !== key));
  }
}
export async function archiveTopic(id: string, restore = false) {
  try {
    const t = await api.updateTask(id, { status: restore ? "active" : "archived" });
    if (selectedTaskId() === id && !restore) openChat(activeProject()!.chat_id);
    await syncSpace();
    if (restore) openChat(t.id);
    toast(restore ? "已恢复话题" : "已移到「已归档」");
  } catch (e) {
    report(e);
  }
}
