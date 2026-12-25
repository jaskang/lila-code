import AppKit
import SwiftUI
import Testing
@testable import LilaCode

@MainActor
struct InterfaceTests {
    private func workspace() async -> AppStore {
        let store = AppStore()
        store.projects = [Project(id: "app", name: "Demo", rootPath: "/tmp/demo", chatID: "room",
                                  overview: false, managed: false, isGitRepo: true, branch: "main",
                                  asanaProject: nil, preferredIDE: nil)]
        await store.selectProject("app")
        return store
    }

    @Test func approvalPausesOnlyTheMatchingWorker() async {
        let store = await workspace()
        store.relays["room"] = RelayProgress(memberName: "Codex", workerID: "w")
        store.gates = [HumanGate(id: "g", roomID: "room", workerID: "w", kind: .permissionApproval,
                                 title: "执行命令", summary: "", artifactRefs: [], options: [], status: .pending,
                                 decisionOption: nil, decisionComment: nil, version: 1)]
        #expect(store.inProgressCount == 1)
        #expect(store.progressLabel == "待确认 1")
        #expect(store.respondingMember == nil)
        #expect(store.steeringConflict != nil)
        store.revealGate("g")
        #expect(store.highlightedBlockID == "gate-g")
        #expect(store.pendingRoomGates.count == 1)
        #expect(store.isBusy)
        store.relays["room"] = RelayProgress(memberName: "Lila", workerID: "other")
        #expect(store.inProgressCount == 2)
    }
}

extension InterfaceTests {
    @Test func composerKeepsHeightDuringTaskChanges() async {
        let store = await workspace()
        store.connected = true
        func height(_ width: CGFloat) -> CGFloat {
            NSHostingView(rootView: RichComposerView().environment(store).frame(width: width)).fittingSize.height
        }
        for width in [CGFloat(340), 760] {
            store.relays = [:]
            let idle = height(width)
            store.relays["room"] = RelayProgress(stage: "验证", memberName: "Codex", workerID: "w")
            #expect(height(width) == idle)
        }
    }

    @Test func decisionsRetainTheirMeaning() {
        let statuses: [GateStatus] = [.approved, .rejected, .cancelled, .revisionRequested]
        let gates = statuses.map { status in
            HumanGate(id: "gate", roomID: "room", workerID: nil, kind: .permissionApproval,
                      title: "允许 Codex 执行命令？", summary: "", artifactRefs: [], options: [],
                      status: status, decisionOption: nil, decisionComment: nil, version: 2)
        }
        #expect(gates.map(\.decisionLabel) == ["已允许", "已拒绝", "已取消", "已要求修改"])
        #expect(gates.first?.actionName == "Codex 执行命令")
        var form = gates[0]
        form.metadata = GateForm(method: nil, mode: "form", questions: nil)
        #expect(!form.acceptsForm("[1]"))
        #expect(!form.acceptsForm("{"))
        #expect(form.acceptsForm("{}"))
    }
}

extension InterfaceTests {
    @Test func mentionAtCaretPreservesSurroundingTextAndDocuments() throws {
        let text = "请 @co 看这里 📄"
        let caret = try #require(text.range(of: " 看")?.lowerBound)
        let (updated, cursor) = ComposerMention.insert("@Codex", in: text, selection: caret..<caret)
        #expect(updated == "请 @Codex 看这里 📄")
        #expect(updated[cursor...] == "看这里 📄")
        let range = try #require(text.range(of: "@co"))
        #expect(ComposerMention.insert("概要.md", in: text, selection: range).0 == "请 概要.md 看这里 📄")
        let address = "mail@codex.com"
        #expect(ComposerMention.token(in: address, at: address.index(address.startIndex, offsetBy: 6)) == nil)
        #expect(!ComposerMention.contains("Codex", in: address))
        #expect(!ComposerMention.contains("Codex", in: "@CodexPlus"))
        #expect(ComposerMention.contains("Codex", in: "请@codex看看"))
        #expect(ComposerMention.contains("Codex", in: address + " @Codex"))
    }

    @Test func searchHighlightsRenderedWordsWithoutRewritingMarkdown() throws {
        let view = AutoSizingMarkdownTextView(usingTextLayoutManager: true)
        let md = "📄 **消息** · 第二条消息，详见 DESIGN.md"
        view.applyMarkdown(md, fontSize: 14, search: "消息")
        let words = SearchHighlights.ranges(in: view.string, query: "消息")
        #expect(words.count == 2)
        let text = try #require(view.textStorage)
        for word in words {
            let index = NSRange(word, in: view.string).location
            #expect(text.attribute(.backgroundColor, at: index, effectiveRange: nil) != nil)
        }
        let file = (view.string as NSString).range(of: "DESIGN.md")
        try #require(file.location != NSNotFound)
        let link = text.attribute(.link, at: file.location, effectiveRange: nil) as? URL
        #expect(link?.scheme == "lila-doc")
        let original = view.string
        view.applyMarkdown(md, fontSize: 14)
        #expect(view.string == original)
        #expect(view.lastSearch.isEmpty)
        #expect(SearchHighlights.ranges(in: "AaaA", query: "aa").count == 2)
    }

    @Test func disconnectedSearchAndProjectActionsReportFailures() async {
        let store = AppStore()
        #expect(!store.hasWorkspace)
        await #expect(throws: CoreClientError.self) { try await store.searchWorkspace("设计") }
        let create = await store.addProject(name: "Demo", rootPath: nil, createIfMissing: true)
        let settings = await store.updateAppSettings(agyBin: "invalid")
        #expect(create != nil)
        #expect(settings != nil)
        store.connected = true
        #expect(store.hasWorkspace)
        let loaded = await workspace()
        #expect(loaded.hasWorkspace && !loaded.connected)
    }

    @Test func mixedGalleryPreservesFileOrderAndOnlyUsesValidIDs() {
        let images = [UUID(), UUID(), UUID()]
        let meta = UserMessageMeta(attachments: images.map(\.uuidString) + ["bad", "/tmp/secret"],
                                   attachmentNames: ["1.png", "文档.md", "2.jpg", "坏图.png", "file.txt"])
        #expect(meta.gallery.map(\.id) == [0, 2])
        #expect(meta.gallery.map(\.name) == ["1.png", "2.jpg"])
        #expect(meta.downloadID(at: 1) == images[1])
        #expect(meta.downloadID(at: 4) == nil)
        #expect(meta.downloadID(at: -1) == nil)
        #expect(meta.downloadID(at: 9) == nil)
    }

    @Test func readerBackTracksSourceNotJustSettings() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ReaderProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let url = try #require(URL(string: "http://reader.invalid"))
        let store = AppStore(client: CoreClient(baseURL: url, token: "", session: session))
        store.projects = (await workspace()).projects
        store.selectedProjectID = "app"
        await store.openWorkspaceMarkdown("a.md")
        #expect(store.readerWorkspaceFile?.relPath == "a.md")
        #expect(store.readerIDELabel == "打开文件")
        store.readerFraction = 0.6
        await store.openWorkspaceMarkdown("b.md")
        #expect(store.readerWorkspaceFile?.relPath == "b.md")
        #expect(store.canGoBackInReader)
        await store.backFromDocument()
        #expect(store.readerWorkspaceFile?.relPath == "a.md")
        #expect(store.readerFraction == 0.6)
        await store.backFromDocument()
        #expect(store.rightPane == nil)
        store.openProjectSettings(tab: .rules)
        await store.openWorkspaceMarkdown("c.md")
        await store.backFromDocument()
        #expect(store.rightPane == .settings && store.projectSettingsTab == .rules)
    }

    @Test func completionNavigatesToRightTurnAndNotLatest() async {
        let store = await workspace()
        store.transcript = [
            TranscriptEntry(id: "ev-1", seq: 1, roomID: "room", author: "你", role: "user", text: "第一轮"),
            TranscriptEntry(id: "ev-2", seq: 2, roomID: "room", workerID: "w", author: "Lila", role: "assistant", text: "已完成"),
            TranscriptEntry(id: "ev-4", seq: 4, roomID: "room", author: "你", role: "user", text: "下一轮")
        ]
        await store.showCompletion(.init(id: "done-3", projectID: "app", projectName: "Demo", roomID: "room",
                                         memberName: "Lila", summary: "已完成", status: "completed", completedAt: nil))
        #expect(store.highlightedBlockID == "ev-2")
    }

    @Test func failureSummaryAndShortcutBindings() {
        #expect(TraceFailure.summary("swift test\nerror: no tests found\nexit 1") == "error: no tests found")
        #expect(AppShortcut.ide.label == "⇧⌘O")
        #expect(Set(AppShortcut.allCases.map(\.label)).count == AppShortcut.allCases.count)
    }
}

nonisolated private final class ReaderProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url, url.path == "/v1/projects/app/file",
              let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "path" })?.value,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let data = Data("""
        {"project_id":"app","rel_path":"\(path)","abs_path":"/tmp/\(path)","exists":true,"content":"hello"}
        """.utf8)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

extension InterfaceTests {
    @Test func refusalOnlyKeepsApprovalUnavailable() async {
        let gate = HumanGate(id: "single", roomID: "room", workerID: "w", kind: .permissionApproval,
                             title: "授权", summary: "", artifactRefs: [], options: ["拒绝"], status: .pending,
                             decisionOption: nil, decisionComment: nil, version: 3)
        #expect(gate.onlyRejection)
        let store = await workspace()
        store.mergeGates([gate])
        store.revealGate(gate.id)
        #expect(store.resolvingGates.isEmpty)
        #expect(store.gates.first?.status == .pending)
    }

    @Test func multipleAttachmentRowsStayBoundedAndAllowQuotes() async {
        let store = await workspace()
        func measure(_ count: Int) -> CGFloat {
            store.draft.files = (0..<count).map { URL(fileURLWithPath: "/tmp/测试文档-\($0).md") }
            return NSHostingView(rootView: RichComposerView().environment(store).frame(width: 340)).fittingSize.height
        }
        let empty = measure(0)
        let one = measure(1)
        #expect(one > empty)
        let collapsed = measure(8)
        #expect(collapsed <= empty + 100)
        store.draftQuote = MessageQuote(author: "Lila", excerpt: "引用")
        #expect(measure(8) > collapsed)
    }
}
