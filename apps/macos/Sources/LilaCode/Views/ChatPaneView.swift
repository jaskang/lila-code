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
    @State private var compactHeader = false
    @State private var readingPosition = ScrollPosition()
    @State private var offsetY: CGFloat = 0
    @State private var previousOffset: CGFloat?
    @State private var firstVisibleID: String?
    @State private var previousBlock: String?
    @State private var originalFirst: String?
    @State private var matchIndex = 0
    @State private var membersPopoverOpen = false
    @State private var progressPopoverOpen = false
    @State private var activeWorkPopoverOpen = false
    @State private var pinnedToBottom = true
    @State private var scrolledFromTop = false
    @State private var showScrollToBottomButton = false
    @State private var composerHeight: CGFloat = 112
    @State private var scrollTask: Task<Void, Never>?

    public init() {}

    public var body: some View {
        @Bindable var bindableStore = store
        let blocks = store.groupedBlocks
        let replying = store.respondingMember
        let lastIsRunning = replying.map { lastBlockIsAssistant(blocks: blocks, author: $0) } ?? false
        let matches = matchingIDs(blocks)
        let match = matches.indices.contains(matchIndex) ? matches[matchIndex] : matches.first
        let highlighted = store.findBarOpen ? match : store.highlightedBlockID

        VStack(spacing: 0) {
            // Quiet 46pt single header
            HStack(spacing: compactHeader ? 4 : 10) {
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
                            Circle().fill(store.pendingRoomGates.isEmpty ? Radix.blue9.color : Radix.amber9.color).frame(width: 6, height: 6)
                            Text(store.progressLabel).fixedSize()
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
                            if compactHeader {
                                Image(systemName: failed > 0 ? "exclamationmark.circle" : "checklist")
                                    .foregroundStyle(failed > 0 ? Radix.red11.color : Radix.textSecondary.color)
                            } else if failed > 0 {
                                Text("! \(failed)")
                                    .foregroundStyle(Radix.red11.color)
                            }
                            if !compactHeader && verified > 0 {
                                Text("✓ \(verified)")
                                    .foregroundStyle(Radix.jade11.color)
                            }
                            if !compactHeader && unknown > 0 {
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
                    .fixedSize()
                    .accessibilityLabel("查看验证回执，\(failed) 项失败，\(verified) 项通过，\(unknown) 项待验证")
                    .help("查看当前任务与验证回执")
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
                            if compactHeader {
                                Image(systemName: "person.2").frame(width: 20)
                            } else {
                                HStack(spacing: -5) {
                                    let visible = store.activeProject?.overview == true
                                        ? Array(store.members.filter { $0.lead }.prefix(1))
                                        : Array(store.members.prefix(3))
                                    ForEach(visible) { m in
                                        MemberAvatar(name: m.name, colorHint: m.avatarColor, size: 22)
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, 6)
                        .frame(height: 28)
                        .contentShape(RoundedRectangle(cornerRadius: 7))
                    }
                    .buttonStyle(QuietChromeButtonStyle(isActive: membersPopoverOpen))
                    .accessibilityLabel("查看成员与点名")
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
            .onGeometryChange(for: Bool.self) { $0.size.width < 540 } action: { compactHeader = $0 }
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
            if !store.connected && store.activeProject != nil {
                HStack {
                    Text(store.connecting ? "正在连接…" : "实时连接已断开 · 正在显示上次的内容").help(store.bootNote)
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.amber11.color)
                    Spacer()
                    Button("重新连接") { store.boot() }.disabled(store.connecting)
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
                        Text(store.loadingOlderMessages ? "查找中…" : matches.isEmpty ? "未找到消息" : "\(min(matchIndex + 1, matches.count))/\(matches.count) 条")
                            .font(.caption).monospacedDigit().fixedSize()
                        if matches.count > 1 {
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
                BriefingBar()
            }

            // Keep the composer mounted while searching or loading a room.
            if !store.hasWorkspace {
                VStack(spacing: 14) {
                    if store.connecting {
                        ProgressView().controlSize(.small)
                        Text("正在连接本地服务…")
                    } else {
                        Image(systemName: "externaldrive.badge.exclamationmark").font(.largeTitle)
                        Text("暂时无法读取项目").font(.title3.weight(.semibold))
                        Text("本地服务未连接，请重新连接后查看项目。").foregroundStyle(.secondary)
                        Button("重新连接") { store.boot() }.buttonStyle(PrimaryActionButtonStyle(compact: true))
                        DisclosureGroup("连接详情") {
                            Text(store.bootNote).textSelection(.enabled).padding(6)
                        }.font(.callout).frame(maxWidth: 350)
                    }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if store.activeProject == nil {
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
                                    .environment(\.chatSearch, highlighted == block.id && store.findBarOpen
                                                 ? store.findQuery.trimmingCharacters(in: .whitespacesAndNewlines) : "")
                                    .background {
                                        if highlighted == block.id {
                                            RoundedRectangle(cornerRadius: 8)
                                                .fill(Radix.blue3.color.opacity(store.findBarOpen ? 0.28 : 1)).padding(-5)
                                        }
                                    }
                                    .id(block.id)
                                }

                                // Instant responding row the moment a message is sent (before first token/tool arrives)
                                if let replying, !lastIsRunning {
                                    PendingReplyRow(memberName: replying)
                                }

                                let briefingGateIDs = blocks.isEmpty && store.activeProject?.overview == true
                                    ? Set(store.briefing.needsYou.map(\.gate.id))
                                    : Set<String>()
                                ForEach(store.pendingRoomGates.filter { !briefingGateIDs.contains($0.id) }) { g in
                                    ConfirmationCardView(gate: g)
                                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(
                                            highlighted == "gate-" + g.id ? Color.accentColor : Color.clear, lineWidth: 2))
                                        .id("gate-" + g.id)
                                }

                                // Dynamic clearance matching floating composer so the latest message rests cleanly above it
                                Color.clear
                                    .frame(height: max(84, composerHeight + 6))
                                    .id("bottom-anchor")
                            }
                            .scrollTargetLayout()
                            .frame(maxWidth: 760)
                            .padding(.horizontal, 24)
                            .padding(.top, 20)
                            .frame(maxWidth: .infinity)
                            .background(OverlayScrollBridge(suppressIndicators: store.isResizingPanes))
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .scrollBounceBehavior(.always, axes: .vertical)
                        .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.05) { ids in
                            firstVisibleID = ids.first
                        }
                        .scrollPosition($readingPosition)
                        .onChange(of: store.findBarOpen) { _, visible in
                            if visible {
                                previousOffset = offsetY
                                previousBlock = firstVisibleID
                                originalFirst = blocks.first?.id
                            } else if let previousOffset, store.highlightedBlockID == nil {
                                if originalFirst != blocks.first?.id, let previousBlock {
                                    proxy.scrollTo(previousBlock, anchor: .top)
                                } else {
                                    readingPosition.scrollTo(y: previousOffset)
                                }
                                self.previousOffset = nil
                            }
                        }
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
                            offsetY = newValue.offsetY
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
                            previousOffset = nil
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
                        VStack(spacing: 6) {
                            if blocks.isEmpty && store.activeProject?.overview == false && store.activeRoomGates.isEmpty
                                && !store.roomLoading && !store.isBusy && store.roomLoadError == nil && store.draftText.isEmpty
                                && store.draft.files.isEmpty && store.draftQuote == nil && store.connected {
                                ViewThatFits(in: .horizontal) {
                                    HStack { suggestions }.fixedSize()
                                    VStack { suggestions }
                                }
                            }
                            RichComposerView()
                        }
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

    @ViewBuilder private var suggestions: some View {
        ForEach(["梳理这个项目", "@Codex 检查当前改动"], id: \.self) { prompt in
            Button(prompt) {
                guard store.draftText.isEmpty else { return }
                store.draftText = prompt
                store.composerFocus = UUID()
            }.buttonStyle(.bordered).controlSize(.small)
        }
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
    @Environment(\.dismiss) private var dismiss
    @Environment(AppStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("群内 AI 成员")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Text("选择以点名")
                    .font(.system(size: 11))
                    .foregroundStyle(Radix.textSecondary.color)
            }

            ForEach(store.members) { m in
                let preferred: RuntimeKind = m.name.lowercased() == "codex" ? .codex : .agy
                let configured = store.localAgents.first { $0.runtime == preferred }
                let engine = m.lead && configured?.available != true ? store.localAgents.first { $0.available } : configured
                let ready = engine?.available == true
                Button {
                    store.composerInsertion = "@" + m.name
                    dismiss()
                } label: {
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
                            let permission = m.maxAccess == .readOnly ? "只读" : "工作区可写"
                            let runtime = engine?.displayName ?? preferred.rawValue
                            Text(runtime == m.name ? permission : "\(runtime) · \(permission)").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        let busy = store.runningMemberName == m.name
                        Text(busy ? (store.respondingMember == nil ? "待确认" : "回复中") : ready ? "就绪" : "不可用")
                            .font(.caption).foregroundStyle(busy ? Radix.blue11.color : ready ? Radix.textSecondary.color : Radix.amber11.color)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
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
    @Environment(\.dismiss) private var dismiss
    @Environment(AppStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("当前任务")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(Radix.textPrimary.color)
            if let running = store.respondingMember {
                HStack(spacing: 8) {
                    Circle().fill(Radix.blue9.color).frame(width: 6, height: 6)
                    Text(running + " · " + (store.currentRelay?.stage?.isEmpty == false ? store.currentRelay?.stage ?? "" : "正在处理请求"))
                        .font(.system(size: 12.5))
                        .foregroundStyle(Radix.textPrimary.color)
                }
            }
            ForEach(store.pendingRoomGates) { g in
                Button {
                    dismiss()
                    store.revealGate(g.id)
                } label: {
                    Label(g.title, systemImage: "arrow.right.circle")
                        .font(.callout).lineLimit(2).foregroundStyle(Radix.amber11.color)
                }.buttonStyle(.plain).help("定位待确认卡片")
            }
        }
        .padding(14)
        .frame(width: 280)
    }
}

private struct BriefingBar: View {
    @Environment(AppStore.self) private var store
    @State private var open = false
    var body: some View {
        let b = store.briefing
        let waiting = b.needsYou.count
        let summary = [waiting > 0 ? "\(waiting) 件待决定" : nil,
                       b.working.isEmpty ? nil : "\(b.working.count) 项运行中",
                       waiting == 0 && b.working.isEmpty ? "跨项目简报 · 最近结果 \(b.completed.count)" : nil]
            .compactMap { $0 }.joined(separator: " · ")
        Button { open.toggle() } label: {
            HStack {
                Image(systemName: waiting > 0 ? "bell.badge" : "list.bullet")
                Text(summary).lineLimit(1)
                Spacer()
                Image(systemName: "chevron.down")
            }.font(.callout).foregroundStyle(waiting > 0 ? Radix.amber11.color : Radix.textSecondary.color)
                .padding(.horizontal, 16).padding(.vertical, 8).contentShape(Rectangle())
        }.buttonStyle(.plain).background(Radix.panelBackground.color)
        .popover(isPresented: $open) {
            ScrollView { LilaBriefingView().padding(18) }.frame(width: 550, height: 365)
                .onChange(of: store.selectedProjectID) { open = false }
        }
    }
}
