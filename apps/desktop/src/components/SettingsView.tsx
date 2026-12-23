import { Scroll, Text, token, View } from "nsh";
import { Button, Dialog, DialogContent, DialogTitle, Icon } from "nsh-longbridge";
import { settingsPages } from "../settings";
import { appMode, closeSettings, openSettings, settingsTab } from "../store";
import { raisedDialogStyle } from "./Surfaces";
import { AppearancePanel } from "./settings/AppearancePanel";
import { ModelsAndAgentsPanel } from "./settings/ModelsAndAgentsPanel";
import { ProjectsArchivePanel } from "./settings/ProjectsArchivePanel";
import { RolesSettingsPanel } from "./settings/RolesSettingsPanel";
import { SkillsAndMcpPanel } from "./settings/SkillsAndMcpPanel";
import { UsageAndQuotaPanel } from "./settings/UsageAndQuotaPanel";

const selectedNavStyle = () => ({
  boxShadow: [
    { x: 0, y: 0, blur: 0, spread: 0.5, color: token("border") },
    { x: 0, y: 1, blur: 3, color: "#0000000c" },
  ],
});

export function SettingsView() {
  const title = () => settingsPages.find((page) => page.id === settingsTab())?.label ?? "设置";

  return (
    <Dialog
      open={appMode() === "settings"}
      onOpenChange={({ open }) => {
        if (!open) closeSettings();
      }}
    >
      <DialogContent
        testID="settings-view"
        accessibilityLabel="设置"
        showCloseButton={false}
        style={raisedDialogStyle()}
        class="h-[590px] w-[850px] max-w-[94%] overflow-hidden rounded-2xl border border-dialog-border bg-background p-0"
      >
        <View class="flex-1 flex-row overflow-hidden bg-background">
          {/* Left flat 6-section navigation rail matching #prefs nav */}
          <View class="w-[204px] shrink-0 border-r border-border bg-panel px-3 py-5">
            <DialogTitle class="mb-3 px-2.5 text-[15px] font-semibold text-foreground">
              设置
            </DialogTitle>
            <View class="gap-[3px]">
              <Each of={settingsPages} key={(item) => item.id}>
                {(item) => {
                  const active = () => settingsTab() === item().id;
                  return (
                    <View
                      role="button"
                      accessibilityLabel={item().label}
                      style={active() ? selectedNavStyle() : undefined}
                      class={`h-[33px] flex-row items-center gap-2 rounded-lg px-2.5 ${
                        active() ? "bg-sidebar-accent" : "hover:bg-accent"
                      }`}
                      onPress={() => openSettings(item().id)}
                    >
                      <Icon
                        name={item().icon}
                        size="xs"
                        class={active() ? "text-foreground" : "text-muted-foreground"}
                      />
                      <Text
                        class={`flex-1 truncate text-[13px] ${
                          active() ? "font-medium text-foreground" : "text-sidebar-foreground"
                        }`}
                      >
                        {item().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* Right header + scrollable content panel matching #prefs .content */}
          <View class="flex-1 overflow-hidden bg-background">
            <View class="flex-row items-center justify-between border-b border-border py-[14px] pl-[26px] pr-[18px]">
              <Text class="text-[15.5px] font-semibold text-foreground">{title()}</Text>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="x"
                accessibilityLabel="关闭设置"
                iconClass="text-muted-foreground"
                onPress={closeSettings}
              />
            </View>
            <Scroll class="flex-1">
              <View class="gap-5 px-[26px] pb-6 pt-[18px]">
                <If when={settingsTab() === "models"}>
                  <ModelsAndAgentsPanel />
                </If>
                <If when={settingsTab() === "roles"}>
                  <RolesSettingsPanel />
                </If>
                <If when={settingsTab() === "projects"}>
                  <ProjectsArchivePanel />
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
        </View>
      </DialogContent>
    </Dialog>
  );
}
