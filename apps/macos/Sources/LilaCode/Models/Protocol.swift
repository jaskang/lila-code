import Foundation

public enum RuntimeKind: String, Codable, Sendable, CaseIterable {
    case agy
    case codex
}

public enum AccessLevel: String, Codable, Sendable {
    case readOnly = "read-only"
    case workspace = "workspace"
    case full = "full"
}

public enum WorkerStatus: String, Codable, Sendable {
    case starting
    case idle
    case running
    case waitingApproval = "waiting_approval"
    case completed
    case failed
    case closed
}

public enum GateKind: String, Codable, Sendable {
    case humanReview = "human_review"
    case permissionApproval = "permission_approval"
}

public enum GateStatus: String, Codable, Sendable {
    case pending
    case approved
    case revisionRequested = "revision_requested"
    case rejected
    case cancelled
}

public struct HealthResponse: Codable, Sendable {
    public let status: String
    public let version: String
    public let latestSeq: Int64
    public let activeWorkers: Int
    public var activeTasks: Int? = nil
    public let singleUseApproval: Bool?
    public var executionOptions: Bool? = nil
    public var idempotentSend: Bool? = nil
    public var briefing: Bool? = nil
    public var activeWork: Bool? = nil
    public var pagedTranscript: Bool? = nil
    public var startedAtUnix: Int64? = nil

    enum CodingKeys: String, CodingKey {
        case status, version, briefing
        case latestSeq = "latest_seq"
        case activeWorkers = "active_workers"
        case activeTasks = "active_tasks"
        case executionOptions = "execution_options"
        case singleUseApproval = "single_use_approval"
        case idempotentSend = "idempotent_send"
        case activeWork = "active_work"
        case pagedTranscript = "paged_transcript"
        case startedAtUnix = "started_at_unix"
    }
}

public struct Project: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let name: String
    public let rootPath: String
    public let chatID: String
    public let overview: Bool
    public let managed: Bool
    public let isGitRepo: Bool
    public let branch: String?
    public let asanaProject: String?
    public let preferredIDE: String?

    enum CodingKeys: String, CodingKey {
        case id, name, overview, managed, branch
        case rootPath = "root_path"
        case chatID = "chat_id"
        case isGitRepo = "is_git_repo"
        case asanaProject = "asana_project"
        case preferredIDE = "preferred_ide"
    }
}

public struct MemberModel: Codable, Sendable, Equatable {
    public let runtime: RuntimeKind
    public let model: String
    public let effort: String?
    public let serviceTier: String?

    enum CodingKeys: String, CodingKey {
        case runtime, model, effort
        case serviceTier = "service_tier"
    }
}

public struct Member: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let name: String
    public let roleLabel: String
    public let prompt: String
    public let lead: Bool
    public let maxAccess: AccessLevel
    public let avatarColor: String
    public let model: MemberModel?
    public let revision: Int64

    enum CodingKeys: String, CodingKey {
        case id, name, prompt, lead, model, revision
        case roleLabel = "role_label"
        case maxAccess = "max_access"
        case avatarColor = "avatar_color"
    }
}

public struct MessageQuote: Codable, Sendable, Equatable {
    public let messageID: String?
    public let author: String
    public let excerpt: String

    public init(messageID: String? = nil, author: String, excerpt: String) {
        self.messageID = messageID
        self.author = author
        self.excerpt = excerpt
    }

    enum CodingKeys: String, CodingKey {
        case author, excerpt
        case messageID = "message_id"
    }
}

public struct UserMessageMeta: Codable, Sendable, Equatable {
    public let quote: MessageQuote?
    public let references: [String]?
    public let attachments: [String]?
    public var attachmentNames: [String]? = nil
    // Only a locally composed draft can supply file URLs. Omitted from CodingKeys.
    var localAttachmentFiles: [URL] = []
    public var clientMessageID: String? = nil

    public init(
        quote: MessageQuote? = nil,
        references: [String]? = nil,
        attachments: [String]? = nil,
        attachmentNames: [String]? = nil,
        localAttachmentFiles: [URL] = [],
        clientMessageID: String? = nil
    ) {
        self.quote = quote
        self.references = references
        self.attachments = attachments
        self.attachmentNames = attachmentNames
        self.localAttachmentFiles = localAttachmentFiles
        self.clientMessageID = clientMessageID
    }

    enum CodingKeys: String, CodingKey {
        case quote, references, attachments
        case attachmentNames = "attachment_names"
        case clientMessageID = "client_message_id"
    }
}

public struct ClientMessageReceipt: Codable, Sendable, Equatable {
    public let ok: Bool
    public let accepted: Bool?
    public let duplicate: Bool?
    public let roomID: String?
    public let clientMessageID: String?
    public let eventID: String?
    public let seq: Int64?

    public var isAccepted: Bool { ok && accepted == true }

    enum CodingKeys: String, CodingKey {
        case ok, accepted, duplicate, seq
        case roomID = "room_id"
        case clientMessageID = "client_message_id"
        case eventID = "event_id"
    }
}

public struct TranscriptEntry: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public var seq: Int64
    // The event ID is stable across appends. seq is the most recent applied event.
    public var firstSeq: Int64 {
        if id.hasPrefix("ev-"), let value = Int64(id.dropFirst(3)) { return value }
        return seq
    }
    public let roomID: String
    public let workerID: String?
    public let author: String
    public let role: String
    public var text: String
    public let isThought: Bool
    public let isTool: Bool
    public let isError: Bool
    public let toolCallID: String?
    public let toolStatus: String?
    public let toolDetail: String?
    public let entryKind: String?
    public var topic: String? = nil
    public let metadata: UserMessageMeta?

    public init(
        id: String,
        seq: Int64,
        roomID: String,
        workerID: String? = nil,
        author: String,
        role: String,
        text: String,
        isThought: Bool = false,
        isTool: Bool = false,
        isError: Bool = false,
        toolCallID: String? = nil,
        toolStatus: String? = nil,
        toolDetail: String? = nil,
        entryKind: String? = nil,
        metadata: UserMessageMeta? = nil
    ) {
        self.id = id
        self.seq = seq
        self.roomID = roomID
        self.workerID = workerID
        self.author = author
        self.role = role
        self.text = text
        self.isThought = isThought
        self.isTool = isTool
        self.isError = isError
        self.toolCallID = toolCallID
        self.toolStatus = toolStatus
        self.toolDetail = toolDetail
        self.entryKind = entryKind
        self.metadata = metadata
    }

    enum CodingKeys: String, CodingKey {
        case id, seq, author, role, text, metadata, topic
        case roomID = "room_id"
        case workerID = "worker_id"
        case isThought = "is_thought"
        case isTool = "is_tool"
        case isError = "is_error"
        case toolCallID = "tool_call_id"
        case toolStatus = "tool_status"
        case toolDetail = "tool_detail"
        case entryKind = "entry_kind"
    }
}

public struct ArtifactSummary: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let roomID: String
    public let name: String
    public let latestVersion: Int64
    public let latestAuthor: String

    enum CodingKeys: String, CodingKey {
        case id, name
        case roomID = "room_id"
        case latestVersion = "latest_version"
        case latestAuthor = "latest_author"
    }
}

public struct ArtifactVersion: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let artifactID: String
    public let name: String
    public let version: Int64
    public let content: String
    public let author: String
    public let changeSummary: String?

    enum CodingKeys: String, CodingKey {
        case id, name, version, content, author
        case artifactID = "artifact_id"
        case changeSummary = "change_summary"
    }
}

public struct ArtifactVersionSummary: Codable, Sendable, Identifiable, Equatable {
    public var id: Int64 { version }
    public let version: Int64
    public let author: String
    public let changeSummary: String?

    enum CodingKeys: String, CodingKey {
        case version, author
        case changeSummary = "change_summary"
    }
}

public struct HumanGate: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let roomID: String
    public let workerID: String?
    public let kind: GateKind
    public let title: String
    public let summary: String
    public let artifactRefs: [String]
    public let options: [String]
    public let status: GateStatus
    public let decisionOption: String?
    public let decisionComment: String?
    public var metadata: GateForm? = nil
    public let version: Int64

    enum CodingKeys: String, CodingKey {
        case id, kind, title, summary, options, status, version, metadata
        case roomID = "room_id"
        case workerID = "worker_id"
        case artifactRefs = "artifact_refs"
        case decisionOption = "decision_option"
        case decisionComment = "decision_comment"
    }
}

public struct RelayProgress: Codable, Sendable, Equatable {
    public var runtime: RuntimeKind? = nil
    public var model: String? = nil
    public var effort: String? = nil
    public var serviceTier: String? = nil
    public var stage: String? = nil
    public let memberName: String
    public let workerID: String?

    enum CodingKeys: String, CodingKey {
        case runtime, model, effort, stage
        case serviceTier = "service_tier"
        case memberName = "member_name"
        case workerID = "worker_id"
    }
}

public struct WorkspaceSnapshot: Codable, Sendable {
    public let projects: [Project]
    public let members: [Member]
    public let activity: [String: WorkerStatus]
    public let relays: [String: RelayProgress]
    public let pendingGates: [HumanGate]

    enum CodingKeys: String, CodingKey {
        case projects, members, activity, relays
        case pendingGates = "pending_gates"
    }
}

public struct BriefingAttentionItem: Codable, Sendable, Identifiable, Equatable {
    public var id: String { gate.id }
    public let gate: HumanGate
    public let projectID: String
    public let projectName: String
    public let memberName: String?

    enum CodingKeys: String, CodingKey {
        case gate
        case projectID = "project_id"
        case projectName = "project_name"
        case memberName = "member_name"
    }
}

public struct BriefingWorkingItem: Codable, Sendable, Identifiable, Equatable {
    public var id: String { roomID }
    public let projectID: String
    public let projectName: String
    public let roomID: String
    public let progress: RelayProgress

    enum CodingKeys: String, CodingKey {
        case progress
        case projectID = "project_id"
        case projectName = "project_name"
        case roomID = "room_id"
    }
}

public struct BriefingCompletedItem: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let projectID: String
    public let projectName: String
    public let roomID: String
    public let memberName: String
    public let summary: String
    public let status: String?
    public let completedAt: String?

    enum CodingKeys: String, CodingKey {
        case id, summary, status
        case projectID = "project_id"
        case projectName = "project_name"
        case roomID = "room_id"
        case memberName = "member_name"
        case completedAt = "completed_at"
    }
}

public struct WorkspaceBriefing: Codable, Sendable, Equatable {
    public let needsYou: [BriefingAttentionItem]
    public let working: [BriefingWorkingItem]
    public let completed: [BriefingCompletedItem]
    public let updatedAt: String?

    public static let empty = WorkspaceBriefing(needsYou: [], working: [], completed: [], updatedAt: nil)

    enum CodingKeys: String, CodingKey {
        case working, completed
        case needsYou = "needs_you"
        case updatedAt = "updated_at"
    }
}

public enum ReceiptStatus: String, Codable, Sendable, Equatable {
    case verified
    case failed
    case unknown
}

public struct DeliveryReceipt: Codable, Sendable, Identifiable, Equatable {
    public var id: String { "\(kind):\(label):\(status.rawValue)" }
    public let status: ReceiptStatus
    public let kind: String
    public let label: String
    public let detail: String?
    public let recordedAt: String?

    enum CodingKeys: String, CodingKey {
        case status, kind, label, detail
        case recordedAt = "recorded_at"
    }
}

public struct ActiveWorkState: Codable, Sendable, Equatable {
    public let roomID: String
    public let originalRequest: String
    public let status: String
    public let done: [String]?
    public let inProgress: String?
    public let notDone: [String]?
    public let waitingOn: String?
    public let nextAction: String?
    public let hardFacts: [String]?
    public let receipts: [DeliveryReceipt]?
    public let lastMember: String?
    public let updatedAt: String?

    public var hasContent: Bool {
        !originalRequest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !(receipts ?? []).isEmpty
            || !(done ?? []).isEmpty
    }

    enum CodingKeys: String, CodingKey {
        case status, done, receipts
        case roomID = "room_id"
        case originalRequest = "original_request"
        case inProgress = "in_progress"
        case notDone = "not_done"
        case waitingOn = "waiting_on"
        case nextAction = "next_action"
        case hardFacts = "hard_facts"
        case lastMember = "last_member"
        case updatedAt = "updated_at"
    }
}

public struct TranscriptPage: Codable, Sendable, Equatable {
    public let entries: [TranscriptEntry]
    public let hasMore: Bool
    public let oldestSeq: Int64
    public let totalCount: Int

    enum CodingKeys: String, CodingKey {
        case entries
        case hasMore = "has_more"
        case oldestSeq = "oldest_seq"
        case totalCount = "total_count"
    }
}

/// Orders sidebar projects by attention tier (Needs You -> Working -> Settled)
/// while pinning the currently viewed project at its previous visual slot so rows
/// never jump out from under the user's cursor while reading (Alma anti-jump pattern).
public enum AttentionProjectOrderer {
    public static func ordered(
        projects: [Project],
        pendingRoomIDs: Set<String>,
        runningRoomIDs: Set<String>,
        selectedProjectID: String?,
        previousOrder: [String]
    ) -> [Project] {
        guard projects.count > 1 else { return projects }

        func tier(for project: Project) -> Int {
            if pendingRoomIDs.contains(project.chatID) { return 0 }
            if runningRoomIDs.contains(project.chatID) { return 1 }
            return 2
        }

        let baseRank = Dictionary(uniqueKeysWithValues: projects.enumerated().map { ($0.element.id, $0.offset) })
        let sortByAttention: ([Project]) -> [Project] = { list in
            list.sorted { lhs, rhs in
                let lt = tier(for: lhs)
                let rt = tier(for: rhs)
                if lt != rt { return lt < rt }
                return (baseRank[lhs.id] ?? 0) < (baseRank[rhs.id] ?? 0)
            }
        }

        if let selectedID = selectedProjectID,
           let pinnedIndex = previousOrder.firstIndex(of: selectedID),
           let selectedProject = projects.first(where: { $0.id == selectedID }) {
            var others = sortByAttention(projects.filter { $0.id != selectedID })
            let clamped = min(max(0, pinnedIndex), others.count)
            others.insert(selectedProject, at: clamped)
            return others
        }

        return sortByAttention(projects)
    }
}

public struct ProjectFileResponse: Codable, Sendable, Equatable {
    public let projectID: String
    public let relPath: String
    public let absPath: String
    public let exists: Bool
    public let content: String

    enum CodingKeys: String, CodingKey {
        case exists, content
        case projectID = "project_id"
        case relPath = "rel_path"
        case absPath = "abs_path"
    }
}

public struct AppSettingsResponse: Codable, Sendable, Equatable {
    public let agyBin: String
    public let codexBin: String
    public let dataDir: String
    public let preferredIDE: String
    public let defaultModel: String
    public let defaultRuntime: String
    public let asanaEnabled: Bool
    public let asanaWorkspace: String
    public let githubEnabled: Bool

    enum CodingKeys: String, CodingKey {
        case agyBin = "agy_bin"
        case codexBin = "codex_bin"
        case dataDir = "data_dir"
        case preferredIDE = "preferred_ide"
        case defaultModel = "default_model"
        case defaultRuntime = "default_runtime"
        case asanaEnabled = "asana_enabled"
        case asanaWorkspace = "asana_workspace"
        case githubEnabled = "github_enabled"
    }
}

public struct LocalAgentModel: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let displayName: String
    public let description: String?
    public let supportedEfforts: [String]?
    public let defaultEffort: String?
    public var serviceTiers: [String]? = nil
    public var isDefault: Bool? = nil

    enum CodingKeys: String, CodingKey {
        case id, description
        case displayName = "display_name"
        case supportedEfforts = "supported_efforts"
        case isDefault = "is_default"
        case serviceTiers = "service_tiers"
        case defaultEffort = "default_effort"
    }
}

public struct LocalAgentStatus: Codable, Sendable, Identifiable, Equatable {
    public var id: String { runtime.rawValue }
    var readiness: String { available ? "已就绪" : installed ? "待登录" : "未安装" }
    public let runtime: RuntimeKind
    public let displayName: String
    public let binaryPath: String
    public let installed: Bool
    public let available: Bool
    public let version: String?
    public let planLabel: String?
    public let models: [LocalAgentModel]
    public let installHint: String
    public let error: String?

    enum CodingKeys: String, CodingKey {
        case runtime, installed, available, version, models, error
        case displayName = "display_name"
        case binaryPath = "binary_path"
        case planLabel = "plan_label"
        case installHint = "install_hint"
    }
}

public struct QuotaBucket: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let label: String
    public let window: String
    public let remainingFraction: Double
    public let resetTime: String?

    enum CodingKeys: String, CodingKey {
        case id, label, window
        case remainingFraction = "remaining_fraction"
        case resetTime = "reset_time"
    }
}

public struct QuotaGroup: Codable, Sendable, Equatable {
    public let name: String
    public let description: String?
    public let buckets: [QuotaBucket]
}

public struct RuntimeQuota: Codable, Sendable, Equatable {
    public let runtime: RuntimeKind
    public let available: Bool
    public let planLabel: String?
    public let groups: [QuotaGroup]
    public let error: String?

    enum CodingKeys: String, CodingKey {
        case runtime, available, groups, error
        case planLabel = "plan_label"
    }
}

public struct QuotaSnapshot: Codable, Sendable, Equatable {
    public let agy: RuntimeQuota
    public let codex: RuntimeQuota
}

public struct RepoFileEntry: Codable, Sendable, Identifiable, Equatable {
    public var id: String { path }
    public let path: String
    public let name: String
    public let dir: String
}

public struct WorkspaceSearchHit: Codable, Sendable, Identifiable, Equatable {
    public var id: String { "\(kind):\(roomID):\(messageID ?? artifactName ?? title)" }
    public let messageID: String?
    public let kind: String
    public let roomID: String
    public let projectID: String
    public let projectName: String
    public let title: String
    public let snippet: String
    public let artifactName: String?

    enum CodingKeys: String, CodingKey {
        case kind, title, snippet
        case messageID = "message_id"
        case roomID = "room_id"
        case projectID = "project_id"
        case projectName = "project_name"
        case artifactName = "artifact_name"
    }
}

// MARK: - Grouped Conversation Model (1 Turn = 1 AI Message, Deduplicated Tool Steps)

public struct ToolStep: Sendable, Identifiable, Equatable {
    public let id: String
    public let label: String
    public let detail: String?
    public let status: StepStatus

    public enum StepStatus: String, Sendable, Equatable {
        case running
        case done
        case error
    }
}

public enum ChatBlock: Sendable, Identifiable, Equatable {
    case user(TranscriptEntry)
    case assistant(AssistantBlock)
    case turnPage(id: String, label: String)

    public var id: String {
        switch self {
        case .user(let e): e.id
        case .assistant(let b): b.id
        case .turnPage(let id, _): id
        }
    }
}

public struct AssistantBlock: Sendable, Identifiable, Equatable {
    public let id: String
    public let workerID: String?
    public let author: String
    public var steps: [ToolStep]
    public var markdown: String
    public var hasError: Bool
    public var entryIDs: [String] = []
    public var configuration: String?
}

public enum ConversationGrouper {
    /// Groups all consecutive tool calls, errors, and prose from the same worker
    /// into ONE single AI message, deduplicating `running -> done` tool steps by callID.
    public static func group(_ entries: [TranscriptEntry]) -> [ChatBlock] {
        var blocks: [ChatBlock] = []
        var current: AssistantBlock?
        var stepIndexByKey: [String: Int] = [:]

        func flush() {
            if let cur = current {
                blocks.append(.assistant(cur))
                current = nil
                stepIndexByKey.removeAll()
            }
        }

        for e in entries {
            if e.isThought { continue }
            if e.entryKind == "turn_page" {
                flush()
                let label = e.text.trimmingCharacters(in: .whitespacesAndNewlines)
                blocks.append(.turnPage(id: e.id, label: label.isEmpty ? "翻篇 · 保留原有记忆" : label))
                continue
            }

            if e.role == "user" {
                flush()
                blocks.append(.user(e))
                continue
            }

            if current == nil || current?.workerID != e.workerID || current?.author != e.author {
                flush()
                current = AssistantBlock(
                    id: e.id,
                    workerID: e.workerID,
                    author: e.author.isEmpty ? "Lila" : e.author,
                    steps: [],
                    markdown: "",
                    hasError: false
                )
            }

            current?.entryIDs.append(e.id)
            if e.isTool, e.text == "执行配置", e.toolCallID?.hasPrefix("run-") == true {
                current?.configuration = e.toolDetail
                continue
            }
            if e.isTool {
                let key = (e.toolCallID?.isEmpty == false ? e.toolCallID! : e.text)
                let status: ToolStep.StepStatus = switch (e.toolStatus ?? "").lowercased() {
                case "running", "in_progress", "pending": .running
                case "error", "failed": .error
                default: .done
                }
                let step = ToolStep(id: key, label: e.text, detail: e.toolDetail, status: status)
                if let idx = stepIndexByKey[key] {
                    current?.steps[idx] = step
                } else {
                    stepIndexByKey[key] = current?.steps.count ?? 0
                    current?.steps.append(step)
                }
            } else if e.isError {
                current?.hasError = true
                let step = ToolStep(id: e.id, label: e.text, detail: nil, status: .error)
                current?.steps.append(step)
            } else {
                let trimmed = e.text
                if !trimmed.isEmpty {
                    if current?.markdown.isEmpty == true {
                        current?.markdown = trimmed
                    } else {
                        current?.markdown += "\n\n" + trimmed
                    }
                }
            }
        }
        flush()
        return blocks
    }
}
