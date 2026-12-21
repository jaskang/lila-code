// NSH registers imported font assets before the first frame. Families live in theme.json.
import "../assets/fonts/Inter.ttf";
import "../assets/fonts/GeistMono.ttf";
import { View } from "nsh";
import { appMode, sidebarOpen } from "./store";
import { Dialogs } from "./components/Dialogs";
import { Toaster } from "nsh-longbridge";
import { CommandPalette } from "./components/CommandPalette";
import { SettingsView } from "./components/SettingsView";
import { Pane } from "./components/Surfaces";
import { Sidebar } from "./components/Sidebar";
import { WorkspaceView } from "./components/WorkspaceView";
export function Shell() {
  return (
    <View
      testID="shell"
      macos={{ backdrop: { material: "sidebar", blending: "behindWindow", state: "active" } }}
      class="flex-1 flex-row bg-sidebar/20 dark:bg-sidebar/45 font-sans text-foreground"
    >
      <If when={sidebarOpen()}>
        <Sidebar />
      </If>

      <View class={`flex-1 py-2 pr-2 ${sidebarOpen() ? "" : "pl-2"}`}>
        <If when={appMode() === "settings"} else={<WorkspaceView />}>
          <Pane>
            <SettingsView />
          </Pane>
        </If>
      </View>

      <CommandPalette />
      <Dialogs />
      <Toaster />
    </View>
  );
}
