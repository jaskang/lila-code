import Foundation
import Testing
@testable import LilaCode

// Opt-in only. Point this at an isolated Core with an empty data directory.
@Test(.enabled(if: ProcessInfo.processInfo.environment["LILA_SMOKE_URL"] != nil))
func isolatedCoreRoundTrip() async throws {
    let env = ProcessInfo.processInfo.environment
    let address = try #require(env["LILA_SMOKE_URL"])
    let url = try #require(URL(string: address))
    let token = try #require(env["LILA_SMOKE_TOKEN"])
    try #require(url.host == "127.0.0.1" && url.port != 47910 && !token.isEmpty)
    let client = CoreClient(baseURL: url, token: token)
    let health = try await client.health()
    try #require(health.executionOptions == true && health.latestSeq == 0)
    let p = try await client.addProject(name: "Swift smoke")
    // Exercise the user-facing file and project boundaries against this isolated Core.
    let renamed = try await client.renameProject(id: p.id, name: "UI 验证")
    #expect(renamed.name == "UI 验证" && renamed.rootPath == p.rootPath)
    let emptyRules = try await client.projectRules(projectID: p.id)
    #expect(emptyRules.content.isEmpty)
    let local = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".md")
    defer { try? FileManager.default.removeItem(at: local) }
    let bytes = Data("普通附件与图片分开显示".utf8)
    try bytes.write(to: local)
    let rawID = try await client.uploadAttachment(roomID: p.chatID, file: local)
    let meta = UserMessageMeta(attachments: [rawID], attachmentNames: [local.lastPathComponent])
    let fileID = try #require(meta.downloadID(at: 0))
    let downloaded = try await client.attachmentData(id: fileID)
    #expect(downloaded == bytes)
    #expect(meta.gallery.isEmpty)
    let catalog = try await client.catalog(roomID: p.chatID)
    print("Enabled skills", catalog.Skills.count, "MCP servers", catalog.Servers.count)
    let agents = try await client.localAgents()
    let model = try #require(agents.first { $0.runtime == .codex }?.models.first { $0.isDefault == true })
    var options = ExecutionOptions()
    options.runtime = .codex
    options.model = model.id
    options.effort = model.defaultEffort ?? ""
    options.tier = "default"
    options.topic = "smoke"
    try await client.sendChat(roomID: p.chatID, text: "@Codex 仅回复 SWIFT_READY，不使用工具。", options: options)
    for _ in 0..<120 {
        let ws = try await client.workspace()
        if ws.relays[p.chatID] == nil { break }
        try await Task.sleep(for: .milliseconds(500))
    }
    let messages = try await client.transcript(roomID: p.chatID)
    #expect(messages.last?.role == "assistant" && messages.last?.text.contains("SWIFT_READY") == true)
    let threads = try await client.threads(roomID: p.chatID)
    #expect(threads.first?.Topic == "smoke" && threads.first?.Model == model.id)
    try await client.turnPage(roomID: p.chatID, memoryNote: "保留项目记忆")
    let memory = try await client.projectMemory(projectID: p.id)
    #expect(memory.content.contains("保留项目记忆"))
    let history = try await client.transcript(roomID: p.chatID)
    #expect(history.contains { $0.role == "assistant" && $0.text.contains("SWIFT_READY") })
    let hits = try await client.search("保留项目记忆")
    #expect(hits.contains { $0.kind == "memory" && $0.projectID == p.id })
    let after = try await client.threads(roomID: p.chatID)
    #expect(after.isEmpty)
}
