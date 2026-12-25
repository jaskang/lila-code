import SwiftUI

/// Unified Project Settings Right Pane (sibling floating .pane card):
/// 3 tabs (`记忆` / `群规` / `通用`) with matchedGeometryEffect sliding indicator and zero flicker!
public struct ProjectSettingsPane: View {
    @Environment(AppStore.self) private var store
    @State private var confirmTree = false
    @Namespace private var tabNamespace

    private static let defaultMemory = """
    # 项目记忆

    - 在此记录本项目的重要架构决策、接口约定与关键背景。
    - 翻篇时可追加摘要，成员将在新上下文中重新加载此文件。
    """

    private static let defaultRules = """
    # 群规（协作自治边界）

    - 需求清晰且改动局限于 1–2 个文件时，可直接在分支实现并跑测试后汇报。
    - 涉及架构变更或需求不明确时，先由 @Antigravity 输出 .md 方案再确认。
    - 创建 PR、回复外部工具或执行敏感命令前，必须先征得确认。
    """

    public init() {}

    public var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack {
                Text("项目设置")
                    .font(.system(size: 14, weight: .semibold))
                    .tracking(-0.18)
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Button {
                    withAnimation(AppleMotion.panel) {
                        store.rightPane = nil
                    }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .frame(width: 26, height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 7))
                }
                .buttonStyle(QuietChromeButtonStyle())
            }
            .padding(.horizontal, 14)
            .frame(height: 42)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
            }

            // Smooth sliding tab bar (matchedGeometryEffect — zero re-mount flicker!)
            HStack(spacing: 2) {
                ForEach(ProjectSettingsTab.allCases) { tab in
                    let active = store.projectSettingsTab == tab
                    Button {
                        withAnimation(AppleMotion.micro) {
                            store.projectSettingsTab = tab
                        }
                    } label: {
                        Text(tab.rawValue)
                            .font(.system(size: 12.5, weight: active ? .medium : .regular))
                            .foregroundStyle(active ? Radix.textPrimary.color : Radix.textSecondary.color)
                            .frame(maxWidth: .infinity)
                            .frame(height: 28)
                            .background {
                                if active {
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .fill(Radix.paneBackground.color)
                                        .matchedGeometryEffect(id: "project-settings-tab", in: tabNamespace)
                                        .shadow(color: .black.opacity(0.06), radius: 2, x: 0, y: 1)
                                }
                            }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(3)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Radix.uiElement.color))
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
            }

            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 16) {
                    switch store.projectSettingsTab {
                    case .memory:
                        memoryTabContent
                    case .rules:
                        rulesTabContent
                    case .general:
                        generalTabContent
                    }
                }
                .padding(14)
                .background(OverlayScrollBridge(suppressIndicators: store.isResizingPanes))
            }
            .scrollBounceBehavior(.always, axes: .vertical)
            .clipped()
        }
    }

    @ViewBuilder
    private var memoryTabContent: some View {
        @Bindable var session = store.edits
        if let aw = store.activeWork, aw.hasContent {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("当前任务")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Radix.textSecondary.color)
                    Spacer()
                    Button("清除") {
                        Task { await store.clearActiveWork() }
                    }.disabled(store.isBusy || !store.pendingRoomGates.isEmpty)
                    .font(.system(size: 11.5))
                    .foregroundStyle(Radix.textSecondary.color)
                    .buttonStyle(.plain)
                }

                ActiveWorkDetailBody(work: aw)
                    .padding(11)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(Radix.panelBackground.color)
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                            )
                    )
            }

            Divider()
        }

        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("方案与文档 (.md)")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Radix.textSecondary.color)
                Spacer()
                Text("\(store.artifacts.count)")
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(Radix.textSecondary.color)
            }
            if store.artifacts.isEmpty {
                Text("暂无方案文档。在群里 @Antigravity 起草方案后会自动归档于此。")
                    .font(.system(size: 12.5))
                    .foregroundStyle(Radix.textSecondary.color)
            } else {
                ForEach(store.artifacts) { art in
                    Button {
                        Task { await store.openArtifactReader(name: art.name, version: art.latestVersion) }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 12))
                                .foregroundStyle(Radix.textSecondary.color)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(art.name)
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(Radix.textPrimary.color)
                                Text("\(art.latestAuthor) · v\(art.latestVersion)")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(Radix.textSecondary.color)
                            }
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.system(size: 10.5))
                                .foregroundStyle(Radix.textPlaceholder.color)
                        }
                        .padding(10)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(Radix.panelBackground.color)
                                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                        )
                    }
                    .buttonStyle(SubtlePressStyle())
                }
            }
        }

        Divider()

        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(".lila/memory.md")
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .foregroundStyle(Radix.textSecondary.color)
                Spacer()
                if !session.editingMemory {
                    Button("编辑") {
                        guard let cur = store.projectMemory?.content else {
                            store.showToast("文件未加载，请稍后重试")
                            return
                        }
                        session.memoryDraft = cur.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? Self.defaultMemory : cur
                        session.editingMemory = true
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12))
                    .foregroundStyle(Radix.blue11.color)
                }
            }

            if session.editingMemory {
                TextEditor(text: $session.memoryDraft)
                    .font(.system(size: 12.5, design: .monospaced))
                    .frame(minHeight: 180)
                    .padding(6)
                    .background(
                        RoundedRectangle(cornerRadius: 8)
                            .fill(Radix.inputBackground.color)
                            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Radix.borderControl.color, lineWidth: 1))
                    )
                HStack(spacing: 8) {
                    Spacer()
                    Button("取消") { session.editingMemory = false }
                        .buttonStyle(SecondaryActionButtonStyle(compact: true))
                    Button("保存") {
                        AppleHaptics.commit()
                        guard let projectID = store.selectedProjectID else { return }
                        Task { await store.saveProjectFile(memory: true, projectID: projectID, session: session) }
                    }
                    .buttonStyle(PrimaryActionButtonStyle(compact: true))
                }
                .disabled(session.savingMemory || session.savingRules)
            } else {
                filePreview(store.projectMemory, rules: false)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Radix.panelBackground.color)
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                )
            }
        }
    }

    @ViewBuilder
    private var rulesTabContent: some View {
        @Bindable var session = store.edits
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(".lila/rules.md")
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .foregroundStyle(Radix.textSecondary.color)
                Spacer()
                if !session.editingRules {
                    Button("编辑") {
                        guard let cur = store.projectRules?.content else {
                            store.showToast("文件未加载，请稍后重试")
                            return
                        }
                        session.rulesDraft = cur
                        session.editingRules = true
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12))
                    .foregroundStyle(Radix.blue11.color)
                }
            }

            Text("用自然语言约定本项目何时可自动开工、何时必须先出方案或等待确认。每次新会话或翻篇后自动生效。")
                .font(.system(size: 12))
                .foregroundStyle(Radix.textSecondary.color)

            if session.editingRules {
                TextEditor(text: $session.rulesDraft)
                    .font(.system(size: 12.5, design: .monospaced))
                    .frame(minHeight: 200)
                    .padding(6)
                    .background(
                        RoundedRectangle(cornerRadius: 8)
                            .fill(Radix.inputBackground.color)
                            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Radix.borderControl.color, lineWidth: 1))
                    )
                HStack(spacing: 8) {
                    Spacer()
                    Button("取消") { session.editingRules = false }
                        .buttonStyle(SecondaryActionButtonStyle(compact: true))
                    Button("保存") {
                        AppleHaptics.commit()
                        guard let projectID = store.selectedProjectID else { return }
                        Task { await store.saveProjectFile(memory: false, projectID: projectID, session: session) }
                    }
                    .buttonStyle(PrimaryActionButtonStyle(compact: true))
                }
                .disabled(session.savingMemory || session.savingRules)
            } else {
                filePreview(store.projectRules, rules: true)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Radix.panelBackground.color)
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                )
            }
        }
    }

    @ViewBuilder
    private func filePreview(_ file: ProjectFileResponse?, rules: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let file, !file.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text("已保存").font(.caption).foregroundStyle(.secondary)
                projectMarkdown(file.content, path: file.relPath)
            } else if store.roomLoading {
                ProgressView("正在读取…").controlSize(.small)
            } else if file == nil {
                Text("读取失败，请重新加载项目文件。").foregroundStyle(.secondary)
                Button("重新读取") {
                    if let project = store.activeProject { Task { await store.loadRoomDetails(project: project) } }
                }
            } else if rules {
                Text("尚未设置群规").font(.headline)
                Text("以下仅为示例，尚未保存").font(.caption).foregroundStyle(.secondary)
                projectMarkdown(Self.defaultRules, path: "群规示例")
                Button("使用模板") {
                    store.edits.rulesDraft = Self.defaultRules
                    store.edits.editingRules = true
                }
            } else {
                Text("尚未写入项目记忆。点击「编辑」记录决策，或在翻篇时填写摘要。").font(.callout)
            }
        }
    }

    private func projectMarkdown(_ content: String, path: String) -> some View {
        NativeMarkdownView(markdown: content, fontSize: 13, onOpenLink: store.openLink) { excerpt in
            store.draftQuote = MessageQuote(author: path, excerpt: excerpt)
        }
    }

    @ViewBuilder
    private var generalTabContent: some View {
        if let proj = store.activeProject {
            let asanaDraft = Binding(get: { store.edits.asanaDraft ?? proj.asanaProject ?? "" },
                                     set: { store.edits.asanaDraft = $0 })
            VStack(alignment: .leading, spacing: 8) {
                Text("本地目录")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Radix.textSecondary.color)
                Text(proj.rootPath)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Radix.textPrimary.color)
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 8)
                            .fill(Radix.panelBackground.color)
                            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                    )
                HStack(spacing: 8) {
                    Button {
                        store.openInPreferredIDE(path: proj.rootPath)
                    } label: {
                        Label("在 IDE 中打开", systemImage: "folder")
                    }
                    .buttonStyle(SecondaryActionButtonStyle(compact: true))

                    Button("复制路径") { store.copyToClipboard(proj.rootPath) }
                        .buttonStyle(.borderless)
                }
                HStack {
                    Button("在 Finder 中显示") {
                        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: proj.rootPath)])
                    }.buttonStyle(.borderless)
                    Button("重命名") {
                        store.renameTargetProject = proj
                    }
                    .buttonStyle(SecondaryActionButtonStyle(compact: true))
                }
            }

            Divider()

            VStack(alignment: .leading, spacing: 8) {
                if proj.isGitRepo {
                    Button("新建独立工作树…") { confirmTree = true }
                        .confirmationDialog("创建独立项目和 Git 分支？", isPresented: $confirmTree) {
                            Button("创建并打开") { Task { await store.createWorktree() } }
                        } message: {
                            Text("以最近一次提交为起点，不带入未提交修改。两个工作区的结果需要自行合并。")
                        }
                    Divider()
                }
                Text("关联 Asana 项目")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Radix.textSecondary.color)
                Text("仅保存项目关联，尚未验证 Asana 连接。").font(.caption).foregroundStyle(.secondary)
                TextField("例如：Lila Code Roadmap 或留空", text: asanaDraft)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 13))
                HStack {
                    Spacer()
                    Button("保存关联") {
                        AppleHaptics.commit()
                        Task { await store.saveProjectAsana(asanaDraft.wrappedValue) }
                    }
                    .buttonStyle(PrimaryActionButtonStyle(compact: true))
                    .disabled(asanaDraft.wrappedValue == (proj.asanaProject ?? ""))
                }
            }

            Divider()

            VStack(alignment: .leading, spacing: 8) {
                Text("移除会清除群聊和文档记录，保留本地目录及 .lila 文件。")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Radix.textSecondary.color)
                Button("移除该项目…") {
                    store.removeTargetProject = proj
                }
                .buttonStyle(SecondaryActionButtonStyle(compact: true, destructive: true))
            }
        }
    }
}
