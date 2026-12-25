import Foundation
import Testing
@testable import LilaCode

let fixtureProject = Project(id: "r1", name: "Demo", rootPath: "/tmp/x", chatID: "r1", overview: false,
                             managed: false, isGitRepo: false, branch: nil, asanaProject: nil, preferredIDE: nil)

@MainActor
struct ReliabilityTests {
    @Test func pendingSameTextAndInterleavedOrder() {
        var ledger = RoomLedger()
        let now = Date()
        let optimistic = TranscriptEntry(id: "optimistic-next", seq: 2, roomID: "r", author: "我", role: "user", text: "继续", metadata: .init(clientMessageID: "next"))
        let old = TranscriptEntry(id: "ev-1", seq: 1, roomID: "r", author: "我", role: "user", text: "继续", metadata: .init(clientMessageID: "old"))
        ledger.markLiveWrite(id: optimistic.id, at: now)
        let result = ledger.reconcile(current: [optimistic], snapshot: [old], requestedAt: now.addingTimeInterval(1))
        #expect(result.map(\.id) == ["ev-1", "optimistic-next"])
        let a = TranscriptEntry(id: "ev-3", seq: 5, roomID: "r", workerID: "a", author: "A", role: "assistant", text: "AC")
        let b = TranscriptEntry(id: "ev-4", seq: 4, roomID: "r", workerID: "b", author: "B", role: "assistant", text: "B")
        #expect(ledger.reconcile(current: [], snapshot: [a,b], requestedAt: now) == [a,b])
    }

    @Test func editedDraftAndReceiptRecovery() async {
        var draft = ChatDraft(text: "重试")
        var options = ExecutionOptions()
        options.workflow = "team"
        options.topic = "A"
        let id = draft.prepare(memberID: nil, options: options, references: [], steer: false)
        draft.uploaded = ["file1"]
        let retry = draft.prepare(memberID: nil, options: options, references: [], steer: false)
        #expect(retry == id && draft.uploaded == ["file1"])
        draft.text += "一次"
        let edited = draft.prepare(memberID: nil, options: options, references: [], steer: false)
        #expect(edited != id && draft.uploaded.isEmpty)
        let changed = draft.prepare(memberID: nil, options: options, references: ["new.md"], steer: false)
        #expect(changed != edited)
        let store = AppStore()
        store.projects = [fixtureProject]
        store.selectedProjectID = fixtureProject.id
        store.execution = options
        await store.finishAcceptedSend(fixtureProject.chatID, options, steer: false)
        #expect(store.execution.workflow.isEmpty && store.execution.topic == "A")
    }

    @Test func staleGateCannotReopenBriefing() {
        let store = AppStore()
        store.projects = [fixtureProject]
        func gate(_ version: Int64, _ status: GateStatus) -> HumanGate {
            HumanGate(id: "g", roomID: fixtureProject.chatID, workerID: nil, kind: .humanReview,
                      title: "确认", summary: "", artifactRefs: [], options: [], status: status,
                      decisionOption: nil, decisionComment: nil, version: version)
        }
        store.mergeGates([gate(1, .pending)])
        #expect(store.briefing.needsYou.count == 1)
        store.mergeGates([gate(2, .approved)])
        store.mergeGates([gate(1, .pending)])
        #expect(store.gates.first?.status == .approved && store.briefing.needsYou.isEmpty)
    }

    @Test func disjointWindowsRecoverEveryMessage() async throws {
        func page(_ range: ClosedRange<Int64>) -> TranscriptPage {
            let entries = range.map { TranscriptEntry(id: "ev-\($0)", seq: $0, roomID: "r", author: "你", role: "user", text: "\($0)") }
            return TranscriptPage(entries: entries, hasMore: range.lowerBound > 1, oldestSeq: range.lowerBound, totalCount: 420)
        }
        var cursors: [Int64] = []
        let window = try await page(301...420).backfilled(through: "ev-120") { cursor in
            cursors.append(cursor)
            return page((cursor - 120)...(cursor - 1))
        }
        #expect(cursors == [301, 181])
        let combined = page(1...120).entries.filter { $0.firstSeq < window.oldestSeq } + window.entries
        #expect(combined.map(\.seq) == Array(Int64(1)...420))
    }

    @Test func configurationIsNotAToolAndCompletedTurnsStaySeparate() throws {
        let config = TranscriptEntry(id: "ev-1", seq: 1, roomID: "r", workerID: "w", author: "Codex", role: "tool", text: "执行配置",
                                     isTool: true, toolCallID: "run-1", toolStatus: "done", toolDetail: "model / high")
        var ledger = RoomLedger()
        var entries = [config]
        for n in [Int64(2), 4] {
            ledger.append(TranscriptEntry(id: "ev-\(n)", seq: n, roomID: "r", workerID: "w", author: "Codex", role: "assistant", text: "OK"), to: &entries)
            ledger.closeTurn(workerID: "w", seq: n + 1)
        }
        #expect(entries.count == 3)
        guard case .assistant(let block) = ConversationGrouper.group(entries).first else {
            Issue.record("missing assistant block")
            return
        }
        #expect(block.configuration == "model / high" && block.steps.isEmpty)
    }

    @Test func receiptRequiresExplicitAcceptance() throws {
        for response in [#"{"ok":true}"#, #"{"ok":true,"accepted":false}"#] {
            let receipt = try JSONDecoder().decode(ClientMessageReceipt.self, from: Data(response.utf8))
            #expect(!receipt.isAccepted)
        }
    }

    @Test(arguments: [false, true])
    func searchOlderMessagesPreservesLiveReply(jump: Bool) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [HistoryProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let url = try #require(URL(string: "http://history.invalid"))
        let store = AppStore(client: CoreClient(baseURL: url, token: "", session: session))
        store.projects = [fixtureProject]
        store.selectedProjectID = fixtureProject.id
        store.transcript = [TranscriptEntry(id: "ev-3", seq: 3, roomID: "r1", workerID: "w", author: "Codex", role: "assistant", text: "A")]
        store.hasOlderMessages = true
        store.oldestLoadedSeq = 3
        if jump { store.revealMessage("ev-1") } else { store.findBarOpen = true }
        let frame = #"{"seq":4,"room_id":"r1","type":"worker_message_delta","payload":{"worker_id":"w","author":"Codex","chunk":"B","is_thought":false}}"#
        store.handleEvent(try JSONDecoder().decode(EventFrame.self, from: Data(frame.utf8)))
        for _ in 0..<200 {
            if !store.hasOlderMessages && store.transcript.last?.text == "AB" { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(store.transcript.map(\.text) == ["old-1", "old-2", "AB"])
        #expect(!store.hasOlderMessages)
        if jump { #expect(store.highlightedBlockID == "ev-1") }
    }
}

nonisolated private final class HistoryProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url, url.path == "/v1/rooms/r1/transcript",
              let raw = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "before_seq" })?.value,
              let cursor = Int64(raw), (2...3).contains(cursor),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let seq = cursor - 1
        let data = Data("""
        {"entries":[{"id":"ev-\(seq)","seq":\(seq),"room_id":"r1","author":"你","role":"user","text":"old-\(seq)","is_thought":false,"is_tool":false,"is_error":false}],
         "has_more":\(seq > 1),"oldest_seq":\(seq),"total_count":3}
        """.utf8)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}
