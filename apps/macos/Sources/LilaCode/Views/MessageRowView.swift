import SwiftUI

/// De-carded message rows matching the approved v14 prototype & shadcn AI Elements:
/// - User message: right-aligned Radix Step 3 bubble with embedded quote
/// - AI message: borderless prose directly on pane bg, 28pt Radix circular avatar,
///   unified collapsible Trace (zero hover jitter), inline .md doc pills,
///   and icon-only Copy (with SF Symbol replace animation!) + Reply strictly below content.
public struct MessageRowView: View {
    public let block: ChatBlock
    public let isLast: Bool
    public let isRunning: Bool

    @Environment(AppStore.self) private var store

    public init(block: ChatBlock, isLast: Bool, isRunning: Bool) {
        self.block = block
        self.isLast = isLast
        self.isRunning = isRunning
    }

    public var body: some View {
        switch block {
        case .turnPage(_, let label):
            HStack(spacing: 12) {
                Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
                Text(label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Radix.textSecondary.color)
                Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
            }
            .padding(.vertical, 6)

        case .user(let entry):
            UserBubbleRow(entry: entry)

        case .assistant(let assistant):
            AssistantMessageRow(block: assistant, isLast: isLast, isRunning: isRunning)
        }
    }
}

/// Immediate responsive placeholder row rendered right below the user's message the instant Enter is pressed,
/// matching `AssistantMessageRow` geometry 1:1 so streaming tokens take over with zero layout jump.
public struct PendingReplyRow: View {
    public let memberName: String
    @Environment(AppStore.self) private var store

    public init(memberName: String) {
        self.memberName = memberName
    }

    private var matchedMember: Member? {
        store.members.first(where: { $0.name.caseInsensitiveCompare(memberName) == .orderedSame })
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 11) {
            MemberAvatar(
                name: memberName,
                colorHint: matchedMember?.avatarColor,
                size: 28
            )

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(memberName)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(Radix.textPrimary.color)
                    if let label = matchedMember?.roleLabel, !label.isEmpty {
                        Text(label)
                            .font(.system(size: 11.5))
                            .foregroundStyle(Radix.textSecondary.color)
                    }
                }
                .frame(height: 28, alignment: .leading)

                HStack(spacing: 7) {
                    ThinkingDotsView()
                    ShimmerText("正在回复…", font: .system(size: 13.5, weight: .regular))
                }
                .padding(.vertical, 2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .transition(.opacity.combined(with: .offset(y: 4)))
    }
}

/// 120Hz smooth three-dot breathing indicator for immediate replying feedback.
private struct ThinkingDotsView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            HStack(spacing: 3.5) {
                ForEach(0..<3, id: \.self) { _ in
                    Circle()
                        .fill(Radix.textSecondary.color.opacity(0.55))
                        .frame(width: 4.5, height: 4.5)
                }
            }
        } else {
            TimelineView(.animation(minimumInterval: 1.0 / 60.0)) { ctx in
                let t = ctx.date.timeIntervalSinceReferenceDate
                HStack(spacing: 3.5) {
                    ForEach(0..<3, id: \.self) { idx in
                        let wave = (sin(t * 4.2 - Double(idx) * 0.65) + 1.0) * 0.5
                        Circle()
                            .fill(Radix.textSecondary.color)
                            .frame(width: 4.5, height: 4.5)
                            .opacity(0.28 + 0.72 * wave)
                            .scaleEffect(0.82 + 0.22 * wave)
                    }
                }
            }
        }
    }
}

private struct UserBubbleRow: View {
    let entry: TranscriptEntry
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @State private var hovering = false
    @State private var copied = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 1) {
            VStack(alignment: .leading, spacing: 6) {
                if let topic = entry.topic, !topic.isEmpty {
                    Label(topic, systemImage: "bubble.left.and.bubble.right").font(.caption).foregroundStyle(.secondary)
                }
                if let quote = entry.metadata?.quote {
                    HStack(spacing: 6) {
                        RoundedRectangle(cornerRadius: 1)
                            .fill(Radix.borderHover.color)
                            .frame(width: 2)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(quote.author)
                                .lineLimit(1).truncationMode(.middle).help(quote.author)
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(Radix.textSecondary.color)
                            Text(quote.excerpt)
                                .font(.system(size: 11.5))
                                .foregroundStyle(Radix.textSecondary.color)
                                .lineLimit(2)
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if let id = quote.messageID { store.revealMessage(id) }
                    }
                    .help(quote.messageID == nil ? quote.excerpt : "定位原消息")
                }

                ForEach(Array((entry.metadata?.attachmentNames ?? []).enumerated()), id: \.offset) { _, name in
                    Label(name, systemImage: "paperclip")
                        .font(.callout).lineLimit(1).truncationMode(.middle).help(name)
                }
                if !entry.text.isEmpty {
                    Text(entry.text)
                        .font(.system(size: 14))
                        .lineSpacing(4.5)
                        .foregroundStyle(Radix.textPrimary.color)
                        .textSelection(.enabled)
                }
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 9)
            .background {
                let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
                shape
                    .fill(Radix.userBubble.color)
                    .overlay(
                        shape.strokeBorder(
                            colorScheme == .dark ? Radix.borderSubtle.color.opacity(0.45) : .clear,
                            lineWidth: 0.5
                        )
                    )
            }
            .frame(maxWidth: 560, alignment: .trailing)

            // Keep a stable action row below the bubble, including during hover.
            HStack(spacing: 2) {
                ActionIconButton(
                    systemName: copied ? "checkmark" : "doc.on.doc",
                    help: "复制消息"
                ) {
                    AppleHaptics.commit()
                    store.copyToClipboard(([entry.text] + (entry.metadata?.attachmentNames ?? []))
                        .filter { !$0.isEmpty }.joined(separator: "\n"))
                    withAnimation(AppleMotion.micro) { copied = true }
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        withAnimation(AppleMotion.micro) { copied = false }
                    }
                }
                ActionIconButton(
                    systemName: "arrowshape.turn.up.left",
                    help: "引用回复"
                ) {
                    AppleHaptics.impact()
                    withAnimation(AppleMotion.micro) {
                        store.draftQuote = MessageQuote(
                            messageID: entry.id,
                            author: "你",
                            excerpt: String((entry.text.isEmpty ? entry.metadata?.attachmentNames?.joined(separator: ", ") ?? "" : entry.text).prefix(160))
                        )
                    }
                }
            }
            .opacity(hovering || copied ? 1 : 0.8)
            .animation(.easeOut(duration: 0.14), value: hovering)
            .animation(.easeOut(duration: 0.14), value: copied)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .onHover { hovering = $0 }
    }
}

private struct AssistantMessageRow: View {
    let block: AssistantBlock
    let isLast: Bool
    let isRunning: Bool

    @Environment(AppStore.self) private var store
    @State private var hovering = false
    @State private var copied = false

    private var matchedMember: Member? {
        store.members.first(where: { $0.name.caseInsensitiveCompare(block.author) == .orderedSame })
    }

    private var mentionedArtifacts: [ArtifactSummary] {
        store.artifacts.filter { block.markdown.contains($0.name) }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            MemberAvatar(
                name: block.author,
                colorHint: matchedMember?.avatarColor,
                size: 28
            )

            VStack(alignment: .leading, spacing: 6) {
                // Header row
                HStack(spacing: 6) {
                    Text(block.author)
                        .font(.system(size: 13.5, weight: .semibold))
                        .tracking(-0.1)
                        .foregroundStyle(Radix.textPrimary.color)
                    if let label = matchedMember?.roleLabel, !label.isEmpty {
                        Text(label)
                            .font(.system(size: 11.5))
                            .tracking(0.15)
                            .foregroundStyle(Radix.textSecondary.color)
                    }
                }
                .frame(height: 28, alignment: .leading)

                // Unified collapsible Trace (transparent, zero hover jitter, deduplicated steps)
                if !block.steps.isEmpty {
                    ExecutionTraceView(
                        steps: block.steps,
                        isRunning: isRunning && isLast,
                        hasError: block.hasError
                    )
                }

                // Borderless TextKit 2 native Markdown prose with floating selection bubble!
                if !block.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    NativeMarkdownView(
                        markdown: block.markdown,
                        fontSize: 14,
                        onOpenLink: { url in store.openLink(url) },
                        onQuoteSelection: { excerpt in
                            withAnimation(.spring(duration: 0.22, bounce: 0.1)) {
                                store.draftQuote = MessageQuote(
                                    messageID: block.id,
                                    author: block.author,
                                    excerpt: excerpt
                                )
                            }
                        }
                    )
                } else if isLast && isRunning && !block.steps.contains(where: { $0.status == .running }) {
                    HStack(spacing: 7) {
                        ThinkingDotsView()
                        ShimmerText("正在整理回复…", font: .system(size: 13.5, weight: .regular))
                    }
                    .padding(.top, 2)
                }

                // Compact inline .md document pills
                if !mentionedArtifacts.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(mentionedArtifacts) { art in
                            Button {
                                Task { await store.openArtifactReader(name: art.name, version: art.latestVersion) }
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: "doc.text")
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(Radix.textSecondary.color)
                                    Text(art.name)
                                        .lineLimit(1).truncationMode(.middle).help(art.name)
                                        .font(.system(size: 12.5, weight: .medium))
                                        .foregroundStyle(Radix.textPrimary.color)
                                    Text("v\(art.latestVersion)")
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(Radix.textSecondary.color)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(
                                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                                        .fill(Radix.panelBackground.color)
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                                .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                                        )
                                )
                            }
                            .buttonStyle(SubtlePressStyle())
                        }
                    }
                    .padding(.top, 2)
                }

                // Icon-only Copy + Reply actions strictly BELOW content (rest quietly on historical turns)
                if !block.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    HStack(spacing: 2) {
                        ActionIconButton(
                            systemName: copied ? "checkmark" : "doc.on.doc",
                            help: "复制回复"
                        ) {
                            AppleHaptics.commit()
                            store.copyToClipboard(block.markdown)
                            withAnimation(AppleMotion.micro) { copied = true }
                            Task {
                                try? await Task.sleep(for: .seconds(1.5))
                                withAnimation(AppleMotion.micro) { copied = false }
                            }
                        }
                        ActionIconButton(
                            systemName: "arrowshape.turn.up.left",
                            help: "引用回复"
                        ) {
                            AppleHaptics.impact()
                            withAnimation(AppleMotion.micro) {
                                store.draftQuote = MessageQuote(
                                    messageID: block.id,
                                    author: block.author,
                                    excerpt: String(block.markdown.trimmingCharacters(in: .whitespacesAndNewlines).prefix(160))
                                )
                            }
                        }
                    }
                    .padding(.leading, -5)
                    .opacity(hovering || copied ? 1 : (isLast ? 1 : 0.85))
                    .animation(.easeOut(duration: 0.14), value: hovering)
                    .animation(.easeOut(duration: 0.14), value: copied)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .onHover { hovering = $0 }
    }
}

private struct ActionIconButton: View {
    let systemName: String
    let help: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 12, weight: .regular))
                .foregroundStyle(Radix.textSecondary.color)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 24, height: 24)
                .background(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(hovering ? Radix.uiHover.color : .clear)
                )
        }
        .buttonStyle(SubtlePressStyle())
        .help(help)
        .onHover { hovering = $0 }
    }
}

/// Transparent collapsible Trace (zero hover jitter via constant padding + negative offset).
public struct ExecutionTraceView: View {
    public let steps: [ToolStep]
    public let isRunning: Bool
    public let hasError: Bool

    @State private var manualOpen: Bool? = nil
    @State private var hoveringHeader = false

    private var isOpen: Bool {
        manualOpen ?? (isRunning || hasError)
    }

    private var summaryText: String {
        if isRunning, let active = steps.last(where: { $0.status == .running }) {
            return "正在执行 · \(active.label)"
        }
        if hasError {
            return "已执行 \(steps.count) 项操作 · 存在异常"
        }
        return "已执行 \(steps.count) 项操作"
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(AppleMotion.micro) {
                    manualOpen = !isOpen
                }
            } label: {
                HStack(spacing: 6) {
                    if isRunning {
                        ProgressView()
                            .controlSize(.mini)
                            .scaleEffect(0.75)
                    } else {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(hasError ? Radix.red11.color : Radix.textSecondary.color)
                            .rotationEffect(.degrees(isOpen ? 90 : 0))
                    }
                    if isRunning {
                        ShimmerText(summaryText, font: .system(size: 12.5))
                    } else {
                        Text(summaryText)
                            .font(.system(size: 12.5, weight: hasError ? .medium : .regular))
                            .foregroundStyle(hasError ? Radix.red11.color : Radix.textSecondary.color)
                    }
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
                .background(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(hoveringHeader ? Radix.uiHover.color.opacity(0.65) : .clear)
                )
            }
            .buttonStyle(.plain)
            .padding(.leading, -6)
            .onHover { hoveringHeader = $0 }

            if isOpen {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(steps) { step in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 7) {
                                switch step.status {
                                case .running:
                                    ProgressView().controlSize(.mini).scaleEffect(0.7)
                                case .done:
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundStyle(Radix.textSecondary.color)
                                case .error:
                                    Image(systemName: "exclamationmark.triangle")
                                        .font(.system(size: 10.5, weight: .medium))
                                        .foregroundStyle(Radix.red11.color)
                                }
                                Text(step.label)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(step.status == .error ? Radix.red11.color : Radix.textSecondary.color)
                                    .lineLimit(1)
                            }
                            if let detail = step.detail, !detail.isEmpty {
                                DisclosureGroup {
                                    ScrollView([.vertical, .horizontal]) {
                                        Text(verbatim: detail).textSelection(.enabled)
                                    }.frame(maxHeight: 240)
                                } label: {
                                    Text(verbatim: detail).lineLimit(1)
                                }
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(Radix.textSecondary.color)
                                .padding(.leading, 18)
                            }
                        }
                    }
                }
                .padding(.leading, 12)
                .padding(.vertical, 3)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(Radix.borderSubtle.color)
                        .frame(width: 1)
                        .padding(.leading, 4)
                }
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }
}

/// Minimal Confirmation box for mandatory outbound/command approvals; collapses to a single ✓ Trace line once resolved.
public struct ConfirmationCardView: View {
    public let gate: HumanGate
    @Environment(AppStore.self) private var store
    @State private var answers: [String: String] = [:]
    @State private var form = "{}"
    private var questions: [GateForm.Question] { gate.metadata?.questions ?? [] }
    private var submitTitle: String {
        if !questions.isEmpty { return "提交回答" }
        if gate.metadata?.method == "item/permissions/requestApproval" { return "允许本轮" }
        return gate.kind == .permissionApproval ? "允许本次" : "确认执行"
    }
    @State private var commentOpen = false
    @State private var comment = ""
    @State private var submitting = false

    public init(gate: HumanGate) { self.gate = gate }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: gate.kind == .permissionApproval ? "exclamationmark.triangle" : "checkmark.shield")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(gate.kind == .permissionApproval ? Radix.amber11.color : Radix.blue11.color)
                Text(gate.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
            }

            ForEach(questions) { question in
                let reply = Binding(get: { answers[question.id] ?? "" }, set: { answers[question.id] = $0 })
                Text(question.question).font(.body)
                if question.isSecret == true {
                    SecureField("输入回答", text: reply)
                } else {
                    ForEach(question.options ?? [], id: \.label) { option in
                        Button { reply.wrappedValue = option.label } label: {
                            Label(option.label, systemImage: reply.wrappedValue == option.label ? "checkmark.circle.fill" : "circle")
                        }.buttonStyle(.plain)
                        if let detail = option.description { Text(detail).font(.caption).foregroundStyle(.secondary) }
                    }
                    TextField("输入回答", text: reply)
                }
            }
            if questions.isEmpty && !gate.summary.isEmpty {
                Text(gate.summary).textSelection(.enabled)
                    .font(.system(size: 13))
                    .foregroundStyle(Radix.textSecondary.color)
            }

            if gate.metadata?.mode == "form" {
                TextField("JSON 对象", text: $form, axis: .vertical).textFieldStyle(.roundedBorder)
            }
            if !gate.artifactRefs.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(gate.artifactRefs, id: \.self) { ref in
                        Button {
                            Task { await store.openArtifactReader(name: ref) }
                        } label: {
                            Label(ref, systemImage: "doc.text")
                                .lineLimit(1).truncationMode(.middle).help(ref)
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(Radix.textPrimary.color)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(
                                    RoundedRectangle(cornerRadius: 7)
                                        .fill(Radix.panelBackground.color)
                                        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                                )
                        }
                        .buttonStyle(SubtlePressStyle())
                    }
                }
            }

            if gate.kind == .permissionApproval && gate.options == ["拒绝"] {
                Text("引擎没有提供单次授权选项，仅可拒绝。")
                    .font(.callout).foregroundStyle(Radix.amber11.color)
            }

            if commentOpen {
                TextField("写下补充说明或修改意见…", text: $comment)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 13))
            }

            HStack(spacing: 8) {
                if gate.kind == .humanReview {
                    Button {
                        withAnimation(AppleMotion.micro) { commentOpen.toggle() }
                    } label: {
                        Text(commentOpen ? "收起备注" : "备注")
                            .font(.system(size: 12))
                            .foregroundStyle(Radix.textSecondary.color)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                }

                Spacer()

                Button("取消") {
                    AppleHaptics.impact()
                    Task {
                        submitting = true
                        await store.resolveGate(gate, status: .rejected, option: "Reject", comment: comment.isEmpty ? nil : comment)
                        submitting = false
                    }
                }
                .buttonStyle(SecondaryActionButtonStyle(compact: true))
                .disabled(submitting)

                Button(submitTitle) {
                    AppleHaptics.commit()
                    Task {
                        submitting = true
                        await store.resolveGate(gate, status: .approved, option: "Approve", comment: comment.isEmpty ? nil : comment, answers: answers, form: gate.metadata?.mode == "form" ? form : nil)
                        submitting = false
                    }
                }
                .buttonStyle(PrimaryActionButtonStyle(compact: true))
                .disabled(submitting || questions.contains { answers[$0.id, default: ""].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } || (gate.kind == .permissionApproval && gate.options == ["拒绝"]))
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Radix.paneBackground.color)
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(Radix.borderControl.color, lineWidth: 1)
                )
        )
        .padding(.leading, 39)
    }
}

public struct ResolvedGateRowView: View {
    public let gate: HumanGate
    public init(gate: HumanGate) { self.gate = gate }

    public var body: some View {
        HStack(spacing: 6) {
            Image(systemName: gate.status == .approved ? "checkmark" : "xmark")
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(gate.status == .approved ? Radix.jade11.color : Radix.textSecondary.color)
            Text("\(gate.status == .approved ? "已确认" : "已取消") · \(gate.title)")
                .font(.system(size: 12.5))
                .foregroundStyle(Radix.textSecondary.color)
        }
        .padding(.leading, 39)
        .padding(.vertical, 2)
    }
}
