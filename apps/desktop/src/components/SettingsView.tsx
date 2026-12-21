import { Scroll, Text, View } from "nsh";
import { Button } from "nsh-longbridge";
import { settingsPages } from "../settings";
import { appMode, settingsTab, sidebarOpen } from "../store";
import { AppearancePanel } from "./settings/AppearancePanel";
import { ModelsAndAgentsPanel } from "./settings/ModelsAndAgentsPanel";
import { SkillsAndMcpPanel } from "./settings/SkillsAndMcpPanel";
import { UsageAndQuotaPanel } from "./settings/UsageAndQuotaPanel";

export function SettingsView() {
  const title = () => settingsPages.find((page) => page.id === settingsTab())?.label;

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
          <Button variant="ghost" size="sm" onPress={() => appMode.set("workspace")}>
            返回工作区
          </Button>
        </If>
      </View>

      <Scroll class="flex-1">
        <View class="mx-auto w-full max-w-[660px] gap-8 px-8 pb-12 pt-2">
          <Text class="text-xl font-semibold text-foreground">{title()}</Text>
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
