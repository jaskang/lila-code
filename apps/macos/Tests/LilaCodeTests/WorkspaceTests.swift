import AppKit
import Foundation
import Testing
@testable import LilaCode

@MainActor
struct WorkspaceTests {
    private func project(_ id: String) -> Project {
        Project(id: id, name: id, rootPath: "/tmp/\(id)", chatID: id, overview: false, managed: false,
                isGitRepo: false, branch: nil, asanaProject: nil, preferredIDE: nil)
    }

    @Test func switchingRoomsDoesNotExposeOtherRoomsContent() async {
        let store = AppStore()
        store.projects = [project("a"), project("b")]
        await store.selectProject("a")
        store.draftText = "A"
        store.transcript = [TranscriptEntry(id: "1", seq: 1, roomID: "a", author: "你", role: "user", text: "private")]
        await store.selectProject("b")
        #expect(store.transcript.isEmpty)
        #expect(store.draftText.isEmpty)
        store.draftText = "B"
        await store.selectProject("a")
        #expect(store.draftText == "A")
    }

    @Test func delayedFailurePreservesBothDrafts() async {
        let store = AppStore()
        store.projects = [project("a"), project("b")]
        await store.selectProject("a")
        let failed = ChatDraft(text: "A", quote: .init(author: "Codex", excerpt: "A only"),
                               files: [URL(fileURLWithPath: "/tmp/A.txt")])
        await store.selectProject("b")
        store.draftText = "B"
        store.restoreFailedDraft(failed, roomID: "a")
        #expect(store.draft == ChatDraft(text: "B"))
        await store.selectProject("a")
        #expect(store.draft == failed)
        store.draftText = "new"
        store.restoreFailedDraft(failed, roomID: "a")
        #expect(store.draftText == "new")
        store.swapFailedDraft()
        #expect(store.draft == failed)
        store.swapFailedDraft()
        #expect(store.draftText == "new")
    }

    @Test func closingFindClearsFilterAndSearchRevealsGroupedMessage() {
        let store = AppStore()
        store.transcript = [
            .init(id: "tool", seq: 1, roomID: "a", workerID: "w", author: "Codex", role: "tool",
                  text: "读取", isTool: true),
            .init(id: "body", seq: 2, roomID: "a", workerID: "w", author: "Codex", role: "assistant", text: "完成")
        ]
        store.findBarOpen = true
        store.findQuery = "不存在"
        store.findBarOpen.toggle()
        #expect(store.findQuery.isEmpty)
        store.revealMessage("body")
        #expect(store.highlightedBlockID == "tool")
    }

    @Test func projectEditsSurviveDismissalSwitchAndSaveFailure() async {
        // Unsupported scheme gives a deterministic transport failure without contacting a daemon.
        let client = CoreClient(baseURL: URL(string: "unsupported-lila://test")!, token: "")
        let store = AppStore(client: client)
        store.projects = [project("a"), project("b")]
        await store.selectProject("a")
        store.openProjectSettings(tab: .memory)
        store.edits.editingMemory = true
        store.edits.memoryDraft = "保留内容"
        await store.saveProjectFile(memory: true, projectID: "a", session: store.edits)
        #expect(store.edits.editingMemory)
        store.rightPane = nil
        await store.selectProject("b")
        #expect(store.edits.memoryDraft.isEmpty)
        await store.selectProject("a")
        #expect(store.edits.memoryDraft == "保留内容")
        #expect(store.edits.editingMemory)
        await store.openWorkspaceMarkdown("missing.md")
        #expect(store.readerError != nil && !store.readerLoading)
        await store.retryDocument()
        #expect(store.readerError != nil && !store.readerLoading)
    }

    @Test func busyMemberCannotReceiveAnotherMembersDraft() {
        let store = AppStore()
        store.projects = [project("a")]
        store.selectedProjectID = "a"
        store.relays["a"] = RelayProgress(memberName: "Antigravity", workerID: "w")
        store.members = [Member(id: "c", name: "Codex", roleLabel: "工程", prompt: "", lead: false,
                                maxAccess: .workspace, avatarColor: "plum", model: nil, revision: 1)]
        store.draftText = "@Codex 请实现"
        #expect(store.steeringConflict != nil)
        store.draftText = "补充说明"
        #expect(store.steeringConflict == nil)
    }

    @Test func markdownRemeasuresBeforeTheNextFrame() {
        let view = AutoSizingMarkdownTextView()
        view.textContainer?.lineFragmentPadding = 0
        view.textContainer?.widthTracksTextView = false
        view.applyMarkdown("我看完了 [DESIGN.md](DESIGN.md)，建议补充以下两点。\n\n- **失败重试**  保留已经输入的内容。\n- **跨设备同步**  确认冲突时以哪份为准。", fontSize: 14)
        let wide = view.measuredSize(forWidth: 591)
        view.setFrameSize(wide)
        let narrow = view.measuredSize(forWidth: 253)
        #expect(narrow.height > wide.height)
        view.setFrameSize(narrow)
        #expect(view.measuredSize(forWidth: 591) == wide)
    }
}
