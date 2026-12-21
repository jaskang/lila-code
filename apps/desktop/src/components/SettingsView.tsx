import { Scroll, Text, View } from "nsh";
import { Button } from "nsh-longbridge";
import { settingsTab, sidebarOpen } from "../store";
import { AppearancePanel } from "./settings/AppearancePanel";
import { ModelsAndAgentsPanel } from "./settings/ModelsAndAgentsPanel";
import { SkillsAndMcpPanel } from "./settings/SkillsAndMcpPanel";
import { UsageAndQuotaPanel } from "./settings/UsageAndQuotaPanel";

const META: Record<string, { title: string; subtitle: string }> = {
  models: {
    title: "模型与本地 Agent",
    subtitle: "管理本机 agy / codex 运行环境与可选 API 模型服务商。",
  },
  usage: {
    title: "用量与额度",
    subtitle: "实时查看订阅剩余周期与本地调用消耗分布。",
  },
  skills: {
    title: "技能与 MCP",
    subtitle: "浏览与启用 .agents/skills/ 协作流程（优先级：仓库 > 全局 > 内置）。",
  },
  appearance: {
    title: "外观与通用",
    subtitle: "主题偏好、本地 lila-core 服务连接与数据存储位置。",
  },
};

export function SettingsView() {
  const currentMeta = () => META[settingsTab()] ?? META.models;

  return (
    <View class="flex-1 overflow-hidden">
      {/* Borderless Window Drag Strip */}
      <View
        desktop={{ windowDrag: true }}
        class="h-10 flex-row items-center px-4"
        style={{ paddingLeft: sidebarOpen() ? 16 : 82 }}
      >
        <If when={!sidebarOpen()}>
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            icon="chevron-right"
            accessibilityLabel="展开侧栏"
            onPress={() => sidebarOpen.set(true)}
          />
        </If>
      </View>

      <Scroll class="flex-1">
        <View class="mx-auto w-full max-w-[660px] gap-8 px-8 pb-12 pt-2">
          <View class="gap-1">
            <Text class="text-xl font-semibold text-foreground">{currentMeta().title}</Text>
            <Text class="text-xs leading-relaxed text-muted-foreground">
              {currentMeta().subtitle}
            </Text>
          </View>

          <If when={settingsTab() === "models"}>
            <ModelsAndAgentsPanel />
          </If>
          <If when={settingsTab() === "usage"}>
            <UsageAndQuotaPanel />
          </If>
          <If when={settingsTab() === "skills"}>
            <SkillsAndMcpPanel />
          </If>
          <If when={settingsTab() === "appearance"}>
            <AppearancePanel />
          </If>
        </View>
      </Scroll>
    </View>
  );
}
