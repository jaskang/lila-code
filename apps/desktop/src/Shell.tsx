// NSH registers imported font assets before the first frame. Families live in theme.json.
import "../assets/fonts/Inter.ttf";
import "../assets/fonts/GeistMono.ttf";
import { View } from "nsh";
import { Toaster } from "nsh-longbridge";
import { sidebarOpen } from "./store";
import { CommandPalette } from "./components/CommandPalette";
import { Dialogs } from "./components/Dialogs";
import { SettingsView } from "./components/SettingsView";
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

      <View class={`flex-1 py-1.5 pr-1.5 ${sidebarOpen() ? "" : "pl-1.5"}`}>
        <WorkspaceView />
      </View>

      <SettingsView />
      <CommandPalette />
      <Dialogs />
      <Toaster />
    </View>
  );
}
