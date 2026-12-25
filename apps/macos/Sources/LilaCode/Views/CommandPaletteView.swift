import SwiftUI
import AppKit

/// Raycast-grade ⌘K Command Palette:
/// - Zero animation on keyboard navigation (↑ / ↓ / ↩ / Esc) — instant 0ms response
/// - Searches rooms, messages, .md artifacts, .lila/memory.md, and .lila/rules.md
public struct CommandPaletteView: View {
    @Environment(AppStore.self) private var store
    @State private var query = ""
    @State private var hits: [WorkspaceSearchHit] = []
    @State private var selection: String?
    @State private var searching = false
    @State private var failed = false
    @State private var retry = 0
    @FocusState private var fieldFocused: Bool

    public init() {}

    private struct PaletteItem: Identifiable {
        let id: String
        let section: String
        let icon: String
        let title: String
        let subtitle: String?
        let shortcut: String?
        let action: () -> Void
    }

    private var allItems: [PaletteItem] {
        var list: [PaletteItem] = []

        for hit in hits {
            list.append(PaletteItem(
                id: "hit-\(hit.id)",
                section: "搜索结果",
                icon: iconForHit(hit.kind),
                title: "[\(labelForHit(hit.kind))] \(hit.projectName) · \(hit.title)",
                subtitle: hit.snippet,
                shortcut: nil
            ) {
                store.commandPaletteOpen = false
                Task {
                    await store.selectProject(hit.projectID)
                    guard store.selectedProjectID == hit.projectID else { return }
                    if let message = hit.messageID {
                        store.revealMessage(message)
                    } else if hit.kind == "message" {
                        store.findQuery = query
                        store.findBarOpen = true
                    } else if hit.kind == "artifact", let name = hit.artifactName {
                        await store.openArtifactReader(name: name)
                    } else if hit.kind == "memory" {
                        store.openProjectSettings(tab: .memory)
                    } else if hit.kind == "rules" {
                        store.openProjectSettings(tab: .rules)
                    }
                }
            })
        }

        for p in filteredProjects {
            list.append(PaletteItem(
                id: "proj-\(p.id)",
                section: "群聊",
                icon: p.overview ? "sparkles" : "folder",
                title: p.overview ? "Lila（个人助理）" : p.name,
                subtitle: p.branch ?? (p.overview ? "跨项目汇总" : "项目群聊"),
                shortcut: nil
            ) {
                store.commandPaletteOpen = false
                Task { await store.selectProject(p.id) }
            })
        }

        let quickActions: [(id: String, icon: String, title: String, shortcut: String?, run: () -> Void)] = [
            ("open", "folder.badge.plus", "打开本地目录…", "⌘O", {
                store.commandPaletteOpen = false
                store.pickAndAddProject()
            }),
            ("new", "plus.square", "新建空白项目…", nil, {
                store.commandPaletteOpen = false
                store.newProjectSheetOpen = true
            }),
            ("turn", "arrow.triangle.2.circlepath", "翻篇（清理上下文并保留历史与记忆）", nil, {
                store.commandPaletteOpen = false
                store.requestTurnPage()
            }),
            ("projset", "slider.horizontal.3", "打开 / 关闭项目设置", "⌘I", {
                store.commandPaletteOpen = false
                store.toggleProjectSettings()
            }),
            ("settings", "gearshape", "打开全局设置", "⌘,", {
                store.commandPaletteOpen = false
                store.globalSettingsOpen = true
            }),
        ]

        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        for act in quickActions where q.isEmpty || act.title.lowercased().contains(q) {
            if !store.connected && ["open", "new", "turn"].contains(act.id) { continue }
            list.append(PaletteItem(
                id: "act-\(act.id)",
                section: "快捷操作",
                icon: act.icon,
                title: act.title,
                subtitle: nil,
                shortcut: act.shortcut,
                action: act.run
            ))
        }
        return list
    }

    public var body: some View {
        let items = allItems
        let clampedSelection = items.firstIndex { $0.id == selection } ?? 0

        VStack(spacing: 0) {
            // Search input header
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Radix.textSecondary.color)
                TextField("搜索群聊、消息、.md 文档、记忆与群规…", text: $query)
                    .textFieldStyle(.plain)
                    .font(.system(size: 14.5))
                    .foregroundStyle(Radix.textPrimary.color)
                    .focused($fieldFocused)
                if !query.isEmpty {
                    Button {
                        query = ""
                        selection = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 13))
                            .foregroundStyle(Radix.textSecondary.color)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)

            Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)

            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        if searching {
                            Label("正在查找历史…", systemImage: "clock").font(.callout).padding(8)
                        } else if failed {
                            HStack {
                                Text("历史搜索失败").foregroundStyle(.secondary)
                                Button("重试") { retry += 1 }.buttonStyle(.lilaCompact)
                            }.padding(8)
                        }
                        if items.isEmpty && !searching && !failed {
                            Text("没有匹配的群聊、消息或文档")
                                .font(.system(size: 13))
                                .foregroundStyle(Radix.textSecondary.color)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 32)
                        } else {
                            ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                                if idx == 0 || items[idx - 1].section != item.section {
                                    sectionHeader(item.section)
                                }
                                paletteRow(item: item, isSelected: idx == clampedSelection) {
                                    selection = item.id
                                }
                                .id(item.id)
                            }
                        }
                    }
                    .padding(8)
                    .background(OverlayScrollBridge())
                }
                .scrollBounceBehavior(.always, axes: .vertical)
                .frame(maxHeight: 360)
                .clipped()
                .onChange(of: clampedSelection) { _, newIdx in
                    if newIdx < items.count {
                        proxy.scrollTo(items[newIdx].id)
                    }
                }
            }

            Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)

            // Quiet keyboard legend footer
            HStack(spacing: 14) {
                keyHint("↑↓", "选择")
                keyHint("↵", "打开")
                keyHint("ESC", "关闭")
                Spacer()
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(Radix.panelBackground.color.opacity(0.6))
        }
        .background(Radix.popoverSurface.color)
        .frame(width: 550)
        .onAppear {
            fieldFocused = true
            selection = nil
        }
        .onKeyPress(.downArrow) {
            guard !composing, !items.isEmpty else { return .ignored }
            selection = items[(clampedSelection + 1) % items.count].id
            return .handled
        }
        .onKeyPress(.upArrow) {
            guard !composing, !items.isEmpty else { return .ignored }
            selection = items[(clampedSelection - 1 + items.count) % items.count].id
            return .handled
        }
        .onKeyPress(.return) {
            guard !composing, clampedSelection < items.count else { return .ignored }
            AppleHaptics.impact()
            items[clampedSelection].action()
            return .handled
        }
        .onKeyPress(.escape) {
            store.commandPaletteOpen = false
            return .handled
        }
        .onChange(of: query) { _, _ in
            selection = nil
            hits = []
        }
        .task(id: SearchKey(query: query, retry: retry)) {
            let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
            failed = false
            searching = !trimmed.isEmpty
            guard searching else { return }
            do {
                try await Task.sleep(for: .milliseconds(90))
                let results = try await store.searchWorkspace(trimmed)
                try Task.checkCancellation()
                if selection == nil { selection = allItems.first?.id }
                hits = results
            } catch {
                guard !Task.isCancelled else { return }
                failed = true
            }
            searching = false
        }
    }

    private struct SearchKey: Equatable {
        let query: String
        let retry: Int
    }

    private var composing: Bool {
        (NSApp?.keyWindow?.firstResponder as? NSTextInputClient)?.hasMarkedText() == true
    }

    private var filteredProjects: [Project] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return store.projects }
        return store.projects.filter { $0.name.lowercased().contains(q) }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11, weight: .medium))
            .tracking(0.25)
            .foregroundStyle(Radix.textSecondary.color)
            .padding(.horizontal, 10)
            .padding(.top, 8)
            .padding(.bottom, 3)
    }

    private func paletteRow(item: PaletteItem, isSelected: Bool, onHoverSelect: @escaping () -> Void) -> some View {
        Button {
            AppleHaptics.impact()
            item.action()
        } label: {
            HStack(spacing: 10) {
                Image(systemName: item.icon)
                    .font(.system(size: 12.5))
                    .foregroundStyle(isSelected ? Radix.textPrimary.color : Radix.textSecondary.color)
                    .frame(width: 18)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.title)
                        .font(.system(size: 13, weight: isSelected ? .medium : .regular))
                        .foregroundStyle(Radix.textPrimary.color)
                        .lineLimit(1)
                    if let subtitle = item.subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.system(size: 11.5))
                            .foregroundStyle(Radix.textSecondary.color)
                            .lineLimit(1)
                    }
                }
                Spacer()
                if let shortcut = item.shortcut {
                    Text(shortcut)
                        .font(.system(size: 11, weight: .medium, design: .rounded))
                        .foregroundStyle(Radix.textSecondary.color)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .fill(Radix.uiElement.color)
                        )
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(isSelected ? Radix.uiHover.color : .clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .onHover { inside in
            if inside { onHoverSelect() }
        }
    }

    private func keyHint(_ key: String, _ label: String) -> some View {
        HStack(spacing: 4) {
            Text(key)
                .font(.system(size: 10, weight: .medium, design: .rounded))
                .foregroundStyle(Radix.textSecondary.color)
                .padding(.horizontal, 4.5)
                .padding(.vertical, 1.5)
                .background(
                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                        .fill(Radix.uiElement.color)
                        .overlay(
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
                        )
                )
            Text(label)
                .font(.system(size: 11))
                .foregroundStyle(Radix.textSecondary.color)
        }
    }

    private func labelForHit(_ kind: String) -> String {
        switch kind {
        case "artifact": "文档"
        case "memory": "记忆"
        case "rules": "群规"
        default: "消息"
        }
    }

    private func iconForHit(_ kind: String) -> String {
        switch kind {
        case "artifact": "doc.text"
        case "memory": "brain"
        case "rules": "checklist"
        default: "bubble.left"
        }
    }
}
