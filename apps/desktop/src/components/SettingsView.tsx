import { Scroll, Text, View } from "nsh";
import { Button } from "nsh-longbridge";
import { settingsTab, sidebarOpen } from "../store";
import { AppearancePanel } from "./settings/AppearancePanel";
import { ModelsAndAgentsPanel } from "./settings/ModelsAndAgentsPanel";
import { SkillsAndMcpPanel } from "./settings/SkillsAndMcpPanel";
import { UsageAndQuotaPanel } from "./settings/UsageAndQuotaPanel";

const TITLES: Record<string, string> = {
  models: "模型与本地 Agent",
  usage: "用量与额度",
  skills: "技能与 MCP",
  appearance: "外观与通用",
};

export function SettingsView() {
  return (
    <View class="flex-1 overflow-hidden">
      <View
        desktop={{ windowDrag: true }}
        class="h-12 flex-row items-center gap-2 border-b border-border px-6"
        style={{ paddingLeft: sidebarOpen() ? 24 : 84 }}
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
        <Text class="text-base font-semibold text-foreground">
          {TITLES[settingsTab()] ?? "应用设置"}
        </Text>
      </View>

      <Scroll class="flex-1">
        <View class="mx-auto w-full max-w-[740px] px-6 py-6">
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
