import type { IconName } from "nsh-longbridge";

// One destination per page, shared by navigation, page titles and ⌘K.
export const settingsPages = [
  {
    id: "models",
    label: "模型与本地 Agent",
    icon: "layout-dashboard",
    keywords: ["model", "agy", "codex", "agent", "模型"],
  },
  {
    id: "roles",
    label: "角色",
    icon: "user",
    keywords: ["role", "member", "prompt", "角色"],
  },
  {
    id: "projects",
    label: "项目与归档",
    icon: "folder",
    keywords: ["project", "archive", "归档", "项目"],
  },
  {
    id: "usage",
    label: "用量与额度",
    icon: "activity",
    keywords: ["usage", "quota", "token", "额度", "用量"],
  },
  {
    id: "skills",
    label: "技能与编排",
    icon: "tag",
    keywords: ["skills", "mcp", "技能", "编排"],
  },
  {
    id: "appearance",
    label: "外观与通用",
    icon: "settings",
    keywords: ["appearance", "theme", "shortcut", "主题", "快捷键"],
  },
] as const satisfies readonly {
  id: string;
  label: string;
  icon: IconName;
  keywords: readonly string[];
}[];

export type SettingsTab = (typeof settingsPages)[number]["id"];
