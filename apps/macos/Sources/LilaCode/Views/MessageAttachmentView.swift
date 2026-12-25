import SwiftUI

/// Wrap mixed attachments in sending order, keeping each row flush with the text bubble.
struct MessageAttachmentLayout: Layout {
    private let spacing: CGFloat = 8

    private struct Row {
        var sizes: [CGSize] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func rows(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var result: [Row] = []
        var row = Row()
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: min(width, 260), height: nil))
            if !row.sizes.isEmpty && row.width + spacing + size.width > width {
                result.append(row)
                row = Row()
            }
            row.width += (row.sizes.isEmpty ? 0 : spacing) + size.width
            row.height = max(row.height, size.height)
            row.sizes.append(size)
        }
        if !row.sizes.isEmpty { result.append(row) }
        return result
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = rows(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: lines.map(\.width).max() ?? 0,
                      height: lines.reduce(0) { $0 + $1.height } + CGFloat(max(0, lines.count - 1)) * spacing)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        var index = 0
        for row in rows(subviews, width: bounds.width) {
            var x = bounds.maxX - row.width
            for size in row.sizes {
                subviews[index].place(at: CGPoint(x: x, y: y + row.height - size.height),
                                      anchor: .topLeading, proposal: ProposedViewSize(size))
                x += size.width + spacing
                index += 1
            }
            y += row.height + spacing
        }
    }
}

struct MessageAttachmentView: View {
    private let side: CGFloat = 80
    let name: String
    let source: MessageImageSource?
    @Environment(AppStore.self) private var store
    @State private var thumbnail: CGImage?
    @State private var failed = false
    @State private var expanded = false

    var body: some View {
        if let source, !failed {
            Group {
                if let thumbnail {
                    Button { expanded = true } label: {
                        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
                        Image(decorative: thumbnail, scale: 2)
                            .resizable()
                            .scaledToFill()
                            .frame(width: side, height: side)
                            .clipShape(shape)
                            .overlay(shape.strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                            .contentShape(shape)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("查看大图，\(name)")
                    .help("点击查看大图 · \(name)")
                    .sheet(isPresented: $expanded) {
                        ImagePreviewSheet(name: name, source: source, thumbnail: thumbnail)
                    }
                } else {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Radix.uiElement.color)
                        .frame(width: side, height: side)
                        .overlay { ProgressView().controlSize(.small) }
                }
            }
            .task(id: source) {
                let image = await store.messageImage(source)
                guard !Task.isCancelled else { return }
                thumbnail = image
                failed = image == nil
            }
        } else {
            Label(name, systemImage: failed ? "photo.badge.exclamationmark" : "paperclip")
                .font(.callout)
                .lineLimit(1)
                .truncationMode(.middle)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(Radix.panelBackground.color, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
                .help(name)
        }
    }
}

private struct ImagePreviewSheet: View {
    let name: String
    let source: MessageImageSource
    let thumbnail: CGImage
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var image: CGImage?

    var body: some View {
        let ratio = CGFloat(thumbnail.width) / CGFloat(thumbnail.height)
        let height = min(620, 864 / ratio)
        VStack(spacing: 12) {
            HStack {
                Text(name).font(.headline).lineLimit(1).truncationMode(.middle)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark.circle.fill").font(.title3)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Radix.textSecondary.color)
                .keyboardShortcut(.cancelAction)
                .accessibilityLabel("关闭")
            }
            Image(decorative: image ?? thumbnail, scale: 1)
                .resizable()
                .scaledToFit()
                .accessibilityLabel(name)
        }
        .padding(16)
        .frame(width: max(340, height * ratio + 32), height: max(200, height + 66))
        .task { image = await store.messageImage(source, expanded: true) }
    }
}
