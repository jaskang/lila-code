import { computed } from "nsh";
import { Command, CommandDialog, type CommandItem } from "nsh-longbridge";
import {
  appMode,
  applyThemeChoice,
  attachedSkill,
  availableModels,
  commandPaletteOpen,
  createNewTask,
  loadTaskDetails,
  openActiveProjectInIde,
  pickAndAddProject,
  rightPaneOpen,
  rightTab,
  selectedModelFamily,
  selectedProjectId,
  selectedTaskId,
  selectModelByKey,
  settingsTab,
  showThoughts,
  sidebarOpen,
  skills,
  tasks,
  themeChoice,
} from "../store";

export function CommandPalette() {
  const items = computed<CommandItem[]>(() => {
    const out: CommandItem[] = [
      {
        id: "action:new-task",
        label: "新建协作任务",
        keywords: ["new", "task", "create", "新建"],
        group: "快捷操作",
        shortcut: "mod+n",
      },
      {
        id: "action:add-repo",
        label: "添加本地代码仓库…",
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
        label: rightPaneOpen() ? "收起右侧检查器" : "打开右侧检查器（工件 / Diff / 白板）",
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
      {
        id: "action:settings-models",
        label: "打开设置 · 模型与本地 Agent",
        keywords: ["settings", "model", "provider", "agy", "codex"],
        group: "设置",
        shortcut: "mod+,",
      },
      {
        id: "action:settings-usage",
        label: "打开设置 · 用量与额度",
        keywords: ["usage", "quota", "token"],
        group: "设置",
      },
      {
        id: "action:settings-skills",
        label: "打开设置 · 技能与 MCP",
        keywords: ["skills", "mcp"],
        group: "设置",
      },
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
    for (const t of tasks().slice(0, 12)) {
      out.push({
        id: `task:${t.id}`,
        label: t.title,
        keywords: [t.branch ?? "", "task", "任务"],
        group: "切换任务",
        checked: selectedTaskId() === t.id && appMode() === "workspace",
      });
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
      void createNewTask("新协作任务");
    } else if (id === "action:add-repo") {
      void pickAndAddProject();
    } else if (id === "action:open-ide") {
      openActiveProjectInIde();
    } else if (id === "action:toggle-inspector") {
      const next = !rightPaneOpen();
      rightPaneOpen.set(next);
      if (next) {
        rightTab.set("artifacts");
        const tid = selectedTaskId();
        if (tid) void loadTaskDetails(tid);
      }
    } else if (id === "action:toggle-sidebar") {
      sidebarOpen.set(!sidebarOpen());
    } else if (id === "action:toggle-thoughts") {
      showThoughts.set(!showThoughts());
    } else if (id === "action:settings-models") {
      settingsTab.set("models");
      appMode.set("settings");
    } else if (id === "action:settings-usage") {
      settingsTab.set("usage");
      appMode.set("settings");
    } else if (id === "action:settings-skills") {
      settingsTab.set("skills");
      appMode.set("settings");
    } else if (id === "theme:system") {
      applyThemeChoice("system");
    } else if (id === "theme:dark") {
      applyThemeChoice("dark");
    } else if (id === "theme:light") {
      applyThemeChoice("light");
    } else if (id.startsWith("task:")) {
      const tid = id.slice(5);
      const found = tasks().find((t) => t.id === tid);
      if (found) {
        selectedProjectId.set(found.project_id);
        selectedTaskId.set(found.id);
        appMode.set("workspace");
        void loadTaskDetails(found.id);
      }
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
        placeholder="搜索任务、模型、技能或快捷操作…"
        empty="未找到匹配的命令"
        onSelect={({ id }) => handleSelect(id)}
      />
    </CommandDialog>
  );
}
