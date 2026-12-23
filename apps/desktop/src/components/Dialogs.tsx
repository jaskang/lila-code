import { computed, Scroll, signal, Text, View } from "nsh";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Separator,
} from "nsh-longbridge";
import { api } from "../api";
import {
  dialogId,
  failedTaskIds,
  failures,
  modal,
  openChat,
  pending,
  projects,
  selectedAccessLevel,
  settingsDirty,
  settingsUnsavedAction,
  syncWorkspace,
  tasks,
  type DialogKind,
} from "../store";
import { raisedDialogStyle } from "./Surfaces";

const titles: Record<DialogKind, string> = {
  project: "新建空白项目",
  renameProject: "重命名项目",
  removeProject: "移除项目",
  renameTask: "重命名任务",
  removeTopic: "永久删除任务",
  pending: "待处理",
  fullAccessConfirm: "切换到完全权限？",
};

const descriptions: Partial<Record<DialogKind, string>> = {
  project: "填写项目名称（可选指定本地目录路径，目录不存在时将自动创建）。",
  removeProject: "永久清除本项目的主群聊、专项任务、文档版本和审批记录。磁盘上的代码目录会保留。",
  removeTopic: "永久清除本任务的对话、文档版本和审批记录。磁盘目录和代码会保留。",
  fullAccessConfirm:
    "完全权限可能允许 Agent 在不弹出命令授权的情况下直接执行本地命令和修改文件。实际权限仍受当前角色权限上限约束。",
};

function DialogBody(props: { kind: DialogKind }) {
  const kind = props.kind;
  const id = dialogId();

  const name = signal(
    kind === "renameTask"
      ? (tasks().find((t) => t.id === id)?.title ?? "")
      : kind === "renameProject" || kind === "removeProject"
        ? (projects().find((p) => p.id === id)?.name ?? "")
        : kind === "removeTopic"
          ? (tasks().find((t) => t.id === id)?.title ?? "")
          : "",
  );
  const pathDraft = signal("");
  const saving = signal(false);
  const error = signal("");

  // Group pending gates + failed tasks by project
  const groupedAttention = computed(() => {
    const byProject: Array<{
      projectId: string;
      projectName: string;
      gates: ReturnType<typeof pending>;
      failedTasks: Array<{ id: string; title: string; reason: string }>;
    }> = [];

    for (const p of projects()) {
      const projTaskIds = new Set(tasks().filter((t) => t.project_id === p.id).map((t) => t.id));
      const projGates = pending().filter((g) => projTaskIds.has(g.task_id));
      const projFails = failedTaskIds()
        .filter((tid) => projTaskIds.has(tid))
        .map((tid) => ({
          id: tid,
          title: tasks().find((t) => t.id === tid)?.title ?? "任务",
          reason: failures()[tid]?.message ?? "执行失败",
        }));
      if (projGates.length > 0 || projFails.length > 0) {
        byProject.push({
          projectId: p.id,
          projectName: p.name,
          gates: projGates,
          failedTasks: projFails,
        });
      }
    }
    return byProject;
  });

  const confirm = async () => {
    if (saving()) return;
    if (kind === "fullAccessConfirm") {
      selectedAccessLevel.set("full");
      modal.set(null);
      return;
    }
    saving.set(true);
    error.set("");
    try {
      if (["project", "renameProject", "renameTask"].includes(kind) && !name().trim()) {
        throw new Error("请填写名称");
      }
      if (kind === "project") {
        const root = pathDraft().trim() || undefined;
        const created = await api.addProject(name().trim(), root, true);
        await syncWorkspace(created.chat_id);
      } else if (kind === "renameProject") {
        await api.renameProject(id, name().trim());
        await syncWorkspace();
      } else if (kind === "renameTask") {
        await api.updateTask(id, { title: name().trim() });
        await syncWorkspace();
      } else if (kind === "removeTopic") {
        await api.deleteTask(id);
        await syncWorkspace();
      } else if (kind === "removeProject") {
        await api.deleteProject(id);
        await syncWorkspace();
      }
      modal.set(null);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      saving.set(false);
    }
  };

  return (
    <DialogContent style={raisedDialogStyle()} class="w-[460px] border border-dialog-border">
      <DialogHeader>
        <DialogTitle>{titles[kind]}</DialogTitle>
        <If when={!!descriptions[kind]}>
          <DialogDescription>{descriptions[kind]}</DialogDescription>
        </If>
      </DialogHeader>

      <View class="gap-3 py-2">
        <If when={["project", "renameProject", "renameTask"].includes(kind)}>
          <Input
            autoFocus
            accessibilityLabel="名称"
            placeholder={kind === "project" ? "例如：lila-demo" : "名称"}
            value={name()}
            onChange={({ value }) => name.set(value)}
          />
        </If>

        <If when={kind === "project"}>
          <Input
            accessibilityLabel="本地目录路径"
            placeholder="本地目录路径（留空将在应用数据目录自动创建）"
            value={pathDraft()}
            onChange={({ value }) => pathDraft.set(value)}
          />
        </If>

        <If when={kind === "removeProject" || kind === "removeTopic"}>
          <Text class="text-sm font-semibold text-foreground">{name()}</Text>
        </If>

        <If when={kind === "pending"}>
          <If
            when={groupedAttention().length > 0}
            else={<Text class="text-sm text-muted-foreground">当前没有待审批项或失败任务</Text>}
          >
            <Scroll class="max-h-[340px]">
              <View class="gap-3">
                <Each of={groupedAttention()} key={(g) => g.projectId}>
                  {(group, idx) => (
                    <View class="gap-1.5">
                      <If when={idx() > 0}>
                        <Separator />
                      </If>
                      <Text class="text-xs font-medium text-muted-foreground">
                        {group().projectName}
                      </Text>
                      <Each of={group().gates} key={(g) => g.id}>
                        {(g) => (
                          <Button
                            variant="ghost"
                            size="sm"
                            class="justify-start"
                            onPress={() => {
                              modal.set(null);
                              openChat(g().task_id, g().id);
                            }}
                          >
                            {`[审批] ${tasks().find((t) => t.id === g().task_id)?.title ?? ""} · ${g().title}`}
                          </Button>
                        )}
                      </Each>
                      <Each of={group().failedTasks} key={(f) => f.id}>
                        {(f) => (
                          <Button
                            variant="ghost"
                            size="sm"
                            class="justify-start text-destructive-foreground"
                            onPress={() => {
                              modal.set(null);
                              openChat(f().id);
                            }}
                          >
                            {`[失败] ${f().title} · ${f().reason}`}
                          </Button>
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>
        </If>

        <If when={!!error()}>
          <Text class="text-xs text-destructive-foreground">{error()}</Text>
        </If>
      </View>

      <If when={kind !== "pending"}>
        <DialogFooter>
          <Button variant="outline" onPress={() => modal.set(null)}>
            取消
          </Button>
          <Button
            disabled={saving()}
            variant={
              kind === "removeProject" || kind === "removeTopic" || kind === "fullAccessConfirm"
                ? "destructive"
                : "default"
            }
            onPress={() => void confirm()}
          >
            {kind === "fullAccessConfirm"
              ? "确认启用完全权限"
              : kind === "removeProject" || kind === "removeTopic"
                ? titles[kind]
                : kind === "project"
                  ? "创建"
                  : "保存"}
          </Button>
        </DialogFooter>
      </If>
    </DialogContent>
  );
}

/** Shared unsaved changes guard modal for Settings window. */
function UnsavedSettingsDialog() {
  const pendingAction = () => settingsUnsavedAction();
  return (
    <Dialog
      open={Boolean(pendingAction())}
      onOpenChange={({ open }) => {
        if (!open) settingsUnsavedAction.set(null);
      }}
    >
      <DialogContent style={raisedDialogStyle()} class="w-[400px] border border-dialog-border">
        <DialogHeader>
          <DialogTitle>放弃未保存的更改？</DialogTitle>
          <DialogDescription>当前表单包含尚未保存的修改，离开后这些修改将会丢失。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onPress={() => settingsUnsavedAction.set(null)}>
            继续编辑
          </Button>
          <Button
            variant="destructive"
            onPress={() => {
              const fn = pendingAction();
              settingsDirty.set(false);
              settingsUnsavedAction.set(null);
              fn?.();
            }}
          >
            放弃更改
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Dialogs() {
  return (
    <>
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
      <UnsavedSettingsDialog />
    </>
  );
}
