import type { IconName } from "nsh-longbridge";

// One destination per page, shared by navigation, page titles and ⌘K.
export const settingsPages = [
  {
    id: "models",
    label: "模型与本地 Agent",
    icon: "user",
    keywords: ["model", "provider", "agy", "codex"],
  },
  { id: "usage", label: "用量与额度", icon: "activity", keywords: ["usage", "quota", "token"] },
  { id: "skills", label: "技能与 MCP", icon: "tag", keywords: ["skills", "mcp"] },
  {
    id: "appearance",
    label: "外观与通用",
    icon: "settings",
    keywords: ["appearance", "theme", "主题"],
  },
] as const satisfies readonly {
  id: string;
  label: string;
  icon: IconName;
  keywords: readonly string[];
}[];

export type SettingsTab = (typeof settingsPages)[number]["id"];
