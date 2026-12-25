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

struct ChatDraft: Equatable {
    var text = ""
    var quote: MessageQuote?
    var references: [String] = []
    var files: [URL] = []
    struct Intent: Equatable {
        let text: String
        let quote: MessageQuote?
        let references: [String]
        let files: [URL]
        let memberID: String?
        let options: ExecutionOptions
        let steer: Bool
    }
    private(set) var intent: Intent?
    private(set) var clientMessageID: String?
    var uploaded: [String] = []

    mutating func prepare(memberID: String?, options: ExecutionOptions, references: [String], steer: Bool) -> String {
        let next = Intent(text: text, quote: quote, references: references, files: files,
                          memberID: memberID, options: options, steer: steer)
        if next == intent, let clientMessageID { return clientMessageID }
        let id = UUID().uuidString
        uploaded = []
        intent = next
        clientMessageID = id
        return id
    }
}

@Observable final class ProjectEdits {
    var memoryDraft = ""
    var rulesDraft = ""
    var editingMemory = false
    var editingRules = false
    var savingMemory = false
    var savingRules = false
    var asanaDraft: String?
    var pageNote = ""
    var turningPage = false
    var error: String?
}

/// Single @MainActor @Observable application store driving the native macOS UI at 120Hz.
@Observable
public final class AppStore {
    // Connection & daemon state
    public var connected = false
    var connecting = false
    var roomLoading = false
    var composerInsertion: String?
    var composerFocus = UUID()
    var quotaUpdated: Date?
    var quotaError: String?
    var agentError: String?
    private var agentRequest = UUID()
    private var quotaRequest = UUID()
    var hasWorkspace: Bool { connected || activeProject != nil }
    private(set) var legacyCore = false
    var execution = ExecutionOptions() {
        didSet {
            if execution.topic != oldValue.topic {
                activeWork = nil
                Task { await refreshActiveWork() }
            }
        }
    }
    private var savedExecution: [String: ExecutionOptions] = [:]
    var threads: [TaskThread] = []
    var usage: ContextUsage?
    var currentRelay: RelayProgress? { activeRoomID.flatMap { relays[$0] } }
    public var bootNote = "正在连接本地 Go Core…"
    public var latestSeq: Int64 = 0
    var coreVersion: String?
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
    public var findBarOpen = false {
        didSet {
            if findBarOpen && hasOlderMessages { loadSearchHistory() }
            if !findBarOpen { findQuery = ""; historyLoad?.cancel() }
        }
    }
    var turnPageOpen = false
    var roomLoadError: String?
    private var roomLoadID = UUID()
    private var projectEdits: [String: ProjectEdits] = [:]
    var edits = ProjectEdits()
    public var findQuery = ""
    var highlightedBlockID: String?
    private var highlightTask: Task<Void, Never>?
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
    private var latestBriefing: WorkspaceBriefing = .empty
    private var attentionRequest = UUID()
    public var briefing: WorkspaceBriefing {
        let pending = gates.filter { $0.status == .pending }.compactMap { gate -> BriefingAttentionItem? in
            guard let project = projects.first(where: { $0.chatID == gate.roomID }) else { return nil }
            let member = latestBriefing.needsYou.first { $0.gate.id == gate.id }?.memberName
            return BriefingAttentionItem(gate: gate, projectID: project.id, projectName: project.name, memberName: member)
        }
        let working = latestBriefing.working.filter { item in
            !pending.contains { $0.gate.roomID == item.roomID && $0.gate.workerID == item.progress.workerID }
        }
        return WorkspaceBriefing(needsYou: pending, working: working,
                                 completed: latestBriefing.completed, updatedAt: latestBriefing.updatedAt)
    }

    func mergeGates(_ incoming: [HumanGate]) {
        var byID = Dictionary(uniqueKeysWithValues: gates.map { ($0.id, $0) })
        for gate in incoming where gate.version >= (byID[gate.id]?.version ?? -1) {
            byID[gate.id] = gate
        }
        let rooms = Set(projects.map(\.chatID))
        var seen = Set<String>()
        gates = (incoming + gates).compactMap { gate in
            guard rooms.contains(gate.roomID), seen.insert(gate.id).inserted else { return nil }
            return byID[gate.id]
        }
    }

    public var selectedProjectID: String?
    public var transcript: [TranscriptEntry] = [] {
        didSet {
            groupedBlocks = ConversationGrouper.group(transcript)
        }
    }
    public private(set) var groupedBlocks: [ChatBlock] = []
    public var hasOlderMessages = false
    public var oldestLoadedSeq: Int64 = 0
    public var totalTranscriptCount = 0
    public var loadingOlderMessages = false
    public var activeWork: ActiveWorkState?
    public var artifacts: [ArtifactSummary] = []
    public var roomFiles: [RepoFileEntry] = []

    // Project files (.lila/memory.md & .lila/rules.md)
    public var projectMemory: ProjectFileResponse?
    public var projectRules: ProjectFileResponse?

    // Document reader state (supports BOTH versioned artifacts AND real repo .md files)
    enum DocumentSource: Equatable {
        case file(String)
        case artifact(String, Int64?)
    }
    private var readerRequestID = UUID()
    private var readerSource: DocumentSource?
    private var readerOrigin: ProjectSettingsTab?
    private var readerStack: [(DocumentSource, CGFloat)] = []
    @ObservationIgnored var readerFraction: CGFloat = 0
    var canGoBackInReader: Bool { !readerStack.isEmpty }
    var readerIDELabel: String { readerWorkspaceFile == nil ? "打开项目" : "打开文件" }

    func backFromDocument() async {
        if let (previous, fraction) = readerStack.popLast() {
            readerFraction = fraction
            await loadDocument(previous, returning: true)
        } else {
            readerRequestID = UUID()
            if let readerOrigin { openProjectSettings(tab: readerOrigin) }
            else { rightPane = nil }
        }
    }
    var readerError: String?
    var readerLoading = false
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
    var draft = ChatDraft()
    public var draftText: String {
        get { draft.text }
        set { draft.text = newValue }
    }
    public var draftQuote: MessageQuote? {
        get { draft.quote }
        set { draft.quote = newValue }
    }
    public var draftReferences: [String] {
        get { draft.references }
        set { draft.references = newValue }
    }
    public var sending: Bool { activeRoomID.map(sendingRooms.contains) ?? false }
    public var sendScrollNonce = 0
    private var sendingRooms = Set<String>()
    private var savedDrafts: [String: ChatDraft] = [:]
    private var failedDrafts: [String: [ChatDraft]] = [:]
    var hasFailedDraft: Bool { activeRoomID.flatMap { failedDrafts[$0]?.first } != nil }

    func swapFailedDraft() {
        guard let id = activeRoomID, let failed = failedDrafts[id]?.first else { return }
        failedDrafts[id]?.removeFirst()
        if draft != ChatDraft() { failedDrafts[id]?.append(draft) }
        draft = failed
    }

    private var client: CoreClient?
    private var wsTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?
    private var resizeQuietTask: Task<Void, Never>?
    private var roomLedger = RoomLedger()
    private var roomGeneration = UUID()
    private var lastWindowAnchor: String?
    private var snapshotSeq: Int64 = 0
    private var historyLoad: Task<Void, Never>?
    private var workLoadID = UUID()
    private var pendingDelta: (roomID: String, workerID: String, author: String, isThought: Bool, first: Int64, seq: Int64, text: String)?
    private var deltaFlushTask: Task<Void, Never>?

    public init(client: CoreClient? = nil) {
        self.client = client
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
        pendingRoomGates.count + (respondingMember == nil ? 0 : 1)
    }

    var respondingMember: String? {
        guard let relay = currentRelay else { return nil }
        return pendingRoomGates.contains { $0.workerID == relay.workerID } ? nil : relay.memberName
    }

    var progressLabel: String {
        pendingRoomGates.isEmpty ? "进行中 \(inProgressCount)" : "待确认 \(pendingRoomGates.count)"
    }

    var resolvingGates: Set<String> = []

    func revealGate(_ id: String) {
        findBarOpen = false
        highlightBlock("gate-" + id)
    }

    // MARK: - Lifecycle

    public func boot() {
        guard !connecting else { return }
        connecting = true
        wsTask?.cancel()
        NSApp?.appearance = themeChoice.nsAppearance
        let token = CoreDaemon.authToken()
        let c = CoreClient(token: token)
        self.client = c

        Task {
            defer { connecting = false }
            bootNote = "正在启动本地 lila-core…"
            let res = await CoreDaemon.ensureRunning(token: token)
            switch res {
            case .success:
                await refreshAll()
                if connected { startWebSocketLoop() }
            case .failure(let err):
                connected = false
                bootNote = err.localizedDescription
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
            let request = UUID()
            attentionRequest = request
            async let wsReq = client.workspace()
            async let healthReq = client.health()
            async let gatesReq = client.gates(pendingOnly: false)
            async let briefingReq = try? client.briefing()
            async let cfgReq = client.appSettings()

            let (ws, health, allGates, latestBriefing, cfg) = try await (wsReq, healthReq, gatesReq, briefingReq, cfgReq)
            connected = true
            coreVersion = health.version
            legacyCore = health.singleUseApproval != true || health.executionOptions != true
                || health.idempotentSend != true || health.activeTasks == nil
            latestSeq = max(latestSeq, health.latestSeq)
            projects = ws.projects
            members = ws.members
            activity = ws.activity
            relays = ws.relays
            mergeGates(allGates)
            if let latestBriefing, request == attentionRequest {
                self.latestBriefing = latestBriefing
            }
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
        if selectedProjectID != projectID {
            if let previous = activeRoomID {
                savedDrafts[previous] = draft
                savedExecution[previous] = execution
            }
            if let previous = selectedProjectID { projectEdits[previous] = edits }
            composerInsertion = nil
            selectedProjectID = projectID
            edits = projectEdits[projectID] ?? ProjectEdits()
            execution = activeRoomID.flatMap { savedExecution[$0] } ?? ExecutionOptions()
            threads = []
            usage = nil
            draft = activeRoomID.flatMap { savedDrafts.removeValue(forKey: $0) } ?? ChatDraft()
            roomLoadID = UUID()
            roomLoadError = nil
            clearPendingDelta()
            roomGeneration = UUID()
            historyLoad?.cancel()
            historyLoad = nil
            lastWindowAnchor = nil
            snapshotSeq = 0
            roomLedger.reset()
            transcript = []
            hasOlderMessages = false
            oldestLoadedSeq = 0
            totalTranscriptCount = 0
            loadingOlderMessages = false
            activeWork = nil
            artifacts = []
            roomFiles = []
            projectMemory = nil
            projectRules = nil
        }
        highlightTask?.cancel()
        highlightedBlockID = nil
        readerRequestID = UUID()
        readerSource = nil
        readerOrigin = nil
        readerStack = []
        readerFraction = 0
        wideDocSheetOpen = false
        readerWorkspaceFile = nil
        readerArtifactName = nil
        readerArtifactVersion = nil
        readerArtifactVersions = []
        readerError = nil
        readerLoading = false
        rightPane = nil
        findBarOpen = false
        turnPageOpen = false

        if let proj = activeProject {
            await loadRoomDetails(project: proj)
        }
    }

    public func loadRoomDetails(project: Project) async {
        guard let client, project.id == selectedProjectID else { return }
        let requestID = UUID()
        let requestedAt = Date()
        roomLoadID = requestID
        roomLoading = true
        defer { if roomLoadID == requestID { roomLoading = false } }
        let roomID = project.chatID
        do {
            async let topics = try? client.threads(roomID: roomID)
            async let pageReq = try? client.transcriptPage(roomID: roomID, limit: 120)
            let topic = execution.topic
            let workID = UUID()
            workLoadID = workID
            async let awReq = try? client.activeWork(roomID: roomID, topic: topic)
            async let artReq = client.artifacts(roomID: roomID)
            async let filesReq = client.roomFiles(roomID: roomID)
            async let memReq = try? client.projectMemory(projectID: project.id)
            async let rulesReq = try? client.projectRules(projectID: project.id)

            let (page, aw, arts, files, mem, rules, sessions) = try await (pageReq, awReq, artReq, filesReq, memReq, rulesReq, topics)
            var snapshotEntries: [TranscriptEntry]
            var pageHasMore: Bool
            var pageOldest: Int64
            let pageTotal: Int
            if let page {
                let window = try await page.backfilled(through: lastWindowAnchor) { cursor in
                    guard roomLoadID == requestID else { throw CancellationError() }
                    return try await client.transcriptPage(roomID: roomID, beforeSeq: cursor)
                }
                snapshotEntries = window.entries
                pageHasMore = window.hasMore
                pageOldest = window.oldestSeq
                pageTotal = window.totalCount
            } else {
                let full = try await client.transcript(roomID: roomID)
                snapshotEntries = full
                pageHasMore = false
                pageOldest = full.first?.firstSeq ?? 0
                pageTotal = full.count
            }

            guard selectedProjectID == project.id, roomLoadID == requestID else { return }
            flushPendingDelta()
            roomLoadError = mem == nil || rules == nil ? "无法加载记忆或群规，请检查项目目录" : nil

            lastWindowAnchor = snapshotEntries.last?.id
            snapshotSeq = max(snapshotSeq, snapshotEntries.map(\.seq).max() ?? 0)
            // Preserve any older history pages the user has already explicitly loaded above the latest window
            if oldestLoadedSeq > 0, pageOldest > oldestLoadedSeq, pageHasMore {
                let windowIDs = Set(snapshotEntries.map(\.id))
                let olderPrefix = transcript.filter { $0.firstSeq < pageOldest && !windowIDs.contains($0.id) }
                let tailCurrent = transcript.filter { $0.firstSeq >= pageOldest || windowIDs.contains($0.id) }
                let reconciledTail = roomLedger.reconcile(current: tailCurrent, snapshot: snapshotEntries, requestedAt: requestedAt)
                transcript = olderPrefix + reconciledTail
                totalTranscriptCount = max(pageTotal, transcript.count)
            } else {
                transcript = roomLedger.reconcile(current: transcript, snapshot: snapshotEntries, requestedAt: requestedAt)
                hasOlderMessages = pageHasMore
                oldestLoadedSeq = pageOldest
                totalTranscriptCount = pageTotal
            }
            if let aw, workLoadID == workID, topic == execution.topic {
                activeWork = aw
            }
            threads = sessions ?? []
            artifacts = arts
            roomFiles = files
            projectMemory = mem
            projectRules = rules
            if project.overview {
                await refreshBriefing()
            }
        } catch {
            guard selectedProjectID == project.id, roomLoadID == requestID else { return }
            roomLoadError = error.localizedDescription
        }
    }

    public func loadOlderMessages() async {
        guard let client,
              let project = activeProject,
              hasOlderMessages,
              oldestLoadedSeq > 0,
              !loadingOlderMessages else { return }
        let roomID = project.chatID
        let generation = roomGeneration
        let cursor = oldestLoadedSeq
        loadingOlderMessages = true
        defer { if generation == roomGeneration { loadingOlderMessages = false } }
        do {
            let page = try await client.transcriptPage(roomID: roomID, limit: 120, beforeSeq: cursor)
            guard generation == roomGeneration, cursor == oldestLoadedSeq, selectedProjectID == project.id else { return }
            let existingIDs = Set(transcript.map(\.id))
            let freshOlder = page.entries.filter { !existingIDs.contains($0.id) }
            if !freshOlder.isEmpty {
                transcript = freshOlder + transcript
            }
            hasOlderMessages = page.hasMore
            if page.oldestSeq > 0 {
                oldestLoadedSeq = min(oldestLoadedSeq, page.oldestSeq)
            }
            totalTranscriptCount = max(totalTranscriptCount, page.totalCount)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func clearActiveWork() async {
        guard !isBusy, pendingRoomGates.isEmpty, let client, let roomID = activeRoomID else { return }
        do {
            let topic = execution.topic
            try await client.clearActiveWork(roomID: roomID, topic: topic)
            guard roomID == activeRoomID, topic == execution.topic else { return }
            workLoadID = UUID()
            activeWork = nil
            showToast("已清除当前任务态")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func refreshBriefing() async {
        guard let client else { return }
        let request = UUID()
        attentionRequest = request
        async let snapshot = try? client.briefing()
        async let all = try? client.gates(pendingOnly: false)
        let (latest, items) = await (snapshot, all)
        if let items { mergeGates(items) }
        if let latest, request == attentionRequest { latestBriefing = latest }
    }

    private func refreshActiveWork() async {
        guard let client, let room = activeRoomID else { return }
        let topic = execution.topic
        let id = UUID()
        workLoadID = id
        if let work = try? await client.activeWork(roomID: room, topic: topic),
           workLoadID == id, room == activeRoomID, topic == execution.topic {
            activeWork = work
        }
    }

    public func refreshQuota(force: Bool) async {
        guard let client else { return }
        let request = UUID()
        quotaRequest = request
        quotaLoading = true
        let snap = try? await client.quota(refresh: force)
        guard request == quotaRequest else { return }
        quotaLoading = false
        if let snap {
            quota = snap
            quotaUpdated = Date()
            quotaError = nil
        } else {
            quotaError = quota == nil ? "无法获取额度" : "刷新失败，显示上次结果"
        }
    }

    public func refreshLocalAgents(force: Bool) async {
        guard let client else { return }
        let request = UUID()
        agentRequest = request
        localAgentsLoading = true
        defer { if agentRequest == request { localAgentsLoading = false } }
        do {
            let list = try await client.localAgents(refresh: force)
            guard agentRequest == request else { return }
            localAgents = list
            agentError = nil
        } catch {
            guard agentRequest == request else { return }
            agentError = "引擎检测失败 · \(error.localizedDescription)"
        }
    }

    // MARK: - Actions

    public func pickAndAddProject() {
        guard let path = CoreDaemon.pickFolder() else { return }
        Task {
            if let failure = await addProject(name: nil, rootPath: path, createIfMissing: false) {
                showToast(failure)
            }
        }
    }

    @discardableResult
    public func addProject(name: String?, rootPath: String?, createIfMissing: Bool) async -> String? {
        guard let client else { return "本地服务未连接" }
        do {
            let proj = try await client.addProject(name: name, rootPath: rootPath, createIfMissing: createIfMissing)
            await refreshAll()
            await selectProject(proj.id)
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    @discardableResult
    public func renameProject(_ project: Project, to newName: String) async -> String? {
        guard let client else { return "本地服务未连接" }
        do {
            _ = try await client.renameProject(id: project.id, name: newName)
            await refreshAll()
            return nil
        } catch {
            return error.localizedDescription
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

    @ObservationIgnored private let imageThumbnails: NSCache<NSString, CGImage> = {
        let cache = NSCache<NSString, CGImage>()
        cache.totalCostLimit = 32 * 1024 * 1024
        return cache
    }()

    func messageImage(_ source: MessageImageSource, expanded: Bool = false) async -> CGImage? {
        if !expanded, let cached = imageThumbnails.object(forKey: source.cacheKey) { return cached }
        guard let image = try? await source.decode(client: client, maxPixelSize: expanded ? 8192 : 640),
              !Task.isCancelled else { return nil }
        if !expanded {
            imageThumbnails.setObject(image, forKey: source.cacheKey, cost: image.bytesPerRow * image.height)
        }
        return image
    }

    func saveAttachment(name: String, id: UUID) async {
        guard let client else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (name as NSString).lastPathComponent
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let data = try await client.attachmentData(id: id)
            try data.write(to: url, options: .atomic)
            showToast("已保存 " + url.lastPathComponent)
        } catch {
            showToast("保存失败 · " + error.localizedDescription)
        }
    }

    func pickAttachments() {
        guard let room = activeRoomID else { return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.prompt = "添加"
        panel.message = "图片作为模型输入，音频需要 Codex，其他文件提供本地副本路径。每个文件最多 15 MB。"
        guard panel.runModal() == .OK, room == activeRoomID else { return }
        for file in panel.urls where !draft.files.contains(file) {
            draft.files.append(file)
        }
    }

    public func sendDraft(steer: Bool = false) async {
        guard let client, let roomID = activeRoomID else { return }
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (!trimmed.isEmpty || !draft.files.isEmpty), !sending else { return }
        if let conflict = steeringConflict {
            showToast(conflict)
            return
        }
        if legacyCore {
            showToast("请升级并重启 Core 后再发送任务")
            return
        }
        findBarOpen = false
        highlightedBlockID = nil
        var original = draft
        sendingRooms.insert(roomID)
        defer { sendingRooms.remove(roomID) }

        let quote = draftQuote
        let refs = Array(Set(draftReferences + artifacts.filter { trimmed.contains($0.name) }.map(\.name))).sorted()
        let targetMember = inferTargetMember(from: trimmed)
        let targetID = members.first { $0.name == targetMember }?.id
        let selected = execution
        let options = steer ? ExecutionOptions() : selected.forMember(targetMember)
        let clientMsgID = original.prepare(memberID: targetID, options: options, references: refs, steer: steer)
        let optimisticID = "optimistic-\(clientMsgID)"
        let optimisticEntry = TranscriptEntry(
            id: optimisticID,
            seq: (transcript.last?.seq ?? latestSeq) + 1,
            roomID: roomID,
            author: "你",
            role: "user",
            text: trimmed,
            entryKind: "message",
            metadata: UserMessageMeta(
                quote: quote,
                references: refs,
                attachments: nil,
                attachmentNames: original.files.map(\.lastPathComponent),
                localAttachmentFiles: original.files,
                clientMessageID: clientMsgID
            )
        )

        // Immediate 0ms visual feedback: user bubble + pending AI reply row appear on the exact same frame
        draft = ChatDraft()
        roomLedger.markLiveWrite(id: optimisticID)
        withAnimation(.spring(duration: 0.24, bounce: 0.06)) {
            transcript.append(optimisticEntry)
            if relays[roomID] == nil {
                relays[roomID] = RelayProgress(memberName: targetMember, workerID: nil)
            }
        }
        sendScrollNonce &+= 1

        do {
            for file in original.files.dropFirst(original.uploaded.count) {
                original.uploaded.append(try await client.uploadAttachment(roomID: roomID, file: file))
            }
            let receipt = try await client.sendChat(
                roomID: roomID,
                text: trimmed,
                clientMessageID: clientMsgID,
                memberID: steer ? nil : targetID,
                references: refs,
                attachments: original.uploaded,
                quote: quote,
                steer: steer,
                options: options
            )
            guard receipt.isAccepted else { throw CoreClientError(message: "尚未确认发送结果") }
        } catch {
            // Only transport failures are ambiguous. A rejected intent must never be
            // converted to success by a receipt for an earlier request.
            if !(error is CoreClientError),
               let receipt = try? await client.clientReceipt(roomID: roomID, clientMessageID: clientMsgID),
               receipt.isAccepted {
                await finishAcceptedSend(roomID, selected, steer: steer)
                return
            }
            // Never write back into another room or overwrite text typed after Send.
            // Preserves original.clientMessageID so retrying the failed draft stays idempotent.
            roomLedger.addTombstone(id: optimisticID)
            transcript.removeAll { $0.id == optimisticID }
            if relays[roomID]?.workerID == nil {
                relays.removeValue(forKey: roomID)
            }
            restoreFailedDraft(original, roomID: roomID)
            if activeRoomID == roomID { showToast(error.localizedDescription) }
            return
        }
        await finishAcceptedSend(roomID, selected, steer: steer)
    }

    func finishAcceptedSend(_ roomID: String, _ selected: ExecutionOptions, steer: Bool) async {
        if !steer {
            if activeRoomID == roomID && execution == selected { execution.finishSend() }
            else if savedExecution[roomID] == selected { savedExecution[roomID]?.finishSend() }
        }
        if let proj = activeProject, proj.chatID == roomID { await loadRoomDetails(project: proj) }
    }

    func restoreFailedDraft(_ original: ChatDraft, roomID: String) {
        if activeRoomID == roomID && draft == ChatDraft() {
            draft = original
        } else if activeRoomID != roomID && (savedDrafts[roomID] ?? ChatDraft()) == ChatDraft() {
            savedDrafts[roomID] = original
        } else {
            failedDrafts[roomID, default: []].append(original)
        }
    }

    var steeringConflict: String? {
        if !pendingRoomGates.isEmpty && respondingMember == nil { return "请先处理待确认事项" }
        if let stage = currentRelay?.stage, !stage.isEmpty { return "任务进行中，结束后可继续发送" }
        guard let running = runningMemberName,
              let target = members.first(where: { ComposerMention.contains($0.name, in: draftText) }),
              running != target.name else { return nil }
        return "\(running) 运行中，结束后再发给 \(target.name)"
    }

    func showCompletion(_ item: BriefingCompletedItem) async {
        await selectProject(item.projectID)
        guard item.roomID == activeRoomID, item.id.hasPrefix("done-"),
              let end = Int64(item.id.dropFirst(5)) else { return }
        while hasOlderMessages && activeRoomID == item.roomID &&
                !transcript.contains(where: { $0.seq < end && ($0.role == "user" || ($0.author == item.memberName && !$0.isThought && $0.role == "assistant")) }) {
            let old = oldestLoadedSeq
            await loadOlderMessages()
            if oldestLoadedSeq == old { break }
        }
        guard item.roomID == activeRoomID else { return }
        let turn = transcript.reversed().drop(while: { $0.seq >= end }).prefix(while: { $0.role != "user" })
        if let entry = turn.first(where: { $0.author == item.memberName && $0.role == "assistant" && !$0.isThought }) {
            revealMessage(entry.id)
        } else {
            showToast("未找到对应回复，已打开项目")
        }
    }

    func inferTargetMember(from text: String) -> String {
        if let member = members.first(where: { ComposerMention.contains($0.name, in: text) }) {
            return member.name
        }
        return execution.member
    }

    func inspectTools() async throws -> ToolCatalog {
        guard let client, let roomID = activeRoomID else { throw CoreClientError(message: "未连接") }
        return try await client.catalog(roomID: roomID)
    }

    func createWorktree() async {
        guard let client, let roomID = activeRoomID else { return }
        do {
            let project = try await client.worktree(roomID: roomID)
            await refreshAll()
            if activeRoomID == roomID { await selectProject(project.id) }
        } catch { showToast(error.localizedDescription) }
    }

    func compact(_ thread: TaskThread) async {
        guard let client, let roomID = activeRoomID, !isBusy,
              let member = members.first(where: { $0.name == thread.Member }) else { return }
        var options = ExecutionOptions()
        options.topic = thread.Topic
        options.action = "compact"
        options.runtime = .codex
        options.model = thread.Model
        do {
            try await client.sendChat(roomID: roomID, text: "", memberID: member.id, options: options)
        } catch { showToast(error.localizedDescription) }
    }

    public func stopActiveChat() async {
        guard let client, let roomID = activeRoomID else { return }
        do {
            try await client.stopChat(roomID: roomID)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    func requestTurnPage() {
        guard !legacyCore else {
            showToast("请重启 Core 后再翻篇")
            return
        }
        guard activeProject != nil, connected, !isBusy, !sending else {
            showToast("请连接项目并等待当前任务完成")
            return
        }
        edits.error = nil
        turnPageOpen = true
    }

    func turnPage() async {
        guard let client, let proj = activeProject, !legacyCore, !isBusy, !sending, !edits.turningPage else { return }
        let session = edits
        let note = session.pageNote.trimmingCharacters(in: .whitespacesAndNewlines)
        session.turningPage = true
        defer { session.turningPage = false }
        do {
            try await client.turnPage(roomID: proj.chatID, memoryNote: note.isEmpty ? nil : note)
            session.pageNote = ""
            savedExecution.removeValue(forKey: proj.chatID)
            guard selectedProjectID == proj.id else { return }
            execution.topic = ""
            execution.finishSend()
            turnPageOpen = false
            showToast(note.isEmpty ? "已翻篇，保留原有记忆" : "已翻篇，摘要已存入记忆")
            await loadRoomDetails(project: proj)
        } catch {
            session.error = error.localizedDescription
        }
    }

    func saveProjectFile(memory: Bool, projectID: String, session: ProjectEdits) async {
        guard let client, !session.savingMemory, !session.savingRules else { return }
        session.savingMemory = memory
        session.savingRules = !memory
        defer { session.savingMemory = false; session.savingRules = false }
        let content = memory ? session.memoryDraft : session.rulesDraft
        do {
            let file = memory
                ? try await client.saveProjectMemory(projectID: projectID, content: content)
                : try await client.saveProjectRules(projectID: projectID, content: content)
            if memory && session.memoryDraft == content { session.editingMemory = false }
            if !memory && session.rulesDraft == content { session.editingRules = false }
            guard selectedProjectID == projectID else { return }
            if memory { projectMemory = file } else { projectRules = file }
            showToast("已保存 \(file.relPath)")
        } catch {
            if selectedProjectID == projectID { showToast("保存失败，已保留草稿。\(error.localizedDescription)") }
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

    @discardableResult
    public func updateAppSettings(
        agyBin: String? = nil,
        codexBin: String? = nil,
        preferredIDE: String? = nil,
        asanaEnabled: Bool? = nil,
        asanaWorkspace: String? = nil,
        githubEnabled: Bool? = nil
    ) async -> String? {
        guard let client else { return "本地服务未连接" }
        do {
            appSettings = try await client.updateAppSettings(
                agyBin: agyBin,
                codexBin: codexBin,
                preferredIDE: preferredIDE,
                asanaEnabled: asanaEnabled,
                asanaWorkspace: asanaWorkspace,
                githubEnabled: githubEnabled
            )
            if agyBin != nil || codexBin != nil {
                await refreshLocalAgents(force: true)
                await refreshQuota(force: true)
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    public func resolveGate(_ gate: HumanGate, status: GateStatus, option: String, comment: String? = nil, answers: [String: String] = [:], form: String? = nil) async {
        guard let client, gate.status == .pending,
              gates.contains(where: { $0.id == gate.id && $0.version == gate.version && $0.status == .pending }),
              resolvingGates.insert(gate.id).inserted else { return }
        defer { resolvingGates.remove(gate.id) }
        do {
            if gate.kind == .permissionApproval {
                let health = try await client.health()
                guard health.singleUseApproval == true else {
                    showToast("当前 Core 不支持单次授权，请先重启 Core")
                    return
                }
            }
            let resolved = try await client.resolveGate(gate: gate, status: status, option: option, comment: comment, answers: answers, form: form)
            mergeGates([resolved])
            showToast(resolved.decisionLabel)
            await refreshAll()
        } catch {
            showToast(error.localizedDescription)
        }
    }

    private func loadSearchHistory(target: String? = nil) {
        historyLoad?.cancel()
        let generation = roomGeneration
        historyLoad = Task {
            while hasOlderMessages && generation == roomGeneration && !Task.isCancelled {
                if loadingOlderMessages {
                    try? await Task.sleep(for: .milliseconds(40))
                    continue
                }
                let cursor = oldestLoadedSeq
                await loadOlderMessages()
                guard generation == roomGeneration, !Task.isCancelled else { return }
                if let target, transcript.contains(where: { $0.id == target }) {
                    revealMessage(target)
                    return
                }
                if cursor == oldestLoadedSeq { break }
            }
            if target != nil && !Task.isCancelled { showToast("未找到原消息，请重新搜索") }
        }
    }

    func revealMessage(_ id: String) {
        findBarOpen = false
        let findTarget: () -> ChatBlock? = {
            self.groupedBlocks.first { block in
                if case .assistant(let assistant) = block { return assistant.entryIDs.contains(id) }
                return block.id == id
            }
        }
        if let target = findTarget() {
            highlightBlock(target.id)
            return
        }
        if hasOlderMessages {
            loadSearchHistory(target: id)
            return
        }
        showToast("未找到原消息，请重新搜索")
    }

    private func highlightBlock(_ blockID: String) {
        highlightTask?.cancel()
        highlightedBlockID = blockID
        highlightTask = Task {
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            highlightedBlockID = nil
        }
    }

    public func searchWorkspace(_ query: String) async throws -> [WorkspaceSearchHit] {
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        guard let client else { throw CoreClientError(message: "本地服务未连接") }
        return try await client.search(query)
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
        await loadDocument(.artifact(name, version))
    }

    public func openWorkspaceMarkdown(_ path: String) async {
        await loadDocument(.file(path))
    }

    func retryDocument() async {
        if let readerSource { await loadDocument(readerSource) }
    }

    private func loadDocument(_ source: DocumentSource, returning: Bool = false) async {
        guard let client, let project = activeProject else { return }
        if rightPane != .document {
            readerOrigin = rightPane == .settings ? projectSettingsTab : nil
            readerStack = []
            readerFraction = 0
        } else if !returning, let previous = readerSource, previous != source {
            let sameDocument: Bool
            if case .artifact(let first, _) = previous, case .artifact(let next, _) = source {
                sameDocument = first == next
            } else {
                sameDocument = false
            }
            if !sameDocument {
                readerStack.append((previous, readerFraction))
                readerFraction = 0
            }
        }
        let id = UUID()
        readerRequestID = id
        readerSource = source
        readerError = nil
        readerLoading = true
        readerWorkspaceFile = nil
        readerArtifactName = nil
        readerArtifactVersion = nil
        readerArtifactVersions = []
        withAnimation(AppleMotion.panel) { rightPane = .document }
        defer { if readerRequestID == id { readerLoading = false } }
        do {
            switch source {
            case .artifact(let name, let version):
                readerArtifactName = name
                async let data = client.readArtifact(roomID: project.chatID, name: name, version: version)
                async let versions = client.artifactVersions(roomID: project.chatID, name: name)
                let (result, available) = try await (data, versions)
                guard readerRequestID == id else { return }
                readerArtifactVersion = result
                readerArtifactVersions = available
            case .file(let path):
                let result = try await client.workspaceFile(projectID: project.id, path: path)
                guard readerRequestID == id else { return }
                readerWorkspaceFile = result
            }
        } catch {
            if readerRequestID == id { readerError = error.localizedDescription }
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

                while !Task.isCancelled {
                    do {
                        let msg = try await task.receive()
                        guard !Task.isCancelled else { break }
                        connected = true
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
                guard !Task.isCancelled else { break }
                connected = false
                bootNote = "实时连接已断开，正在重连"
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled { await refreshAll() }
            }
        }
    }

    func handleEvent(_ frame: EventFrame) {
        if frame.seq > latestSeq {
            latestSeq = frame.seq
        }
        if frame.roomID == activeRoomID, let room = activeRoomID {
            let id = "ev-\(frame.seq)"
            if frame.type == "user_message" || frame.type == "turn_page" {
                flushPendingDelta()
                struct Boundary: Decodable {
                    let text, summary, action: String?
                    let metadata: UserMessageMeta?
                }
                if let p = try? JSONDecoder().decode(Boundary.self, from: frame.payload),
                   !transcript.contains(where: { $0.id == id }) {
                    let page = frame.type == "turn_page"
                    if let cid = p.metadata?.clientMessageID {
                        transcript.removeAll { $0.id == "optimistic-\(cid)" }
                    }
                    let label = (p.summary ?? "").isEmpty ? "翻篇 · 保留原有记忆" : "翻篇 · 已存入记忆"
                    roomLedger.markLiveWrite(id: id)
                    transcript.append(TranscriptEntry(
                        id: id, seq: frame.seq, roomID: room, author: page ? "系统" : "你",
                        role: page ? "system" : "user", text: page ? label : (p.text ?? ""),
                        entryKind: page ? "turn_page" : (p.action == "compact" ? "compact" : "message"),
                        metadata: p.metadata
                    ))
                }
            } else if frame.type == "worker_tool_activity" || frame.type == "worker_error" {
                if transcript.contains(where: { $0.id == id }) { return }
            }
        }
        switch frame.type {
        case "workspace_changed":
            Task { await refreshAll() }

        case "quota_updated":
            struct P: Decodable { let snapshot: QuotaSnapshot }
            if let p = try? JSONDecoder().decode(P.self, from: frame.payload) {
                quota = p.snapshot
            }

        case "context_usage":
            if frame.roomID == activeRoomID {
                usage = try? JSONDecoder().decode(ContextUsage.self, from: frame.payload)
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
                    flushPendingDelta()
                    relays.removeValue(forKey: p.room_id)
                    if p.room_id == activeRoomID { usage = nil }
                    if p.room_id == activeRoomID, let proj = activeProject {
                        Task { await loadRoomDetails(project: proj) }
                    }
                }
                Task { await refreshBriefing() }
            }

        case "worker_message_delta":
            guard frame.roomID == activeRoomID, frame.seq > snapshotSeq else { return }
            struct P: Decodable { let worker_id: String; let author: String; let chunk: String; let is_thought: Bool }
            guard let p = try? JSONDecoder().decode(P.self, from: frame.payload) else { return }
            enqueueMessageDelta(
                roomID: frame.roomID ?? "",
                workerID: p.worker_id,
                author: p.author,
                isThought: p.is_thought,
                seq: frame.seq,
                chunk: p.chunk
            )

        case "worker_tool_activity":
            guard frame.roomID == activeRoomID else { return }
            flushPendingDelta()
            struct P: Decodable {
                let worker_id: String
                let author: String
                let tool_call_id: String
                let label: String
                let detail: String?
                let status: String
            }
            guard let p = try? JSONDecoder().decode(P.self, from: frame.payload) else { return }
            let toolID = "ev-\(frame.seq)"
            roomLedger.markLiveWrite(id: toolID)
            transcript.append(TranscriptEntry(
                id: toolID,
                seq: frame.seq,
                roomID: frame.roomID ?? "",
                workerID: p.worker_id,
                author: p.author,
                role: "tool",
                text: p.label,
                isTool: true,
                toolCallID: p.tool_call_id,
                toolStatus: p.status,
                toolDetail: p.detail,
                entryKind: "tool"
            ))

        case "worker_error":
            if let roomID = frame.roomID { activity[roomID] = .failed }
            guard frame.roomID == activeRoomID else { return }
            flushPendingDelta()
            struct P: Decodable { let worker_id: String; let author: String; let message: String }
            if let p = try? JSONDecoder().decode(P.self, from: frame.payload) {
                let errID = "ev-\(frame.seq)"
                roomLedger.markLiveWrite(id: errID)
                transcript.append(TranscriptEntry(
                    id: errID,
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

        case "active_work_updated":
            if frame.roomID == activeRoomID { Task { await refreshActiveWork() } }
        case "task_completed":
            Task { await refreshBriefing() }

        case "user_message", "turn_page", "artifact_updated", "gate_created", "gate_resolved", "worker_turn_completed":
            if frame.type == "worker_turn_completed", frame.roomID == activeRoomID {
                flushPendingDelta()
                struct TurnEnd: Decodable { let worker_id: String }
                if let end = try? JSONDecoder().decode(TurnEnd.self, from: frame.payload) {
                    roomLedger.closeTurn(workerID: end.worker_id, seq: frame.seq)
                }
            }
            Task {
                if let proj = activeProject, frame.roomID == proj.chatID {
                    await loadRoomDetails(project: proj)
                }
                if frame.type == "gate_created" || frame.type == "gate_resolved" {
                    await refreshBriefing()
                }
                if frame.type == "worker_turn_completed" {
                    await refreshBriefing()
                    await refreshQuota(force: false)
                }
            }

        default:
            break
        }
    }

    // MARK: - Streaming Delta Coalescing (~85ms batches, 0ms first token — Alma PM-449 pattern)

    private func enqueueMessageDelta(roomID: String, workerID: String, author: String, isThought: Bool, seq: Int64, chunk: String) {
        let isFirstTokenForTurn: Bool = {
            guard pendingDelta == nil else { return false }
            guard let last = transcript.last else { return true }
            return !(last.workerID == workerID && last.role == "assistant" && last.isThought == isThought && !last.isTool && !last.isError)
        }()

        if let cur = pendingDelta,
           cur.roomID == roomID, cur.workerID == workerID, cur.isThought == isThought {
            guard seq > cur.seq else { return }
            pendingDelta = (roomID, workerID, author, isThought, cur.first, seq, cur.text + chunk)
        } else {
            flushPendingDelta()
            pendingDelta = (roomID, workerID, author, isThought, seq, seq, chunk)
        }

        if isFirstTokenForTurn {
            flushPendingDelta()
            return
        }

        if deltaFlushTask == nil {
            deltaFlushTask = Task {
                try? await Task.sleep(for: .milliseconds(85))
                guard !Task.isCancelled else { return }
                flushPendingDelta()
            }
        }
    }

    private func flushPendingDelta() {
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        guard let delta = pendingDelta else { return }
        pendingDelta = nil
        guard delta.roomID == activeRoomID else { return }

        let entry = TranscriptEntry(
            id: "ev-\(delta.first)", seq: delta.seq, roomID: delta.roomID, workerID: delta.workerID,
            author: delta.author, role: "assistant", text: delta.text, isThought: delta.isThought, entryKind: "message"
        )
        roomLedger.append(entry, to: &transcript)
    }

    private func clearPendingDelta() {
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        pendingDelta = nil
    }
}
