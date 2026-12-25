import SwiftUI

/// Calm, editorial cross-project command center rendered inside the personal `Lila` room.
/// Aggregates Needs You (with inline single-use approval), Working, and Recently Completed items
/// directly from Go Core (`GET /v1/briefing`) at zero LLM cost.
public struct LilaBriefingView: View {
    @Environment(AppStore.self) private var store
    @State private var refreshing = false

    public init() {}

    private var briefing: WorkspaceBriefing { store.briefing }

    private var greeting: String {
        let hour = Calendar.current.component(.hour, from: Date())
        switch hour {
        case 5..<11: return "早上好"
        case 11..<14: return "中午好"
        case 14..<19: return "下午好"
        default: return "晚上好"
        }
    }

    private var statusLine: String {
        let needsCount = briefing.needsYou.count
        let workingCount = briefing.working.count
        if needsCount > 0 && workingCount > 0 {
            return "有 \(needsCount) 件事需要你决定，\(workingCount) 个项目正在执行。"
        }
        if needsCount > 0 {
            return "有 \(needsCount) 件事需要你决定。"
        }
        if workingCount > 0 {
            return "\(workingCount) 个项目正在自主执行，当前没有待确认事项。"
        }
        let unverified = briefing.completed.filter { $0.status == "unverified" }.count
        return unverified == 0 ? "当前没有待你决定的事项。" : "还有 \(unverified) 项结果尚未验证。"
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            // Greeting header
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(greeting)
                        .font(.system(size: 20, weight: .semibold))
                        .tracking(-0.35)
                        .foregroundStyle(Radix.textPrimary.color)
                    Text(statusLine)
                        .font(.system(size: 13.5))
                        .foregroundStyle(Radix.textSecondary.color)
                        .contentTransition(.numericText())
                }

                Spacer(minLength: 8)

                Button {
                    guard !refreshing else { return }
                    Task {
                        refreshing = true
                        await store.refreshBriefing()
                        refreshing = false
                    }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .frame(width: 28, height: 28)
                        .contentShape(RoundedRectangle(cornerRadius: 7))
                }
                .buttonStyle(QuietChromeButtonStyle())
                .help("刷新跨项目简报")
                .disabled(refreshing)
            }

            // 1. Needs You — inline resolution without leaving Lila
            if !briefing.needsYou.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    sectionHeader(
                        title: "需要你决定",
                        count: briefing.needsYou.count,
                        accentDot: Radix.amber9.color
                    )

                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(briefing.needsYou) { item in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 6) {
                                    Circle()
                                        .fill(Radix.amber9.color)
                                        .frame(width: 6, height: 6)
                                    Text(item.projectName)
                                        .font(.system(size: 12.5, weight: .semibold))
                                        .foregroundStyle(Radix.textPrimary.color)
                                    if let member = item.memberName, !member.isEmpty {
                                        Text("· \(member)")
                                            .font(.system(size: 12))
                                            .foregroundStyle(Radix.textSecondary.color)
                                    }
                                    Spacer()
                                    if item.projectID != store.selectedProjectID {
                                        Button {
                                            Task { await store.selectProject(item.projectID) }
                                        } label: {
                                            HStack(spacing: 3) {
                                                Text("前往项目")
                                                Image(systemName: "arrow.up.right")
                                                    .font(.system(size: 10, weight: .medium))
                                            }
                                            .font(.system(size: 11.5, weight: .medium))
                                            .foregroundStyle(Radix.textSecondary.color)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 3)
                                            .contentShape(RoundedRectangle(cornerRadius: 6))
                                        }
                                        .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                                    }
                                }

                                ConfirmationCardView(gate: item.gate, indented: false).id("gate-" + item.gate.id)
                            }
                        }
                    }
                }
            }

            // 2. Working — live relays across projects
            if !briefing.working.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeader(title: "正在执行", count: briefing.working.count, accentDot: nil)

                    VStack(spacing: 0) {
                        ForEach(Array(briefing.working.enumerated()), id: \.element.id) { idx, item in
                            if idx > 0 {
                                Rectangle()
                                    .fill(Radix.borderSubtle.color)
                                    .frame(height: 0.5)
                                    .padding(.leading, 14)
                            }
                            BriefingRowButton {
                                Task { await store.selectProject(item.projectID) }
                            } content: {
                                HStack(spacing: 10) {
                                    AmbientThinkingDots()
                                        .frame(width: 22, alignment: .center)

                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(item.projectName)
                                                .font(.system(size: 13, weight: .medium))
                                                .foregroundStyle(Radix.textPrimary.color)
                                                .lineLimit(1)
                                            Text("· \(item.progress.memberName)")
                                                .font(.system(size: 12.5))
                                                .foregroundStyle(Radix.textSecondary.color)
                                                .lineLimit(1)
                                        }
                                        let detail = [item.progress.stage, item.progress.model]
                                            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                                            .filter { !$0.isEmpty }
                                            .joined(separator: " · ")
                                        if !detail.isEmpty {
                                            Text(detail)
                                                .font(.system(size: 12))
                                                .foregroundStyle(Radix.textSecondary.color)
                                                .lineLimit(1)
                                        }
                                    }

                                    Spacer(minLength: 8)

                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 10.5, weight: .medium))
                                        .foregroundStyle(Radix.textSecondary.color)
                                }
                            }
                        }
                    }
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(Radix.panelBackground.color)
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                            )
                    )
                }
            }

            // 3. Recently Completed — calm receipt list across projects
            if !briefing.completed.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeader(title: "最近结果", count: nil, accentDot: nil)

                    VStack(spacing: 0) {
                        ForEach(Array(briefing.completed.prefix(6).enumerated()), id: \.element.id) { idx, item in
                            if idx > 0 {
                                Rectangle()
                                    .fill(Radix.borderSubtle.color)
                                    .frame(height: 0.5)
                                    .padding(.leading, 36)
                            }
                            BriefingRowButton {
                                Task { await store.showCompletion(item) }
                            } content: {
                                HStack(alignment: .top, spacing: 10) {
                                    Image(systemName: item.status == "unverified" ? "questionmark" : "checkmark")
                                        .font(.system(size: 10.5, weight: .semibold))
                                        .foregroundStyle(item.status == "unverified" ? Radix.amber11.color : Radix.jade11.color)
                                        .frame(width: 16, height: 18, alignment: .center)

                                    VStack(alignment: .leading, spacing: 3) {
                                        HStack(spacing: 6) {
                                            Text(item.projectName)
                                                .font(.system(size: 12.5, weight: .medium))
                                                .foregroundStyle(Radix.textPrimary.color)
                                                .lineLimit(1)
                                            Text("· \(item.memberName)")
                                                .font(.system(size: 12))
                                                .foregroundStyle(Radix.textSecondary.color)
                                                .lineLimit(1)
                                            Spacer(minLength: 6)
                                            if let timeLabel = Self.relativeTimeLabel(from: item.completedAt) {
                                                Text(timeLabel)
                                                    .font(.system(size: 11.5))
                                                    .foregroundStyle(Radix.textSecondary.color)
                                                    .monospacedDigit()
                                            }
                                        }
                                        if !item.summary.isEmpty {
                                            Text((item.status == "unverified" ? "未验证 · " : "") + item.summary)
                                                .font(.system(size: 12.5))
                                                .foregroundStyle(Radix.textSecondary.color)
                                                .lineLimit(2)
                                                .fixedSize(horizontal: false, vertical: true)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(Radix.panelBackground.color)
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                            )
                    )
                }
            }
        }
        .padding(.bottom, 8)
    }

    @ViewBuilder
    private func sectionHeader(title: String, count: Int?, accentDot: Color?) -> some View {
        HStack(spacing: 6) {
            if let accentDot {
                Circle()
                    .fill(accentDot)
                    .frame(width: 6.5, height: 6.5)
            }
            Text(title)
                .font(.system(size: 12, weight: .medium))
                .tracking(0.2)
                .foregroundStyle(Radix.textSecondary.color)
            if let count {
                Text("\(count)")
                    .font(.system(size: 11.5, weight: .medium, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(Radix.textSecondary.color)
            }
        }
    }

    private static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoPlain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    static func relativeTimeLabel(from isoString: String?) -> String? {
        guard let isoString, !isoString.isEmpty else { return nil }
        guard let date = isoFractional.date(from: isoString) ?? isoPlain.date(from: isoString) else {
            return nil
        }
        let delta = max(0, Int(Date().timeIntervalSince(date)))
        if delta < 60 { return "刚刚" }
        if delta < 3600 { return "\(delta / 60) 分钟前" }
        if delta < 86_400 { return "\(delta / 3600) 小时前" }
        return "\(delta / 86_400) 天前"
    }
}

private struct BriefingRowButton<Content: View>: View {
    let action: () -> Void
    @ViewBuilder let content: () -> Content
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            content()
                .padding(.horizontal, 13)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(hovering ? Radix.uiHover.color.opacity(0.6) : .clear)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}
