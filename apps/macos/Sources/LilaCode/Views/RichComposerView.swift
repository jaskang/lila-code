import AppKit
import SwiftUI

/// Minimal Apple-refined floating PromptInput card:
/// - Embedded quote strip
/// - Native multi-line input (Enter sends, Shift+Enter newline, @ triggers keyboard-navigable member/doc picker)
/// - Restrained native macOS focus halo + gentle elevation shadow
/// - Attachment and mention controls with distinct send and stop actions.
public struct RichComposerView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @FocusState private var focused: Bool
    @State private var menuHeight: CGFloat = 225
    @State private var mentionOpen = false
    @State private var mentionIndex = 0
    @State private var hitRegions = MentionHitRegions()

    public init() {}

    private var canSend: Bool {
        store.connected && !store.sending && !store.edits.turningPage &&
            !store.legacyCore && store.steeringConflict == nil &&
            (!store.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.draft.files.isEmpty)
    }

    private struct MentionItem: Identifiable {
        let id: String
        let insertText: String
        let displayTitle: String
        let subtitle: String
        let avatarName: String?
        let avatarColor: String?
        let isArtifact: Bool
    }

    /// Extracts the active `@query` token immediately before the end of draftText (if any).
    private var activeMentionQuery: String? {
        guard let atIdx = store.draftText.lastIndex(of: "@") else { return nil }
        let suffix = String(store.draftText[store.draftText.index(after: atIdx)...])
        if suffix.contains(" ") || suffix.contains("\n") { return nil }
        return suffix
    }

    private var mentionItems: [MentionItem] {
        let q = (activeMentionQuery ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var out: [MentionItem] = []

        for m in store.members {
            if q.isEmpty || m.name.lowercased().contains(q) || m.roleLabel.lowercased().contains(q) {
                out.append(MentionItem(
                    id: "m-\(m.id)",
                    insertText: "@\(m.name)",
                    displayTitle: "@\(m.name)",
                    subtitle: m.roleLabel,
                    avatarName: m.name,
                    avatarColor: m.avatarColor,
                    isArtifact: false
                ))
            }
        }

        let matches = store.artifacts.lazy.filter { q.isEmpty || $0.name.lowercased().contains(q) }
        for art in matches.prefix(6) {
            out.append(MentionItem(
                id: "a-\(art.id)",
                insertText: art.name,
                displayTitle: art.name,
                subtitle: "v\(art.latestVersion)",
                avatarName: nil,
                avatarColor: nil,
                isArtifact: true
            ))
        }
        return out
    }

    private func applyMention(_ item: MentionItem) {
        if let atIdx = store.draftText.lastIndex(of: "@"), activeMentionQuery != nil {
            store.draftText = String(store.draftText[..<atIdx]) + item.insertText + " "
        } else {
            if !store.draftText.isEmpty && !store.draftText.hasSuffix(" ") && !store.draftText.hasSuffix("\n") {
                store.draftText += " "
            }
            store.draftText += item.insertText + " "
        }
        AppleHaptics.impact()
        mentionOpen = false
        mentionIndex = 0
        focused = true
    }

    public var body: some View {
        @Bindable var bindableStore = store
        let items = mentionItems
        let clampedMentionIndex = items.isEmpty ? 0 : min(max(mentionIndex, 0), items.count - 1)

        VStack(alignment: .leading, spacing: 8) {
            if store.hasFailedDraft {
                Button("切换到保留的草稿") { store.swapFailedDraft() }
                    .buttonStyle(.link).font(.callout)
            }
            if !store.draft.files.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(store.draft.files, id: \.self) { file in
                            HStack(spacing: 5) {
                                Image(systemName: "doc")
                                Text(file.lastPathComponent)
                                    .lineLimit(1).truncationMode(.middle).frame(maxWidth: 145)
                                Button("移除附件", systemImage: "xmark") {
                                    store.draft.files.removeAll { $0 == file }
                                }.labelStyle(.iconOnly).buttonStyle(.plain)
                            }
                            .font(.system(size: 12)).padding(7)
                            .background(Radix.uiElement.color, in: RoundedRectangle(cornerRadius: 7))
                            .help(file.path)
                        }
                    }
                }.fixedSize(horizontal: false, vertical: true)
            }
            // Embedded reply quote strip
            if let quote = store.draftQuote {
                HStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 1)
                        .fill(Radix.textSecondary.color)
                        .frame(width: 2, height: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(quote.author)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Radix.textPrimary.color)
                            .lineLimit(1).truncationMode(.middle)
                            .help(quote.author)
                        Text(quote.excerpt)
                            .font(.system(size: 12))
                            .foregroundStyle(Radix.textSecondary.color)
                            .lineLimit(1).help(quote.excerpt)
                    }
                    Spacer()
                    Button {
                        withAnimation(AppleMotion.micro) { store.draftQuote = nil }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Radix.textSecondary.color)
                            .frame(width: 20, height: 20)
                            .contentShape(RoundedRectangle(cornerRadius: 5))
                    }
                    .buttonStyle(QuietChromeButtonStyle(cornerRadius: 5))
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(Radix.uiElement.color)
                )
                .transition(.opacity.combined(with: .scale(scale: 0.98, anchor: .bottom)))
            }

            // Multi-line TextField (macOS 15 native axis: .vertical supports Enter vs Shift+Enter)
            TextField(
                store.activeProject?.overview == true ? "发给 Lila…" : "发消息，@ 点名成员",
                text: $bindableStore.draftText,
                axis: .vertical
            )
            .textFieldStyle(.plain)
            .font(.system(size: 14))
            .foregroundStyle(Radix.textPrimary.color)
            .lineLimit(1...6)
            .focused($focused)
            .onChange(of: store.draftText) { oldValue, newValue in
                guard oldValue != newValue else { return }
                if activeMentionQuery != nil {
                    mentionIndex = 0
                    mentionOpen = true
                } else if mentionOpen {
                    mentionOpen = false
                }
            }
            .onKeyPress(.downArrow, phases: .down) { _ in
                guard mentionOpen, !items.isEmpty else { return .ignored }
                mentionIndex = (clampedMentionIndex + 1) % items.count
                return .handled
            }
            .onKeyPress(.upArrow, phases: .down) { _ in
                guard mentionOpen, !items.isEmpty else { return .ignored }
                mentionIndex = (clampedMentionIndex - 1 + items.count) % items.count
                return .handled
            }
            .onKeyPress(.tab, phases: .down) { _ in
                guard mentionOpen, clampedMentionIndex < items.count else { return .ignored }
                applyMention(items[clampedMentionIndex])
                return .handled
            }
            .onKeyPress(.return, phases: .down) { press in
                if press.modifiers.contains(.shift) {
                    return .ignored
                }
                // Let Chinese/Japanese/Korean IME commit composition instead of prematurely sending
                if let inputClient = NSApp.keyWindow?.firstResponder as? NSTextInputClient,
                   inputClient.hasMarkedText() {
                    return .ignored
                }
                if mentionOpen, clampedMentionIndex < items.count {
                    applyMention(items[clampedMentionIndex])
                    return .handled
                }
                if let conflict = store.steeringConflict {
                    store.showToast(conflict)
                    return .handled
                }
                if canSend {
                    send()
                    return .handled
                }
                return .ignored
            }
            .onKeyPress(.escape) {
                if mentionOpen {
                    mentionOpen = false
                    return .handled
                }
                return .ignored
            }

            if let relay = store.currentRelay, !store.sending {
                let details = [relay.stage, relay.runtime?.rawValue, relay.model, relay.effort, relay.serviceTier]
                    .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                let usage = store.usage.map { " · \($0.used) / \($0.window) tokens" } ?? ""
                Text(details + usage).font(.caption.monospacedDigit()).textSelection(.enabled)
                    .foregroundStyle(Radix.textSecondary.color)
            }
            if let conflict = store.steeringConflict {
                Text(conflict)
                    .font(.system(size: 12))
                    .foregroundStyle(Radix.amber11.color)
            } else if let running = store.runningMemberName, !store.sending, !store.draftText.isEmpty {
                Text("回车补充给 \(running)")
                    .font(.system(size: 12))
                    .foregroundStyle(Radix.textSecondary.color)
            }
            HStack(spacing: 4) {
                Button {
                    store.pickAttachments()
                } label: {
                    Image(systemName: "paperclip")
                        .font(.system(size: 13)).frame(width: 26, height: 26)
                        .foregroundStyle(Radix.textSecondary.color)
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                .disabled(store.legacyCore)
                .help("添加附件（每个最多 15 MB）")
                Button {
                    mentionIndex = 0
                    mentionOpen.toggle()
                    focused = true
                } label: {
                    Text("@")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(mentionOpen ? Radix.textPrimary.color : Radix.textSecondary.color)
                        .frame(width: 26, height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6, isActive: mentionOpen))
                .help("点名成员或引用文档")

                Button {
                    AppleHaptics.commit()
                    store.requestTurnPage()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.triangle.2.circlepath")
                            .font(.system(size: 11))
                        Text("翻篇")
                            .font(.system(size: 12.5))
                    }
                    .foregroundStyle(Radix.textSecondary.color)
                    .padding(.horizontal, 7)
                    .frame(height: 26)
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                .disabled(store.legacyCore || store.isBusy || !store.connected)
                .opacity(store.legacyCore || store.isBusy || !store.connected ? 0.45 : 1)
                .help("清理底层上下文并保留聊天历史与 .lila/memory.md")

                ExecutionControls()
                Color.clear
                    .frame(maxWidth: .infinity)
                    .frame(height: 26)
                    .contentShape(Rectangle())
                    .onTapGesture { focused = true }

                if store.isBusy && !store.sending {
                    Button {
                        AppleHaptics.commit()
                        let room = store.activeRoomID
                        Task { if room == store.activeRoomID { await store.stopActiveChat() } }
                    } label: {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 10))
                            .frame(width: 29, height: 29)
                            .background(Radix.uiElement.color, in: Circle())
                    }
                    .buttonStyle(SubtlePressStyle())
                    .help("停止当前生成")
                }
                if store.sending {
                    ProgressView().controlSize(.small).frame(width: 29, height: 29)
                } else if !store.isBusy || !store.draftText.isEmpty || !store.draft.files.isEmpty {
                    Button(action: send) {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(canSend ? Radix.paneBackground.color : Radix.textSecondary.color)
                            .frame(width: 29, height: 29)
                            .background(canSend ? Radix.textPrimary.color : Radix.uiElement.color, in: Circle())
                    }
                    .buttonStyle(SubtlePressStyle())
                    .disabled(!canSend)
                    .help(store.steeringConflict ?? (store.isBusy ? "补充给当前成员 (Enter)" : "发送 (Enter)"))
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 10)
        .background {
            let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
            shape
                .fill(Radix.inputBackground.color)
                .overlay(
                    shape.strokeBorder(
                        focused ? Radix.borderHover.color : Radix.borderControl.color.opacity(0.9),
                        lineWidth: 0.75
                    )
                )
                .overlay(
                    shape.stroke(Radix.blue8.color.opacity(focused ? 0.22 : 0), lineWidth: 2.5)
                        .padding(-1.25)
                )
                .shadow(
                    color: Color.black.opacity(colorScheme == .dark ? (focused ? 0.36 : 0.24) : (focused ? 0.065 : 0.035)),
                    radius: focused ? 14 : 8,
                    x: 0,
                    y: focused ? 4 : 2
                )
                .animation(AppleMotion.micro, value: focused)
                .contentShape(shape)
                .onTapGesture { focused = true }
                .background(
                    ComposerHitRegionAnchor(box: hitRegions, isPopup: false)
                )
        }
        .onGeometryChange(for: CGFloat.self) { proxy in
            min(225, max(64, proxy.frame(in: .named("chat-body")).minY - 60))
        } action: { menuHeight = $0 }
        .overlay(alignment: .topLeading) {
            // @ Mention / File suggestion floats strictly ABOVE composer without affecting layout height
            if mentionOpen && !items.isEmpty {
                MentionSuggestionCard(
                    items: items,
                    maxHeight: menuHeight,
                    selectedIndex: clampedMentionIndex,
                    onHoverSelect: { mentionIndex = $0 },
                    onPick: { applyMention($0) },
                    onDismiss: { mentionOpen = false }
                )
                .background(
                    ComposerHitRegionAnchor(box: hitRegions, isPopup: true)
                )
                .background(
                    OutsideClickMonitor(box: hitRegions) {
                        mentionOpen = false
                    }
                )
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 8)
                .frame(height: 0, alignment: .bottom)
                .animation(nil, value: focused)
            }
        }
        .onChange(of: store.selectedProjectID) { _, _ in
            mentionOpen = false
        }
        .frame(maxWidth: 760)
        .padding(.horizontal, 24)
        .padding(.bottom, 18)
        .padding(.top, 4)
    }

    private func send() {
        guard canSend else { return }
        if let tv = NSApp.keyWindow?.firstResponder as? NSTextView {
            tv.unmarkText()
        }
        AppleHaptics.commit()
        let room = store.activeRoomID
        let steer = store.isBusy
        Task {
            guard room == store.activeRoomID else { return }
            await store.sendDraft(steer: steer)
        }
    }

    private struct MentionSuggestionCard: View {
        @Environment(\.colorScheme) private var colorScheme
        let items: [MentionItem]
        let maxHeight: CGFloat
        let selectedIndex: Int
        let onHoverSelect: (Int) -> Void
        let onPick: (MentionItem) -> Void
        let onDismiss: () -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("群成员与文档")
                        .font(.system(size: 11, weight: .medium))
                        .tracking(0.2)
                        .foregroundStyle(Radix.textSecondary.color)
                    Spacer()
                    Text("↑↓ · ↵")
                        .font(.system(size: 10, design: .rounded))
                        .foregroundStyle(Radix.textSecondary.color)
                        .padding(.trailing, 4)
                    Button { onDismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(Radix.textSecondary.color)
                            .frame(width: 18, height: 18)
                    }
                    .buttonStyle(QuietChromeButtonStyle(cornerRadius: 5))
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)

                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                                let isSelected = idx == selectedIndex
                                if idx > 0 && item.isArtifact && !items[idx - 1].isArtifact {
                                    Divider().padding(.vertical, 3)
                                }
                                Button { onPick(item) } label: {
                                    HStack(spacing: 8) {
                                        if let avatarName = item.avatarName {
                                            MemberAvatar(name: avatarName, colorHint: item.avatarColor, size: 20)
                                        } else {
                                            Image(systemName: "doc.text")
                                                .font(.system(size: 11.5))
                                                .foregroundStyle(isSelected ? Radix.textPrimary.color : Radix.textSecondary.color)
                                                .frame(width: 20)
                                        }
                                        Text(item.displayTitle)
                                            .font(.system(size: 13, weight: isSelected ? .medium : .regular))
                                            .foregroundStyle(Radix.textPrimary.color)
                                            .lineLimit(1).truncationMode(.middle).help(item.displayTitle)
                                        Spacer()
                                        Text(item.subtitle)
                                            .font(.system(size: 11.5, design: item.isArtifact ? .monospaced : .default))
                                            .monospacedDigit().fixedSize()
                                            .foregroundStyle(Radix.textSecondary.color)
                                    }
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 5.5)
                                    .background(
                                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                                            .fill(isSelected ? Radix.uiHover.color : .clear)
                                    )
                                    .contentShape(RoundedRectangle(cornerRadius: 7))
                                }
                                .buttonStyle(.plain)
                                .id(item.id)
                                .onHover { inside in
                                    if inside { onHoverSelect(idx) }
                                }
                            }
                        }
                    }
                    .frame(height: min(maxHeight, CGFloat(items.count * 33 + (items.contains { $0.isArtifact } ? 9 : 0))))
                    .onChange(of: selectedIndex) { _, index in
                        if items.indices.contains(index) { proxy.scrollTo(items[index].id) }
                    }
                }
            }
            .padding(6)
            .frame(maxWidth: 284)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Radix.popoverSurface.color)
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                    )
                    .shadow(
                        color: .black.opacity(colorScheme == .dark ? 0.45 : 0.12),
                        radius: 16,
                        x: 0,
                        y: 6
                    )
            )
        }
    }
}

/// Holds weak references to both the composer box and the floating `@` popup so clicking inside
/// either keeps the popup open, while clicking anywhere else in the window dismisses it cleanly.
private final class MentionHitRegions {
    weak var composerView: NSView?
    weak var popupView: NSView?

    func contains(windowPoint: NSPoint, in window: NSWindow) -> Bool {
        for view in [composerView, popupView].compactMap({ $0 }) {
            guard view.window === window else { continue }
            let rect = view.convert(view.bounds, to: nil)
            if rect.contains(windowPoint) {
                return true
            }
        }
        return false
    }
}

private struct ComposerHitRegionAnchor: NSViewRepresentable {
    let box: MentionHitRegions
    let isPopup: Bool

    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        assign(v)
        return v
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        assign(nsView)
    }

    private func assign(_ view: NSView) {
        if isPopup {
            box.popupView = view
        } else {
            box.composerView = view
        }
    }
}

/// Lightweight AppKit local mouse-down monitor that fires `onOutsideClick` whenever the user clicks
/// outside BOTH the composer card and the `@` popup — without swallowing the click event.
private struct OutsideClickMonitor: NSViewRepresentable {
    let box: MentionHitRegions
    let onOutsideClick: () -> Void

    func makeNSView(context: Context) -> MonitorView {
        MonitorView(box: box, onOutsideClick: onOutsideClick)
    }

    func updateNSView(_ nsView: MonitorView, context: Context) {
        nsView.box = box
        nsView.onOutsideClick = onOutsideClick
    }

    final class MonitorView: NSView {
        var box: MentionHitRegions
        var onOutsideClick: () -> Void
        private var monitor: Any?

        init(box: MentionHitRegions, onOutsideClick: @escaping () -> Void) {
            self.box = box
            self.onOutsideClick = onOutsideClick
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                installMonitor()
            } else {
                removeMonitor()
            }
        }

        private func installMonitor() {
            guard monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
                guard let self, let win = self.window, event.window === win else { return event }
                if !self.box.contains(windowPoint: event.locationInWindow, in: win) {
                    Task { @MainActor [weak self] in
                        self?.onOutsideClick()
                    }
                }
                return event
            }
        }

        private func removeMonitor() {
            if let monitor {
                NSEvent.removeMonitor(monitor)
                self.monitor = nil
            }
        }
    }
}
