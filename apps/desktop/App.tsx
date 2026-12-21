import { mount, View } from "nsh";
import { Menu, Window } from "nsh/desktop";
import { Toaster } from "nsh-longbridge";
import { CommandPalette } from "./src/components/CommandPalette";
import { SettingsView } from "./src/components/SettingsView";
import { Sidebar } from "./src/components/Sidebar";
import { WorkspaceView } from "./src/components/WorkspaceView";
import {
  appMode,
  bootApp,
  commandPaletteOpen,
  createNewTask,
  loadTaskDetails,
  openActiveProjectInIde,
  pickAndAddProject,
  rightPaneOpen,
  selectedTaskId,
  settingsTab,
  showThoughts,
  sidebarOpen,
} from "./src/store";

let booted = false;

function installDesktopMenu() {
  try {
    Menu.setApplicationMenu([
      {
        label: "Lila Code",
        submenu: [
          { role: "about" },
          { type: "separator" },
          {
            label: "设置…",
            shortcut: "mod+,",
            onSelect: () => {
              settingsTab.set("models");
              appMode.set("settings");
            },
          },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "showAll" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "任务",
        submenu: [
          {
            label: "新建协作任务",
            shortcut: "mod+n",
            onSelect: () => void createNewTask("新协作任务"),
          },
          {
            label: "命令面板…",
            shortcut: "mod+k",
            onSelect: () => commandPaletteOpen.set(!commandPaletteOpen()),
          },
          { type: "separator" },
          {
            label: "打开代码仓库…",
            shortcut: "mod+o",
            onSelect: () => void pickAndAddProject(),
          },
          {
            label: "在 IDE 中打开当前仓库",
            shortcut: "mod+shift+o",
            onSelect: () => openActiveProjectInIde(),
          },
        ],
      },
      {
        label: "编辑",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "视图",
        submenu: [
          {
            label: "切换左侧栏",
            shortcut: "mod+b",
            onSelect: () => sidebarOpen.set(!sidebarOpen()),
          },
          {
            label: "切换右侧检查器",
            shortcut: "mod+i",
            onSelect: () => {
              const next = !rightPaneOpen();
              rightPaneOpen.set(next);
              if (next) {
                const tid = selectedTaskId();
                if (tid) void loadTaskDetails(tid);
              }
            },
          },
          {
            label: "切换模型思考过程",
            shortcut: "mod+shift+t",
            onSelect: () => showThoughts.set(!showThoughts()),
          },
        ],
      },
      {
        label: "窗口",
        submenu: [
          { role: "minimize" },
          { role: "close" },
        ],
      },
    ]);
  } catch {
    // Headless test runner does not provide native menu bar
  }
}

function App() {
  if (!booted) {
    booted = true;
    installDesktopMenu();
    void bootApp();
  }

  return (
    <View class="flex-1 flex-row bg-sidebar">
      <If when={sidebarOpen()}>
        <Sidebar />
      </If>

      {/* Linear-style inset canvas with calibrated 1px hairline border */}
      <View
        class="flex-1 py-1.5 pr-1.5"
        style={{ paddingLeft: sidebarOpen() ? 0 : 6 }}
      >
        <View class="flex-1 overflow-hidden rounded-[10px] border border-canvas-border bg-background">
          <If when={appMode() === "settings"} else={<WorkspaceView />}>
            <SettingsView />
          </If>
        </View>
      </View>

      <CommandPalette />
      <Toaster />
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="Lila Code"
    defaultSize={{ width: 1320, height: 840 }}
    minSize={{ width: 920, height: 620 }}
    defaultPosition="center"
    restoreBounds
    titleBar={{ style: "hidden", height: 40, controlsOffset: { x: 14, y: 14 } }}
  >
    <App />
  </Window>
));
