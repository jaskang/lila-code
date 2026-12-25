import SwiftUI

public struct SidebarView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @State private var quotaPopoverOpen = false
    @State private var pinnedProjectOrder: [String] = []

    public init() {}

    private var pendingRoomIDs: Set<String> {
        Set(store.gates.filter { $0.status == .pending }.map(\.roomID))
    }

    private var runningRoomIDs: Set<String> {
        Set(store.relays.keys)
    }

    private var orderedUserProjects: [Project] {
        AttentionProjectOrderer.ordered(
            projects: store.userProjects,
            pendingRoomIDs: pendingRoomIDs,
            runningRoomIDs: runningRoomIDs,
            selectedProjectID: store.selectedProjectID,
            previousOrder: pinnedProjectOrder
        )
    }

    private var totalNeedsYouCount: Int {
        store.briefing.needsYou.count
    }

    private func lilaSubtitle(for lila: Project) -> String {
        if let relay = store.relays[lila.chatID] {
            return "\(relay.memberName) 运行中"
        }
        if totalNeedsYouCount > 0 {
            return "有待处理事项"
        }
        let workingProjects = store.relays.count
        if workingProjects > 0 {
            return "\(workingProjects) 个项目正在执行"
        }
        return "跨项目汇总与主动提醒"
    }

    public var body: some View {
        VStack(spacing: 0) {
            // Top window traffic-light clearance + collapse button
            HStack {
                Spacer()
                Button {
                    withAnimation(AppleMotion.panel) {
                        store.sidebarOpen = false
                    }
                } label: {
                    Image(systemName: "sidebar.left")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .frame(width: 28, height: 28)
                        .contentShape(RoundedRectangle(cornerRadius: 7))
                }
                .buttonStyle(QuietChromeButtonStyle())
                .help("收起侧栏 (⌘B)")
            }
            .padding(.leading, 10)
            .padding(.trailing, 2)
            .frame(height: 42)
            .padding(.top, 6)

            VStack(spacing: 4) {
                // Global Search (⌘K) — refined macOS keycap pill
                Button {
                    store.commandPaletteOpen = true
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Radix.textSecondary.color)
                        Text("搜索")
                            .font(.system(size: 13))
                            .foregroundStyle(Radix.textSecondary.color)
                        Spacer()
                        Text("⌘K")
                            .font(.system(size: 10.5, weight: .medium, design: .rounded))
                            .foregroundStyle(Radix.textSecondary.color)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 2)
                            .background(
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(Radix.uiElement.color.opacity(0.85))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                                            .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                                    )
                            )
                    }
                    .padding(.horizontal, 9)
                    .frame(height: 31)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(Radix.textPrimary.color.opacity(0.04))
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(SidebarRowButtonStyle(selected: false))

                // Personal Lila Assistant DM (above Projects)
                if let lila = store.personalProject {
                    SidebarRoomRow(
                        project: lila,
                        isSelected: store.selectedProjectID == lila.id,
                        subtitle: lilaSubtitle(for: lila),
                        pendingCount: 0,
                        overrideSubtitleForPending: false
                    ) {
                        Task { await store.selectProject(lila.id) }
                    }
                    .padding(.top, 6)
                }

                // Projects section header
                HStack {
                    Text("项目")
                        .font(.system(size: 11.5, weight: .medium))
                        .tracking(0.25)
                        .foregroundStyle(Radix.textSecondary.color)
                    Spacer()
                    Menu {
                        Button("打开本地目录…") { store.pickAndAddProject() }
                        Button("新建空白项目…") { store.newProjectSheetOpen = true }
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Radix.textSecondary.color)
                            .frame(width: 22, height: 22)
                            .contentShape(Rectangle())
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .disabled(!store.connected)
                    .fixedSize()
                }
                .padding(.top, 14)
                .padding(.horizontal, 10)
                .padding(.bottom, 2)

                // Flat 1-chat-per-project list (attention-ordered with selected row pinned)
                let visibleProjects = orderedUserProjects
                let visibleIDs = visibleProjects.map(\.id)
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(spacing: 3) {
                        ForEach(visibleProjects) { proj in
                            let relay = store.relays[proj.chatID]
                            let pending = store.gates.filter { $0.roomID == proj.chatID && $0.status == .pending }.count
                            SidebarRoomRow(
                                project: proj,
                                isSelected: store.selectedProjectID == proj.id,
                                subtitle: relay.map { "\($0.memberName) 运行中" }
                                    ?? (store.activity[proj.chatID] == .failed ? "上次执行失败" : ""),
                                pendingCount: pending
                            ) {
                                Task { await store.selectProject(proj.id) }
                            }
                            .contextMenu {
                                Button("重命名…") { store.renameTargetProject = proj }
                                Button("在 IDE 中打开") { store.openInPreferredIDE(path: proj.rootPath) }
                                Divider()
                                Button("移除项目…", role: .destructive) { store.removeTargetProject = proj }
                            }
                        }
                    }
                    .padding(.vertical, 2)
                    .animation(AppleMotion.panel, value: visibleIDs)
                }
                .onAppear {
                    pinnedProjectOrder = visibleIDs
                }
                .onChange(of: visibleIDs) { _, newOrder in
                    pinnedProjectOrder = newOrder
                }
            }
            .padding(.leading, 10)
            .padding(.trailing, 2)

            Spacer(minLength: 0)

            // Footer: dual subscription quota readout + Global Settings gear
            VStack(spacing: 0) {
                Rectangle()
                    .fill(Radix.borderSubtle.color)
                    .frame(height: 0.5)
                    .padding(.leading, 10)
                    .padding(.trailing, 2)

                HStack {
                    Button {
                        quotaPopoverOpen.toggle()
                    } label: {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(quotaDotColor)
                                .frame(width: 6.5, height: 6.5)
                            Text(quotaSummaryText).help("Antigravity 与 Codex 各时间窗的最低剩余额度")
                                .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                .monospacedDigit()
                                .foregroundStyle(Radix.textSecondary.color)
                                .contentTransition(.numericText())
                        }
                        .padding(.horizontal, 8)
                        .frame(height: 28)
                        .contentShape(RoundedRectangle(cornerRadius: 7))
                    }
                    .buttonStyle(QuietChromeButtonStyle(isActive: quotaPopoverOpen))
                    .popover(isPresented: $quotaPopoverOpen, arrowEdge: .top) {
                        QuotaPopoverContent()
                            .environment(store)
                    }

                    Spacer()

                    HStack(spacing: 2) {
                        Button {
                            AppleHaptics.impact()
                            store.setTheme(colorScheme == .dark ? .light : .dark)
                        } label: {
                            Image(systemName: colorScheme == .dark ? "sun.max" : "moon")
                                .font(.system(size: 13, weight: .regular))
                                .foregroundStyle(Radix.textSecondary.color)
                                .contentTransition(.symbolEffect(.replace))
                                .frame(width: 28, height: 28)
                                .contentShape(RoundedRectangle(cornerRadius: 7))
                        }
                        .buttonStyle(QuietChromeButtonStyle())
                        .help(colorScheme == .dark ? "切换到浅色模式（右键可选跟随系统）" : "切换到深色模式（右键可选跟随系统）")
                        .contextMenu {
                            ForEach(ThemeChoice.allCases) { choice in
                                Button {
                                    store.setTheme(choice)
                                } label: {
                                    if store.themeChoice == choice {
                                        Label(choice.rawValue, systemImage: "checkmark")
                                    } else {
                                        Text(choice.rawValue)
                                    }
                                }
                            }
                        }

                        Button {
                            store.globalSettingsTab = .engines
                            store.globalSettingsOpen = true
                        } label: {
                            Image(systemName: "gearshape")
                                .font(.system(size: 13.5, weight: .regular))
                                .foregroundStyle(Radix.textSecondary.color)
                                .frame(width: 28, height: 28)
                                .contentShape(RoundedRectangle(cornerRadius: 7))
                        }
                        .buttonStyle(QuietChromeButtonStyle())
                        .help("全局设置 (⌘,)")
                    }
                }
                .padding(.leading, 10)
                .padding(.trailing, 2)
                .padding(.vertical, 8)
            }
        }
    }

    private var agyMinPct: Int? {
        guard let q = store.quota?.agy, q.available else { return nil }
        let vals = q.groups.flatMap { $0.buckets.map { Int(($0.remainingFraction * 100).rounded()) } }
        return vals.min()
    }

    private var codexMinPct: Int? {
        guard let q = store.quota?.codex, q.available else { return nil }
        let vals = q.groups.flatMap { $0.buckets.map { Int(($0.remainingFraction * 100).rounded()) } }
        return vals.min()
    }

    private var quotaSummaryText: String {
        guard agyMinPct != nil || codexMinPct != nil else { return "额度" }
        return "A " + (agyMinPct.map { "\($0)%" } ?? "—") + "  ·  C " + (codexMinPct.map { "\($0)%" } ?? "—")
    }

    private var quotaDotColor: Color {
        if agyMinPct == nil && codexMinPct == nil { return Radix.textPlaceholder.color }
        if (agyMinPct ?? 100) < 20 || (codexMinPct ?? 100) < 20 { return Radix.amber9.color }
        return Radix.jade9.color
    }
}

private struct SidebarRoomRow: View {
    let project: Project
    let isSelected: Bool
    let subtitle: String
    let pendingCount: Int
    var overrideSubtitleForPending: Bool = true
    let action: () -> Void

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                if project.overview {
                    MemberAvatar(name: "Lila", colorHint: "teal", size: 22)
                } else {
                    ZStack {
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(isSelected ? Radix.textPrimary.color : Radix.uiElement.color)
                        if !isSelected {
                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                        }
                        Text(project.name.first.map { String($0).uppercased() } ?? "P")
                            .font(.system(size: 11, weight: .semibold, design: .rounded))
                            .foregroundStyle(isSelected ? Radix.paneBackground.color : Radix.textPrimary.color)
                    }
                    .frame(width: 22, height: 22)
                }

                VStack(alignment: .leading, spacing: 1.5) {
                    Text(project.name)
                        .font(.system(size: 13.5, weight: isSelected ? .semibold : .medium))
                        .tracking(-0.1)
                        .foregroundStyle(isSelected ? Radix.textPrimary.color : Radix.textSecondary.color)
                        .lineLimit(1)

                    if pendingCount > 0 || !subtitle.isEmpty {
                        let shownSubtitle = (pendingCount > 0 && overrideSubtitleForPending) ? "等待确认" : subtitle
                        Text(shownSubtitle)
                            .font(.system(size: 12))
                            .foregroundStyle(pendingCount > 0 || subtitle == "上次执行失败" ? Radix.amber11.color : Radix.textSecondary.color)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 4)

                if pendingCount > 0 {
                    Text("\(pendingCount)")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(Radix.amber11.color)
                        .padding(.horizontal, 6)
                        .frame(height: 17)
                        .background(
                            Capsule()
                                .fill(Radix.amber3.color)
                                .overlay(
                                    Capsule()
                                        .strokeBorder(Radix.amber7.color, lineWidth: 0.5)
                                )
                        )
                        .contentTransition(.numericText())
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 7)
            .background {
                if isSelected {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Radix.uiHover.color)
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(SidebarRowButtonStyle(selected: isSelected))
        .help([project.name, project.branch, project.overview ? nil : project.rootPath].compactMap { $0 }.joined(separator: "\n"))
    }
}

private struct SidebarRowButtonStyle: ButtonStyle {
    let selected: Bool
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                if !selected && hovering {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Radix.textPrimary.color.opacity(0.045))
                }
            }
            .scaleEffect(configuration.isPressed ? 0.985 : 1.0)
            .animation(.easeOut(duration: 0.12), value: hovering)
            .animation(AppleMotion.press, value: configuration.isPressed)
            .onHover { hovering = $0 }
    }
}

private struct QuotaPopoverContent: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("订阅额度")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Button {
                    Task { await store.refreshQuota(force: true) }
                } label: {
                    if store.quotaLoading {
                        ProgressView().controlSize(.mini)
                    } else {
                        Text("刷新")
                            .font(.system(size: 12))
                            .foregroundStyle(Radix.textSecondary.color)
                    }
                }
                .buttonStyle(.plain)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    quotaSection(title: "Antigravity", rq: store.quota?.agy)
                    Divider()
                    quotaSection(title: "Codex", rq: store.quota?.codex)
                }
            }.frame(maxHeight: 330).scrollBounceBehavior(.basedOnSize)
            if let error = store.quotaError {
                Text(error).font(.caption).foregroundStyle(Radix.amber11.color)
            } else if let date = store.quotaUpdated {
                Text("更新于 " + date.formatted(date: .omitted, time: .shortened)).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .frame(width: 268)
    }

    @ViewBuilder
    private func quotaSection(title: String, rq: RuntimeQuota?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Text(rq?.available == true ? (rq?.planLabel ?? "已就绪") : "未就绪")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Radix.textSecondary.color)
            }
            if let groups = rq?.groups {
                ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                    if groups.count > 1 { Text(group.name).font(.caption.weight(.medium)) }
                    ForEach(group.buckets) { b in
                        let pct = Int((b.remainingFraction * 100).rounded())
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(b.window.lowercased() == "weekly" ? "本周剩余" : b.window == "5h" ? "5 小时剩余" : b.label)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(Radix.textSecondary.color)
                                Spacer()
                                Text("\(pct)%")
                                    .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                    .foregroundStyle(pct < 20 ? Radix.amber11.color : Radix.textPrimary.color)
                            }
                            GeometryReader { geo in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Radix.uiElement.color)
                                    Capsule()
                                        .fill(pct < 20 ? Radix.amber9.color : Radix.textPrimary.color.opacity(0.75))
                                        .frame(width: geo.size.width * b.remainingFraction)
                                }
                            }
                            .frame(height: 5)
                            if let raw = b.resetTime, let date = try? Date(raw, strategy: .iso8601) {
                                Text(date.formatted(date: .abbreviated, time: .shortened) + " 重置")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        }
    }
}
