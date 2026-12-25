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

struct GalleryItem: Identifiable {
    let id: Int
    let name: String
    let source: MessageImageSource
}

extension UserMessageMeta {
    var gallery: [GalleryItem] {
        (attachmentNames ?? []).enumerated().compactMap { index, name in
            imageSource(at: index).map { GalleryItem(id: index, name: name, source: $0) }
        }
    }

    func downloadID(at index: Int) -> UUID? {
        guard let attachments, attachments.indices.contains(index) else { return nil }
        return UUID(uuidString: attachments[index])
    }
}

struct MessageAttachmentView: View {
    let name: String
    let meta: UserMessageMeta
    let index: Int
    @Environment(AppStore.self) private var store
    @State private var thumbnail: CGImage?
    @State private var failed = false
    private struct LoadKey: Equatable {
        let source: MessageImageSource
        let attempt: Int
    }
    @State private var attempt = 0
    @State private var expanded = false

    var body: some View {
        if let source = meta.imageSource(at: index) {
            let shape = RoundedRectangle(cornerRadius: 10)
            Button {
                if failed { attempt += 1 } else { expanded = true }
            } label: {
                ZStack {
                    if let thumbnail {
                        Image(decorative: thumbnail, scale: 2).resizable().scaledToFill()
                    } else if failed {
                        Label("重试", systemImage: "arrow.clockwise").font(.callout)
                    } else {
                        ProgressView().controlSize(.small)
                    }
                }
                .frame(width: 80, height: 80)
                .background(Radix.uiElement.color)
                .clipShape(shape).contentShape(shape)
                .overlay(shape.strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
            }
            .buttonStyle(.plain)
            .accessibilityLabel((failed ? "重新加载 " : "查看大图 ") + name)
            .help(failed ? "加载失败，点击重试" : name)
            .sheet(isPresented: $expanded) {
                ImagePreviewSheet(items: meta.gallery, selectedID: index)
            }
            .task(id: LoadKey(source: source, attempt: attempt)) {
                failed = false
                let image = await store.messageImage(source)
                guard !Task.isCancelled else { return }
                thumbnail = image
                failed = image == nil
            }
        } else {
            let id = meta.downloadID(at: index)
            Button {
                if let id { Task { await store.saveAttachment(name: name, id: id) } }
            } label: {
                Label(name, systemImage: id == nil ? "paperclip" : "arrow.down.circle")
                    .font(.callout).lineLimit(1).truncationMode(.middle)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .background(Radix.panelBackground.color, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Radix.borderSubtle.color, lineWidth: 0.5))
            }.buttonStyle(.plain).disabled(id == nil)
                .help(id == nil ? "暂无可下载的附件 · " + name : "另存为 · " + name)
        }
    }
}

struct ImagePreviewSheet: View {
    let items: [GalleryItem]
    @State private var position: Int
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var image: CGImage?
    @State private var failed = false
    @State private var attempt = 0
    @State private var zoom: CGFloat?
    @State private var offset = CGSize.zero
    @GestureState private var pinch: CGFloat = 1
    @GestureState private var drag = CGSize.zero
    @Environment(\.displayScale) private var scale

    init(items: [GalleryItem], selectedID: Int) {
        self.items = items
        _position = State(initialValue: items.firstIndex { $0.id == selectedID } ?? 0)
    }

    var body: some View {
        if items.indices.contains(position) {
            let item = items[position]
            VStack(spacing: 12) {
                HStack {
                    Text(item.name).font(.headline).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    if items.count > 1 {
                        Button("上一张", systemImage: "chevron.left") { position -= 1 }
                            .keyboardShortcut(.leftArrow, modifiers: []).disabled(position == 0).labelStyle(.iconOnly)
                        Text("\(position + 1) / \(items.count)").monospacedDigit()
                        Button("下一张", systemImage: "chevron.right") { position += 1 }
                            .keyboardShortcut(.rightArrow, modifiers: []).disabled(position == items.count - 1).labelStyle(.iconOnly)
                    }
                    Button("适合窗口") { zoom = nil; offset = .zero }
                    Button("实际大小") { zoom = 1 / scale; offset = .zero }
                    Button("关闭", systemImage: "xmark") { dismiss() }
                        .keyboardShortcut(.cancelAction).labelStyle(.iconOnly)
                }.buttonStyle(.lilaQuiet)
                GeometryReader { geo in
                    ZStack {
                        if let image {
                            zoomable(image, in: geo.size).accessibilityLabel(item.name)
                        } else if failed {
                            Button("图片加载失败，重试") { attempt += 1 }.buttonStyle(.lilaCompact)
                        } else { ProgressView() }
                    }.frame(width: geo.size.width, height: geo.size.height).clipped()
                }
            }
            .padding(16).frame(width: 820, height: 530)
            .task(id: "\(position)-\(attempt)") {
                image = nil
                zoom = nil
                offset = .zero
                failed = false
                let full = await store.messageImage(item.source, expanded: true)
                guard !Task.isCancelled else { return }
                image = full
                failed = full == nil
            }
        }
    }

    private func zoomable(_ image: CGImage, in box: CGSize) -> some View {
        let w = CGFloat(image.width), h = CGFloat(image.height)
        let fit = min(box.width / w, box.height / h)
        let factor = max(min(fit, 1 / scale), min(max(8, fit), (zoom ?? fit) * pinch))
        let x = max(0, (w * factor - box.width) / 2)
        let y = max(0, (h * factor - box.height) / 2)
        let current = CGSize(width: min(x, max(-x, offset.width + drag.width)),
                             height: min(y, max(-y, offset.height + drag.height)))
        return Image(decorative: image, scale: 1).resizable()
            .frame(width: w * factor, height: h * factor).offset(current)
            .frame(width: box.width, height: box.height).contentShape(Rectangle())
            .gesture(MagnifyGesture().updating($pinch) { value, state, _ in state = value.magnification }
                .onEnded { value in
                    zoom = max(min(fit, 1 / scale), min(max(8, fit), (zoom ?? fit) * value.magnification))
                    offset = .zero
                })
            .simultaneousGesture(DragGesture().updating($drag) { value, state, _ in state = value.translation }
                .onEnded { value in
                    offset = CGSize(width: min(x, max(-x, offset.width + value.translation.width)),
                                    height: min(y, max(-y, offset.height + value.translation.height)))
                })
    }
}
