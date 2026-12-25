import SwiftUI

public struct MarkdownReaderPane: View {
    public init() {}
    public var body: some View { DocumentReader(wide: false) }
}

public struct WideMarkdownSheet: View {
    public init() {}
    public var body: some View { DocumentReader(wide: true).frame(width: 780, height: 560) }
}

private struct DocumentReader: View {
    @Environment(AppStore.self) private var store
    let wide: Bool
    @State private var copied = false
    @State private var quoted = false
    @State private var position = ScrollPosition()
    @State private var restore = true

    private var file: ProjectFileResponse? { store.readerWorkspaceFile }
    private var version: ArtifactVersion? { store.readerArtifactVersion }
    private var title: String {
        if let file { return (file.relPath as NSString).lastPathComponent }
        return store.readerArtifactName ?? "文档"
    }
    private var content: String { file?.content ?? version?.content ?? "" }
    private var oldVersion: Bool {
        (version?.version ?? 0) < (store.readerArtifactVersions.map(\.version).max() ?? 0)
    }
    private var visible: Bool { wide == store.wideDocSheetOpen }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if !wide || store.canGoBackInReader {
                    Button("返回", systemImage: "chevron.left") { Task { await store.backFromDocument() } }
                        .labelStyle(.iconOnly).help("返回上一个位置")
                }
                Text(title).font(.headline).lineLimit(1).truncationMode(.middle).help(title)
                Spacer(minLength: 0)
                if !wide {
                    Button("放大阅读", systemImage: "arrow.up.left.and.arrow.down.right") {
                        store.wideDocSheetOpen = true
                    }.labelStyle(.iconOnly).disabled(content.isEmpty)
                }
                Button("关闭", systemImage: "xmark") {
                    if wide { store.wideDocSheetOpen = false }
                    else { store.rightPane = nil }
                }.labelStyle(.iconOnly)
            }
            .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
            .padding(.horizontal, 14).frame(height: 42)
            Divider()
            HStack(spacing: 8) {
                navigation
                Spacer(minLength: 0)
                Button("复制文档", systemImage: copied ? "checkmark" : "doc.on.doc") {
                    store.copyToClipboard(content, label: "已复制文档")
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        copied = false
                    }
                }.labelStyle(.iconOnly).disabled(content.isEmpty).help("复制文档")
                Button(store.readerIDELabel) { store.openInPreferredIDE(path: file?.absPath) }
                    .help("在 IDE 中" + store.readerIDELabel).fixedSize()
                    .disabled(store.readerLoading || store.readerError != nil)
            }.buttonStyle(.lilaQuiet).font(.callout).padding(.horizontal, 14).frame(height: 34)
            if let version, oldVersion || version.changeSummary?.isEmpty == false {
                Text((oldVersion ? "历史版本 · " : "") + (version.changeSummary ?? ""))
                    .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.bottom, 8)
            }
            Divider()
            if let error = store.readerError {
                VStack(spacing: 10) {
                    Text("文档加载失败").font(.headline)
                    Text(error).foregroundStyle(.secondary)
                    Button("重试") { Task { await store.retryDocument() } }.buttonStyle(.lilaCompact)
                }.padding().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if store.readerLoading {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if content.isEmpty {
                Text("文档为空").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                document
            }
        }
        .onChange(of: store.wideDocSheetOpen) { _, _ in if visible { restorePosition() } }
        .onChange(of: store.readerLoading) { _, loading in if loading { restore = true; quoted = false } }
    }

    @ViewBuilder private var navigation: some View {
        if let file {
            let parent = (file.relPath as NSString).deletingLastPathComponent
            Button {
                store.copyToClipboard(file.relPath, label: "已复制相对路径")
                copied = true
                Task { try? await Task.sleep(for: .seconds(1)); copied = false }
            } label: {
                Label(parent.isEmpty ? "项目根目录" : parent, systemImage: "folder")
                    .lineLimit(1).truncationMode(.middle)
            }.help("复制路径 · " + file.relPath)
        } else if let version, let name = store.readerArtifactName {
            LilaSelect(label: "文档版本", selection: Binding(get: { version.version }, set: { number in
                Task { await store.openArtifactReader(name: name, version: number) }
            }), options: store.readerArtifactVersions.map { item in
                .init(item.version, "v\(item.version) · \(item.author)", detail: item.changeSummary)
            }, compact: true, fallback: "v\(version.version) · \(version.author)")
            .disabled(store.readerArtifactVersions.count < 2).frame(maxWidth: 155)
        }
    }

    @State private var scrollable: CGFloat = 0

    private func restorePosition() {
        guard visible else { return }
        position.scrollTo(y: store.readerFraction * scrollable)
        restore = false
    }

    private var document: some View {
        ScrollView {
            NativeMarkdownView(markdown: content, fontSize: wide ? 15 : 13.5, onOpenLink: store.openLink) { excerpt in
                let author = file?.relPath ?? "\(title) v\(version?.version ?? 1)"
                store.draftQuote = MessageQuote(author: author, excerpt: excerpt)
                quoted = true
            }.padding(wide ? 24 : 16)
            OverlayScrollBridge(suppressIndicators: store.isResizingPanes).frame(height: 0)
        }
        .scrollPosition($position)
        .onScrollGeometryChange(for: CGSize.self) { geo in
            CGSize(width: geo.contentOffset.y, height: max(0, geo.contentSize.height - geo.containerSize.height))
        } action: { _, metrics in
            scrollable = metrics.height
            guard visible else { return }
            if restore || metrics.height == 0 {
                if metrics.height > 0 { restorePosition() }
            } else {
                store.readerFraction = max(0, min(1, metrics.width / metrics.height))
            }
        }
        .overlay(alignment: .bottom) {
            if quoted {
                HStack {
                    Text("已加入草稿")
                    Button("继续阅读") { quoted = false }
                    if wide { Button("返回对话") { store.wideDocSheetOpen = false } }
                }.buttonStyle(.lilaCompact).font(.callout).padding(10).background(.regularMaterial, in: Capsule()).padding(8)
            }
        }
    }
}
