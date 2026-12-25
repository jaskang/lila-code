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

    @State private var saving = false
    @State private var confirmDiscard = false
    @State private var result: [GlobalSettingsTab: String] = [:]
    private var engineDirty: Bool {
        guard let current = store.appSettings else { return false }
        return current.agyBin != agyBin || current.codexBin != codexBin || current.preferredIDE != preferredIDE
    }
    private var integrationDirty: Bool {
        guard let current = store.appSettings else { return false }
        return current.asanaEnabled != asanaEnabled || current.asanaWorkspace != asanaWorkspace || current.githubEnabled != githubEnabled
    }

    private func close() {
        guard !saving else { return }
        if engineDirty || integrationDirty { confirmDiscard = true }
        else { store.globalSettingsOpen = false }
    }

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
                    if saving { ProgressView().controlSize(.small) }
                    if store.appSettings == nil && store.globalSettingsTab != .appearance {
                        Text("配置未加载，连接后可编辑").font(.caption).foregroundStyle(.secondary)
                    }
                    if let message = result[store.globalSettingsTab] {
                        Text(message).font(.caption).lineLimit(2).textSelection(.enabled).help(message)
                    }
                    Button {
                        close()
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
                        case .engines: enginesTab.disabled(store.appSettings == nil)
                        case .integrations: integrationsTab.disabled(store.appSettings == nil)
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
        .onChange(of: store.appSettings) { old, _ in if old == nil { hydrateFromStore() } }
        .disabled(saving)
        .interactiveDismissDisabled(saving || engineDirty || integrationDirty)
        .onExitCommand(perform: close)
        .confirmationDialog("放弃未保存的设置？", isPresented: $confirmDiscard) {
            Button("放弃更改", role: .destructive) { store.globalSettingsOpen = false }
            Button("继续编辑", role: .cancel) {}
        }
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

            if let error = store.agentError {
                Text(error).textSelection(.enabled).foregroundStyle(Radix.amber11.color)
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
                            Text(agent.available ? (agent.models.isEmpty ? "已检测到 CLI · 模型列表未获取" : "已检测到 CLI · \(agent.models.count) 个可用模型") : (agent.error ?? agent.installHint))
                                .textSelection(.enabled)
                                .font(.system(size: 12))
                                .foregroundStyle(agent.available ? Radix.textSecondary.color : Radix.amber11.color)
                                .padding(.leading, 14)
                        }
                        Spacer()
                        Text(agent.readiness)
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
                        saving = true
                        result[.engines] = nil
                        Task {
                            let failure = await store.updateAppSettings(agyBin: agyBin, codexBin: codexBin, preferredIDE: preferredIDE)
                            result[.engines] = failure ?? (store.agentError == nil ? "配置已保存" : "已保存，检测失败")
                            saving = false
                        }
                    }
                    .buttonStyle(PrimaryActionButtonStyle(compact: true))
                    .disabled(!engineDirty)
                    .onChange(of: engineDirty) { _, changed in if changed { result[.engines] = nil } }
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
        Text("这里只保存接入偏好，尚未验证账号连接。保存后不会自动开始监听或同步。")
            .font(.system(size: 12.5))
            .foregroundStyle(Radix.textSecondary.color)

        VStack(alignment: .leading, spacing: 14) {
            Toggle(isOn: $asanaEnabled) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Asana")
                        .font(.system(size: 13.5, weight: .medium))
                    Text("记录工作区与项目关联偏好 · 连接未验证")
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
                    Text("记录 Pull Request 与评审偏好 · 连接未验证")
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.textSecondary.color)
                }
            }

            HStack {
                Spacer()
                Button("保存接入配置") {
                    saving = true
                    result[.integrations] = nil
                    Task {
                        let failure = await store.updateAppSettings(asanaEnabled: asanaEnabled, asanaWorkspace: asanaWorkspace, githubEnabled: githubEnabled)
                        result[.integrations] = failure ?? "偏好已保存 · 尚未验证连接"
                        saving = false
                    }
                }
                .buttonStyle(PrimaryActionButtonStyle(compact: true))
                .disabled(!integrationDirty)
                .onChange(of: integrationDirty) { _, changed in if changed { result[.integrations] = nil } }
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
                Text(store.connected ? "在线" : "未连接")
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(store.connected ? Radix.jade11.color : Radix.amber11.color)
            }

            DisclosureGroup("诊断详情") {
                let diagnostics = "Core \(store.coreVersion ?? "未知") · 127.0.0.1:47910 · 事件序号 \(store.latestSeq)"
                Text(diagnostics).font(.caption.monospaced()).textSelection(.enabled)
                if !store.connected { Text(store.bootNote).textSelection(.enabled) }
                if let dir = store.appSettings?.dataDir { Text("数据目录 " + dir).textSelection(.enabled) }
                Button("复制服务信息") { store.copyToClipboard(diagnostics) }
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
                ForEach(AppShortcut.allCases, id: \.self) { shortcut in
                    if shortcut != AppShortcut.allCases.first { Divider() }
                    shortcutRow(shortcut.title, shortcut.label)
                }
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
