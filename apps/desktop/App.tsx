import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { Toaster } from "nsh-longbridge";
import { SettingsView } from "./src/components/SettingsView";
import { Sidebar } from "./src/components/Sidebar";
import { WorkspaceView } from "./src/components/WorkspaceView";
import { appMode, bootApp, sidebarOpen } from "./src/store";

let booted = false;

function App() {
  if (!booted) {
    booted = true;
    void bootApp();
  }

  return (
    <View class="flex-1 flex-row bg-sidebar">
      <If when={sidebarOpen()}>
        <Sidebar />
      </If>

      {/* Rex-style full-height floating rounded workspace card with sharp 1px border (zero muddy blur) */}
      <View
        class="flex-1 py-2 pr-2"
        style={{ paddingLeft: sidebarOpen() ? 0 : 8 }}
      >
        <View class="flex-1 overflow-hidden rounded-xl border border-canvas-border bg-background">
          <If when={appMode() === "settings"} else={<WorkspaceView />}>
            <SettingsView />
          </If>
        </View>
      </View>

      <Toaster />
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="Lila Code"
    defaultSize={{ width: 1360, height: 860 }}
    minSize={{ width: 960, height: 640 }}
    defaultPosition="center"
    restoreBounds
    titleBar={{ style: "hidden", height: 40, controlsOffset: { x: 14, y: 14 } }}
  >
    <App />
  </Window>
));
