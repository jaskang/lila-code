import AppKit
import SwiftUI
import Testing
@testable import LilaCode

@MainActor
struct MessageRenderingTests {
    @Test func quotedParagraphsHideMarkersWithoutLosingLineBreaks() {
        let markdown = """
        说明
        > **注意**
        >
        > 第一行
        > 第二行
        >
        > 最后一行
        结论：5 > 2
        """
        let result = MarkdownAttributedBuilder.build(markdown)
        #expect(result.string == "说明\n注意\n第一行\n第二行\n最后一行\n结论：5 > 2")
        let text = result.string as NSString
        let style = { (word: String) in
            result.attribute(.paragraphStyle, at: text.range(of: word).location, effectiveRange: nil) as? NSParagraphStyle
        }
        #expect((style("第一行")?.paragraphSpacingBefore ?? 0) > (style("第二行")?.paragraphSpacingBefore ?? 0))
        #expect(style("第二行")?.headIndent == style("注意")?.headIndent)
        #expect(style("结论")?.headIndent == 0)
    }

    @Test func quotingDoesNotRewriteCodeOrComparisons() {
        let result = MarkdownAttributedBuilder.build("a > b\n\n```\n>\n> example\n```")
        #expect(result.string.contains("a > b"))
        #expect(result.string.contains(">\n> example"))
        #expect(MarkdownAttributedBuilder.build("> 标题\n>").string == "标题")
    }

    @Test func quoteRulesFollowTextLayout() throws {
        let view = AutoSizingMarkdownTextView(usingTextLayoutManager: true)
        view.textContainer?.lineFragmentPadding = 0
        view.textContainer?.widthTracksTextView = false
        view.applyMarkdown("正文\n> **注意**\n>\n> 较长的正文，换行时引用线也应跟着变高。\n结论\n> 第二处引用", fontSize: 14)
        func rules(_ width: CGFloat) -> [CGRect] {
            view.setFrameSize(view.measuredSize(forWidth: width))
            return view.quoteRules()
        }
        let wide = rules(540)
        let narrow = rules(128)
        try #require(wide.count == 2 && narrow.count == 2)
        #expect(wide[0].minY > 0 && wide[0].maxY < wide[1].minY)
        #expect(narrow[0].height > wide[0].height)
        #expect(narrow[1].minY > wide[1].minY)
    }

    @Test func attachmentsSitAboveTheBubbleAndWrapInNarrowChats() {
        let store = AppStore()
        func height(_ count: Int, text: String = "你好", width: CGFloat = 360) -> CGFloat {
            let metadata = UserMessageMeta(
                attachments: (0..<count).map { _ in UUID().uuidString },
                attachmentNames: Array(repeating: "图.jpg", count: count)
            )
            let entry = TranscriptEntry(id: "ev-1", seq: 1, roomID: "r", author: "你",
                                        role: "user", text: text, metadata: metadata)
            let row = MessageRowView(block: .user(entry), isLast: false, isRunning: false)
                .environment(store)
                .frame(width: width)
            return NSHostingView(rootView: row).fittingSize.height
        }

        let textOnly = height(0)
        let combined = height(1)
        #expect(combined - textOnly == 88)
        #expect(height(1, text: "") - height(0, text: "") == 80)
        #expect(height(3) == combined)
        #expect(height(3, width: 200) == combined + 88)
    }

    @Test func optimisticImagesStayLocalAndMatchTheStoredBubble() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".PNG")
        defer { try? FileManager.default.removeItem(at: file) }
        try ImageProtocol.png.write(to: file)
        let meta = UserMessageMeta(attachmentNames: ["说明.md", "照片.PNG"],
                                   localAttachmentFiles: [file, file], clientMessageID: "m")
        #expect(meta.imageSource(at: 0) == nil)
        let local = try #require(meta.imageSource(at: 1))
        #expect(local.location == .local(file))
        let store = AppStore()
        let image = await store.messageImage(local)
        #expect(image?.width == 1)
        let encoded = try JSONEncoder().encode(meta)
        #expect(!String(decoding: encoded, as: UTF8.self).contains(file.lastPathComponent))
        let roundTrip = try JSONDecoder().decode(UserMessageMeta.self, from: encoded)
        #expect(roundTrip.imageSource(at: 1) == nil)
        let persisted = UserMessageMeta(attachments: ["doc", UUID().uuidString],
                                        attachmentNames: meta.attachmentNames, clientMessageID: "m")
        let remote = try #require(persisted.imageSource(at: 1))
        #expect(await store.messageImage(remote) === image)
        try Data("not an image".utf8).write(to: file)
        #expect(await store.messageImage(local, expanded: true) == nil)
    }

    @Test func storedImageUsesAuthenticatedAttachmentDownload() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ImageProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let url = try #require(URL(string: "http://core.invalid"))
        let store = AppStore(client: CoreClient(baseURL: url, token: "fixture", session: session))
        let json = #"{"attachments":["aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa","bad-id"],"attachment_names":["旧图.jpg","missing.jpg","broken.png"]}"#
        let meta = try JSONDecoder().decode(UserMessageMeta.self, from: Data(json.utf8))
        let source = try #require(meta.imageSource(at: 0))
        #expect(meta.imageSource(at: 1) == nil && meta.imageSource(at: 2) == nil)
        let thumbnail = await store.messageImage(source)
        let preview = await store.messageImage(source, expanded: true)
        #expect(thumbnail?.height == 1 && preview?.width == 1)
    }
}

nonisolated private final class ImageProtocol: URLProtocol, @unchecked Sendable {
    static let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")!
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url,
              url.path == "/v1/attachments/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
              url.query == nil, request.httpMethod == "GET",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture",
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
        else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.png)
        client?.urlProtocolDidFinishLoading(self)
    }
}
