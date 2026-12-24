import SwiftUI

/// First-class .md Document Reader in the sibling right floating `.pane` card:
/// - Supports BOTH versioned Artifact docs AND real repository `.md` files on disk
/// - Floating frosted selection bubble (`↩ 引用` | `复制`) via TextKit 2
/// - Recursive clickable `.md` links
/// - Open exact file in external IDE & wide sheet modal reader
public struct MarkdownReaderPane: View {
    @Environment(AppStore.self) private var store
    @State private var copied = false

    public init() {}

    private var title: String {
        if let f = store.readerWorkspaceFile {
            return URL(fileURLWithPath: f.relPath).lastPathComponent
        }
        return store.readerArtifactName ?? "文档"
    }

    private var content: String {
        store.readerWorkspaceFile?.content ?? store.readerArtifactVersion?.content ?? ""
    }

    private var quoteAuthor: String {
        if let f = store.readerWorkspaceFile { return f.relPath }
        return "\(title) v\(store.readerArtifactVersion?.version ?? 1)"
    }

    public var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack(spacing: 6) {
                Button {
                    store.openProjectSettings(tab: .memory)
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .frame(width: 26, height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                .help("返回项目设置")

                Text(title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .tracking(-0.15)
                    .foregroundStyle(Radix.textPrimary.color)
                    .lineLimit(1)

                Spacer()

                Button {
                    store.wideDocSheetOpen = true
                } label: {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .frame(width: 26, height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                .help("放大阅读")
                .disabled(store.readerLoading || store.readerError != nil || content.isEmpty)

                Button {
                    withAnimation(AppleMotion.panel) {
                        store.rightPane = nil
                    }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .frame(width: 26, height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                .help("关闭文档")
            }
            .padding(.horizontal, 12)
            .frame(height: 42)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
            }

            // Sub-toolbar: relative path / version picker + Copy + IDE
            HStack(spacing: 8) {
                if let f = store.readerWorkspaceFile {
                    Text(f.relPath)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(Radix.textSecondary.color)
                        .lineLimit(1)
                } else if store.readerArtifactVersions.count > 1, let artName = store.readerArtifactName {
                    Picker("版本", selection: Binding(
                        get: { store.readerArtifactVersion?.version ?? 1 },
                        set: { ver in
                            Task { await store.openArtifactReader(name: artName, version: ver) }
                        }
                    )) {
                        ForEach(store.readerArtifactVersions) { v in
                            Text("v\(v.version) · \(v.author)").tag(v.version)
                        }
                    }
                    .labelsHidden()
                    .controlSize(.small)
                    .frame(maxWidth: 160)
                } else if let ver = store.readerArtifactVersion {
                    Text("v\(ver.version) · \(ver.author)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Radix.textSecondary.color)
                }

                Spacer()

                Button {
                    AppleHaptics.commit()
                    store.copyToClipboard(content, label: "已复制文档")
                    withAnimation(AppleMotion.micro) { copied = true }
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        withAnimation(AppleMotion.micro) { copied = false }
                    }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Radix.textSecondary.color)
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 26, height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                .help("复制文档")
                .disabled(content.isEmpty)

                Button {
                    store.openInPreferredIDE(path: store.readerWorkspaceFile?.absPath)
                } label: {
                    Text("IDE")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .padding(.horizontal, 7)
                        .frame(height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
                .disabled(store.readerLoading || store.readerError != nil)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
            }

            // TextKit 2 Markdown body
            ScrollView(.vertical) {
                if let error = store.readerError {
                    VStack(spacing: 10) {
                        Text("文档加载失败").font(.headline)
                        Text(error).foregroundStyle(Radix.textSecondary.color)
                        Button("重试") { Task { await store.retryDocument() } }
                    }.padding().frame(maxWidth: .infinity, minHeight: 160)
                } else if store.readerLoading {
                    ProgressView()
                        .controlSize(.small)
                        .frame(maxWidth: .infinity, minHeight: 160)
                } else if content.isEmpty {
                    Text("文档为空").foregroundStyle(Radix.textSecondary.color)
                        .frame(maxWidth: .infinity, minHeight: 160)
                } else {
                    NativeMarkdownView(
                        markdown: content,
                        fontSize: 13.5,
                        onOpenLink: { url in store.openLink(url) },
                        onQuoteSelection: { excerpt in
                            withAnimation(.spring(duration: 0.22, bounce: 0.1)) {
                                store.draftQuote = MessageQuote(author: quoteAuthor, excerpt: excerpt)
                            }
                        }
                    )
                    .padding(16)
                }
                OverlayScrollBridge(suppressIndicators: store.isResizingPanes).frame(height: 0)
            }
            .scrollBounceBehavior(.always, axes: .vertical)
            .clipped()
        }
    }
}

public struct WideMarkdownSheet: View {
    @Environment(AppStore.self) private var store

    public init() {}

    private var title: String {
        if let f = store.readerWorkspaceFile { return f.relPath }
        return "\(store.readerArtifactName ?? "文档") · v\(store.readerArtifactVersion?.version ?? 1)"
    }

    private var content: String {
        store.readerWorkspaceFile?.content ?? store.readerArtifactVersion?.content ?? ""
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Text(title)
                    .font(.system(size: 15, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(Radix.textPrimary.color)
                    .lineLimit(1)
                Spacer()
                Button("复制") {
                    AppleHaptics.commit()
                    store.copyToClipboard(content, label: "已复制文档")
                }
                .buttonStyle(SecondaryActionButtonStyle(compact: true))
                Button("在 IDE 中打开") { store.openInPreferredIDE(path: store.readerWorkspaceFile?.absPath) }
                    .buttonStyle(SecondaryActionButtonStyle(compact: true))
                Button {
                    store.wideDocSheetOpen = false
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                        .frame(width: 26, height: 26)
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
            }

            ScrollView(.vertical) {
                NativeMarkdownView(
                    markdown: content,
                    fontSize: 14.5,
                    onOpenLink: { url in
                        store.wideDocSheetOpen = false
                        store.openLink(url)
                    },
                    onQuoteSelection: { excerpt in
                        store.draftQuote = MessageQuote(author: title, excerpt: excerpt)
                        store.wideDocSheetOpen = false
                    }
                )
                .padding(24)
                .background(OverlayScrollBridge())
            }
            .scrollBounceBehavior(.always, axes: .vertical)
            .clipped()
        }
        .background(Radix.paneBackground.color)
        .frame(width: 780, height: 560)
    }
}
