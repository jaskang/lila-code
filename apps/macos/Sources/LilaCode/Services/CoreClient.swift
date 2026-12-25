import Foundation
import UniformTypeIdentifiers

public struct CoreClientError: LocalizedError, Sendable {
    public let message: String
    public var errorDescription: String? { message }
}

public struct EventFrame: Decodable, Sendable {
    public let seq: Int64
    public let roomID: String?
    public let type: String
    public let payload: Data

    enum CodingKeys: String, CodingKey {
        case seq, type, payload
        case roomID = "room_id"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seq = try c.decode(Int64.self, forKey: .seq)
        roomID = try c.decodeIfPresent(String.self, forKey: .roomID)
        type = try c.decode(String.self, forKey: .type)
        // Re-encode dynamic JSON payload as Data for typed per-event decoding
        if let rawObj = try? c.decode(AnyCodableJSON.self, forKey: .payload) {
            payload = (try? JSONEncoder().encode(rawObj)) ?? Data()
        } else {
            payload = Data()
        }
    }
}

private enum AnyCodableJSON: Codable {
    case object([String: AnyCodableJSON])
    case array([AnyCodableJSON])
    case string(String)
    case number(Double)
    case bool(Bool)
    case null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([AnyCodableJSON].self) { self = .array(a) }
        else if let o = try? c.decode([String: AnyCodableJSON].self) { self = .object(o) }
        else { self = .null }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }
}

/// Pure async/await HTTP + WebSocket client for the local Go `lila-core` daemon.
public final class CoreClient: Sendable {
    private let baseURL: URL
    private let token: String
    private let session: URLSession

    public init(baseURL: URL = CoreDaemon.baseURL, token: String) {
        self.baseURL = baseURL
        self.token = token
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        self.session = URLSession(configuration: cfg)
    }

    init(baseURL: URL, token: String, session: URLSession) {
        self.baseURL = baseURL
        self.token = token
        self.session = session
    }

    private func request<T: Decodable>(
        _ path: String,
        method: String = "GET",
        queryItems: [URLQueryItem] = [],
        body: (any Encodable)? = nil
    ) async throws -> T {
        let data = try await responseData(path, method: method, queryItems: queryItems, body: body)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func attachmentData(id: UUID) async throws -> Data {
        try await responseData("v1/attachments/\(id.uuidString.lowercased())", method: "GET", queryItems: [], body: nil)
    }

    private func responseData(
        _ path: String, method: String, queryItems: [URLQueryItem], body: (any Encodable)?
    ) async throws -> Data {
        var comps = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !queryItems.isEmpty {
            comps.queryItems = queryItems
        }
        var req = URLRequest(url: comps.url!)
        req.httpMethod = method
        if !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(AnyEncodableBox(body))
        }

        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            if let errObj = try? JSONDecoder().decode([String: String].self, from: data),
               let msg = errObj["error"], !msg.isEmpty {
                throw CoreClientError(message: msg)
            }
            let raw = String(data: data, encoding: .utf8) ?? "HTTP \(code)"
            throw CoreClientError(message: raw)
        }
        return data
    }

    func shutdownIfIdle(dataDir: String, started: Int64) async throws {
        struct Identity: Encodable { let data_dir: String; let started_at_unix: Int64 }
        struct Result: Decodable { let ok: Bool }
        let _: Result = try await request("v1/idle-shutdown", method: "POST",
                                          body: Identity(data_dir: dataDir, started_at_unix: started))
    }

    public func health() async throws -> HealthResponse {
        try await request("health")
    }

    public func workspace() async throws -> WorkspaceSnapshot {
        try await request("v1/workspace")
    }

    public func briefing() async throws -> WorkspaceBriefing {
        try await request("v1/briefing")
    }

    public func search(_ query: String) async throws -> [WorkspaceSearchHit] {
        try await request("v1/workspace/search", queryItems: [URLQueryItem(name: "q", value: query)])
    }

    public func addProject(name: String? = nil, rootPath: String? = nil, createIfMissing: Bool = false) async throws -> Project {
        struct Body: Encodable {
            let name: String?
            let root_path: String?
            let create_if_missing: Bool
        }
        return try await request("v1/workspace/projects", method: "POST", body: Body(name: name, root_path: rootPath, create_if_missing: createIfMissing))
    }

    public func renameProject(id: String, name: String) async throws -> Project {
        try await request("v1/projects/\(id)", method: "PATCH", body: ["name": name])
    }

    public func deleteProject(id: String) async throws {
        let _: [String: String] = try await request("v1/projects/\(id)", method: "DELETE")
    }

    public func projectMemory(projectID: String) async throws -> ProjectFileResponse {
        try await request("v1/projects/\(projectID)/memory")
    }

    public func saveProjectMemory(projectID: String, content: String) async throws -> ProjectFileResponse {
        try await request("v1/projects/\(projectID)/memory", method: "PUT", body: ["content": content])
    }

    public func projectRules(projectID: String) async throws -> ProjectFileResponse {
        try await request("v1/projects/\(projectID)/rules")
    }

    public func saveProjectRules(projectID: String, content: String) async throws -> ProjectFileResponse {
        try await request("v1/projects/\(projectID)/rules", method: "PUT", body: ["content": content])
    }

    public func workspaceFile(projectID: String, path: String) async throws -> ProjectFileResponse {
        try await request("v1/projects/\(projectID)/file", queryItems: [URLQueryItem(name: "path", value: path)])
    }

    public func updateProjectSettings(projectID: String, name: String? = nil, asanaProject: String? = nil, preferredIDE: String? = nil) async throws {
        struct Body: Encodable {
            let name: String?
            let asana_project: String?
            let preferred_ide: String?
        }
        struct Resp: Decodable { let project_id: String }
        let _: Resp = try await request(
            "v1/projects/\(projectID)/settings",
            method: "PUT",
            body: Body(name: name, asana_project: asanaProject, preferred_ide: preferredIDE)
        )
    }

    public func transcript(roomID: String) async throws -> [TranscriptEntry] {
        try await request("v1/rooms/\(roomID)/transcript")
    }

    public func transcriptPage(roomID: String, limit: Int = 120, beforeSeq: Int64 = 0) async throws -> TranscriptPage {
        var q = [
            URLQueryItem(name: "paged", value: "1"),
            URLQueryItem(name: "limit", value: String(limit)),
        ]
        if beforeSeq > 0 {
            q.append(URLQueryItem(name: "before_seq", value: String(beforeSeq)))
        }
        return try await request("v1/rooms/\(roomID)/transcript", queryItems: q)
    }

    public func activeWork(roomID: String, topic: String = "") async throws -> ActiveWorkState {
        try await request("v1/rooms/\(roomID)/active-work", queryItems: [.init(name: "topic", value: topic)])
    }

    public func clearActiveWork(roomID: String, topic: String = "") async throws {
        struct Resp: Decodable { let ok: Bool }
        let _: Resp = try await request("v1/rooms/\(roomID)/active-work", method: "DELETE", queryItems: [.init(name: "topic", value: topic)])
    }

    @concurrent
    func uploadAttachment(roomID: String, file: URL) async throws -> String {
        struct Body: Encodable { let name: String; let mime: String; let data_base64: String }
        struct Response: Decodable { let id: String }
        let info = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .contentTypeKey])
        guard info.isRegularFile == true, let size = info.fileSize, (1...15 * 1024 * 1024).contains(size) else {
            throw CoreClientError(message: "\(file.lastPathComponent) 为空或超过 15 MB")
        }
        let data = try Data(contentsOf: file, options: .mappedIfSafe)
        let body = Body(name: file.lastPathComponent, mime: info.contentType?.preferredMIMEType ?? "application/octet-stream",
                        data_base64: data.base64EncodedString())
        let response: Response = try await request("v1/rooms/\(roomID)/attachments", method: "POST", body: body)
        return response.id
    }

    func threads(roomID: String) async throws -> [TaskThread] {
        try await request("v1/rooms/\(roomID)/threads")
    }

    func catalog(roomID: String) async throws -> ToolCatalog {
        try await request("v1/rooms/\(roomID)/catalog")
    }

    func worktree(roomID: String) async throws -> Project {
        try await request("v1/rooms/\(roomID)/worktree", method: "POST", body: [String: String]())
    }

    @discardableResult
    func sendChat(
        roomID: String,
        text: String,
        clientMessageID: String? = nil,
        memberID: String? = nil,
        references: [String] = [],
        attachments: [String] = [],
        quote: MessageQuote? = nil,
        steer: Bool = false,
        options: ExecutionOptions = ExecutionOptions()
    ) async throws -> ClientMessageReceipt {
        struct Body: Encodable {
            let text: String
            let client_message_id: String?
            let member_id: String?
            let references: [String]
            let attachments: [String]
            let quote: MessageQuote?
            let steer: Bool
            let runtime: RuntimeKind?
            let model, effort, service_tier, topic_id, context_action, fork_from, workflow, skill: String
        }
        return try await request(
            "v1/rooms/\(roomID)/chat",
            method: "POST",
            body: Body(
                text: text,
                client_message_id: clientMessageID,
                member_id: memberID,
                references: references,
                attachments: attachments,
                quote: quote,
                steer: steer,
                runtime: options.runtime,
                model: options.model,
                effort: options.effort,
                service_tier: options.tier,
                topic_id: options.topic,
                context_action: options.action,
                fork_from: options.source,
                workflow: options.workflow,
                skill: options.skill
            )
        )
    }

    func clientReceipt(roomID: String, clientMessageID: String) async throws -> ClientMessageReceipt {
        let encoded = clientMessageID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? clientMessageID
        return try await request("v1/rooms/\(roomID)/receipts/\(encoded)")
    }

    public func stopChat(roomID: String) async throws {
        struct Resp: Decodable { let ok: Bool }
        let _: Resp = try await request("v1/rooms/\(roomID)/chat", method: "DELETE")
    }

    public func turnPage(roomID: String, memoryNote: String? = nil) async throws {
        struct Body: Encodable { let memory_note: String? }
        struct Resp: Decodable { let ok: Bool }
        let _: Resp = try await request("v1/rooms/\(roomID)/turn-page", method: "POST", body: Body(memory_note: memoryNote))
    }

    public func roomFiles(roomID: String, query: String = "") async throws -> [RepoFileEntry] {
        try await request("v1/rooms/\(roomID)/files", queryItems: [URLQueryItem(name: "q", value: query)])
    }

    public func artifacts(roomID: String) async throws -> [ArtifactSummary] {
        try await request("v1/rooms/\(roomID)/artifacts")
    }

    public func artifactVersions(roomID: String, name: String) async throws -> [ArtifactVersionSummary] {
        return try await request("v1/rooms/\(roomID)/artifacts/\(name)/versions")
    }

    public func readArtifact(roomID: String, name: String, version: Int64? = nil) async throws -> ArtifactVersion {
        let q = version.map { [URLQueryItem(name: "version", value: String($0))] } ?? []
        return try await request("v1/rooms/\(roomID)/artifacts/\(name)", queryItems: q)
    }

    public func gates(roomID: String? = nil, pendingOnly: Bool = false) async throws -> [HumanGate] {
        var q = [URLQueryItem(name: "pending_only", value: pendingOnly ? "true" : "false")]
        if let roomID { q.append(URLQueryItem(name: "room_id", value: roomID)) }
        return try await request("v1/gates", queryItems: q)
    }

    public func resolveGate(gate: HumanGate, status: GateStatus, option: String, comment: String? = nil, answers: [String: String] = [:], form: String? = nil) async throws -> HumanGate {
        let content = try form.map { try JSONDecoder().decode([String: AnyCodableJSON].self, from: Data($0.utf8)) }
        struct Body: Encodable {
            let expected_version: Int64
            let status: GateStatus
            let decision_option: String
            let decision_comment: String?
            let answers: [String: String]
            let content: [String: AnyCodableJSON]?
        }
        return try await request(
            "v1/gates/\(gate.id)/resolve",
            method: "POST",
            body: Body(expected_version: gate.version, status: status, decision_option: option, decision_comment: comment, answers: answers, content: content)
        )
    }

    public func localAgents(refresh: Bool = false) async throws -> [LocalAgentStatus] {
        try await request("v1/local-agents", queryItems: refresh ? [URLQueryItem(name: "refresh", value: "true")] : [])
    }

    public func quota(refresh: Bool = false) async throws -> QuotaSnapshot {
        try await request("v1/quota", queryItems: refresh ? [URLQueryItem(name: "refresh", value: "true")] : [])
    }

    public func appSettings() async throws -> AppSettingsResponse {
        try await request("v1/settings/app")
    }

    public func updateAppSettings(
        agyBin: String? = nil,
        codexBin: String? = nil,
        preferredIDE: String? = nil,
        asanaEnabled: Bool? = nil,
        asanaWorkspace: String? = nil,
        githubEnabled: Bool? = nil
    ) async throws -> AppSettingsResponse {
        struct Body: Encodable {
            let agy_bin: String?
            let codex_bin: String?
            let preferred_ide: String?
            let asana_enabled: Bool?
            let asana_workspace: String?
            let github_enabled: Bool?
        }
        return try await request(
            "v1/settings/app",
            method: "PUT",
            body: Body(
                agy_bin: agyBin,
                codex_bin: codexBin,
                preferred_ide: preferredIDE,
                asana_enabled: asanaEnabled,
                asana_workspace: asanaWorkspace,
                github_enabled: githubEnabled
            )
        )
    }

    public func webSocketURL(afterSeq: Int64) -> URL {
        var comps = URLComponents(url: baseURL.appendingPathComponent("v1/ws"), resolvingAgainstBaseURL: false)!
        comps.scheme = "ws"
        comps.queryItems = [
            URLQueryItem(name: "after_seq", value: String(afterSeq)),
            URLQueryItem(name: "token", value: token),
        ]
        return comps.url!
    }
}

private struct AnyEncodableBox: Encodable {
    let value: any Encodable
    init(_ value: any Encodable) { self.value = value }
    func encode(to encoder: Encoder) throws {
        try value.encode(to: encoder)
    }
}
