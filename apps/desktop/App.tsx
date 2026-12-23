import { mount } from "nsh";
import { Menu, Window } from "nsh/desktop";
import { Shell } from "./src/Shell";
import {
  bootApp,
  commandPaletteOpen,
  dialog,
  findBarOpen,
  openActiveProjectInIde,
  openSettings,
  pickAndAddProject,
  showThoughts,
  sidebarOpen,
  togglePanel,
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
            onSelect: () => openSettings("models"),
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
        label: "项目",
        submenu: [
          {
            label: "打开本地目录…",
            shortcut: "mod+o",
            onSelect: () => void pickAndAddProject(),
          },
          {
            label: "新建空白项目…",
            onSelect: () => dialog("project"),
          },
          { type: "separator" },
          {
            label: "命令面板…",
            shortcut: "mod+k",
            onSelect: () => commandPaletteOpen.set(!commandPaletteOpen()),
          },
          {
            label: "查找对话…",
            shortcut: "mod+f",
            onSelect: () => findBarOpen.set(!findBarOpen()),
          },
          { type: "separator" },
          {
            label: "在 IDE 中打开当前项目",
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
            label: "切换审阅",
            shortcut: "mod+i",
            onSelect: () => togglePanel(false),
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
        submenu: [{ role: "minimize" }, { role: "close" }],
      },
    ]);
  } catch {
    // Headless test runner does not provide native menu bar
  }
}

function DesktopRoot() {
  if (!booted) {
    booted = true;
    installDesktopMenu();
    void bootApp();
  }

  return (
    <Window
      id="main"
      title="Lila Code"
      defaultSize={{ width: 1320, height: 840 }}
      minSize={{ width: 920, height: 620 }}
      defaultPosition="center"
      restoreBounds
      transparent
      titleBar={{ style: "hidden", height: 52, controlsOffset: { x: 14, y: 21 } }}
    >
      <Shell />
    </Window>
  );
}

mount(() => <DesktopRoot />);
