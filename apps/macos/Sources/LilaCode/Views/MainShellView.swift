import AppKit
import SwiftUI

/// Configures the hosting macOS `NSWindow` with a unified transparent titlebar so traffic lights
/// sit natively inset at (x: 19, centerY: 26) while SwiftUI content extends seamlessly to y = 0.
private struct WindowChromeBridge: NSViewRepresentable {
    func makeNSView(context: Context) -> BridgeView {
        BridgeView()
    }

    func updateNSView(_ nsView: BridgeView, context: Context) {
        nsView.applyWindowChrome()
    }

    final class BridgeView: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            applyWindowChrome()
        }

        func applyWindowChrome() {
            guard let window else { return }
            window.isOpaque = false
            window.backgroundColor = .clear
            window.titlebarAppearsTransparent = true
            window.titleVisibility = .hidden
            window.titlebarSeparatorStyle = .none
            window.styleMask.insert(.fullSizeContentView)
            if window.toolbar == nil {
                let toolbar = NSToolbar(identifier: "LilaCodeUnifiedToolbar")
                toolbar.allowsUserCustomization = false
                toolbar.autosavesConfiguration = false
                window.toolbar = toolbar
            }
            window.toolbarStyle = .unified
        }
    }
}

/// Root macOS shell:
/// - Translucent macOS sidebar vibrancy shell (`NSVisualEffectView` + subtle Radix gray-2 tint)
/// - 6pt outer gutters (`padding(6)`) around floating `.pane` cards (main chat + optional right pane)
/// - Toast banner, sheets for Global Settings, ⌘K Command Palette, Wide Doc Reader, New/Rename/Remove Project
public struct MainShellView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var newProjectName = ""
    @State private var newProjectPath = ""
    @State private var renameDraft = ""
    @State private var sidebarDragOrigin: CGFloat = 238
    @State private var rightPaneDragOrigin: CGFloat = 380

    public init() {}

    public var body: some View {
        @Bindable var bindableStore = store

        ZStack(alignment: .bottom) {
            // Native macOS translucent vibrancy shell — airy Radix gray-2 in light, #191919 in dark
            VisualEffectBackground(material: .sidebar, blendingMode: .behindWindow)
                .overlay(Radix.sidebarShell.color.opacity(colorScheme == .dark ? 0.78 : 0.84))
                .ignoresSafeArea()

            GeometryReader { geo in
                let totalWidth = max(600, geo.size.width)
                let gutter: CGFloat = 8
                let sidebarLimit = store.rightPane == nil ? 360 : min(360, totalWidth - 340 - 300 - 3 * gutter)
                let sidebarWidth = min(store.sidebarWidth, max(190, sidebarLimit))
                let sidebarSpace: CGFloat = store.sidebarOpen ? sidebarWidth + gutter : gutter
                let maxRightWidth = max(300, min(720, totalWidth - sidebarSpace - 340 - gutter * 2))
                let effectiveRightWidth = min(max(300, store.rightPaneWidth), maxRightWidth)

                HStack(spacing: 0) {
                    if store.sidebarOpen {
                        SidebarView()
                            .frame(width: sidebarWidth)
                            .transition(reduceMotion ? .opacity : .move(edge: .leading).combined(with: .opacity))

                        PaneResizeHandle(
                            onDragStart: {
                                store.beginPaneResize()
                                sidebarDragOrigin = sidebarWidth
                            },
                            onDragChanged: { delta in
                                store.sidebarWidth = min(max(190, sidebarDragOrigin + delta), sidebarLimit)
                            },
                            onDragEnd: { store.endPaneResize() },
                            onDoubleTapReset: {
                                store.beginPaneResize()
                                withAnimation(AppleMotion.panel) {
                                    store.sidebarWidth = 238
                                }
                                store.endPaneResize()
                            }
                        )
                    }

                    // Floating panes with exact 10pt outer gutters and interactive 10pt inner seam
                    HStack(spacing: 0) {
                        FloatingPane {
                            ChatPaneView()
                        }
                        .frame(minWidth: 320, maxWidth: .infinity, maxHeight: .infinity)

                        if let mode = store.rightPane {
                            PaneResizeHandle(
                                onDragStart: {
                                    store.beginPaneResize()
                                    rightPaneDragOrigin = effectiveRightWidth
                                },
                                onDragChanged: { delta in
                                    store.rightPaneWidth = min(max(300, rightPaneDragOrigin - delta), maxRightWidth)
                                },
                                onDragEnd: { store.endPaneResize() },
                                onDoubleTapReset: {
                                    store.beginPaneResize()
                                    withAnimation(AppleMotion.panel) {
                                        store.rightPaneWidth = 380
                                    }
                                    store.endPaneResize()
                                }
                            )

                            FloatingPane {
                                switch mode {
                                case .settings:
                                    ProjectSettingsPane()
                                case .document:
                                    MarkdownReaderPane()
                                }
                            }
                            .frame(width: effectiveRightWidth)
                            .frame(maxHeight: .infinity)
                            .transition(reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity))
                        }
                    }
                    .padding(.top, gutter)
                    .padding(.bottom, gutter)
                    .padding(.trailing, gutter)
                    .padding(.leading, store.sidebarOpen ? 0 : gutter)
                }
            }
            .ignoresSafeArea(.all, edges: .top)
            .background(WindowChromeBridge())

            // Crisp floating toast pill (Emil Sonner feel: subtle scale 0.96 -> 1, never scale 0)
            if let msg = store.toastMessage {
                Text(msg)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Radix.textPrimary.color)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(
                        Capsule()
                            .fill(Radix.popoverSurface.color)
                            .overlay(Capsule().strokeBorder(Radix.borderControl.color, lineWidth: 0.5))
                            .shadow(
                                color: .black.opacity(colorScheme == .dark ? 0.45 : 0.14),
                                radius: 14,
                                x: 0,
                                y: 4
                            )
                    )
                    .padding(.bottom, 20)
                    .transition(
                        reduceMotion
                            ? .opacity
                            : .asymmetric(
                                insertion: .move(edge: .bottom).combined(with: .opacity).combined(with: .scale(scale: 0.96)),
                                removal: .opacity.combined(with: .scale(scale: 0.97))
                            )
                    )
            }
        }
        .preferredColorScheme(store.themeChoice.colorScheme)
        .sheet(isPresented: $bindableStore.globalSettingsOpen) {
            GlobalSettingsView().environment(store)
        }
        .sheet(isPresented: $bindableStore.commandPaletteOpen) {
            CommandPaletteView().environment(store)
        }
        .sheet(isPresented: $bindableStore.wideDocSheetOpen) {
            WideMarkdownSheet().environment(store)
        }
        .sheet(isPresented: $bindableStore.turnPageOpen) {
            TurnPageSheet().environment(store)
        }
        .sheet(isPresented: $bindableStore.newProjectSheetOpen) {
            VStack(alignment: .leading, spacing: 14) {
                Text("新建空白项目")
                    .font(.system(size: 15, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(Radix.textPrimary.color)
                TextField("项目名称（例如：lila-demo）", text: $newProjectName)
                    .textFieldStyle(.roundedBorder)
                TextField("本地目录路径（留空将在 ~/.lila-code/projects 自动创建）", text: $newProjectPath)
                    .textFieldStyle(.roundedBorder)
                HStack(spacing: 8) {
                    Spacer()
                    Button("取消") { store.newProjectSheetOpen = false }
                        .buttonStyle(SecondaryActionButtonStyle(compact: true))
                    Button("创建") {
                        let name = newProjectName.trimmingCharacters(in: .whitespacesAndNewlines)
                        let path = newProjectPath.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !name.isEmpty else { return }
                        AppleHaptics.commit()
                        store.newProjectSheetOpen = false
                        newProjectName = ""
                        newProjectPath = ""
                        Task {
                            await store.addProject(name: name, rootPath: path.isEmpty ? nil : path, createIfMissing: true)
                        }
                    }
                    .buttonStyle(PrimaryActionButtonStyle(compact: true))
                    .disabled(newProjectName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(20)
            .frame(width: 420)
            .background(Radix.paneBackground.color)
        }
        .sheet(item: $bindableStore.renameTargetProject) { proj in
            VStack(alignment: .leading, spacing: 14) {
                Text("重命名项目")
                    .font(.system(size: 15, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(Radix.textPrimary.color)
                TextField("项目名称", text: $renameDraft)
                    .textFieldStyle(.roundedBorder)
                HStack(spacing: 8) {
                    Spacer()
                    Button("取消") { store.renameTargetProject = nil }
                        .buttonStyle(SecondaryActionButtonStyle(compact: true))
                    Button("保存") {
                        let target = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !target.isEmpty else { return }
                        AppleHaptics.commit()
                        store.renameTargetProject = nil
                        Task { await store.renameProject(proj, to: target) }
                    }
                    .buttonStyle(PrimaryActionButtonStyle(compact: true))
                    .disabled(renameDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(20)
            .frame(width: 380)
            .background(Radix.paneBackground.color)
            .onAppear { renameDraft = proj.name }
        }
        .alert(
            "移除项目？",
            isPresented: Binding(
                get: { store.removeTargetProject != nil },
                set: { if !$0 { store.removeTargetProject = nil } }
            ),
            presenting: store.removeTargetProject
        ) { proj in
            Button("取消", role: .cancel) { store.removeTargetProject = nil }
            Button("移除项目", role: .destructive) {
                store.removeTargetProject = nil
                Task { await store.deleteProject(proj) }
            }
        } message: { proj in
            Text("将清除「\(proj.name)」的群聊与文档记录，磁盘上的代码目录与 .lila/ 文件会保留。")
        }
    }
}


private struct TurnPageSheet: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        @Bindable var edits = store.edits
        let hasNote = !edits.pageNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        VStack(alignment: .leading, spacing: 12) {
            Text("翻篇").font(.headline)
            Text("开始新的上下文，保留聊天历史和原有记忆。可将关键决策追加到项目记忆。")
                .foregroundStyle(Radix.textSecondary.color)
            TextField("记忆摘要（可选）", text: $edits.pageNote, axis: .vertical)
                .lineLimit(3...6)
                .textFieldStyle(.roundedBorder)
            if let error = edits.error { Text(error).foregroundStyle(Radix.red11.color) }
            if edits.editingMemory && hasNote {
                Text("请先保存或取消正在编辑的项目记忆。").foregroundStyle(Radix.amber11.color)
            }
            HStack {
                Spacer()
                Button("取消") { store.turnPageOpen = false }.keyboardShortcut(.cancelAction)
                Button(hasNote ? "保存并翻篇" : "仅翻篇") { Task { await store.turnPage() } }
                    .disabled(store.isBusy || store.sending || (edits.editingMemory && hasNote))
                    .keyboardShortcut(.defaultAction)
            }
        }
        .disabled(edits.turningPage)
        .interactiveDismissDisabled(edits.turningPage)
        .padding(20).frame(width: 420)
    }
}
