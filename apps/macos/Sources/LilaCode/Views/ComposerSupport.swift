import SwiftUI
import UniformTypeIdentifiers

enum ComposerMention {
    static func word(_ c: Character) -> Bool {
        c.isASCII && (c.isLetter || c.isNumber || c == "_")
    }

    static func contains(_ name: String, in text: String) -> Bool {
        var tail = text[...]
        while let hit = tail.range(of: "@" + name, options: .caseInsensitive) {
            if tail[..<hit.lowerBound].last.map(word) != true,
               tail[hit.upperBound...].first.map(word) != true { return true }
            tail = tail[hit.upperBound...]
        }
        return false
    }

    static func token(in text: String, at cursor: String.Index) -> Range<String.Index>? {
        let before = text[..<cursor]
        guard let start = before.lastIndex(of: "@"),
              before[..<start].last.map(word) != true,
              before[text.index(after: start)...].allSatisfy({ word($0) || $0 == "-" || (!$0.isASCII && $0.isLetter) })
        else { return nil }
        return start..<cursor
    }

    static func insert(_ value: String, in text: String, selection: Range<String.Index>) -> (String, String.Index) {
        let range = selection.isEmpty ? token(in: text, at: selection.lowerBound) ?? selection : selection
        var prefix = String(text[..<range.lowerBound])
        if let last = prefix.last, !last.isWhitespace { prefix += " " }
        prefix += value
        let suffix = text[range.upperBound...]
        let reuseSpace = suffix.first == " "
        if !reuseSpace { prefix += " " }
        let result = prefix + suffix
        return (result, result.index(result.startIndex, offsetBy: prefix.count + (reuseSpace ? 1 : 0)))
    }
}

struct DraftFiles: View {
    @Environment(AppStore.self) private var store
    @State private var expanded = false
    @State private var width: CGFloat = 280

    var body: some View {
        let files = store.draft.files
        let columns = max(1, Int((width + 6) / 146))
        let limit = columns * 2
        let compact = files.count > limit && !expanded
        let grid = LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: columns), spacing: 6) {
            ForEach(files.prefix(compact ? limit - 1 : files.count), id: \.self) { file in
                HStack(spacing: 4) {
                    DraftIcon(file: file)
                    Text(file.lastPathComponent).font(.caption).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Button { store.draft.files.removeAll { $0 == file } } label: {
                        Image(systemName: "xmark").font(.caption).frame(width: 22, height: 28).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel("移除 " + file.lastPathComponent)
                }.padding(4).frame(height: 40).background(Radix.uiElement.color, in: RoundedRectangle(cornerRadius: 8))
                    .help(file.path)
            }
            if files.count > limit {
                Button(compact ? "另 \(files.count - limit + 1) 个附件" : "收起") { expanded.toggle() }
                    .buttonStyle(.borderless).frame(height: 40)
            }
        }
        Group {
            if expanded && files.count > limit {
                ScrollView { grid }.frame(height: 132)
            } else { grid }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
}

private struct DraftIcon: View {
    let file: URL
    @State private var thumb: CGImage?
    var body: some View {
        Group {
            if let thumb {
                Image(decorative: thumb, scale: 2).resizable().scaledToFill()
            } else {
                Image(systemName: "doc").foregroundStyle(.secondary)
            }
        }.frame(width: 32, height: 32).clipShape(RoundedRectangle(cornerRadius: 5))
        .task(id: file) {
            guard UTType(filenameExtension: file.pathExtension)?.conforms(to: .image) == true else { return }
            let source = MessageImageSource(location: .local(file), cacheID: file.path)
            thumb = try? await source.decode(client: nil, maxPixelSize: 80)
        }
    }
}
