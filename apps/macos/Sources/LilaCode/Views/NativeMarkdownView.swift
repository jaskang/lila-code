import AppKit
import SwiftUI

/// Pure AppKit TextKit 2 + SwiftUI native Markdown renderer — zero WebView!
/// Features:
/// - Rich native CoreText prose (headings with optical kerning, lists, blockquotes, fenced code, inline code, bold/italic, clickable .md links)
/// - Full cross-paragraph text selection at 120Hz + floating frosted `NSPopover` (`↩ 引用` | `复制`)
/// - Native Radix-styled GFM Markdown tables (with `<br>` line breaks, inline formatting, column alignment, horizontal scroll) & clean `---` dividers
public struct NativeMarkdownView: View {
    public let markdown: String
    public let fontSize: CGFloat
    public let isStreaming: Bool
    public let onOpenLink: (URL) -> Void
    public let onQuoteSelection: (String) -> Void

    public init(
        markdown: String,
        fontSize: CGFloat = 14,
        isStreaming: Bool = false,
        onOpenLink: @escaping (URL) -> Void,
        onQuoteSelection: @escaping (String) -> Void
    ) {
        self.markdown = markdown
        self.fontSize = fontSize
        self.isStreaming = isStreaming
        self.onOpenLink = onOpenLink
        self.onQuoteSelection = onQuoteSelection
    }

    private func paragraph(_ text: String) -> some View {
        NativeProseTextView(markdown: text, fontSize: fontSize,
                            onOpenLink: onOpenLink, onQuoteSelection: onQuoteSelection)
    }

    @ViewBuilder private func prose(_ text: String, streaming: Bool) -> some View {
        if streaming, let split = MarkdownBlockParser.splitStreamingProse(text) {
            VStack(alignment: .leading, spacing: 8) {
                paragraph(split.frozenPrefix)
                paragraph(split.activeTail)
            }
        } else {
            paragraph(text)
        }
    }

    public var body: some View {
        let blocks = MarkdownBlockParser.parse(markdown)
        if blocks.count == 1, case .prose(let text) = blocks[0] {
            prose(text, streaming: isStreaming)
        } else {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { idx, block in
                    switch block {
                    case .prose(let text):
                        prose(text, streaming: isStreaming && idx == blocks.count - 1)
                    case .divider:
                        Rectangle()
                            .fill(Radix.borderSubtle.color)
                            .frame(height: 0.5)
                            .padding(.vertical, 4)
                    case .table(let table):
                        NativeMarkdownTableView(
                            table: table,
                            fontSize: max(12, fontSize - 1),
                            onOpenLink: onOpenLink
                        )
                    }
                }
            }
        }
    }
}

/// Pure AppKit TextKit 2 prose view powering all non-table Markdown blocks.
private struct NativeProseTextView: NSViewRepresentable {
    @Environment(\.chatSearch) private var search
    let markdown: String
    let fontSize: CGFloat
    let onOpenLink: (URL) -> Void
    let onQuoteSelection: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onOpenLink: onOpenLink, onQuoteSelection: onQuoteSelection)
    }

    func makeNSView(context: Context) -> AutoSizingMarkdownTextView {
        let tv = AutoSizingMarkdownTextView(usingTextLayoutManager: true)
        tv.isEditable = false
        tv.isSelectable = true
        tv.drawsBackground = false
        tv.textContainerInset = .zero
        tv.textContainer?.lineFragmentPadding = 0
        tv.textContainer?.widthTracksTextView = false
        tv.isHorizontallyResizable = false
        tv.isVerticallyResizable = false
        tv.delegate = context.coordinator
        tv.linkTextAttributes = [.cursor: NSCursor.pointingHand]
        context.coordinator.textView = tv
        tv.applyMarkdown(markdown, fontSize: fontSize, search: search)
        return tv
    }

    func updateNSView(_ tv: AutoSizingMarkdownTextView, context: Context) {
        context.coordinator.onOpenLink = onOpenLink
        context.coordinator.onQuoteSelection = onQuoteSelection
        if tv.lastRenderedMarkdown != markdown || tv.lastFontSize != fontSize || tv.lastSearch != search {
            tv.applyMarkdown(markdown, fontSize: fontSize, search: search)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: AutoSizingMarkdownTextView, context: Context) -> CGSize? {
        let targetWidth = max(40, floor(proposal.width ?? 680))
        return nsView.measuredSize(forWidth: targetWidth)
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {
        var onOpenLink: (URL) -> Void
        var onQuoteSelection: (String) -> Void
        weak var textView: AutoSizingMarkdownTextView?
        private var selectionPopover: NSPopover?

        init(onOpenLink: @escaping (URL) -> Void, onQuoteSelection: @escaping (String) -> Void) {
            self.onOpenLink = onOpenLink
            self.onQuoteSelection = onQuoteSelection
        }

        public func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
            if let url = link as? URL {
                onOpenLink(url)
                return true
            }
            if let str = link as? String, let url = URL(string: str) ?? URL(string: str.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "") {
                onOpenLink(url)
                return true
            }
            return false
        }

        public func textViewDidChangeSelection(_ notification: Notification) {
            guard let tv = textView, let window = tv.window else {
                dismissPopover()
                return
            }
            let range = tv.selectedRange()
            guard range.length > 0 else {
                dismissPopover()
                return
            }
            let full = tv.string as NSString
            guard NSMaxRange(range) <= full.length else {
                dismissPopover()
                return
            }
            let excerpt = full.substring(with: range).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !excerpt.isEmpty else {
                dismissPopover()
                return
            }

            let screenRect = tv.firstRect(forCharacterRange: range, actualRange: nil)
            let winRect = window.convertFromScreen(screenRect)
            let viewRect = tv.convert(winRect, from: nil)
            guard tv.bounds.intersects(viewRect) else {
                dismissPopover()
                return
            }

            showFloatingQuoteCapsule(for: excerpt, anchorRect: viewRect, in: tv)
        }

        private func showFloatingQuoteCapsule(for excerpt: String, anchorRect: NSRect, in view: NSView) {
            let pop = selectionPopover ?? {
                let p = NSPopover()
                p.behavior = .transient
                p.animates = true
                selectionPopover = p
                return p
            }()

            let hosting = NSHostingController(rootView: SelectionBubbleView(
                onQuote: { [weak self] in
                    self?.onQuoteSelection(String(excerpt.prefix(180)))
                    self?.textView?.setSelectedRange(NSRange(location: 0, length: 0))
                    self?.dismissPopover()
                },
                onCopy: { [weak self] in
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(excerpt, forType: .string)
                    self?.textView?.setSelectedRange(NSRange(location: 0, length: 0))
                    self?.dismissPopover()
                }
            ))
            pop.contentViewController = hosting
            pop.contentSize = NSSize(width: 128, height: 32)
            if pop.isShown {
                pop.positioningRect = anchorRect
            } else {
                pop.show(relativeTo: anchorRect, of: view, preferredEdge: .minY)
            }
        }

        private func dismissPopover() {
            selectionPopover?.performClose(nil)
        }
    }
}

private struct SelectionBubbleView: View {
    let onQuote: () -> Void
    let onCopy: () -> Void

    var body: some View {
        HStack(spacing: 2) {
            Button {
                AppleHaptics.commit()
                onQuote()
            } label: {
                Label("引用", systemImage: "arrowshape.turn.up.left")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Radix.textPrimary.color)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .contentShape(RoundedRectangle(cornerRadius: 6))
            }
            .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))

            Divider().frame(height: 14)

            Button {
                AppleHaptics.commit()
                onCopy()
            } label: {
                Image(systemName: "doc.on.doc")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Radix.textSecondary.color)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 5)
                    .contentShape(RoundedRectangle(cornerRadius: 6))
            }
            .buttonStyle(QuietChromeButtonStyle(cornerRadius: 6))
            .help("复制选文")
        }
        .padding(.horizontal, 4)
        .frame(height: 32)
    }
}

public final class AutoSizingMarkdownTextView: NSTextView {
    var lastSearch = ""
    var lastRenderedMarkdown = ""
    var lastFontSize: CGFloat = 14
    private var cachedWidth: CGFloat = -1
    private var cachedHeight: CGFloat = 22
    private var quoteRanges: [NSRange] = []

    // Draw outside the text so selection, copying and quoting never include the rule.
    public override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard !quoteRanges.isEmpty else { return }
        Radix.borderHover.nsColor.setFill()
        for rect in quoteRules() where rect.intersects(dirtyRect) {
            NSBezierPath(roundedRect: rect, xRadius: 1.5, yRadius: 1.5).fill()
        }
    }

    func quoteRules() -> [CGRect] {
        guard let layout = textLayoutManager, let content = layout.textContentManager else { return [] }
        return quoteRanges.compactMap { range in
            guard let start = content.location(content.documentRange.location, offsetBy: range.location),
                  let end = content.location(start, offsetBy: range.length),
                  let textRange = NSTextRange(location: start, end: end) else { return nil }
            var bounds = CGRect.null
            layout.enumerateTextSegments(in: textRange, type: .standard, options: .rangeNotRequired) { _, rect, _, _ in
                bounds = bounds.union(rect)
                return true
            }
            guard !bounds.isNull else { return nil }
            return CGRect(x: textContainerOrigin.x, y: textContainerOrigin.y + bounds.minY,
                          width: 3, height: bounds.height)
        }
    }

    func applyMarkdown(_ markdown: String, fontSize: CGFloat, search: String = "") {
        lastSearch = search
        lastRenderedMarkdown = markdown
        lastFontSize = fontSize
        cachedWidth = -1
        let attr = MarkdownAttributedBuilder.build(markdown, baseFontSize: fontSize)
        quoteRanges.removeAll(keepingCapacity: true)
        if markdown.contains(">") {
            attr.enumerateAttribute(MarkdownAttributedBuilder.quoteKey, in: NSRange(location: 0, length: attr.length)) { value, range, _ in
                if value != nil { quoteRanges.append(range) }
            }
        }
        if search.isEmpty {
            textStorage?.setAttributedString(attr)
        } else {
            let highlighted = NSMutableAttributedString(attributedString: attr)
            for range in SearchHighlights.ranges(in: attr.string, query: search) {
                highlighted.addAttribute(.backgroundColor, value: NSColor.systemYellow.withAlphaComponent(0.42),
                                         range: NSRange(range, in: attr.string))
            }
            textStorage?.setAttributedString(highlighted)
        }
    }

    public override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        if let tc = textContainer, newSize.width > 10, abs(tc.containerSize.width - newSize.width) > 0.5 {
            tc.containerSize = CGSize(width: newSize.width, height: .greatestFiniteMagnitude)
        }
    }

    func measuredSize(forWidth width: CGFloat) -> CGSize {
        let quantized = floor(width)
        if abs(cachedWidth - quantized) < 0.5 {
            return CGSize(width: quantized, height: cachedHeight)
        }
        // Measure independently of the live NSTextView. During resize its text container
        // still reflects the previous frame until AppKit commits the new layout.
        let storage = NSTextContentStorage()
        let lm = NSTextLayoutManager()
        storage.addTextLayoutManager(lm)
        let container = NSTextContainer(size: CGSize(width: quantized, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        lm.textContainer = container
        storage.textStorage?.setAttributedString(attributedString())
        lm.ensureLayout(for: lm.documentRange)
        var maxY: CGFloat = 0
        lm.enumerateTextLayoutFragments(from: lm.documentRange.location, options: [.ensuresLayout]) { frag in
            maxY = max(maxY, frag.layoutFragmentFrame.maxY)
            return true
        }
        let h = max(20, ceil(maxY) + 2)
        cachedWidth = quantized
        cachedHeight = h
        return CGSize(width: quantized, height: h)
    }
}

/// Clean native Markdown → NSAttributedString builder with headings, lists, blockquotes, fenced code, inline code, bold/italic, and links.
public enum MarkdownAttributedBuilder {
    static let quoteKey = NSAttributedString.Key("LilaCode.Blockquote")

    public static func build(_ markdown: String, baseFontSize: CGFloat = 14) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")

        let baseFont = NSFont.systemFont(ofSize: baseFontSize, weight: .regular)
        let monoFont = NSFont.monospacedSystemFont(ofSize: max(12, baseFontSize - 1.5), weight: .regular)
        let primaryColor = Radix.textPrimary.nsColor
        let secondaryColor = Radix.textSecondary.nsColor

        var inCodeFence = false
        var codeBuffer: [String] = []
        var codeLang = ""

        func flushCodeBlock() {
            guard !codeBuffer.isEmpty else { return }
            if out.length > 0 {
                out.append(NSAttributedString(string: "\n"))
            }
            let pStyle = NSMutableParagraphStyle()
            pStyle.lineSpacing = 3
            pStyle.headIndent = 10
            pStyle.firstLineHeadIndent = 10
            pStyle.tailIndent = -10
            pStyle.paragraphSpacingBefore = 4
            pStyle.paragraphSpacing = 8

            let header = codeLang.isEmpty ? "" : "\(codeLang)\n"
            let body = codeBuffer.joined(separator: "\n")
            if !header.isEmpty {
                out.append(NSAttributedString(string: header, attributes: [
                    .font: NSFont.monospacedSystemFont(ofSize: 11, weight: .medium),
                    .foregroundColor: secondaryColor,
                    .backgroundColor: Radix.panelBackground.nsColor,
                    .paragraphStyle: pStyle,
                ]))
            }
            out.append(NSAttributedString(string: body + "\n", attributes: [
                .font: monoFont,
                .foregroundColor: primaryColor,
                .backgroundColor: Radix.panelBackground.nsColor,
                .paragraphStyle: pStyle,
            ]))
            codeBuffer.removeAll()
            codeLang = ""
        }

        var quoteStart: Int?
        var quoteBreak = false
        func finishQuote() {
            if let start = quoteStart {
                out.addAttribute(quoteKey, value: true, range: NSRange(location: start, length: out.length - start))
            }
            quoteStart = nil
            quoteBreak = false
        }

        for (idx, rawLine) in lines.enumerated() {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            if !inCodeFence, trimmed.hasPrefix(">"), !trimmed.hasPrefix(">=") {
                let line = trimmed.dropFirst().trimmingCharacters(in: .whitespaces)
                guard !line.isEmpty else {
                    quoteBreak = quoteStart != nil
                    continue
                }
                if out.length > 0 && !out.string.hasSuffix("\n") {
                    out.append(NSAttributedString(string: "\n"))
                }
                let style = NSMutableParagraphStyle()
                style.headIndent = 14
                style.firstLineHeadIndent = 14
                style.lineSpacing = 3
                style.paragraphSpacingBefore = quoteBreak ? 6 : 0
                style.paragraphSpacing = 3
                let content = inlineAttributed(line, baseFont: baseFont, monoFont: monoFont, textColor: secondaryColor)
                content.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: content.length))
                if quoteStart == nil { quoteStart = out.length }
                out.append(content)
                quoteBreak = false
                continue
            }
            if quoteStart != nil { finishQuote() }
            if trimmed.hasPrefix("```") {
                if inCodeFence {
                    flushCodeBlock()
                    inCodeFence = false
                } else {
                    inCodeFence = true
                    codeLang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                }
                continue
            }
            if inCodeFence {
                codeBuffer.append(rawLine)
                continue
            }
            if trimmed.isEmpty {
                if idx > 0 && idx < lines.count - 1 && out.length > 0 {
                    out.append(NSAttributedString(string: "\n"))
                }
                continue
            }

            if out.length > 0 && !out.string.hasSuffix("\n") {
                out.append(NSAttributedString(string: "\n"))
            }

            // Headings with Apple optical negative kerning
            if trimmed.hasPrefix("### ") {
                out.append(styledHeading(String(trimmed.dropFirst(4)), size: baseFontSize + 1, kern: -0.12, color: primaryColor))
                continue
            }
            if trimmed.hasPrefix("## ") {
                out.append(styledHeading(String(trimmed.dropFirst(3)), size: baseFontSize + 2.5, kern: -0.22, color: primaryColor))
                continue
            }
            if trimmed.hasPrefix("# ") {
                out.append(styledHeading(String(trimmed.dropFirst(2)), size: baseFontSize + 4.5, kern: -0.35, color: primaryColor))
                continue
            }

            // Bullet list
            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") {
                let leadingSpaces = rawLine.prefix(while: { $0 == " " }).count
                let indent = CGFloat(14 + min(leadingSpaces, 8) * 6)
                let p = NSMutableParagraphStyle()
                p.firstLineHeadIndent = indent - 10
                p.headIndent = indent
                p.lineSpacing = 4
                p.paragraphSpacing = 4
                let bullet = NSMutableAttributedString(string: "•  ", attributes: [
                    .font: baseFont,
                    .foregroundColor: secondaryColor,
                    .paragraphStyle: p,
                ])
                let rest = inlineAttributed(String(trimmed.dropFirst(2)), baseFont: baseFont, monoFont: monoFont, textColor: primaryColor)
                rest.addAttribute(.paragraphStyle, value: p, range: NSRange(location: 0, length: rest.length))
                bullet.append(rest)
                out.append(bullet)
                continue
            }

            // Normal paragraph
            let p = NSMutableParagraphStyle()
            p.lineSpacing = 5.0
            p.paragraphSpacing = 6.5
            let para = inlineAttributed(rawLine, baseFont: baseFont, monoFont: monoFont, textColor: primaryColor)
            para.addAttribute(.paragraphStyle, value: p, range: NSRange(location: 0, length: para.length))
            out.append(para)
        }

        finishQuote()
        if inCodeFence {
            flushCodeBlock()
        }
        return out
    }

    private static func styledHeading(_ text: String, size: CGFloat, kern: CGFloat, color: NSColor) -> NSAttributedString {
        let p = NSMutableParagraphStyle()
        p.paragraphSpacingBefore = 9
        p.paragraphSpacing = 5
        p.lineSpacing = 3
        return NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: size, weight: .semibold),
            .kern: kern,
            .foregroundColor: color,
            .paragraphStyle: p,
        ])
    }

    private static func inlineAttributed(
        _ line: String,
        baseFont: NSFont,
        monoFont: NSFont,
        textColor: NSColor
    ) -> NSMutableAttributedString {
        // Leverage Foundation's native AttributedString(markdown:) for inline bold/italic/code/links,
        // then apply clean Radix styling and clickable link attributes.
        let opts = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        if let parsed = try? AttributedString(markdown: line, options: opts) {
            let ns = NSMutableAttributedString(attributedString: NSAttributedString(parsed))
            let fullRange = NSRange(location: 0, length: ns.length)
            ns.enumerateAttributes(in: fullRange) { attrs, range, _ in
                if attrs[.link] != nil {
                    ns.addAttributes([
                        .foregroundColor: Radix.blue11.nsColor,
                        .underlineStyle: NSUnderlineStyle.single.rawValue,
                        .font: baseFont,
                    ], range: range)
                } else if let existingFont = attrs[.font] as? NSFont {
                    let traits = existingFont.fontDescriptor.symbolicTraits
                    if traits.contains(.monoSpace) {
                        ns.addAttributes([
                            .font: monoFont,
                            .foregroundColor: textColor,
                            .backgroundColor: Radix.uiElement.nsColor,
                        ], range: range)
                    } else if traits.contains(.bold) {
                        ns.addAttributes([
                            .font: NSFont.systemFont(ofSize: baseFont.pointSize, weight: .semibold),
                            .foregroundColor: textColor,
                        ], range: range)
                    } else if traits.contains(.italic) {
                        ns.addAttributes([
                            .font: NSFontManager.shared.convert(baseFont, toHaveTrait: .italicFontMask),
                            .foregroundColor: textColor,
                        ], range: range)
                    } else {
                        ns.addAttributes([.font: baseFont, .foregroundColor: textColor], range: range)
                    }
                } else {
                    ns.addAttributes([.font: baseFont, .foregroundColor: textColor], range: range)
                }
            }
            attachAutoMarkdownFileLinks(to: ns, baseFont: baseFont)
            return ns
        }
        let fallback = NSMutableAttributedString(string: line, attributes: [
            .font: baseFont,
            .foregroundColor: textColor,
        ])
        attachAutoMarkdownFileLinks(to: fallback, baseFont: baseFont)
        return fallback
    }

    /// Automatically links bare/bold/inline-code `.md` file references (including CJK names like `产品形态与架构设计文档v1.md` or `.lila/memory.md`)
    /// so every Markdown file mentioned by an AI opens directly in the right-hand Markdown reader on click.
    private static func attachAutoMarkdownFileLinks(to ns: NSMutableAttributedString, baseFont: NSFont) {
        let text = ns.string
        let pattern = #"(?:(?:\.{1,2}/)?[\p{L}\p{N}_./-]+\.(?:md|markdown|mdx))"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return }
        let fullRange = NSRange(location: 0, length: (text as NSString).length)
        for match in regex.matches(in: text, options: [], range: fullRange) {
            let range = match.range
            guard range.length > 3 else { continue }
            if ns.attribute(.link, at: range.location, effectiveRange: nil) != nil { continue }
            let rawPath = (text as NSString).substring(with: range)
            // Skip if part of an HTTP(S) URL
            if range.location >= 4 {
                let prefixStart = max(0, range.location - 12)
                let prefix = (text as NSString).substring(with: NSRange(location: prefixStart, length: range.location - prefixStart)).lowercased()
                if prefix.contains("://") { continue }
            }
            let encoded = rawPath.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? rawPath
            guard let url = URL(string: "lila-doc:\(encoded)") else { continue }
            ns.addAttributes([
                .link: url,
                .foregroundColor: Radix.textPrimary.nsColor,
                .backgroundColor: Radix.uiElement.nsColor,
                .font: NSFont.systemFont(ofSize: baseFont.pointSize, weight: .medium),
            ], range: range)
        }
    }
}

// MARK: - Block-level GFM Parser (Prose + Pipe Tables + Horizontal Rules)

public struct MarkdownTable: Equatable, Sendable {
    public enum ColumnAlignment: Equatable, Sendable {
        case leading, center, trailing
        var swiftUI: HorizontalAlignment {
            switch self {
            case .leading: .leading
            case .center: .center
            case .trailing: .trailing
            }
        }
        var textAlignment: TextAlignment {
            switch self {
            case .leading: .leading
            case .center: .center
            case .trailing: .trailing
            }
        }
    }

    public let headers: [String]
    public let alignments: [ColumnAlignment]
    public let rows: [[String]]
}

public enum MarkdownBlock: Equatable, Sendable {
    case prose(String)
    case table(MarkdownTable)
    case divider
}

public enum MarkdownBlockParser {
    public static func parse(_ markdown: String) -> [MarkdownBlock] {
        let normalized = markdown.replacingOccurrences(of: "\r\n", with: "\n")
        let lines = normalized.components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var proseBuf: [String] = []
        var inCodeFence = false
        var i = 0

        func flushProse() {
            let joined = proseBuf.joined(separator: "\n").trimmingCharacters(in: .newlines)
            if !joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                blocks.append(.prose(joined))
            }
            proseBuf.removeAll(keepingCapacity: true)
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.hasPrefix("```") {
                inCodeFence.toggle()
                proseBuf.append(line)
                i += 1
                continue
            }
            if inCodeFence {
                proseBuf.append(line)
                i += 1
                continue
            }

            // Horizontal rule (`---`, `***`, `___`)
            if isHorizontalRule(trimmed) {
                flushProse()
                blocks.append(.divider)
                i += 1
                continue
            }

            // GFM Pipe Table: header row + delimiter row (`| --- | :---: | ---: |`)
            if i + 1 < lines.count,
               let headerCells = parsePipeRow(trimmed),
               let alignments = parseDelimiterRow(lines[i + 1].trimmingCharacters(in: .whitespaces)),
               !headerCells.isEmpty,
               alignments.count >= 1 {
                flushProse()
                let colCount = max(headerCells.count, alignments.count)
                let normHeaders = pad(headerCells, to: colCount)
                var normAligns = alignments
                while normAligns.count < colCount { normAligns.append(.leading) }

                var rows: [[String]] = []
                i += 2
                while i < lines.count {
                    let rowTrimmed = lines[i].trimmingCharacters(in: .whitespaces)
                    if rowTrimmed.isEmpty || !rowTrimmed.contains("|") { break }
                    if let cells = parsePipeRow(rowTrimmed) {
                        rows.append(pad(cells, to: colCount))
                        i += 1
                    } else {
                        break
                    }
                }
                blocks.append(.table(MarkdownTable(headers: normHeaders, alignments: normAligns, rows: rows)))
                continue
            }

            proseBuf.append(line)
            i += 1
        }

        flushProse()
        return blocks
    }

    /// Splits streaming prose into a frozen completed prefix + small active tail paragraph outside fenced code blocks
    /// (inspired by Alma PM-449: avoids re-parsing and re-laying out all earlier paragraphs on every streaming flush).
    public static func splitStreamingProse(_ markdown: String) -> (frozenPrefix: String, activeTail: String)? {
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var inFence = false
        var lastBreakLine: Int? = nil

        for (idx, line) in lines.enumerated() {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                inFence.toggle()
                continue
            }
            if !inFence && trimmed.isEmpty && idx > 0 && idx < lines.count - 1 {
                lastBreakLine = idx
            }
        }
        guard let br = lastBreakLine else { return nil }
        let prefix = lines[..<br].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let tail = lines[(br + 1)...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prefix.isEmpty, !tail.isEmpty else { return nil }
        return (prefix, tail)
    }

    private static func isHorizontalRule(_ trimmed: String) -> Bool {
        guard trimmed.count >= 3 else { return false }
        let noSpaces = trimmed.filter { !$0.isWhitespace }
        guard noSpaces.count >= 3 else { return false }
        return noSpaces.allSatisfy { $0 == "-" } || noSpaces.allSatisfy { $0 == "*" } || noSpaces.allSatisfy { $0 == "_" }
    }

    private static func parsePipeRow(_ trimmed: String) -> [String]? {
        guard trimmed.contains("|") else { return nil }
        var inner = trimmed
        if inner.hasPrefix("|") { inner.removeFirst() }
        if inner.hasSuffix("|") { inner.removeLast() }

        // Split on unescaped pipes `|`
        var cells: [String] = []
        var current = ""
        var escaped = false
        for ch in inner {
            if escaped {
                current.append(ch)
                escaped = false
            } else if ch == "\\" {
                escaped = true
            } else if ch == "|" {
                cells.append(cleanCell(current))
                current = ""
            } else {
                current.append(ch)
            }
        }
        cells.append(cleanCell(current))
        return cells.count >= 2 || trimmed.hasPrefix("|") ? cells : nil
    }

    private static func parseDelimiterRow(_ trimmed: String) -> [MarkdownTable.ColumnAlignment]? {
        guard let rawCells = parsePipeRow(trimmed), !rawCells.isEmpty else { return nil }
        var aligns: [MarkdownTable.ColumnAlignment] = []
        for cell in rawCells {
            let c = cell.trimmingCharacters(in: .whitespaces)
            guard !c.isEmpty else { return nil }
            let leftColon = c.hasPrefix(":")
            let rightColon = c.hasSuffix(":")
            let core = c.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
            guard core.count >= 1, core.allSatisfy({ $0 == "-" }) else { return nil }
            if leftColon && rightColon {
                aligns.append(.center)
            } else if rightColon {
                aligns.append(.trailing)
            } else {
                aligns.append(.leading)
            }
        }
        return aligns
    }

    private static func cleanCell(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: "<br\\s*/?>", with: "\n", options: [.regularExpression, .caseInsensitive])
    }

    private static func pad(_ cells: [String], to count: Int) -> [String] {
        if cells.count >= count { return Array(cells.prefix(count)) }
        return cells + Array(repeating: "", count: count - cells.count)
    }
}

/// Crisp native SwiftUI GFM table view with Radix surfaces, 0.5pt borders, inline Markdown, and horizontal scroll.
private struct NativeMarkdownTableView: View {
    @Environment(\.chatSearch) private var search
    let table: MarkdownTable
    let fontSize: CGFloat
    let onOpenLink: (URL) -> Void

    private func columnWeight(for col: Int) -> CGFloat {
        let headerLen = table.headers[col].count
        let sampleMax = table.rows.prefix(12).map { row -> Int in
            let text = row[col]
            let longestLine = text.components(separatedBy: "\n").map(\.count).max() ?? 0
            return min(longestLine, 48)
        }.max() ?? 0
        return CGFloat(max(8, min(36, max(headerLen, sampleMax))))
    }

    private func columnMinWidth(for col: Int) -> CGFloat {
        let w = columnWeight(for: col)
        if table.headers.count <= 2 { return max(120, w * 7.5) }
        return max(92, min(280, w * 7.2))
    }

    var body: some View {
        let colCount = table.headers.count
        let totalMinWidth = (0..<colCount).reduce(CGFloat(0)) { $0 + columnMinWidth(for: $1) }

        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                // Header row
                GridRow {
                    ForEach(0..<colCount, id: \.self) { col in
                        tableCell(
                            text: table.headers[col],
                            alignment: table.alignments[col],
                            isHeader: true,
                            minWidth: columnMinWidth(for: col),
                            showTrailingBorder: col < colCount - 1
                        )
                    }
                }
                .background(Radix.panelBackground.color)

                // Body rows
                ForEach(Array(table.rows.enumerated()), id: \.offset) { rowIdx, row in
                    GridRow {
                        ForEach(0..<colCount, id: \.self) { col in
                            tableCell(
                                text: row[col],
                                alignment: table.alignments[col],
                                isHeader: false,
                                minWidth: columnMinWidth(for: col),
                                showTrailingBorder: col < colCount - 1
                            )
                        }
                    }
                    .background(rowIdx % 2 == 1 ? Radix.panelBackground.color.opacity(0.42) : .clear)
                    .overlay(alignment: .top) {
                        Rectangle().fill(Radix.borderSubtle.color).frame(height: 0.5)
                    }
                }
            }
            .frame(minWidth: totalMinWidth)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5)
            )
            .environment(\.openURL, OpenURLAction { url in
                onOpenLink(url)
                return .handled
            })
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func tableCell(
        text: String,
        alignment: MarkdownTable.ColumnAlignment,
        isHeader: Bool,
        minWidth: CGFloat,
        showTrailingBorder: Bool
    ) -> some View {
        let opts = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let rendered: Text = {
            if let attr = try? AttributedString(markdown: text, options: opts) {
                return Text(SearchHighlights.apply(attr, query: search))
            }
            return Text(SearchHighlights.apply(AttributedString(text), query: search))
        }()

        rendered
            .font(.system(size: isHeader ? fontSize - 0.5 : fontSize, weight: isHeader ? .semibold : .regular))
            .lineSpacing(3.5)
            .foregroundStyle(isHeader ? Radix.textPrimary.color : Radix.textPrimary.color.opacity(0.92))
            .multilineTextAlignment(alignment.textAlignment)
            .textSelection(.enabled)
            .padding(.horizontal, 10)
            .padding(.vertical, isHeader ? 8 : 7)
            .frame(minWidth: minWidth, maxWidth: .infinity, maxHeight: .infinity, alignment: Alignment(horizontal: alignment.swiftUI, vertical: .top))
            .overlay(alignment: .trailing) {
                if showTrailingBorder {
                    Rectangle().fill(Radix.borderSubtle.color.opacity(0.65)).frame(width: 0.5)
                }
            }
    }
}

extension EnvironmentValues {
    @Entry var chatSearch = ""
}

enum SearchHighlights {
    static func ranges(in text: String, query: String) -> [Range<String.Index>] {
        guard !query.isEmpty else { return [] }
        var start = text.startIndex
        var matches: [Range<String.Index>] = []
        while start < text.endIndex,
              let match = text.range(of: query, options: .caseInsensitive, range: start..<text.endIndex),
              match.upperBound > start {
            matches.append(match)
            start = match.upperBound
        }
        return matches
    }

    static func apply(_ source: AttributedString, query: String) -> AttributedString {
        guard !query.isEmpty else { return source }
        var result = source
        let text = String(source.characters)
        for match in ranges(in: text, query: query) {
            if let range = Range(match, in: result) { result[range].backgroundColor = Color.yellow.opacity(0.42) }
        }
        return result
    }
}
