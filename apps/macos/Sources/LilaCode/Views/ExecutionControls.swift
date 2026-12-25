import SwiftUI

struct ExecutionControls: View {
    @Environment(AppStore.self) private var store
    var compact = false
    @State private var presented = false
    private var target: String { store.inferTargetMember(from: store.draftText) }
    private var selected: ExecutionOptions { store.execution.forMember(target) }

    private var summary: String {
        if let running = store.runningMemberName { return running }
        let option = selected
        let runtime = option.runtime == .codex ? "Codex" : option.runtime == .agy ? "Antigravity" : "自动"
        let label = option.workflow == "team" ? "协作开发" : option.workflow == "research" ? "并行调研" : (target == "Lila" ? "Lila · " + runtime : target)
        return [label, option.model, option.effort, option.tier, option.skill, option.topic].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        Button { presented.toggle() } label: {
            HStack(spacing: 5) {
                Image(systemName: "slider.horizontal.3")
                if !compact { Text(summary).frame(maxWidth: 164, alignment: .leading) }
            }
                .accessibilityElement(children: .ignore).accessibilityLabel("执行选项 " + summary)
                .font(.system(size: 12)).lineLimit(1).truncationMode(.middle)
                .foregroundStyle(Radix.textSecondary.color)
                .padding(.horizontal, 6).frame(height: 26)
        }
        .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6, isActive: presented))
        .help(summary + " · 执行选项、上下文与工具")
        .disabled(!store.connected || store.legacyCore || store.sending)
        .popover(isPresented: $presented, arrowEdge: .bottom) {
            ExecutionPanel(target: target, presented: $presented)
                .id(store.activeRoomID)
        }
    }
}

private struct ExecutionPanel: View {
    @Environment(AppStore.self) private var store
    let target: String
    @Binding var presented: Bool
    @State private var catalog: ToolCatalog?
    @State private var loading = false
    @State private var failure: String?
    @State private var newTopic = ""
    @State private var advanced = false

    private var selected: ExecutionOptions { store.execution.forMember(target) }
    private var agent: LocalAgentStatus? { store.localAgents.first { $0.runtime == selected.runtime } }
    private var model: LocalAgentModel? {
        agent?.models.first { selected.model.isEmpty ? $0.isDefault == true : $0.id == selected.model }
    }
    private var threads: [TaskThread] {
        store.threads.filter { $0.Member == target && $0.Runtime == "codex" }
    }

    var body: some View {
        @Bindable var state = store
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("执行选项").font(.headline)
                Spacer()
                Button("完成") { presented = false }.keyboardShortcut(.defaultAction)
            }
            if let running = store.runningMemberName {
                Text("\(running) \(store.respondingMember == nil ? "等待确认" : "正在执行") · 结束后可修改")
                    .font(.callout).foregroundStyle(.secondary)
            } else if selected.workflow.isEmpty {
                Text("本次由 \(target) 回复" + (target == store.execution.member ? "" : " · 已点名"))
                    .font(.callout)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Group {
                        Picker("本次任务", selection: $state.execution.workflow) {
                            Text("单人").tag("")
                            Text("并行调研").tag("research")
                            if store.activeProject?.overview == false { Text("协作开发").tag("team") }
                        }
                        .pickerStyle(.segmented)
                        .onChange(of: store.execution.workflow) { _, mode in
                            if !mode.isEmpty {
                                store.execution.skill = ""
                                store.execution.action = ""
                            }
                        }
                        if !selected.workflow.isEmpty {
                            Text(selected.workflow == "team"
                                 ? "Lila 拆解，Codex 实现并测试，Antigravity 审查。最多修复并复验一次。会使用两个引擎的额度。"
                                 : "Codex 与 Antigravity 并行只读分析，Lila 汇总。会使用两个引擎的额度。")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                        Divider()
                        Text("本项目默认设置").font(.caption).foregroundStyle(.secondary)
                        modelOptions
                        Divider()
                        DisclosureGroup("话题与工具", isExpanded: $advanced) {
                            VStack(alignment: .leading, spacing: 10) {
                                contextOptions
                                if selected.runtime == .codex && selected.workflow.isEmpty {
                                    Divider()
                                    tools
                                }
                            }.padding(.top, 8)
                        }
                    }.disabled(store.isBusy)
                }
                .padding(.trailing, 8)
            }
        }
        .padding(16).frame(width: 365, height: advanced ? 440 : 328)
    }

    @ViewBuilder private var modelOptions: some View {
        @Bindable var state = store
        if selected.workflow.isEmpty {
            Picker("默认成员", selection: $state.execution.member) {
                ForEach(store.members) { member in Text(member.name).tag(member.name) }
            }
        }
        if target == "Lila" && selected.workflow.isEmpty {
            Picker("Lila 引擎", selection: Binding(get: { selected.runtime }, set: { store.execution.select($0) })) {
                Text("自动").tag(RuntimeKind?.none)
                Text("Codex").tag(RuntimeKind?.some(.codex))
                Text("Antigravity").tag(RuntimeKind?.some(.agy))
            }
        }
        if let runtime = selected.runtime {
            Picker(runtime == .codex ? "Codex" : "Antigravity", selection: Binding(get: { selected.model }, set: {
                store.execution.select(runtime)
                store.execution.model = $0
            })) {
                Text("引擎默认").tag("")
                ForEach(agent?.models ?? []) { model in Text(model.displayName).tag(model.id) }
            }
            if agent?.available != true {
                Text("引擎不可用，请检查登录状态").foregroundStyle(Radix.amber11.color)
            }
            if let model, runtime == .codex {
                Picker("推理强度", selection: Binding(get: { selected.effort }, set: {
                    if store.execution.runtime != runtime { store.execution.select(runtime) }
                    store.execution.model = model.id
                    store.execution.effort = $0
                })) {
                    Text("默认").tag("")
                    ForEach(model.supportedEfforts ?? [], id: \.self) { Text($0).tag($0) }
                }
                Picker("服务等级", selection: Binding(get: { selected.tier }, set: {
                    if store.execution.runtime != runtime { store.execution.select(runtime) }
                    store.execution.model = model.id
                    store.execution.tier = $0
                })) {
                    Text("继承设置").tag("")
                    Text("标准").tag("default")
                    ForEach(model.serviceTiers ?? [], id: \.self) { Text($0).tag($0) }
                }
            }
        }
    }

    @ViewBuilder private var contextOptions: some View {
        let topics = Set(store.threads.map(\.Topic) + ["", selected.topic]).sorted()
        Picker("上下文", selection: Binding(get: { selected.topic }, set: {
            store.execution.topic = $0
            store.execution.action = ""
        })) {
            ForEach(topics, id: \.self) { Text($0.isEmpty ? "主话题" : $0).tag($0) }
        }
        let current = threads.first { $0.Topic == selected.topic }
        if let current, current.Window > 0 {
            ProgressView(value: min(1, Double(current.Used) / Double(current.Window))) {
                Text("\(current.Used) / \(current.Window) tokens").font(.caption.monospacedDigit())
            }
        }
        if let current, selected.workflow.isEmpty, selected.runtime != .agy {
            Button("压缩 \(target) 的 Codex 会话") {
                presented = false
                Task { await store.compact(current) }
            }
        }
        TextField("新话题名称", text: $newTopic).textFieldStyle(.roundedBorder)
        HStack {
            Button("新建独立话题") { chooseTopic(fork: false) }
            if current != nil && selected.runtime != .agy && selected.workflow.isEmpty {
                Button("从当前会话分叉") { chooseTopic(fork: true) }
            }
        }.disabled(newTopic.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || topics.contains(newTopic.trimmingCharacters(in: .whitespacesAndNewlines)))
        Text(selected.action == "fork" ? "下次发送时从所选 Codex 会话分叉。" : "切换后继续对应话题。聊天记录仍在群内显示。")
            .font(.caption).foregroundStyle(.secondary)
    }

    private func chooseTopic(fork: Bool) {
        store.execution.source = selected.topic
        store.execution.topic = newTopic.trimmingCharacters(in: .whitespacesAndNewlines)
        store.execution.action = fork ? "fork" : ""
        if fork { store.execution.runtime = .codex }
        newTopic = ""
    }

    @ViewBuilder private var tools: some View {
        Button(loading ? "正在读取…" : "读取 Codex 技能和 MCP 工具") {
            loading = true
            failure = nil
            Task {
                defer { loading = false }
                do { catalog = try await store.inspectTools() }
                catch { failure = error.localizedDescription }
            }
        }.disabled(loading)
        if let failure { Text(failure).font(.caption).foregroundStyle(.red) }
        if let catalog {
            Picker("本次技能", selection: Binding(get: { selected.skill }, set: {
                if store.execution.runtime != .codex { store.execution.select(.codex) }
                store.execution.skill = $0
            })) {
                Text("自动").tag("")
                ForEach(catalog.Skills, id: \.Path) { Text($0.Name).tag($0.Name) }
            }
            if let skill = catalog.Skills.first(where: { $0.Name == selected.skill }) {
                Text(skill.Description).font(.caption).foregroundStyle(.secondary)
            }
            Text("项目工具 · 文档、记忆、群规、交接与人工确认").font(.caption)
            ForEach(catalog.Servers, id: \.Name) { server in
                DisclosureGroup("\(server.Name) · \(server.Tools.count)") {
                    Text(([server.AuthStatus, server.ToolsError] + server.Tools).filter { !$0.isEmpty }.joined(separator: "\n"))
                        .font(.caption).textSelection(.enabled)
                }
            }
        }
    }
}
