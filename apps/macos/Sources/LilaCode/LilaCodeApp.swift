import AppKit
import SwiftUI

@main
struct LilaCodeApp: App {
    @State private var store = AppStore()

    var body: some Scene {
        WindowGroup("Lila Code") {
            MainShellView()
                .environment(store)
                .frame(minWidth: 920, minHeight: 620)
                .task {
                    configureWindowChrome()
                    store.boot()
                }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1320, height: 840)
        .commands {
            CommandGroup(replacing: .appSettings) {
                Button("设置…") {
                    store.globalSettingsOpen = true
                }
                .keyboardShortcut(AppShortcut.settings.shortcut)
            }
            CommandMenu("项目") {
                Button("打开本地目录…") {
                    store.pickAndAddProject()
                }
                .keyboardShortcut(AppShortcut.folder.shortcut).disabled(!store.connected)

                Button("新建空白项目…") {
                    store.newProjectSheetOpen = true
                }.disabled(!store.connected)

                Divider()

                Button("全局搜索…") {
                    store.commandPaletteOpen.toggle()
                }
                .keyboardShortcut(AppShortcut.search.shortcut)

                Button("查找当前对话…") {
                    store.findBarOpen.toggle()
                }
                .keyboardShortcut(AppShortcut.find.shortcut)

                Divider()

                Button("在 IDE 中打开当前项目") {
                    store.openInPreferredIDE()
                }
                .keyboardShortcut(AppShortcut.ide.shortcut)
            }
            CommandMenu("视图") {
                Button("切换左侧栏") {
                    withAnimation(.spring(duration: 0.25, bounce: 0.05)) {
                        store.sidebarOpen.toggle()
                    }
                }
                .keyboardShortcut(AppShortcut.sidebar.shortcut)

                Button("切换项目设置") {
                    store.toggleProjectSettings()
                }
                .keyboardShortcut(AppShortcut.project.shortcut)
            }
        }
    }

    private func configureWindowChrome() {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }
}
