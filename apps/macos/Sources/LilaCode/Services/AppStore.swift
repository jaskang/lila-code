import AppKit
import Foundation
import Observation
import SwiftUI

public enum RightPaneMode: Equatable, Sendable {
    case settings
    case document
}

public enum ProjectSettingsTab: String, CaseIterable, Identifiable, Sendable {
    case memory = "记忆"
    case rules = "群规"
    case general = "通用"
    public var id: String { rawValue }
}

public enum GlobalSettingsTab: String, CaseIterable, Identifiable, Sendable {
    case engines = "引擎与 IDE"
    case integrations = "外部接入"
    case appearance = "外观与通用"
    public var id: String { rawValue }

    public var iconName: String {
        switch self {
        case .engines: "cpu"
        case .integrations: "link"
        case .appearance: "slider.horizontal.3"
        }
    }
}

public enum ThemeChoice: String, CaseIterable, Identifiable, Sendable {
    case system = "跟随系统"
    case light = "浅色"
    case dark = "深色"
    public var id: String { rawValue }

    public var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }

    public var nsAppearance: NSAppearance? {
        switch self {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }
}

/// Single @MainActor @Observable application store driving the native macOS UI at 120Hz.
@Observable
public final class AppStore {
    // Connection & daemon state
    public var connected = false
    public var bootNote = "正在连接本地 Go Core…"
    public var latestSeq: Int64 = 0
    public var toastMessage: String?

    // Layout & navigation
    public var sidebarOpen = true
    public var sidebarWidth: CGFloat = 238
    public var rightPane: RightPaneMode? = nil
    public var rightPaneWidth: CGFloat = 380
    public var isResizingPanes = false
    public var projectSettingsTab: ProjectSettingsTab = .memory
    public var globalSettingsOpen = false
    public var globalSettingsTab: GlobalSettingsTab = .engines
    public var commandPaletteOpen = false
    public var findBarOpen = false
    public var findQuery = ""
    public var wideDocSheetOpen = false
    public var newProjectSheetOpen = false
    public var renameTargetProject: Project?
    public var removeTargetProject: Project?
    public var themeChoice: ThemeChoice = .system

    // Workspace data
    public var projects: [Project] = []
    public var members: [Member] = []
    public var activity: [String: WorkerStatus] = [:]
    public var relays: [String: RelayProgress] = [:]
    public var gates: [HumanGate] = []

    public var selectedProjectID: String?
    public var transcript: [TranscriptEntry] = []
    public var artifacts: [ArtifactSummary] = []
    public var roomFiles: [RepoFileEntry] = []

    // Project files (.lila/memory.md & .lila/rules.md)
    public var projectMemory: ProjectFileResponse?
    public var projectRules: ProjectFileResponse?

    // Document reader state (supports BOTH versioned artifacts AND real repo .md files)
    public var readerWorkspaceFile: ProjectFileResponse?
    public var readerArtifactName: String?
    public var readerArtifactVersion: ArtifactVersion?
    public var readerArtifactVersions: [ArtifactVersionSummary] = []

    // Local engines, quota & global settings
    public var localAgents: [LocalAgentStatus] = []
    public var localAgentsLoading = false
    public var quota: QuotaSnapshot?
    public var quotaLoading = false
    public var appSettings: AppSettingsResponse?

    // Composer draft state (preserved per room)
    public var draftText = ""
    public var draftQuote: MessageQuote?
    public var draftReferences: [String] = []
    public var sending = false
    public var sendScrollNonce = 0
    private var savedDrafts: [String: (text: String, quote: MessageQuote?, refs: [String])] = [:]

    private var client: CoreClient?
    private var wsTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?
    private var resizeQuietTask: Task<Void, Never>?

    public init() {
        if let raw = UserDefaults.standard.string(forKey: "lila.theme"),
           let saved = ThemeChoice(rawValue: raw) {
            themeChoice = saved
        }
        let savedSidebar = UserDefaults.standard.double(forKey: "lila.sidebarWidth")
        if savedSidebar >= 190 && savedSidebar <= 360 {
            sidebarWidth = savedSidebar
        }
        let savedRight = UserDefaults.standard.double(forKey: "lila.rightPaneWidth")
        if savedRight >= 300 && savedRight <= 760 {
            rightPaneWidth = savedRight
        }
    }

    public func persistPaneWidths() {
        UserDefaults.standard.set(Double(sidebarWidth), forKey: "lila.sidebarWidth")
        UserDefaults.standard.set(Double(rightPaneWidth), forKey: "lila.rightPaneWidth")
    }

    public func beginPaneResize() {
        resizeQuietTask?.cancel()
        isResizingPanes = true
    }

    public func endPaneResize() {
        persistPaneWidths()
        resizeQuietTask?.cancel()
        resizeQuietTask = Task {
            try? await Task.sleep(for: .milliseconds(220))
            guard !Task.isCancelled else { return }
            isResizingPanes = false
        }
    }

    // MARK: - Computed

    public var personalProject: Project? {
        projects.first(where: { $0.overview })
    }

    public var userProjects: [Project] {
        projects.filter { !$0.overview }
    }

    public var activeProject: Project? {
        projects.first(where: { $0.id == selectedProjectID })
    }

    public var activeRoomID: String? {
        activeProject?.chatID
    }

    public var groupedBlocks: [ChatBlock] {
        ConversationGrouper.group(transcript)
    }

    public var activeRoomGates: [HumanGate] {
        guard let rid = activeRoomID else { return [] }
        return gates.filter { $0.roomID == rid }
    }

    public var pendingRoomGates: [HumanGate] {
        activeRoomGates.filter { $0.status == .pending }
    }

    public var resolvedRoomGates: [HumanGate] {
        activeRoomGates.filter { $0.status != .pending }
    }

    public var runningMemberName: String? {
        guard let rid = activeRoomID else { return nil }
        return relays[rid]?.memberName
    }

    public var isBusy: Bool {
        runningMemberName != nil
    }

    public var inProgressCount: Int {
        pendingRoomGates.count + (isBusy ? 1 : 0)
    }

    // MARK: - Lifecycle

    public func boot() {
        NSApp?.appearance = themeChoice.nsAppearance
        let token = CoreDaemon.authToken()
        let c = CoreClient(token: token)
        self.client = c

        Task {
            bootNote = "正在启动本地 lila-core…"
            let res = await CoreDaemon.ensureRunning(token: token)
            switch res {
            case .success:
                connected = true
                bootNote = "Core 在线"
                await refreshAll()
                startWebSocketLoop()
            case .failure(let err):
                connected = false
                bootNote = err.localizedDescription
                showToast(err.localizedDescription)
            }
        }
    }

    public func showToast(_ message: String) {
        toastTask?.cancel()
        withAnimation(.snappy(duration: 0.2)) {
            toastMessage = message
        }
        toastTask = Task {
            try? await Task.sleep(for: .seconds(2.4))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) {
                toastMessage = nil
            }
        }
    }

    public func setTheme(_ choice: ThemeChoice) {
        themeChoice = choice
        UserDefaults.standard.set(choice.rawValue, forKey: "lila.theme")
        NSApp?.appearance = choice.nsAppearance
    }

    public func copyToClipboard(_ text: String, label: String = "已复制") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        showToast(label)
    }

    // MARK: - Data Sync

    public func refreshAll() async {
        guard let client else { return }
        do {
            async let wsReq = client.workspace()
            async let healthReq = client.health()
            async let gatesReq = client.gates(pendingOnly: false)
            async let cfgReq = client.appSettings()

            let (ws, health, allGates, cfg) = try await (wsReq, healthReq, gatesReq, cfgReq)
            connected = true
            latestSeq = max(latestSeq, health.latestSeq)
            projects = ws.projects
            members = ws.members
            activity = ws.activity
            relays = ws.relays
            gates = allGates
            appSettings = cfg

            if selectedProjectID == nil || !projects.contains(where: { $0.id == selectedProjectID }) {
                if let preferred = userProjects.first ?? personalProject {
                    await selectProject(preferred.id)
                }
            } else if let active = activeProject {
                await loadRoomDetails(project: active)
            }

            Task { await refreshQuota(force: false) }
            Task { await refreshLocalAgents(force: false) }
        } catch {
            connected = false
            bootNote = error.localizedDescription
        }
    }

    public func selectProject(_ projectID: String) async {
        if let prevRoom = activeRoomID {
            savedDrafts[prevRoom] = (draftText, draftQuote, draftReferences)
        }
        selectedProjectID = projectID
        rightPane = nil
        findBarOpen = false
        findQuery = ""

        if let nextRoom = activeRoomID, let saved = savedDrafts[nextRoom] {
            draftText = saved.text
            draftQuote = saved.quote
            draftReferences = saved.refs
        } else {
            draftText = ""
            draftQuote = nil
            draftReferences = []
        }

        if let proj = activeProject {
            await loadRoomDetails(project: proj)
        }
    }

    public func loadRoomDetails(project: Project) async {
        guard let client else { return }
        let roomID = project.chatID
        do {
            async let trReq = client.transcript(roomID: roomID)
            async let artReq = client.artifacts(roomID: roomID)
            async let filesReq = client.roomFiles(roomID: roomID)
            async let memReq = client.projectMemory(projectID: project.id)
            async let rulesReq = client.projectRules(projectID: project.id)

            let (tr, arts, files, mem, rules) = try await (trReq, artReq, filesReq, memReq, rulesReq)
            guard selectedProjectID == project.id else { return }
            transcript = tr
            artifacts = arts
            roomFiles = files
            projectMemory = mem
            projectRules = rules
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func refreshQuota(force: Bool) async {
        guard let client else { return }
        quotaLoading = true
        defer { quotaLoading = false }
        if let snap = try? await client.quota(refresh: force) {
            quota = snap
        }
    }

    public func refreshLocalAgents(force: Bool) async {
        guard let client else { return }
        localAgentsLoading = true
        defer { localAgentsLoading = false }
        if let list = try? await client.localAgents(refresh: force) {
            localAgents = list
        }
    }

    // MARK: - Actions

    public func pickAndAddProject() {
        guard let path = CoreDaemon.pickFolder() else { return }
        Task { await addProject(name: nil, rootPath: path, createIfMissing: false) }
    }

    public func addProject(name: String?, rootPath: String?, createIfMissing: Bool) async {
        guard let client else { return }
        do {
            let proj = try await client.addProject(name: name, rootPath: rootPath, createIfMissing: createIfMissing)
            await refreshAll()
            await selectProject(proj.id)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func renameProject(_ project: Project, to newName: String) async {
        guard let client else { return }
        do {
            _ = try await client.renameProject(id: project.id, name: newName)
            await refreshAll()
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func deleteProject(_ project: Project) async {
        guard let client else { return }
        do {
            try await client.deleteProject(id: project.id)
            await refreshAll()
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func sendDraft(steer: Bool = false) async {
        guard let client, let roomID = activeRoomID else { return }
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !sending else { return }
        sending = true
        defer { sending = false }

        let quote = draftQuote
        let refs = draftReferences
        let targetMember = inferTargetMember(from: trimmed)
        let optimisticID = "optimistic-\(UUID().uuidString)"
        let optimisticEntry = TranscriptEntry(
            id: optimisticID,
            seq: (transcript.last?.seq ?? latestSeq) + 1,
            roomID: roomID,
            author: "你",
            role: "user",
            text: trimmed,
            entryKind: "message",
            metadata: quote != nil || !refs.isEmpty ? UserMessageMeta(quote: quote, references: refs.isEmpty ? nil : refs, attachments: nil) : nil
        )

        // Immediate 0ms visual feedback: user bubble + pending AI reply row appear on the exact same frame
        draftText = ""
        draftQuote = nil
        draftReferences = []
        withAnimation(.spring(duration: 0.24, bounce: 0.06)) {
            transcript.append(optimisticEntry)
            if relays[roomID] == nil {
                relays[roomID] = RelayProgress(memberName: targetMember, workerID: nil)
            }
        }
        sendScrollNonce &+= 1

        do {
            try await client.sendChat(
                roomID: roomID,
                text: trimmed,
                references: refs,
                quote: quote,
                steer: steer
            )
            if let proj = activeProject {
                await loadRoomDetails(project: proj)
            }
        } catch {
            // Roll back optimistic state cleanly if request failed
            transcript.removeAll { $0.id == optimisticID }
            if relays[roomID]?.workerID == nil {
                relays.removeValue(forKey: roomID)
            }
            draftText = trimmed
            draftQuote = quote
            draftReferences = refs
            showToast(error.localizedDescription)
        }
    }

    private func inferTargetMember(from text: String) -> String {
        let lower = text.lowercased()
        for member in members {
            let needle = "@\(member.name.lowercased())"
            if lower.contains(needle) {
                return member.name
            }
        }
        return "Lila"
    }

    public func stopActiveChat() async {
        guard let client, let roomID = activeRoomID else { return }
        do {
            try await client.stopChat(roomID: roomID)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func turnPage(memoryNote: String? = nil) async {
        guard let client, let proj = activeProject else { return }
        do {
            try await client.turnPage(roomID: proj.chatID, memoryNote: memoryNote)
            await loadRoomDetails(project: proj)
            showToast("已翻篇，历史记录与项目记忆已保留")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func saveMemory(_ content: String) async {
        guard let client, let pid = selectedProjectID else { return }
        do {
            projectMemory = try await client.saveProjectMemory(projectID: pid, content: content)
            showToast("已保存 .lila/memory.md")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func saveRules(_ content: String) async {
        guard let client, let pid = selectedProjectID else { return }
        do {
            projectRules = try await client.saveProjectRules(projectID: pid, content: content)
            showToast("已保存 .lila/rules.md")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func saveProjectAsana(_ asanaProject: String) async {
        guard let client, let pid = selectedProjectID else { return }
        do {
            try await client.updateProjectSettings(projectID: pid, asanaProject: asanaProject)
            await refreshAll()
            showToast("已保存项目设置")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func updateAppSettings(
        agyBin: String? = nil,
        codexBin: String? = nil,
        preferredIDE: String? = nil,
        asanaEnabled: Bool? = nil,
        asanaWorkspace: String? = nil,
        githubEnabled: Bool? = nil
    ) async {
        guard let client else { return }
        do {
            appSettings = try await client.updateAppSettings(
                agyBin: agyBin,
                codexBin: codexBin,
                preferredIDE: preferredIDE,
                asanaEnabled: asanaEnabled,
                asanaWorkspace: asanaWorkspace,
                githubEnabled: githubEnabled
            )
            showToast("设置已保存")
            if agyBin != nil || codexBin != nil {
                await refreshLocalAgents(force: true)
                await refreshQuota(force: true)
            }
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func resolveGate(_ gate: HumanGate, status: GateStatus, option: String, comment: String? = nil) async {
        guard let client else { return }
        do {
            _ = try await client.resolveGate(gate: gate, status: status, option: option, comment: comment)
            showToast(status == .approved ? "已确认并继续" : "已取消")
            await refreshAll()
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func searchWorkspace(_ query: String) async -> [WorkspaceSearchHit] {
        guard let client, !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        return (try? await client.search(query)) ?? []
    }

    // MARK: - Right Pane & Clickable .md Links

    public func toggleProjectSettings() {
        withAnimation(AppleMotion.panel) {
            if rightPane == .settings {
                rightPane = nil
            } else {
                rightPane = .settings
            }
        }
    }

    public func openProjectSettings(tab: ProjectSettingsTab) {
        projectSettingsTab = tab
        withAnimation(AppleMotion.panel) {
            rightPane = .settings
        }
    }

    public func openArtifactReader(name: String, version: Int64? = nil) async {
        guard let client, let roomID = activeRoomID else { return }
        readerWorkspaceFile = nil
        readerArtifactName = name
        withAnimation(AppleMotion.panel) {
            rightPane = .document
        }
        do {
            async let verReq = client.readArtifact(roomID: roomID, name: name, version: version)
            async let versReq = client.artifactVersions(roomID: roomID, name: name)
            let (ver, vers) = try await (verReq, versReq)
            readerArtifactVersion = ver
            readerArtifactVersions = vers
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func openWorkspaceMarkdown(_ path: String) async {
        guard let client, let pid = selectedProjectID else { return }
        readerArtifactName = nil
        readerArtifactVersion = nil
        readerArtifactVersions = []
        readerWorkspaceFile = nil
        withAnimation(AppleMotion.panel) {
            rightPane = .document
        }
        do {
            readerWorkspaceFile = try await client.workspaceFile(projectID: pid, path: path)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func openLink(_ url: URL) {
        let raw = url.absoluteString
        if raw.hasPrefix("http://") || raw.hasPrefix("https://") || raw.hasPrefix("mailto:") {
            NSWorkspace.shared.open(url)
            return
        }

        var clean = raw
            .replacingOccurrences(of: "lila-doc:", with: "")
            .replacingOccurrences(of: "file://", with: "")
        if let hashIdx = clean.firstIndex(of: "#") { clean = String(clean[..<hashIdx]) }
        if let qIdx = clean.firstIndex(of: "?") { clean = String(clean[..<qIdx]) }
        clean = clean.removingPercentEncoding ?? clean
        clean = clean.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }

        let lower = clean.lowercased()
        let baseName = URL(fileURLWithPath: clean).lastPathComponent
        if let art = artifacts.first(where: { $0.name == clean || $0.name == baseName }), !clean.contains("/") {
            Task { await openArtifactReader(name: art.name, version: art.latestVersion) }
            return
        }
        if lower.hasSuffix(".md") || lower.hasSuffix(".markdown") || lower.hasSuffix(".mdx") {
            Task { await openWorkspaceMarkdown(clean) }
            return
        }

        let target: String
        if clean.hasPrefix("/") {
            target = clean
        } else if let root = activeProject?.rootPath {
            target = (root as NSString).appendingPathComponent(clean)
        } else {
            target = clean
        }
        openInPreferredIDE(path: target)
    }

    public func openInPreferredIDE(path: String? = nil) {
        let target = path ?? activeProject?.rootPath
        guard let target else { return }
        CoreDaemon.openInIDE(path: target, preferred: appSettings?.preferredIDE ?? "auto")
    }

    // MARK: - Live WebSocket Event Loop

    private func startWebSocketLoop() {
        wsTask?.cancel()
        wsTask = Task {
            while !Task.isCancelled {
                guard let client else { break }
                let wsURL = client.webSocketURL(afterSeq: latestSeq)
                let task = URLSession.shared.webSocketTask(with: wsURL)
                task.resume()
                connected = true

                while !Task.isCancelled {
                    do {
                        let msg = try await task.receive()
                        if case .string(let text) = msg,
                           let data = text.data(using: .utf8),
                           let frame = try? JSONDecoder().decode(EventFrame.self, from: data) {
                            handleEvent(frame)
                        }
                    } catch {
                        break
                    }
                }
                task.cancel(with: .goingAway, reason: nil)
                connected = false
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private func handleEvent(_ frame: EventFrame) {
        if frame.seq > latestSeq {
            latestSeq = frame.seq
        }
        switch frame.type {
        case "workspace_changed":
            Task { await refreshAll() }

        case "quota_updated":
            struct P: Decodable { let snapshot: QuotaSnapshot }
            if let p = try? JSONDecoder().decode(P.self, from: frame.payload) {
                quota = p.snapshot
            }

        case "worker_status_changed":
            struct P: Decodable { let room_id: String; let status: WorkerStatus }
            if let p = try? JSONDecoder().decode(P.self, from: frame.payload) {
                activity[p.room_id] = p.status
            }

        case "relay_changed":
            struct P: Decodable { let room_id: String; let progress: RelayProgress? }
            if let p = try? JSONDecoder().decode(P.self, from: frame.payload) {
                if let prog = p.progress {
                    relays[p.room_id] = prog
                } else {
                    relays.removeValue(forKey: p.room_id)
                    if p.room_id == activeRoomID, let proj = activeProject {
                        Task { await loadRoomDetails(project: proj) }
                    }
                }
            }

        case "worker_message_delta":
            guard frame.roomID == activeRoomID else { return }
            struct P: Decodable { let worker_id: String; let author: String; let chunk: String; let is_thought: Bool }
            guard let p = try? JSONDecoder().decode(P.self, from: frame.payload) else { return }
            if let last = transcript.last,
               last.workerID == p.worker_id,
               last.role == "assistant",
               last.isThought == p.is_thought,
               !last.isTool,
               !last.isError {
                transcript[transcript.count - 1].text += p.chunk
            } else {
                transcript.append(TranscriptEntry(
                    id: "ev-\(frame.seq)",
                    seq: frame.seq,
                    roomID: frame.roomID ?? "",
                    workerID: p.worker_id,
                    author: p.author,
                    role: "assistant",
                    text: p.chunk,
                    isThought: p.is_thought,
                    entryKind: "message"
                ))
            }

        case "worker_tool_activity":
            guard frame.roomID == activeRoomID else { return }
            struct P: Decodable {
                let worker_id: String
                let author: String
                let tool_call_id: String
                let label: String
                let detail: String
                let status: String
            }
            guard let p = try? JSONDecoder().decode(P.self, from: frame.payload) else { return }
            transcript.append(TranscriptEntry(
                id: "ev-\(frame.seq)",
                seq: frame.seq,
                roomID: frame.roomID ?? "",
                workerID: p.worker_id,
                author: p.author,
                role: "tool",
                text: p.label,
                isTool: true,
                toolCallID: p.tool_call_id,
                toolStatus: p.status,
                toolDetail: p.detail.isEmpty ? nil : p.detail,
                entryKind: "tool"
            ))

        case "worker_error":
            guard frame.roomID == activeRoomID else { return }
            struct P: Decodable { let worker_id: String; let author: String; let message: String }
            if let p = try? JSONDecoder().decode(P.self, from: frame.payload) {
                transcript.append(TranscriptEntry(
                    id: "ev-\(frame.seq)",
                    seq: frame.seq,
                    roomID: frame.roomID ?? "",
                    workerID: p.worker_id,
                    author: p.author,
                    role: "error",
                    text: p.message,
                    isError: true,
                    entryKind: "error"
                ))
                showToast(p.message)
            }

        case "user_message", "turn_page", "artifact_updated", "gate_created", "gate_resolved", "worker_turn_completed":
            Task {
                if let proj = activeProject, frame.roomID == proj.chatID {
                    await loadRoomDetails(project: proj)
                }
                if frame.type == "gate_created" || frame.type == "gate_resolved" {
                    if let all = try? await client?.gates(pendingOnly: false) {
                        gates = all
                    }
                }
                if frame.type == "worker_turn_completed" {
                    await refreshQuota(force: false)
                }
            }

        default:
            break
        }
    }
}
