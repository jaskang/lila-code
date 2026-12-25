import SwiftUI

private struct ScrollMetrics: Equatable {
    let contentHeight: CGFloat
    let visibleWidth: CGFloat
    let distanceFromBottom: CGFloat
    let offsetY: CGFloat
}

public struct ChatPaneView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @FocusState private var findFocused: Bool
    @State private var matchIndex = 0
    @State private var membersPopoverOpen = false
    @State private var progressPopoverOpen = false
    @State private var activeWorkPopoverOpen = false
    @State private var lilaBriefingExpanded: Bool? = nil
    @State private var pinnedToBottom = true
    @State private var scrolledFromTop = false
    @State private var showScrollToBottomButton = false
    @State private var composerHeight: CGFloat = 112
    @State private var scrollTask: Task<Void, Never>?

    public init() {}

    public var body: some View {
        @Bindable var bindableStore = store
        let blocks = store.groupedBlocks
        let replying = store.runningMemberName
        let lastIsRunning = replying.map { lastBlockIsAssistant(blocks: blocks, author: $0) } ?? false
        let matches = matchingIDs(blocks)
        let match = matches.indices.contains(matchIndex) ? matches[matchIndex] : matches.first
        let highlighted = store.findBarOpen ? match : store.highlightedBlockID

        VStack(spacing: 0) {
            // Quiet 46pt single header
            HStack(spacing: 10) {
                if !store.sidebarOpen {
                    Button {
                        withAnimation(AppleMotion.panel) {
                            store.sidebarOpen = true
                        }
                    } label: {
                        Image(systemName: "sidebar.left")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(Radix.textSecondary.color)
                            .frame(width: 28, height: 28)
                            .contentShape(RoundedRectangle(cornerRadius: 7))
                    }
                    .buttonStyle(QuietChromeButtonStyle())
                    .padding(.leading, 66)
                }

                Text(store.activeProject?.name ?? "Lila Code")
                    .font(.system(size: 14, weight: .semibold))
                    .tracking(-0.18)
                    .foregroundStyle(Radix.textPrimary.color)
                    .lineLimit(1)
                    .help(store.activeProject?.name ?? "Lila Code")

                // Understated 进行中 N pill popover (only when active)
                if store.inProgressCount > 0 {
                    Button {
                        progressPopoverOpen.toggle()
                    } label: {
                        HStack(spacing: 5) {
                            Circle().fill(Radix.blue9.color).frame(width: 6, height: 6)
                            Text("进行中 \(store.inProgressCount)")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(Radix.textSecondary.color)
                                .contentTransition(.numericText())
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(Radix.uiElement.color))
                    }
                    .buttonStyle(SubtlePressStyle())
                    .popover(isPresented: $progressPopoverOpen, arrowEdge: .bottom) {
                        InProgressPopover()
                            .environment(store)
                    }
                }

                // Understated 交付回执 pill (only when non-overview project has Active Work receipts)
                if store.activeProject?.overview == false,
                   let aw = store.activeWork,
                   let receipts = aw.receipts,
                   !receipts.isEmpty {
                    let verified = receipts.filter { $0.status == .verified }.count
                    let failed = receipts.filter { $0.status == .failed }.count
                    let unknown = receipts.filter { $0.status == .unknown }.count
                    Button {
                        activeWorkPopoverOpen.toggle()
                    } label: {
                        HStack(spacing: 5) {
                            if failed > 0 {
                                Text("! \(failed)")
                                    .foregroundStyle(Radix.red11.color)
                            }
                            if verified > 0 {
                                Text("✓ \(verified)")
                                    .foregroundStyle(Radix.jade11.color)
                            }
                            if unknown > 0 {
                                Text("?")
                                    .foregroundStyle(Radix.amber11.color)
                            }
                        }
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .monospacedDigit()
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(
                            Capsule()
                                .fill(Radix.uiElement.color)
                                .overlay(Capsule().strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                        )
                    }
                    .buttonStyle(SubtlePressStyle())
                    .help("查看当前任务态与交付验证回执")
                    .popover(isPresented: $activeWorkPopoverOpen, arrowEdge: .bottom) {
                        ActiveWorkPopoverContent(work: aw)
                            .environment(store)
                    }
                }

                Spacer()

                // Compact overlapping L / A / C avatar stack
                if store.activeProject != nil {
                    Button {
                        membersPopoverOpen.toggle()
                    } label: {
                        HStack(spacing: 8) {
                            HStack(spacing: -5) {
                                let visible = store.activeProject?.overview == true
                                    ? Array(store.members.filter { $0.lead }.prefix(1))
                                    : Array(store.members.prefix(3))
                                ForEach(visible) { m in
                                    MemberAvatar(name: m.name, colorHint: m.avatarColor, size: 22)
                                }
                            }
                        }
                        .padding(.horizontal, 6)
                        .frame(height: 28)
                        .contentShape(RoundedRectangle(cornerRadius: 7))
                    }
                    .buttonStyle(QuietChromeButtonStyle(isActive: membersPopoverOpen))
                    .popover(isPresented: $membersPopoverOpen, arrowEdge: .bottom) {
                        MembersPopover()
                            .environment(store)
                    }

                    // Single Project Settings button (non-personal projects)
                    if store.activeProject?.overview == false {
                        Button {
                            store.toggleProjectSettings()
                        } label: {
                            Image(systemName: "slider.horizontal.3")
                                .font(.system(size: 13.5, weight: .regular))
                                .foregroundStyle(store.rightPane == .settings ? Radix.textPrimary.color : Radix.textSecondary.color)
                                .frame(width: 28, height: 28)
                                .contentShape(RoundedRectangle(cornerRadius: 7))
                        }
                        .buttonStyle(QuietChromeButtonStyle(isActive: store.rightPane == .settings))
                        .help("项目设置（记忆 · 群规 · 通用）(⌘I)")
                    }
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 42)
            .background(Radix.paneBackground.color)
            .overlay(alignment: .bottom) {
                Rectangle()
                    .fill(Radix.borderSubtle.color)
                    .opacity(scrolledFromTop ? 0.75 : 0.0)
                    .frame(height: 0.5)
                    .animation(.easeOut(duration: 0.16), value: scrolledFromTop)
            }
            .zIndex(2)

            // Disconnected banner
            if !store.connected {
                HStack {
                    Text("本地 Go Core 未连接：\(store.bootNote)")
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.amber11.color)
                    Spacer()
                    Button("重新连接") { store.boot() }
                        .buttonStyle(SecondaryActionButtonStyle(compact: true))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
                .background(Radix.amber3.color)
            }

            if store.connected && store.legacyCore {
                HStack {
                    Text("已连接旧版 Core，可查看项目和历史。请在任务结束后重启 Core，再发送新任务。")
                    Spacer()
                    Button("重新检测") { Task { await store.refreshAll() } }
                }.font(.callout).padding(8).background(Radix.amber3.color)
            }

            if let error = store.roomLoadError, let project = store.activeProject {
                HStack {
                    Text(error).lineLimit(2).help(error)
                    Spacer()
                    Button("重试") { Task { await store.loadRoomDetails(project: project) } }
                }.font(.callout).padding(8).background(Radix.amber3.color)
            }

            // Optional ⌘F find bar
            if store.findBarOpen {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.textSecondary.color)
                    TextField("查找当前对话关键词…", text: $bindableStore.findQuery)
                        .textFieldStyle(.plain)
                        .font(.system(size: 13))
                        .focused($findFocused)
                        .onAppear { findFocused = true }
                        .onChange(of: store.findQuery) { matchIndex = 0 }
                        .onExitCommand { store.findBarOpen = false }
                        .onSubmit { if !matches.isEmpty { matchIndex = (matchIndex + 1) % matches.count } }
                    if !store.findQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text(matches.isEmpty ? "未找到消息" : "\(min(matchIndex + 1, matches.count))/\(matches.count)")
                            .font(.caption).monospacedDigit().fixedSize()
                        if !matches.isEmpty {
                            Button("上一条", systemImage: "chevron.up") {
                                matchIndex = (matchIndex + matches.count - 1) % matches.count
                            }.labelStyle(.iconOnly).buttonStyle(.plain)
                            Button("下一条", systemImage: "chevron.down") {
                                matchIndex = (matchIndex + 1) % matches.count
                            }.labelStyle(.iconOnly).buttonStyle(.plain)
                        }
                    }
                    Button {
                        store.findBarOpen = false
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 11))
                            .foregroundStyle(Radix.textSecondary.color)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Radix.panelBackground.color)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
                }
            }

            // Persistent, collapsible cross-project briefing bar at the top of Lila room
            // (so it stays immediately visible even when Lila already has chat history!)
            if store.activeProject?.overview == true && !blocks.isEmpty {
                let needsCount = store.briefing.needsYou.count
                let workingCount = store.briefing.working.count
                let completedCount = store.briefing.completed.count
                let expanded = lilaBriefingExpanded ?? (needsCount > 0)

                VStack(alignment: .leading, spacing: 0) {
                    Button {
                        withAnimation(AppleMotion.micro) {
                            lilaBriefingExpanded = !expanded
                        }
                    } label: {
                        HStack(spacing: 8) {
                            if needsCount > 0 {
                                Circle()
                                    .fill(Radix.amber9.color)
                                    .frame(width: 6.5, height: 6.5)
                                Text("需要你决定 \(needsCount)")
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(Radix.amber11.color)
                            } else if workingCount > 0 {
                                AmbientThinkingDots()
                                Text("\(workingCount) 个项目正在执行")
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(Radix.textPrimary.color)
                            } else {
                                Circle()
                                    .fill(Radix.jade9.color)
                                    .frame(width: 6, height: 6)
                                Text("跨项目简报 · 全部运行平稳")
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(Radix.textSecondary.color)
                            }

                            if completedCount > 0 && needsCount == 0 {
                                Text("· 最近完成 \(completedCount) 项")
                                    .font(.system(size: 12))
                                    .foregroundStyle(Radix.textSecondary.color)
                            }

                            Spacer()

                            Image(systemName: "chevron.right")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(Radix.textSecondary.color)
                                .rotationEffect(.degrees(expanded ? 90 : 0))
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if expanded {
                        ScrollView(.vertical, showsIndicators: false) {
                            LilaBriefingView()
                                .frame(maxWidth: 760, alignment: .leading)
                                .padding(.horizontal, 24)
                                .padding(.top, 8)
                                .padding(.bottom, 12)
                                .frame(maxWidth: .infinity)
                        }
                        .frame(maxHeight: 340)
                        .transition(.opacity.combined(with: .move(edge: .top)))
                    }
                }
                .background(Radix.panelBackground.color)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
                }
            }

            // Keep the composer mounted while searching or loading a room.
            if store.activeProject == nil {
                VStack(spacing: 14) {
                    Text("开始一个项目群聊")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.3)
                        .foregroundStyle(Radix.textPrimary.color)
                    Text("打开本地代码目录，或新建空白项目与 Lila、Antigravity、Codex 协作")
                        .font(.system(size: 13.5))
                        .foregroundStyle(Radix.textSecondary.color)
                    HStack(spacing: 10) {
                        Button {
                            store.pickAndAddProject()
                        } label: {
                            Text("打开本地目录")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(Radix.paneBackground.color)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 7)
                                .background(Radix.textPrimary.color, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                        }
                        .buttonStyle(SubtlePressStyle())

                        Button {
                            store.newProjectSheetOpen = true
                        } label: {
                            Text("新建空白项目")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(Radix.textPrimary.color)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 7)
                                .background(Radix.uiElement.color, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                                        .strokeBorder(Radix.borderControl.color, lineWidth: 0.5)
                                )
                        }
                        .buttonStyle(SubtlePressStyle())
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollViewReader { proxy in
                    ZStack(alignment: .bottom) {
                        ScrollView(.vertical) {
                            LazyVStack(alignment: .leading, spacing: 12) {
                                if store.activeProject?.overview == true && blocks.isEmpty {
                                    LilaBriefingView()
                                } else if blocks.isEmpty && store.activeRoomGates.isEmpty && !store.isBusy && store.roomLoadError == nil {
                                    Text(store.activeProject?.name ?? "")
                                        .font(.title3.weight(.semibold)).lineLimit(2)
                                        .multilineTextAlignment(.center)
                                        .frame(maxWidth: .infinity).padding(.vertical, 56)
                                }

                                if store.hasOlderMessages {
                                    HStack {
                                        Spacer()
                                        Button {
                                            Task { await store.loadOlderMessages() }
                                        } label: {
                                            HStack(spacing: 6) {
                                                if store.loadingOlderMessages {
                                                    ProgressView().controlSize(.mini)
                                                } else {
                                                    Image(systemName: "clock.arrow.circlepath")
                                                        .font(.system(size: 11))
                                                }
                                                Text(store.loadingOlderMessages ? "正在加载更早消息…" : "加载更早消息")
                                                    .font(.system(size: 12, weight: .medium))
                                            }
                                            .foregroundStyle(Radix.textSecondary.color)
                                            .padding(.horizontal, 12)
                                            .padding(.vertical, 5)
                                            .background(
                                                Capsule()
                                                    .fill(Radix.panelBackground.color)
                                                    .overlay(Capsule().strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                                            )
                                        }
                                        .buttonStyle(SubtlePressStyle())
                                        .disabled(store.loadingOlderMessages)
                                        Spacer()
                                    }
                                    .padding(.bottom, 4)
                                }

                                ForEach(store.resolvedRoomGates) { g in
                                    ResolvedGateRowView(gate: g)
                                }

                                ForEach(Array(blocks.enumerated()), id: \.element.id) { idx, block in
                                    MessageRowView(
                                        block: block,
                                        isLast: idx == blocks.count - 1,
                                        isRunning: lastIsRunning && idx == blocks.count - 1
                                    )
                                    .background {
                                        if highlighted == block.id {
                                            RoundedRectangle(cornerRadius: 8)
                                                .fill(Radix.blue3.color).padding(-5)
                                        }
                                    }
                                    .id(block.id)
                                }

                                // Instant responding row the moment a message is sent (before first token/tool arrives)
                                if let replying, !lastIsRunning {
                                    PendingReplyRow(memberName: replying)
                                }

                                let briefingGateIDs = store.activeProject?.overview == true
                                    ? Set(store.briefing.needsYou.map(\.gate.id))
                                    : Set<String>()
                                ForEach(store.pendingRoomGates.filter { !briefingGateIDs.contains($0.id) }) { g in
                                    ConfirmationCardView(gate: g)
                                }

                                // Dynamic clearance matching floating composer so the latest message rests cleanly above it
                                Color.clear
                                    .frame(height: max(84, composerHeight + 6))
                                    .id("bottom-anchor")
                            }
                            .frame(maxWidth: 760)
                            .padding(.horizontal, 24)
                            .padding(.top, 20)
                            .frame(maxWidth: .infinity)
                            .background(OverlayScrollBridge(suppressIndicators: store.isResizingPanes))
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .scrollBounceBehavior(.always, axes: .vertical)
                        .defaultScrollAnchor(.bottom)
                        .defaultScrollAnchor(.top, for: .alignment)
                        .onChange(of: highlighted, initial: true) { _, target in
                            guard let target else { return }
                            scrollTask?.cancel()
                            pinnedToBottom = false
                            scrollTask = Task { @MainActor in
                                await Task.yield()
                                guard !Task.isCancelled else { return }
                                proxy.scrollTo(target, anchor: UnitPoint(x: 0.5, y: 0.32))
                            }
                        }
                        .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
                            let maxOffset = max(0, geo.contentSize.height - geo.visibleRect.height)
                            let distFromBottom = max(0, maxOffset - geo.contentOffset.y)
                            return ScrollMetrics(
                                contentHeight: floor(geo.contentSize.height),
                                visibleWidth: floor(geo.visibleRect.width),
                                distanceFromBottom: floor(distFromBottom),
                                offsetY: floor(geo.contentOffset.y)
                            )
                        } action: { oldValue, newValue in
                            scrolledFromTop = newValue.offsetY > 4
                            let widthChanged = abs(newValue.visibleWidth - oldValue.visibleWidth) >= 1
                            let contentGrew = newValue.contentHeight > oldValue.contentHeight + 1
                            let nearBottom = newValue.distanceFromBottom <= 36

                            // Never trigger scroll jumps while the pane is resizing horizontally (e.g. opening/closing right pane)
                            guard !widthChanged else { return }

                            if nearBottom {
                                pinnedToBottom = true
                                showScrollToBottomButton = false
                            } else if !contentGrew && newValue.distanceFromBottom > 64 {
                                pinnedToBottom = false
                                showScrollToBottomButton = true
                            } else if !pinnedToBottom {
                                showScrollToBottomButton = newValue.distanceFromBottom > 64
                            }
                            if contentGrew && pinnedToBottom && !nearBottom {
                                scrollToBottom(proxy, animated: false)
                            }
                        }
                        .overlay(alignment: .top) {
                            LinearGradient(
                                colors: [Radix.paneBackground.color, Radix.paneBackground.color.opacity(0)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                            .frame(height: 16)
                            .opacity(scrolledFromTop ? 1 : 0)
                            .allowsHitTesting(false)
                            .animation(.easeOut(duration: 0.16), value: scrolledFromTop)
                        }
                        .clipped()
                        .onChange(of: store.sendScrollNonce) { _, _ in
                            pinnedToBottom = true
                            showScrollToBottomButton = false
                            scrollToBottom(proxy, animated: true)
                        }
                        .onChange(of: store.transcript.count) { _, _ in
                            if pinnedToBottom {
                                scrollToBottom(proxy, animated: true)
                            }
                        }
                        .onChange(of: store.transcript.last?.text.count ?? 0) { _, _ in
                            if pinnedToBottom {
                                scrollToBottom(proxy, animated: false)
                            }
                        }
                        .onChange(of: store.runningMemberName) { _, _ in
                            if pinnedToBottom {
                                scrollToBottom(proxy, animated: true)
                            }
                        }
                        .onChange(of: store.selectedProjectID) { _, _ in
                            pinnedToBottom = true
                            showScrollToBottomButton = false
                            scrollToBottom(proxy, animated: false)
                        }

                        // Soft bottom gradient veil behind the floating composer (keeps scrollbar unobstructed on the far right)
                        LinearGradient(
                            stops: [
                                .init(color: Radix.paneBackground.color.opacity(0), location: 0),
                                .init(color: Radix.paneBackground.color.opacity(0.88), location: 0.32),
                                .init(color: Radix.paneBackground.color, location: 0.72),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        .frame(height: composerHeight + 26)
                        .padding(.trailing, 14)
                        .allowsHitTesting(false)

                        // Floating circular scroll-to-bottom button anchored cleanly above composer
                        if showScrollToBottomButton {
                            HStack {
                                Spacer()
                                Button {
                                    AppleHaptics.impact()
                                    store.findBarOpen = false
                                    store.highlightedBlockID = nil
                                    pinnedToBottom = true
                                    showScrollToBottomButton = false
                                    scrollToBottom(proxy, animated: true)
                                } label: {
                                    Image(systemName: "arrow.down")
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(Radix.textPrimary.color)
                                        .frame(width: 32, height: 32)
                                        .background(
                                            Circle()
                                                .fill(Radix.popoverSurface.color)
                                                .overlay(Circle().strokeBorder(Radix.borderControl.color, lineWidth: 0.5))
                                                .shadow(
                                                    color: .black.opacity(colorScheme == .dark ? 0.45 : 0.12),
                                                    radius: 10,
                                                    x: 0,
                                                    y: 3
                                                )
                                        )
                                }
                                .buttonStyle(SubtlePressStyle())
                            }
                            .padding(.trailing, 22)
                            .padding(.bottom, composerHeight + 10)
                            .transition(.opacity.combined(with: .scale(scale: 0.88)))
                        }

                        // Floating PromptInput hovering cleanly above the full-height scroll view
                        RichComposerView()
                            .onGeometryChange(for: CGFloat.self) { proxy in
                                floor(proxy.size.height)
                            } action: { h in
                                let clamped = max(84, h)
                                if abs(composerHeight - clamped) >= 1 {
                                    composerHeight = clamped
                                }
                            }
                    }
                    .coordinateSpace(name: "chat-body")
                    .animation(AppleMotion.pop, value: showScrollToBottomButton)
                }
            }
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy, animated: Bool) {
        guard store.highlightedBlockID == nil, !store.findBarOpen else { return }
        scrollTask?.cancel()
        scrollTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled else { return }
            if animated {
                withAnimation(.easeOut(duration: 0.18)) {
                    proxy.scrollTo("bottom-anchor", anchor: .bottom)
                }
            } else {
                proxy.scrollTo("bottom-anchor", anchor: .bottom)
            }
        }
    }

    private func lastBlockIsAssistant(blocks: [ChatBlock], author: String) -> Bool {
        guard case .assistant(let b) = blocks.last else { return false }
        return b.author.caseInsensitiveCompare(author) == .orderedSame
    }

    private func matchingIDs(_ blocks: [ChatBlock]) -> [String] {
        let q = store.findQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard store.findBarOpen, !q.isEmpty else { return [] }
        return blocks.filter { block in
            switch block {
            case .user(let e): e.text.lowercased().contains(q)
            case .assistant(let b):
                b.markdown.lowercased().contains(q) ||
                b.steps.contains { $0.label.lowercased().contains(q) || ($0.detail?.lowercased().contains(q) ?? false) }
            case .turnPage(_, let l): l.lowercased().contains(q)
            }
        }.map(\.id)
    }
}

private struct MembersPopover: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("群内 AI 成员")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Text("输入 @ 指定")
                    .font(.system(size: 11))
                    .foregroundStyle(Radix.textSecondary.color)
            }

            ForEach(store.members) { m in
                let preferred: RuntimeKind = m.name.lowercased() == "codex" ? .codex : .agy
                let configured = store.localAgents.first { $0.runtime == preferred }
                let engine = m.lead && configured?.available != true ? store.localAgents.first { $0.available } : configured
                let ready = engine?.available == true
                HStack(spacing: 10) {
                    MemberAvatar(name: m.name, colorHint: m.avatarColor, size: 24)
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 6) {
                            Text(m.name)
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(Radix.textPrimary.color)
                            Text(m.roleLabel)
                                .font(.system(size: 11))
                                .foregroundStyle(Radix.textSecondary.color)
                        }
                        Text("\(engine?.displayName ?? preferred.rawValue) · \(engine?.readiness ?? "未检测")")
                            .font(.system(size: 11.5))
                            .foregroundStyle(ready ? Radix.textSecondary.color : Radix.amber11.color)
                        Text(m.maxAccess == .readOnly ? "只读 · 方案与文档" : "工作区可写")
                            .font(.system(size: 11))
                            .foregroundStyle(Radix.textSecondary.color)
                    }
                    Spacer()
                    Circle()
                        .fill(store.runningMemberName == m.name ? Radix.blue9.color : (ready ? Radix.jade9.color : Radix.gray10.color))
                        .frame(width: 7, height: 7)
                }
            }

            Divider()

            Button {
                store.globalSettingsTab = .engines
                store.globalSettingsOpen = true
            } label: {
                HStack {
                    Text("配置本地引擎与 IDE")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                    Spacer()
                    Image(systemName: "arrow.right")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .contentShape(RoundedRectangle(cornerRadius: 7))
            }
            .buttonStyle(QuietChromeButtonStyle(cornerRadius: 7))
            .padding(.horizontal, -8)
        }
        .padding(14)
        .frame(width: 286)
    }
}

private struct InProgressPopover: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("当前进行中")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(Radix.textPrimary.color)
            if let running = store.runningMemberName {
                HStack(spacing: 8) {
                    Circle().fill(Radix.blue9.color).frame(width: 6, height: 6)
                    Text("\(running) 正在处理请求")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Radix.textPrimary.color)
                }
            }
            ForEach(store.pendingRoomGates) { g in
                HStack(spacing: 8) {
                    Circle().fill(Radix.amber9.color).frame(width: 6, height: 6)
                    Text(g.title)
                        .font(.system(size: 12.5))
                        .foregroundStyle(Radix.textPrimary.color)
                        .lineLimit(1)
                }
            }
        }
        .padding(14)
        .frame(width: 248)
    }
}
