import { computed, linkedSignal, Text } from "nsh";
import { Command, CommandDialog, type CommandItem } from "nsh-longbridge";
import { api } from "../api";
import { setSkillChoice } from "../chat";
import { settingsPages } from "../settings";
import {
  appMode,
  applyThemeChoice,
  attachedSkill,
  availableModels,
  commandPaletteOpen,
  dialog,
  failedTaskIds,
  findBarOpen,
  openActiveProjectInIde,
  openChat,
  openSettings,
  pending,
  pickAndAddProject,
  projects,
  rightPaneOpen,
  rightTab,
  selectedModelFamily,
  selectedTaskId,
  selectModelByKey,
  showThoughts,
  sidebarOpen,
  skills,
  tasks,
  themeChoice,
  togglePanel,
} from "../store";

export function CommandPalette() {
  const hits = linkedSignal<[string, string][]>(() => {
    commandPaletteOpen();
    return [];
  });
  let ticket = 0;

  function search(value: string) {
    const request = ++ticket;
    const q = value.trim();
    hits.set([]);
    if (!q) return;
    setTimeout(async () => {
      if (request !== ticket || !commandPaletteOpen()) return;
      const data = await api.search(q).catch(() => []);
      if (request === ticket && commandPaletteOpen()) hits.set(data);
    }, 200);
  }

  const items = computed<CommandItem[]>(() => {
    const out: CommandItem[] = [];

    // 1. Direct jump to pending approvals & failed tasks
    for (const g of pending()) {
      const task = tasks().find((t) => t.id === g.task_id);
      out.push({
        id: `gate:${g.task_id}:${g.id}`,
        label: `待审批 · ${task?.title ?? ""} · ${g.title}`,
        keywords: ["pending", "gate", "approval", "待处理", "审批", g.title],
        group: "待处理",
      });
    }
    for (const tid of failedTaskIds()) {
      const task = tasks().find((t) => t.id === tid);
      if (task) {
        out.push({
          id: `task:${task.id}`,
          label: `执行失败 · ${task.title}`,
          keywords: ["failed", "error", "失败", task.title],
          group: "待处理",
        });
      }
    }

    // 2. Quick actions (NO manual new blank topic!)
    out.push(
      {
        id: "action:add-repo",
        label: "打开本地目录…",
        keywords: ["repo", "project", "folder", "打开目录"],
        group: "快捷操作",
        shortcut: "mod+o",
      },
      {
        id: "action:new-blank-project",
        label: "新建空白项目…",
        keywords: ["project", "create", "新建项目"],
        group: "快捷操作",
      },
      {
        id: "action:find-in-thread",
        label: "查找当前对话",
        keywords: ["find", "search", "查找"],
        group: "快捷操作",
        shortcut: "mod+f",
      },
      {
        id: "action:open-ide",
        label: "在 IDE 中打开当前项目",
        keywords: ["ide", "zed", "cursor", "vscode", "editor"],
        group: "快捷操作",
      },
      {
        id: "action:toggle-review",
        label: rightPaneOpen() && rightTab() === "review" ? "收起审阅" : "打开审阅",
        keywords: ["review", "diff", "artifact", "审阅"],
        group: "视图",
        shortcut: "mod+i",
      },
      {
        id: "action:toggle-sidebar",
        label: sidebarOpen() ? "收起侧栏" : "展开侧栏",
        keywords: ["sidebar", "侧栏"],
        group: "视图",
        shortcut: "mod+b",
      },
      {
        id: "action:toggle-thoughts",
        label: showThoughts() ? "隐藏模型思考过程" : "显示模型思考过程",
        keywords: ["thought", "reasoning"],
        group: "视图",
      },
      ...settingsPages.map((page) => ({
        id: "action:settings-" + page.id,
        label: page.label,
        keywords: ["settings", "设置", ...page.keywords],
        group: "设置",
        shortcut: page.id === "models" ? "mod+," : undefined,
      })),
      {
        id: "theme:system",
        label: "主题：跟随系统",
        keywords: ["theme", "system"],
        group: "外观",
        checked: themeChoice() === "system",
      },
      {
        id: "theme:dark",
        label: "主题：深色模式",
        keywords: ["theme", "dark"],
        group: "外观",
        checked: themeChoice() === "dark",
      },
      {
        id: "theme:light",
        label: "主题：浅色模式",
        keywords: ["theme", "light"],
        group: "外观",
        checked: themeChoice() === "light",
      },
    );

    // 3. Projects & active subtasks
    for (const t of tasks().filter((t) => t.status !== "archived")) {
      const proj = projects().find((p) => p.id === t.project_id);
      if (!proj) continue;
      const label = t.id === proj.chat_id ? `${proj.name}（主群聊）` : `${proj.name} / ${t.title}`;
      out.push({
        id: `task:${t.id}`,
        label,
        keywords: [proj.name, t.title, t.branch ?? "", "task", "任务"],
        group: "项目与任务",
        checked: selectedTaskId() === t.id && appMode() === "workspace",
      });
    }

    // 4. Public message search hits
    for (const [id, text] of hits()) {
      const t = tasks().find((t) => t.id === id);
      if (t) out.push({ id: "message:" + id, label: t.title + " · " + text, group: "公开消息" });
    }

    // 5. Local models
    const activeKey = selectedModelFamily()?.key ?? "";
    for (const m of availableModels()) {
      out.push({
        id: `model:${m.familyKey}`,
        label: `${m.displayName} (${m.groupLabel})`,
        keywords: [m.model, m.runtime, m.groupLabel, "model", "模型"],
        group: "切换全局默认模型",
        checked: activeKey === m.familyKey,
      });
    }

    // 6. Skills
    for (const s of skills()) {
      out.push({
        id: `skill:${s.name}`,
        label: `使用技能 /${s.name} · ${s.description}`,
        keywords: [s.name, s.description, "skill", "技能"],
        group: "编排技能",
        checked: attachedSkill() === s.name,
      });
    }

    return out;
  });

  const handleSelect = (id: string) => {
    commandPaletteOpen.set(false);
    if (id === "action:add-repo") {
      void pickAndAddProject();
    } else if (id === "action:new-blank-project") {
      dialog("project");
    } else if (id === "action:find-in-thread") {
      findBarOpen.set(true);
    } else if (id === "action:open-ide") {
      openActiveProjectInIde();
    } else if (id === "action:toggle-review") {
      togglePanel(false);
    } else if (id === "action:toggle-sidebar") {
      sidebarOpen.set(!sidebarOpen());
    } else if (id === "action:toggle-thoughts") {
      showThoughts.set(!showThoughts());
    } else if (id.startsWith("action:settings-")) {
      const page = settingsPages.find((p) => id === "action:settings-" + p.id);
      if (page) openSettings(page.id);
    } else if (id === "theme:system") {
      applyThemeChoice("system");
    } else if (id === "theme:dark") {
      applyThemeChoice("dark");
    } else if (id === "theme:light") {
      applyThemeChoice("light");
    } else if (id.startsWith("gate:")) {
      const [, tid, gid] = id.split(":");
      openChat(tid, gid);
    } else if (id.startsWith("message:")) {
      openChat(id.slice(8));
    } else if (id.startsWith("task:")) {
      openChat(id.slice(5));
    } else if (id.startsWith("model:")) {
      selectModelByKey(id.slice(6));
      appMode.set("workspace");
    } else if (id.startsWith("skill:")) {
      setSkillChoice(id.slice(6), true);
      appMode.set("workspace");
    }
  };

  return (
    <CommandDialog
      open={commandPaletteOpen()}
      onOpenChange={({ open }) => commandPaletteOpen.set(open)}
      class="max-w-[540px]"
    >
      <Command
        items={items()}
        itemClass="group rounded-lg focus:bg-selection focus:text-white"
        shortcutClass="group-focus:text-white"
        onQueryChange={({ query }) => search(query)}
        placeholder="搜索项目、任务、公开消息、技能或命令…"
        empty={<Text class="text-sm text-muted-foreground">无匹配结果</Text>}
        onSelect={({ id }) => handleSelect(id)}
      />
    </CommandDialog>
  );
}
