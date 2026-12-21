import { settingsPages } from "../settings";
import { api } from "../api";
import { computed, linkedSignal, Text } from "nsh";
import { Command, CommandDialog, type CommandItem } from "nsh-longbridge";
import {
  activeProject,
  appMode,
  spaceId,
  applyThemeChoice,
  attachedSkill,
  availableModels,
  commandPaletteOpen,
  newTopic,
  openChat,
  togglePanel,
  projects,
  openActiveProjectInIde,
  pickAndAddProject,
  rightPaneOpen,
  rightTab,
  selectedModelFamily,
  selectedTaskId,
  selectModelByKey,
  openSettings,
  showThoughts,
  sidebarOpen,
  skills,
  tasks,
  themeChoice,
} from "../store";

export function CommandPalette() {
  const hits = linkedSignal<[string, string][]>(() => {
    spaceId();
    commandPaletteOpen();
    return [];
  });
  let ticket = 0;
  function search(value: string) {
    const request = ++ticket,
      sid = spaceId(),
      q = value.trim();
    hits.set([]);
    if (!q) return;
    setTimeout(async () => {
      if (request !== ticket || !commandPaletteOpen()) return;
      const data = await api.search(sid, q).catch(() => []);
      if (request === ticket && sid === spaceId() && commandPaletteOpen()) hits.set(data);
    }, 220);
  }
  const items = computed<CommandItem[]>(() => {
    const out: CommandItem[] = [
      {
        id: "action:new-task",
        label: activeProject() && !activeProject()?.overview ? "新话题" : "创建无仓库项目",
        keywords: ["new", "task", "create", "新建"],
        group: "快捷操作",
        shortcut: "mod+n",
      },
      {
        id: "action:add-repo",
        label: "打开代码仓库…",
        keywords: ["repo", "project", "folder", "打开仓库"],
        group: "快捷操作",
      },
      {
        id: "action:open-ide",
        label: "在 IDE 中打开当前仓库",
        keywords: ["ide", "zed", "cursor", "vscode", "editor"],
        group: "快捷操作",
      },
      {
        id: "action:toggle-inspector",
        label: rightPaneOpen() && rightTab() !== "members" ? "收起审阅" : "打开审阅",
        keywords: ["inspector", "diff", "artifact", "whiteboard"],
        group: "视图",
        shortcut: "mod+i",
      },
      {
        id: "action:toggle-sidebar",
        label: sidebarOpen() ? "收起左侧栏" : "展开左侧栏",
        keywords: ["sidebar", "navigation"],
        group: "视图",
        shortcut: "mod+b",
      },
      {
        id: "action:toggle-thoughts",
        label: showThoughts() ? "隐藏模型思考过程" : "显示模型思考过程",
        keywords: ["thought", "reasoning", "thinking"],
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
        keywords: ["theme", "system", "auto"],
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
    ];

    // Switch recent tasks
    for (const t of tasks().filter((t) => t.status !== "archived")) {
      out.push({
        id: `task:${t.id}`,
        label: t.title,
        keywords: [
          projects().find((p) => p.id === t.project_id)?.name ?? "",
          t.branch ?? "",
          "task",
          "任务",
        ],
        group: "项目与话题",
        checked: selectedTaskId() === t.id && appMode() === "workspace",
      });
    }

    for (const [id, text] of hits()) {
      const t = tasks().find((t) => t.id === id);
      if (t) out.push({ id: "message:" + id, label: t.title + " · " + text, group: "公开消息" });
    }
    // Switch real discovered local / API model families (zero built-in roles)
    const activeKey = selectedModelFamily()?.key ?? "";
    for (const m of availableModels()) {
      out.push({
        id: `model:${m.familyKey}`,
        label: `${m.displayName} (${m.groupLabel})`,
        keywords: [m.model, m.runtime, m.groupLabel, "model", "模型"],
        group: "切换模型",
        checked: activeKey === m.familyKey,
      });
    }

    // Attach orchestration skills
    for (const s of skills()) {
      out.push({
        id: `skill:${s.name}`,
        label: `挂载技能 /${s.name}`,
        keywords: [s.name, s.description, "skill"],
        group: "编排技能",
        checked: attachedSkill() === s.name,
      });
    }

    return out;
  });

  const handleSelect = (id: string) => {
    commandPaletteOpen.set(false);
    if (id === "action:new-task") {
      void newTopic();
    } else if (id === "action:add-repo") {
      void pickAndAddProject();
    } else if (id === "action:open-ide") {
      openActiveProjectInIde();
    } else if (id === "action:toggle-inspector") {
      togglePanel();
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
    } else if (id.startsWith("message:")) {
      openChat(id.slice(8));
    } else if (id.startsWith("task:")) {
      const tid = id.slice(5);
      openChat(tid);
    } else if (id.startsWith("model:")) {
      selectModelByKey(id.slice(6));
      appMode.set("workspace");
    } else if (id.startsWith("skill:")) {
      attachedSkill.set(id.slice(6));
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
        placeholder="搜索或执行命令…"
        empty={<Text class="text-sm text-muted-foreground">无匹配结果</Text>}
        onSelect={({ id }) => handleSelect(id)}
      />
    </CommandDialog>
  );
}
