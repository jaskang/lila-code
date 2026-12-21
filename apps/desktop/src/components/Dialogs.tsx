import { computed, Scroll, signal, Text, View } from "nsh";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Input,
  Select,
  Textarea,
} from "nsh-longbridge";
import { api } from "../api";
import {
  activeProject,
  dialog,
  dialogId,
  draftText,
  modal,
  modelFamilies,
  openChat,
  pending,
  projects,
  roles,
  spaceId,
  spaces,
  syncSpace,
  tasks,
  type DialogKind,
} from "../store";
import { archiveTopic, describe, shareNotice, submit } from "../chat";
import { Avatar } from "./Members";
import type { ChatModel } from "../types";

const titles: Record<DialogKind, string> = {
  space: "新建空间",
  project: "创建无仓库项目",
  role: "角色配置",
  roles: "空间角色",
  removeRole: "删除空间角色",
  archive: "已归档",
  removeTopic: "永久删除话题",
  removeProject: "移除项目",
  rename: "重命名话题",
  pending: "待确认",
  share: "确认共享上下文",
  quote: "引用项目原文",
};
const descriptions: Partial<Record<DialogKind, string>> = {
  role: "修改将从下一条消息起应用到整个空间。",
  share:
    "下列模型会收到本轮请求、近期公开对话和本轮前序回复。空间概览还会提供本空间全部项目概况。直连 API 无法操作本地文件。",
  quote: "只将选中的消息加入草稿，发送后在空间中共享。",
  removeRole: "该角色将从本空间所有项目移出，历史消息会保留。",
  removeProject: "永久清除本项目的群聊、话题、文档版本和审批记录。磁盘目录和代码会保留。",
  removeTopic: "永久清除本话题的对话、文档版本和审批记录。磁盘目录和代码会保留。",
};
function QuotePicker() {
  const title = signal(""),
    items = signal<string[]>([]),
    selected = signal(""),
    error = signal("");
  let ticket = 0;
  async function load(tid: string, label: string) {
    const n = ++ticket;
    try {
      error.set("");
      const [messages, ws] = await Promise.all([api.getTaskTranscript(tid), api.listWorkers(tid)]);
      if (n !== ticket) return;
      const lines = messages
        .filter(
          (m) =>
            !m.is_tool &&
            !m.is_thought &&
            !m.is_error &&
            ["user", "assistant", "agent"].includes(m.role) &&
            ws.some((w) => w.id === m.worker_id && !w.parent_worker_id),
        )
        .slice(-6)
        .reverse()
        .map(
          (m) =>
            (m.role === "user" ? "我" : ws.find((w) => w.id === m.worker_id)?.title) +
            " · " +
            m.text,
        );
      if (!lines.length) throw new Error("这个项目还没有公开消息");
      title.set(label);
      items.set(lines);
    } catch (e) {
      error.set(String(e));
    }
  }
  return (
    <View class="gap-2">
      <If when={!title()}>
        <Scroll class="max-h-[300px]">
          <Each of={projects().filter((p) => !p.overview)} key={(p) => p.id}>
            {(p) => (
              <Button
                variant="ghost"
                icon="folder"
                class="justify-start"
                accessibilityLabel={"引用项目 " + p().name}
                onPress={() => void load(p().chat_id, p().name)}
              >
                {p().name}
              </Button>
            )}
          </Each>
        </Scroll>
      </If>
      <If when={!!title()}>
        <Button
          variant="ghost"
          class="justify-start"
          icon="chevron-left"
          onPress={() => {
            if (selected()) selected.set("");
            else title.set("");
          }}
        >
          {title()}
        </Button>
        <If
          when={!!selected()}
          else={
            <Scroll class="max-h-[272px]">
              <Each of={items()} key={(_, i) => String(i)}>
                {(line) => (
                  <View class="rounded-lg p-3 hover:bg-accent" onPress={() => selected.set(line())}>
                    <Text class="truncate text-sm text-foreground">{line()}</Text>
                  </View>
                )}
              </Each>
            </Scroll>
          }
        >
          <Text class="text-sm font-medium text-foreground">允许主助手查看这条消息？</Text>
          <Scroll class="max-h-[210px]">
            <Text class="text-sm leading-relaxed text-muted-foreground">{selected()}</Text>
          </Scroll>
          <Button
            onPress={() => {
              if (activeProject()?.overview) {
                draftText.set(draftText() + "「" + title() + "」" + selected() + "\n");
                modal.set(null);
              }
            }}
          >
            引用到草稿
          </Button>
        </If>
      </If>
      <If when={!!error()}>
        <Text class="text-xs text-warning-foreground">{error()}</Text>
      </If>
    </View>
  );
}
function DialogBody(props: { kind: DialogKind }) {
  const kind = props.kind,
    id = dialogId(),
    sid = spaceId();
  const role = roles().find((r) => r.id === id);
  const name = signal(
    role?.name ??
      tasks().find((t) => t.id === id)?.title ??
      projects().find((p) => p.id === id)?.name ??
      "",
  );
  const prompt = signal(role?.prompt ?? "");
  const preset = role?.model;
  const key = signal(
    preset
      ? (modelFamilies().find(
          (f) =>
            f.runtime === preset.runtime &&
            (f.providerId ?? null) === preset.provider_id &&
            (f.baseModelId === preset.model ||
              Object.values(f.effortToModelId).includes(preset.model)),
        )?.key ?? "missing")
      : "default",
  );
  const family = computed(() => modelFamilies().find((f) => f.key === key()));
  const effort = signal(preset?.effort ?? "");
  const saving = signal(false),
    error = signal("");
  const archived = computed(() => tasks().filter((t) => t.status === "archived"));
  const save = async () => {
    if (saving()) return;
    saving.set(true);
    error.set("");
    try {
      if (kind === "share") {
        await submit(shareNotice());
        return;
      }
      if (["role", "rename", "space", "project"].includes(kind) && !name().trim())
        throw new Error("请填写名称");
      if (kind === "space") {
        const space = await api.createSpace(name().trim());
        spaces.set([...spaces(), space]);
        await syncSpace(space.id);
      } else if (kind === "project") {
        const p = await api.addProject(sid, name().trim());
        await syncSpace(sid, p.chat_id);
      } else if (kind === "role") {
        const f = family();
        if (!f && key() !== "default") throw new Error("原模型不可用，请重新选择");
        const level = f?.efforts.includes(effort()) ? effort() : (f?.defaultEffort ?? null);
        const model: ChatModel | null = f
          ? {
              model: f.effortToModelId[level ?? ""] ?? f.baseModelId,
              runtime: f.runtime,
              provider_id: f.providerId ?? null,
              service_tier: null,
              effort: level,
            }
          : null;
        await api.saveRole(sid, {
          id,
          name: name().trim(),
          lead: !!role?.lead,
          model,
          prompt: prompt(),
          revision: role?.revision ?? 0,
        });
      } else if (kind === "removeRole") await api.deleteRole(sid, id);
      else if (kind === "rename") await api.updateTask(id, { title: name().trim() });
      else if (kind === "removeTopic") await api.deleteTask(id);
      else if (kind === "removeProject") await api.deleteProject(id);
      if (sid === spaceId()) await syncSpace();
      modal.set(null);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      saving.set(false);
    }
  };
  return (
    <DialogContent class="w-[460px]">
      <DialogHeader>
        <DialogTitle>{titles[kind]}</DialogTitle>
        <If when={!!descriptions[kind]}>
          <DialogDescription>{descriptions[kind]}</DialogDescription>
        </If>
      </DialogHeader>
      <View class="gap-3 py-2">
        <If when={["space", "project", "rename", "role"].includes(kind)}>
          <Input
            autoFocus
            accessibilityLabel="名称"
            placeholder={kind === "role" ? "角色名称" : kind === "project" ? "项目名称" : "名称"}
            value={name()}
            onChange={({ value }) => name.set(value)}
          />
        </If>
        <If when={kind === "role"}>
          <If when={!role}>
            <View class="flex-row items-center gap-1">
              <Each
                of={[
                  ["产品经理", "从用户目标出发，明确操作流程、边界情况和验收条件。"],
                  ["工程师", "阅读项目约定，说明实现思路，完成改动并运行相关测试。"],
                  ["审查员", "按影响程度列出问题，标注文件和位置，并给出验证方法。"],
                ]}
                key={(item) => item[0]}
              >
                {(item) => (
                  <Button
                    size="xs"
                    variant="secondary"
                    onPress={() => {
                      name.set(item()[0]);
                      prompt.set(item()[1]);
                    }}
                  >
                    {item()[0]}
                  </Button>
                )}
              </Each>
            </View>
          </If>
          <Text class="text-xs text-muted-foreground">模型</Text>
          <Select
            value={key()}
            items={[
              { value: "default", title: "跟随对话模型" },
              ...modelFamilies().map((f) => ({
                value: f.key,
                title: f.groupLabel + " · " + f.displayName,
              })),
            ]}
            onChange={({ value }) => {
              key.set(value ?? "default");
              effort.set(family()?.defaultEffort ?? "");
            }}
          />
          <If when={key() === "missing"}>
            <Text class="text-xs text-warning-foreground">原模型 {preset?.model} 当前不可用</Text>
          </If>
          <If when={(family()?.efforts.length ?? 0) > 0}>
            <Text class="text-xs text-muted-foreground">推理强度</Text>
            <Select
              items={(family()?.efforts ?? []).map((e) => ({ value: e, title: e }))}
              value={effort()}
              onChange={({ value }) => effort.set(value ?? "")}
            />
          </If>
          <Text class="text-xs text-muted-foreground">预设提示词</Text>
          <Textarea
            class="min-h-[90px] max-h-[145px]"
            accessibilityLabel="预设提示词"
            value={prompt()}
            onChange={({ value }) => prompt.set(value)}
          />
          <If when={!!role && !role.lead}>
            <Button
              variant="ghost"
              size="xs"
              class="text-destructive-foreground"
              onPress={() => dialog("removeRole", id)}
            >
              删除角色…
            </Button>
          </If>
        </If>
        <If when={kind === "roles"}>
          <Scroll class="max-h-[318px]">
            <Each of={roles()} key={(r) => r.id}>
              {(r) => (
                <View
                  class="flex-row items-center gap-3 rounded-lg p-2 hover:bg-accent"
                  onPress={() => dialog("role", r().id)}
                >
                  <Avatar name={r().name} />
                  <Text class="flex-1 truncate text-sm font-medium text-foreground">
                    {r().name}
                    {r().lead ? " · 主助手" : ""}
                  </Text>
                  <Text class="truncate text-xs text-muted-foreground">{describe(r())}</Text>
                </View>
              )}
            </Each>
          </Scroll>
          <Button icon="plus" onPress={() => dialog("role")}>
            创建角色
          </Button>
        </If>
        <If when={kind === "share"}>
          <Text class="text-sm text-foreground">{shareNotice()}</Text>
        </If>
        <If when={kind.startsWith("remove")}>
          <Text class="text-sm font-semibold text-foreground">{name()}</Text>
        </If>
        <If when={kind === "archive"}>
          <If when={!archived().length}>
            <Text class="text-sm text-muted-foreground">还没有已归档的话题</Text>
          </If>
          <Scroll class="max-h-[320px]">
            <Each of={archived()} key={(t) => t.id}>
              {(t) => (
                <View class="flex-row items-center gap-1 py-2">
                  <Text class="flex-1 truncate text-sm text-foreground">{t().title}</Text>
                  <Button
                    size="xs"
                    variant="outline"
                    onPress={() => void archiveTopic(t().id, true)}
                  >
                    恢复
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    class="text-destructive-foreground"
                    onPress={() => dialog("removeTopic", t().id)}
                  >
                    永久删除…
                  </Button>
                </View>
              )}
            </Each>
          </Scroll>
        </If>
        <If when={kind === "pending"}>
          <If when={!pending().length}>
            <Text class="text-sm text-muted-foreground">没有待确认事项</Text>
          </If>
          <Scroll class="max-h-[320px]">
            <Each of={pending()} key={(g) => g.id}>
              {(g) => (
                <Button
                  variant="ghost"
                  class="justify-start"
                  onPress={() => openChat(g().task_id, g().id)}
                >
                  {tasks().find((t) => t.id === g().task_id)?.title} · {g().title}
                </Button>
              )}
            </Each>
          </Scroll>
        </If>
        <If when={kind === "quote"}>
          <QuotePicker />
        </If>
        <If when={!!error()}>
          <Text class="text-xs text-destructive-foreground">{error()}</Text>
        </If>
      </View>
      <If when={!["roles", "pending", "archive", "quote"].includes(kind)}>
        <DialogFooter>
          <Button variant="outline" onPress={() => modal.set(null)}>
            取消
          </Button>
          <Button
            disabled={saving()}
            variant={kind.startsWith("remove") ? "destructive" : "default"}
            onPress={() => void save()}
          >
            {kind === "share"
              ? "确认发送"
              : kind.startsWith("remove")
                ? titles[kind]
                : kind === "project" || kind === "space"
                  ? "创建"
                  : "保存"}
          </Button>
        </DialogFooter>
      </If>
    </DialogContent>
  );
}

export function Dialogs() {
  return (
    <Dialog
      open={modal() !== null}
      onOpenChange={({ open }) => {
        if (!open) modal.set(null);
      }}
    >
      <Each of={modal() ? [modal()!] : []} key={(k) => k}>
        {(k) => <DialogBody kind={k()} />}
      </Each>
    </Dialog>
  );
}
