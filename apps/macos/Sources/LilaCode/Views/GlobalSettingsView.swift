import SwiftUI

/// Clean 3-tab Global Settings modal (`引擎与 IDE` / `外部接入` / `外观与通用`).
public struct GlobalSettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var agyBin = "agy"
    @State private var codexBin = "codex"
    @State private var preferredIDE = "auto"
    @State private var asanaEnabled = false
    @State private var asanaWorkspace = ""
    @State private var githubEnabled = false

    public init() {}

    public var body: some View {
        HStack(spacing: 0) {
            // Left 3-tab rail
            VStack(alignment: .leading, spacing: 4) {
                Text("设置")
                    .font(.system(size: 15, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(Radix.textPrimary.color)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 10)

                ForEach(GlobalSettingsTab.allCases) { tab in
                    let active = store.globalSettingsTab == tab
                    Button {
                        withAnimation(AppleMotion.micro) {
                            store.globalSettingsTab = tab
                        }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: tab.iconName)
                                .font(.system(size: 12.5))
                                .foregroundStyle(active ? Radix.textPrimary.color : Radix.textSecondary.color)
                                .frame(width: 18)
                            Text(tab.rawValue)
                                .font(.system(size: 13, weight: active ? .medium : .regular))
                                .foregroundStyle(active ? Radix.textPrimary.color : Radix.textSecondary.color)
                            Spacer()
                        }
                        .padding(.horizontal, 10)
                        .frame(height: 32)
                        .contentShape(RoundedRectangle(cornerRadius: 8))
                    }
                    .buttonStyle(QuietChromeButtonStyle(cornerRadius: 8, isActive: active))
                }

                Spacer()
            }
            .padding(14)
            .frame(width: 192)
            .background(Radix.panelBackground.color)
            .overlay(alignment: .trailing) {
                Rectangle().fill(Radix.borderSubtle.color).frame(width: 0.5)
            }

            // Right content
            VStack(spacing: 0) {
                HStack {
                    Text(store.globalSettingsTab.rawValue)
                        .font(.system(size: 15, weight: .semibold))
                        .tracking(-0.2)
                        .foregroundStyle(Radix.textPrimary.color)
                    Spacer()
                    Button {
                        store.globalSettingsOpen = false
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Radix.textSecondary.color)
                            .frame(width: 26, height: 26)
                            .contentShape(RoundedRectangle(cornerRadius: 7))
                    }
                    .buttonStyle(QuietChromeButtonStyle())
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 14)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
                }

                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 20) {
                        switch store.globalSettingsTab {
                        case .engines: enginesTab
                        case .integrations: integrationsTab
                        case .appearance: appearanceTab
                        }
                    }
                    .padding(24)
                    .background(OverlayScrollBridge())
                }
                .scrollBounceBehavior(.always, axes: .vertical)
                .clipped()
            }
            .background(Radix.paneBackground.color)
        }
        .frame(width: 780, height: 520)
        .onAppear { hydrateFromStore() }
    }

    private func hydrateFromStore() {
        guard let cfg = store.appSettings else { return }
        agyBin = cfg.agyBin
        codexBin = cfg.codexBin
        preferredIDE = cfg.preferredIDE
        asanaEnabled = cfg.asanaEnabled
        asanaWorkspace = cfg.asanaWorkspace
        githubEnabled = cfg.githubEnabled
    }

    @ViewBuilder
    private var enginesTab: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("本地 AI 引擎")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Button {
                    Task { await store.refreshLocalAgents(force: true) }
                } label: {
                    if store.localAgentsLoading {
                        ProgressView().controlSize(.mini)
                    } else {
                        Text("重新检测")
                    }
                }
                .buttonStyle(SecondaryActionButtonStyle(compact: true))
            }

            VStack(spacing: 0) {
                ForEach(Array(store.localAgents.enumerated()), id: \.element.id) { idx, agent in
                    if idx > 0 { Divider() }
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 7) {
                                Circle()
                                    .fill(agent.available ? Radix.jade9.color : Radix.textPlaceholder.color)
                                    .frame(width: 7, height: 7)
                                Text(agent.displayName)
                                    .font(.system(size: 13.5, weight: .medium))
                                    .foregroundStyle(Radix.textPrimary.color)
                                if let ver = agent.version {
                                    Text(ver)
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(Radix.textSecondary.color)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(RoundedRectangle(cornerRadius: 4).fill(Radix.uiElement.color))
                                }
                            }
                            Text(agent.available ? "\(agent.models.count) 个可用模型" : (agent.error ?? agent.installHint))
                                .font(.system(size: 12))
                                .foregroundStyle(agent.available ? Radix.textSecondary.color : Radix.amber11.color)
                                .padding(.leading, 14)
                        }
                        Spacer()
                        Text(agent.available ? "已就绪" : agent.installed ? "待登录" : "未安装")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(agent.available ? Radix.jade11.color : Radix.textSecondary.color)
                    }
                    .padding(14)
                }
            }
            .background(
                RoundedRectangle(cornerRadius: 10)
                    .fill(Radix.paneBackground.color)
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
            )
        }

        VStack(alignment: .leading, spacing: 10) {
            Text("CLI 路径与外部 IDE")
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(Radix.textPrimary.color)

            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("代码查看与 Diff IDE")
                        .font(.system(size: 13))
                        .foregroundStyle(Radix.textPrimary.color)
                    Spacer()
                    Picker("IDE", selection: $preferredIDE) {
                        Text("自动检测").tag("auto")
                        Text("Zed").tag("zed")
                        Text("Cursor").tag("cursor")
                        Text("VS Code").tag("vscode")
                    }
                    .labelsHidden()
                    .frame(width: 140)
                }

                Divider()

                HStack {
                    Text("Antigravity (agy)")
                        .font(.system(size: 13))
                        .frame(width: 130, alignment: .leading)
                    TextField("agy", text: $agyBin)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12.5, design: .monospaced))
                }
                HStack {
                    Text("Codex (codex)")
                        .font(.system(size: 13))
                        .frame(width: 130, alignment: .leading)
                    TextField("codex", text: $codexBin)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12.5, design: .monospaced))
                }

                HStack {
                    Spacer()
                    Button("保存引擎配置") {
                        AppleHaptics.commit()
                        Task {
                            await store.updateAppSettings(
                                agyBin: agyBin,
                                codexBin: codexBin,
                                preferredIDE: preferredIDE
                            )
                        }
                    }
                    .buttonStyle(PrimaryActionButtonStyle(compact: true))
                }
            }
            .padding(14)
            .background(
                RoundedRectangle(cornerRadius: 10)
                    .fill(Radix.paneBackground.color)
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
            )
        }
    }

    @ViewBuilder
    private var integrationsTab: some View {
        Text("接入外部工具后，Lila 会主动感知新工单与动态，并在对应项目群聊中汇总或按群规推进；所有对外回复与 PR 仍需你确认。")
            .font(.system(size: 12.5))
            .foregroundStyle(Radix.textSecondary.color)

        VStack(alignment: .leading, spacing: 14) {
            Toggle(isOn: $asanaEnabled) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Asana")
                        .font(.system(size: 13.5, weight: .medium))
                    Text("监听指派给你的任务更新并主动推送到 Lila 与对应项目群")
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.textSecondary.color)
                }
            }
            if asanaEnabled {
                TextField("默认 Asana 工作区名称", text: $asanaWorkspace)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 13))
            }

            Divider()

            Toggle(isOn: $githubEnabled) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("GitHub")
                        .font(.system(size: 13.5, weight: .medium))
                    Text("允许在确认后创建 Pull Request 并同步 Review 评论")
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.textSecondary.color)
                }
            }

            HStack {
                Spacer()
                Button("保存接入配置") {
                    AppleHaptics.commit()
                    Task {
                        await store.updateAppSettings(
                            asanaEnabled: asanaEnabled,
                            asanaWorkspace: asanaWorkspace,
                            githubEnabled: githubEnabled
                        )
                    }
                }
                .buttonStyle(PrimaryActionButtonStyle(compact: true))
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 10)
                .fill(Radix.paneBackground.color)
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
        )
    }

    @ViewBuilder
    private var appearanceTab: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("外观主题")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Picker("外观主题", selection: Binding(
                    get: { store.themeChoice },
                    set: { store.setTheme($0) }
                )) {
                    ForEach(ThemeChoice.allCases) { choice in
                        Text(choice.rawValue).tag(choice)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(width: 220)
            }

            Divider()

            HStack {
                Text("本地 Go Core 服务")
                    .font(.system(size: 13.5, weight: .medium))
                Spacer()
                Text(store.connected ? "在线 · 127.0.0.1:47910 · #\(store.latestSeq)" : store.bootNote)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(store.connected ? Radix.jade11.color : Radix.amber11.color)
            }

            if let dir = store.appSettings?.dataDir {
                Divider()
                HStack {
                    Text("数据目录")
                        .font(.system(size: 13.5, weight: .medium))
                    Spacer()
                    Text(dir)
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(Radix.textSecondary.color)
                        .lineLimit(1)
                }
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 10)
                .fill(Radix.paneBackground.color)
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
        )

        VStack(alignment: .leading, spacing: 8) {
            Text("快捷键速查")
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(Radix.textPrimary.color)

            VStack(spacing: 0) {
                shortcutRow("全局搜索（消息 / 文档 / 记忆 / 群规）", "⌘K")
                Divider()
                shortcutRow("查找当前对话", "⌘F")
                Divider()
                shortcutRow("展开 / 收起侧栏", "⌘B")
                Divider()
                shortcutRow("打开 / 关闭项目设置", "⌘I")
                Divider()
                shortcutRow("打开全局设置", "⌘,")
            }
            .padding(.horizontal, 14)
            .background(
                RoundedRectangle(cornerRadius: 10)
                    .fill(Radix.paneBackground.color)
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
            )
        }
    }

    private func shortcutRow(_ label: String, _ keys: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 13))
                .foregroundStyle(Radix.textPrimary.color)
            Spacer()
            Text(keys)
                .font(.system(size: 11.5, design: .monospaced))
                .foregroundStyle(Radix.textSecondary.color)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(RoundedRectangle(cornerRadius: 5).fill(Radix.uiElement.color))
        }
        .padding(.vertical, 9)
    }
}
