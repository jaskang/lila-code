import Foundation
import Testing
@testable import LilaCode

@Suite("LilaCode Native Core & UI Logic")
struct LilaCodeTests {

    @Test("Radix Colors v3 dark pane is strictly darker than dark sidebar")
    func radixDarkInvariants() {
        #expect(Radix.paneBackground.dark == 0x111111)
        #expect(Radix.sidebarShell.dark == 0x191919)
        #expect(Radix.sidebarSelected.dark == 0x222222)
        #expect(Radix.inputBackground.dark == 0x191919)
        #expect(Radix.paneBackground.dark < Radix.sidebarShell.dark)

        // Light mode invariants
        #expect(Radix.paneBackground.light == 0xFCFCFC)
        #expect(Radix.sidebarShell.light == 0xF9F9F9)
        #expect(Radix.userBubble.light == 0xF0F0F0)
        #expect(Radix.textSecondary.light == 0x646464)
        #expect(Radix.textPrimary.light == 0x202020)

        // Member avatar Radix Step 3/6/11 tokens
        #expect(Radix.avatarPalette(for: "Lila").ink.light == 0x008573)
        #expect(Radix.avatarPalette(for: "Antigravity").ink.light == 0x7D5E54)
        #expect(Radix.avatarPalette(for: "Codex").ink.light == 0x953EA3)
    }

    @Test("ConversationGrouper merges multi-tool AI turn into ONE message and deduplicates running->done steps")
    func groupsMultiToolTurnIntoSingleMessage() {
        let entries: [TranscriptEntry] = [
            TranscriptEntry(id: "u1", seq: 1, roomID: "r1", author: "你", role: "user", text: "架构文档是什么"),
            TranscriptEntry(id: "t1", seq: 2, roomID: "r1", workerID: "w1", author: "Lila", role: "tool", text: "列出项目文档", isTool: true, toolCallID: "call-1", toolStatus: "running", toolDetail: "ls docs/"),
            TranscriptEntry(id: "t2", seq: 3, roomID: "r1", workerID: "w1", author: "Lila", role: "tool", text: "列出项目文档", isTool: true, toolCallID: "call-1", toolStatus: "done", toolDetail: "ls docs/"),
            TranscriptEntry(id: "t3", seq: 4, roomID: "r1", workerID: "w1", author: "Lila", role: "tool", text: "读取 DESIGN.md", isTool: true, toolCallID: "call-2", toolStatus: "done", toolDetail: "DESIGN.md"),
            TranscriptEntry(id: "a1", seq: 5, roomID: "r1", workerID: "w1", author: "Lila", role: "assistant", text: "项目核心文档在 [DESIGN.md](DESIGN.md)。"),
        ]

        let blocks = ConversationGrouper.group(entries)
        #expect(blocks.count == 2)

        guard case .assistant(let ai) = blocks[1] else {
            Issue.record("Expected second block to be assistant")
            return
        }
        #expect(ai.author == "Lila")
        #expect(ai.steps.count == 2)
        #expect(ai.steps[0].status == .done)
        #expect(ai.steps[1].label == "读取 DESIGN.md")
        #expect(ai.markdown.contains("DESIGN.md"))
    }

    @Test("ConversationGrouper splits turn_page dividers cleanly")
    func splitsTurnPageDivider() {
        let entries: [TranscriptEntry] = [
            TranscriptEntry(id: "u1", seq: 1, roomID: "r1", author: "你", role: "user", text: "hi"),
            TranscriptEntry(id: "tp1", seq: 2, roomID: "r1", author: "系统", role: "system", text: "翻篇 · 已存入记忆", entryKind: "turn_page"),
            TranscriptEntry(id: "u2", seq: 3, roomID: "r1", author: "你", role: "user", text: "next"),
        ]
        let blocks = ConversationGrouper.group(entries)
        #expect(blocks.count == 3)
        if case .turnPage(_, let label) = blocks[1] {
            #expect(label == "翻篇 · 已存入记忆")
        } else {
            Issue.record("Expected turn_page divider at index 1")
        }
    }

    @Test("MarkdownAttributedBuilder preserves explicit links and auto-links bare/CJK .md references")
    func markdownBuilderProducesLinks() {
        let md = "# 架构文档\n\n- **产品形态与架构设计文档v1.md**\n- 请查看 [DESIGN.md](file:///repo/DESIGN.md) 与 `.lila/memory.md`。"
        let attr = MarkdownAttributedBuilder.build(md, baseFontSize: 14)
        #expect(attr.string.contains("架构文档"))
        #expect(attr.string.contains("DESIGN.md"))
        #expect(attr.string.contains("产品形态与架构设计文档v1.md"))

        var linkURLs: [String] = []
        attr.enumerateAttribute(.link, in: NSRange(location: 0, length: attr.length)) { val, _, _ in
            if let url = val as? URL { linkURLs.append(url.absoluteString.removingPercentEncoding ?? url.absoluteString) }
        }
        #expect(linkURLs.contains(where: { $0.contains("产品形态与架构设计文档v1.md") }))
        #expect(linkURLs.contains(where: { $0.contains("DESIGN.md") }))
        #expect(linkURLs.contains(where: { $0.contains(".lila/memory.md") }))
    }

    @Test("EventFrame decodes live Go WebSocket delta, status, and relay_changed null frames")
    func decodesLiveWebSocketFrames() throws {
        let deltaJSON = """
        {"seq":6,"timestamp":"2026-12-24T07:36:00Z","room_id":"r1","type":"worker_message_delta","payload":{"author":"Lila","chunk":"你好！","is_thought":false,"worker_id":"w1"}}
        """
        let deltaFrame = try JSONDecoder().decode(EventFrame.self, from: Data(deltaJSON.utf8))
        #expect(deltaFrame.seq == 6)
        #expect(deltaFrame.type == "worker_message_delta")
        struct DeltaPayload: Decodable { let worker_id: String; let author: String; let chunk: String; let is_thought: Bool }
        let dp = try JSONDecoder().decode(DeltaPayload.self, from: deltaFrame.payload)
        #expect(dp.chunk == "你好！")
        #expect(dp.is_thought == false)

        let clearRelayJSON = """
        {"seq":8,"timestamp":"2026-12-24T07:36:00Z","room_id":"r1","type":"relay_changed","payload":{"progress":null,"room_id":"r1"}}
        """
        let clearFrame = try JSONDecoder().decode(EventFrame.self, from: Data(clearRelayJSON.utf8))
        struct RelayPayload: Decodable { let room_id: String; let progress: RelayProgress? }
        let rp = try JSONDecoder().decode(RelayPayload.self, from: clearFrame.payload)
        #expect(rp.room_id == "r1")
        #expect(rp.progress == nil)
    }

    @Test("MarkdownBlockParser parses GFM tables with <br> linebreaks and horizontal rules cleanly")
    func parsesMarkdownTablesAndDividers() {
        let md = """
        前置说明

        | 依赖组件 | 本机实测版本 | 核心能力 |
        | :--- | :---: | ---: |
        | agy | 1.5.25 | 第一行<br>第二行 |
        | codex | 0.174.0 | 支持 stdio |

        ---

        结尾正文
        """
        let blocks = MarkdownBlockParser.parse(md)
        #expect(blocks.count == 4)
        guard case .table(let t) = blocks[1] else {
            Issue.record("Expected GFM table at block index 1")
            return
        }
        #expect(t.headers == ["依赖组件", "本机实测版本", "核心能力"])
        #expect(t.alignments == [.leading, .center, .trailing])
        #expect(t.rows.count == 2)
        #expect(t.rows[0][2] == "第一行\n第二行")
        #expect(blocks[2] == .divider)
    }

    @Test("RoomLedger prevents stale HTTP snapshots from wiping or truncating live streamed messages")
    func roomLedgerPreservesLiveStreamAndOptimisticSend() {
        var ledger = RoomLedger()
        let t0 = Date(timeIntervalSince1970: 1_000)
        let t1 = Date(timeIntervalSince1970: 1_002)

        // HTTP fetch started at t0, before live WS streaming wrote ev-12 and optimistic user message
        let current: [TranscriptEntry] = [
            TranscriptEntry(id: "ev-10", seq: 10, roomID: "r1", author: "你", role: "user", text: "hi"),
            TranscriptEntry(id: "ev-11", seq: 11, roomID: "r1", workerID: "w1", author: "Lila", role: "assistant", text: "完整的实时流式回复内容"),
            TranscriptEntry(id: "optimistic-1", seq: 12, roomID: "r1", author: "你", role: "user", text: "下一句"),
        ]
        ledger.markLiveWrite(id: "ev-11", at: t1)
        ledger.markLiveWrite(id: "optimistic-1", at: t1)

        // Stale snapshot from t0 has truncated assistant text and doesn't have optimistic-1 yet
        let staleSnapshot: [TranscriptEntry] = [
            TranscriptEntry(id: "ev-10", seq: 10, roomID: "r1", author: "你", role: "user", text: "hi"),
            TranscriptEntry(id: "ev-11-srv", seq: 11, roomID: "r1", workerID: "w1", author: "Lila", role: "assistant", text: "完整的"),
        ]
        let merged = ledger.reconcile(current: current, snapshot: staleSnapshot, requestedAt: t0)
        #expect(merged.count == 3)
        #expect(merged[1].text == "完整的实时流式回复内容")
        #expect(merged[2].id == "optimistic-1")

        // Tombstoned rolled-back entry never resurrects
        ledger.addTombstone(id: "optimistic-1")
        let afterRollback = ledger.reconcile(current: merged, snapshot: staleSnapshot, requestedAt: t1)
        #expect(!afterRollback.contains(where: { $0.id == "optimistic-1" }))
    }

    @Test("MarkdownBlockParser.splitStreamingProse freezes completed paragraphs without splitting code fences")
    func splitsStreamingProseSafely() {
        let multiPara = "第一段已完成。\n\n第二段已完成。\n\n第三段正在流式输出"
        let split = MarkdownBlockParser.splitStreamingProse(multiPara)
        #expect(split?.frozenPrefix == "第一段已完成。\n\n第二段已完成。")
        #expect(split?.activeTail == "第三段正在流式输出")

        let insideFence = "```swift\nlet a = 1\n\nlet b = 2\n```"
        #expect(MarkdownBlockParser.splitStreamingProse(insideFence) == nil)
    }

    @Test("Shared snapshot-reconcile.json contract cases all pass (including same-ID truncation and cross-tool isolation)")
    func sharedSnapshotReconcileFixture() throws {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // LilaCodeTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // macos
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repo root
        let fixtureURL = repoRoot.appendingPathComponent("shared/fixtures/snapshot-reconcile.json")
        let data = try Data(contentsOf: fixtureURL)

        struct RawEntry: Decodable {
            let id: String
            let seq: Int64
            let room_id: String
            let worker_id: String?
            let author: String
            let role: String
            let text: String
            let is_tool: Bool?
            let tool_call_id: String?
            let tool_status: String?

            func toEntry() -> TranscriptEntry {
                TranscriptEntry(
                    id: id,
                    seq: seq,
                    roomID: room_id,
                    workerID: worker_id,
                    author: author,
                    role: role,
                    text: text,
                    isTool: is_tool ?? false,
                    toolCallID: tool_call_id,
                    toolStatus: tool_status
                )
            }
        }
        struct ExpectedEntry: Decodable {
            let id: String
            let seq: Int64
            let role: String
            let text: String
        }
        struct FixtureCase: Decodable {
            let name: String
            let requested_at_sec: TimeInterval
            let live_writes: [String: TimeInterval]
            let tombstones: [String]
            let current: [RawEntry]
            let snapshot: [RawEntry]
            let expected: [ExpectedEntry]
        }
        struct FixtureDoc: Decodable { let cases: [FixtureCase] }

        let doc = try JSONDecoder().decode(FixtureDoc.self, from: data)
        #expect(doc.cases.count >= 4)

        for tc in doc.cases {
            var ledger = RoomLedger()
            for (id, ts) in tc.live_writes {
                ledger.markLiveWrite(id: id, at: Date(timeIntervalSince1970: ts))
            }
            for id in tc.tombstones {
                ledger.addTombstone(id: id)
            }
            let got = ledger.reconcile(
                current: tc.current.map { $0.toEntry() },
                snapshot: tc.snapshot.map { $0.toEntry() },
                requestedAt: Date(timeIntervalSince1970: tc.requested_at_sec)
            )
            #expect(got.count == tc.expected.count, "case \(tc.name): got count \(got.count), want \(tc.expected.count)")
            for (idx, want) in tc.expected.enumerated() where idx < got.count {
                #expect(got[idx].id == want.id, "case \(tc.name)[\(idx)] id")
                #expect(got[idx].seq == want.seq, "case \(tc.name)[\(idx)] seq")
                #expect(got[idx].role == want.role, "case \(tc.name)[\(idx)] role")
                #expect(got[idx].text == want.text, "case \(tc.name)[\(idx)] text: got '\(got[idx].text)' want '\(want.text)'")
            }
        }
    }

    @Test("Shared message-stream.json contract matches Swift ConversationGrouper expectations")
    @MainActor func sharedMessageStreamFixture() throws {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fixtureURL = repoRoot.appendingPathComponent("shared/fixtures/message-stream.json")
        let data = try Data(contentsOf: fixtureURL)

        struct RawTranscript: Decodable {
            let first, seq: Int64
            let role: String
            let author: String
            let text: String?
            let is_tool: Bool?
            let tool_call_id: String?
            let tool_status: String?
            let entry_kind: String?
        }
        struct ExpectedBlock: Decodable {
            let kind: String
            let text: String?
            let author: String?
            let step_count: Int?
            let step_statuses: [String]?
            let markdown_contains: [String]?
        }
        struct FixtureDoc: Decodable {
            let expected_transcript: [RawTranscript]
            let expected_grouped_blocks: [ExpectedBlock]
        }

        let doc = try JSONDecoder().decode(FixtureDoc.self, from: data)
        let raw = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let events = try #require(raw["events"] as? [[String: Any]])
        let store = AppStore()
        store.projects = [fixtureProject]
        store.selectedProjectID = fixtureProject.id
        for (i, event) in events.enumerated() {
            var frame = event
            frame["seq"] = i + 1
            frame["room_id"] = fixtureProject.chatID
            let bytes = try JSONSerialization.data(withJSONObject: frame)
            store.handleEvent(try JSONDecoder().decode(EventFrame.self, from: bytes))
        }
        let entries = store.transcript
        try #require(entries.count == doc.expected_transcript.count)
        for (entry, expected) in zip(entries, doc.expected_transcript) {
            #expect(entry.id == "ev-\(expected.first)")
            #expect(entry.seq == expected.seq)
            #expect(entry.role == expected.role)
            #expect(entry.author == expected.author)
            if let text = expected.text { #expect(entry.text == text) }
            #expect(entry.isTool == (expected.is_tool ?? false))
            #expect(entry.toolCallID == expected.tool_call_id)
            #expect(entry.toolStatus == expected.tool_status)
            if let kind = expected.entry_kind { #expect(entry.entryKind == kind) }
        }
        let blocks = ConversationGrouper.group(entries)
        try #require(blocks.count == doc.expected_grouped_blocks.count)

        for (idx, want) in doc.expected_grouped_blocks.enumerated() {
            switch (want.kind, blocks[idx]) {
            case ("user", .user(let u)):
                #expect(u.text == want.text)
            case ("assistant", .assistant(let ai)):
                #expect(ai.author == want.author)
                if let sc = want.step_count { #expect(ai.steps.count == sc) }
                if let ss = want.step_statuses {
                    #expect(ai.steps.map(\.status.rawValue) == ss)
                }
                for needle in want.markdown_contains ?? [] {
                    #expect(ai.markdown.contains(needle))
                }
            case ("turn_page", .turnPage):
                break
            default:
                Issue.record("Unexpected block mismatch at index \(idx): want \(want.kind)")
            }
        }
    }

    @Test("WorkspaceBriefing decodes exact Go Core /v1/briefing JSON schema")
    func workspaceBriefingDecoding() throws {
        let json = """
        {
          "needs_you": [
            {
              "gate": {
                "id": "gate-1",
                "room_id": "room-alpha",
                "worker_id": "w-codex",
                "kind": "permission_approval",
                "title": "Run database migration",
                "summary": "Execute migrate up on local SQLite",
                "artifact_refs": ["migration-plan.md"],
                "options": ["Approve", "Reject"],
                "status": "pending",
                "version": 1
              },
              "project_id": "proj-alpha",
              "project_name": "Alpha",
              "member_name": "Codex"
            }
          ],
          "working": [
            {
              "project_id": "proj-beta",
              "project_name": "Beta",
              "room_id": "room-beta",
              "progress": {
                "member_name": "Antigravity",
                "worker_id": "w-agy",
                "stage": "审查代码",
                "model": "gemini-3.1-pro"
              }
            }
          ],
          "completed": [
            {
              "id": "ev-99",
              "project_id": "proj-gamma",
              "project_name": "Gamma",
              "room_id": "room-gamma",
              "member_name": "Codex",
              "summary": "18 项测试全部通过",
              "completed_at": "2026-12-25T07:30:00Z"
            }
          ],
          "updated_at": "2026-12-25T07:31:00Z"
        }
        """
        let briefing = try JSONDecoder().decode(WorkspaceBriefing.self, from: Data(json.utf8))
        #expect(briefing.needsYou.count == 1)
        #expect(briefing.needsYou[0].projectName == "Alpha")
        #expect(briefing.needsYou[0].memberName == "Codex")
        #expect(briefing.needsYou[0].gate.title == "Run database migration")
        #expect(briefing.working.count == 1)
        #expect(briefing.working[0].progress.memberName == "Antigravity")
        #expect(briefing.working[0].progress.stage == "审查代码")
        #expect(briefing.completed.count == 1)
        #expect(briefing.completed[0].summary == "18 项测试全部通过")
    }

    @Test("AttentionProjectOrderer ranks Needs You -> Working -> Settled while pinning selected project")
    func attentionProjectOrderingPinsSelectedRow() {
        func makeProject(_ id: String, chatID: String) -> Project {
            Project(
                id: id,
                name: id,
                rootPath: "/tmp/\(id)",
                chatID: chatID,
                overview: false,
                managed: false,
                isGitRepo: true,
                branch: "main",
                asanaProject: nil,
                preferredIDE: nil
            )
        }

        let alpha = makeProject("alpha", chatID: "room-a")
        let beta = makeProject("beta", chatID: "room-b")
        let gamma = makeProject("gamma", chatID: "room-c")
        let projects = [alpha, beta, gamma]

        // Initial order: gamma needs you, beta is working, alpha is settled -> [gamma, beta, alpha]
        let initial = AttentionProjectOrderer.ordered(
            projects: projects,
            pendingRoomIDs: ["room-c"],
            runningRoomIDs: ["room-b"],
            selectedProjectID: nil,
            previousOrder: []
        )
        #expect(initial.map(\.id) == ["gamma", "beta", "alpha"])

        // User selects gamma (slot 0) and resolves its gate while beta is still working.
        // Because gamma is currently selected at slot 0, it MUST stay pinned at slot 0 instead of jumping away!
        let pinnedWhileReading = AttentionProjectOrderer.ordered(
            projects: projects,
            pendingRoomIDs: [],
            runningRoomIDs: ["room-b"],
            selectedProjectID: "gamma",
            previousOrder: initial.map(\.id)
        )
        #expect(pinnedWhileReading.map(\.id) == ["gamma", "beta", "alpha"])

        // Once user clicks away to alpha (slot 2), alpha stays pinned at slot 2 while gamma settles behind working beta -> [beta, gamma, alpha]
        let afterSwitch = AttentionProjectOrderer.ordered(
            projects: projects,
            pendingRoomIDs: [],
            runningRoomIDs: ["room-b"],
            selectedProjectID: "alpha",
            previousOrder: pinnedWhileReading.map(\.id)
        )
        #expect(afterSwitch.map(\.id) == ["beta", "gamma", "alpha"])
    }

    @Test("ActiveWorkState and TranscriptPage decode exact Go Core JSON schemas")
    func activeWorkAndTranscriptPageDecoding() throws {
        let awJSON = """
        {
          "room_id": "room-1",
          "original_request": "修复登录态刷新并补充单元测试",
          "status": "completed",
          "done": ["Codex · 已修复 token 并发刷新竞争"],
          "waiting_on": "",
          "next_action": "",
          "hard_facts": ["core/auth.go"],
          "receipts": [
            {"status": "verified", "kind": "test", "label": "go test ./..."},
            {"status": "unknown", "kind": "verification", "label": "尚未验证真机交互"}
          ],
          "last_member": "Codex",
          "updated_at": "2026-12-25T08:00:00Z"
        }
        """
        let aw = try JSONDecoder().decode(ActiveWorkState.self, from: Data(awJSON.utf8))
        #expect(aw.hasContent)
        #expect(aw.originalRequest == "修复登录态刷新并补充单元测试")
        #expect(aw.receipts?.count == 2)
        #expect(aw.receipts?[0].status == .verified)
        #expect(aw.receipts?[1].status == .unknown)

        let pageJSON = """
        {
          "entries": [
            {"id": "ev-5", "seq": 5, "room_id": "room-1", "author": "你", "role": "user", "text": "hello", "is_thought": false, "is_tool": false, "is_error": false, "entry_kind": "message"}
          ],
          "has_more": true,
          "oldest_seq": 5,
          "total_count": 42
        }
        """
        let page = try JSONDecoder().decode(TranscriptPage.self, from: Data(pageJSON.utf8))
        #expect(page.hasMore)
        #expect(page.oldestSeq == 5)
        #expect(page.totalCount == 42)
        #expect(page.entries.count == 1)
    }
}
