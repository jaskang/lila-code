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
}
