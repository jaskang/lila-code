import SwiftUI

/// Keep the field editor, IME and secure entry provided by AppKit. Only the surface is shared.
extension View {
    func formField(multiline: Bool = false, invalid: Bool = false) -> some View {
        textFieldStyle(.plain)
            .scrollContentBackground(.hidden)
            .modifier(FieldSurface(multiline: multiline, invalid: invalid))
    }
}

private struct FieldSurface: ViewModifier {
    let multiline: Bool
    let invalid: Bool
    @Environment(\.isEnabled) private var enabled
    @FocusState private var focused: Bool
    @State private var hover = false

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        let border = invalid ? Radix.red11.color : focused ? Radix.textSecondary.color
            : hover && enabled ? Radix.borderHover.color : Radix.borderSubtle.color
        content
            .focused($focused)
            .foregroundStyle(Radix.textPrimary.color)
            .tint(Radix.textPrimary.color)
            .padding(.horizontal, 10).padding(.vertical, multiline ? 8 : 5)
            .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .background(focused ? Radix.inputBackground.color : Radix.uiElement.color.opacity(0.52), in: shape)
            .overlay(shape.strokeBorder(border, lineWidth: focused || invalid ? 1.25 : 0.65).allowsHitTesting(false))
            .contentShape(shape)
            .onTapGesture { focused = true }
            .onHover { hover = $0 }
            .opacity(enabled ? 1 : 0.6)
    }
}

struct LilaChoice<Value: Hashable>: Identifiable {
    let id: Value
    let title: String
    let detail: String?
    init(_ id: Value, _ title: String, detail: String? = nil) {
        self.detail = detail
        self.id = id
        self.title = title
    }
}

struct LilaSegments<Value: Hashable>: View {
    let label: String
    @Binding var selection: Value
    let options: [LilaChoice<Value>]
    @Namespace private var indicator
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options) { option in
                let active = option.id == selection
                Button {
                    withAnimation(reduceMotion ? nil : AppleMotion.micro) { selection = option.id }
                } label: {
                    Text(option.title)
                        .font(.system(size: 12.5, weight: active ? .medium : .regular))
                        .lineLimit(1)
                        .foregroundStyle(active ? Radix.textPrimary.color : Radix.textSecondary.color)
                        .frame(maxWidth: .infinity).frame(height: 28)
                        .background {
                            if active {
                                RoundedRectangle(cornerRadius: 7, style: .continuous)
                                    .fill(Radix.paneBackground.color)
                                    .matchedGeometryEffect(id: "selection", in: indicator)
                                    .shadow(color: .black.opacity(0.09), radius: 2, y: 1)
                            }
                        }.contentShape(Rectangle())
                }
                .buttonStyle(QuietChromeButtonStyle())
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
        .padding(3)
        .background(Radix.uiElement.color, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .opacity(enabled ? 1 : 0.55)
        .accessibilityElement(children: .contain).accessibilityLabel(label)
    }
}

struct LilaSwitchStyle: ToggleStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 12) {
                configuration.label
                Spacer(minLength: 0)
                Capsule().fill(configuration.isOn ? Radix.textPrimary.color : Radix.borderHover.color)
                    .frame(width: 34, height: 20)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        Circle().fill(Radix.paneBackground.color).frame(width: 16, height: 16).padding(2)
                    }
                    .animation(reduceMotion ? nil : AppleMotion.press, value: configuration.isOn)
            }
            .foregroundStyle(Radix.textPrimary.color)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(enabled ? 1 : 0.55)
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch) }
    }
}

struct LilaSelect<Value: Hashable>: View {
    let label: String
    @Binding var selection: Value
    let options: [LilaChoice<Value>]
    var compact = false
    var fallback = "请选择"
    @State private var open = false
    @State private var width: CGFloat = 256
    @State private var hover = false
    @Environment(\.isEnabled) private var enabled
    private var current: String { options.first { $0.id == selection }?.title ?? fallback }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: compact ? 7 : 9, style: .continuous)
        Button { open.toggle() } label: {
            HStack(spacing: 8) {
                Text(current).lineLimit(1).truncationMode(.middle)
                    .font(.system(size: compact ? 12 : 13, weight: .medium))
                Spacer(minLength: 0)
                Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Radix.textSecondary.color)
                    .rotationEffect(.degrees(open ? 180 : 0))
            }
            .foregroundStyle(Radix.textPrimary.color)
            .padding(.horizontal, compact ? 8 : 11).frame(height: compact ? 26 : 32)
            .background(hover && enabled ? Radix.uiHover.color : Radix.uiElement.color, in: shape)
            .overlay(shape.strokeBorder(open ? Radix.textSecondary.color : .clear, lineWidth: 1))
            .contentShape(shape)
        }
        .buttonStyle(.plain).onHover { hover = $0 }
        .disabled(options.isEmpty).opacity(enabled && !options.isEmpty ? 1 : 0.6)
        .accessibilityLabel(label).accessibilityValue(current).help(current)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .popover(isPresented: $open, arrowEdge: .bottom) {
            ChoiceList(options: options, selection: selection, width: max(256, width)) { value in
                open = false
                if value != selection { selection = value }
            }
        }
    }
}

struct ChoiceList<Value: Hashable>: View {
    let options: [LilaChoice<Value>]
    let selection: Value
    var width: CGFloat = 256
    let choose: (Value) -> Void
    @FocusState private var focused: Int?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 2) {
                    ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                        let selected = option.id == selection
                        let description = option.title + (option.detail.map { " · " + $0 } ?? "")
                        Button { choose(option.id) } label: {
                            HStack(spacing: 8) {
                                Text(description).lineLimit(1).truncationMode(.tail)
                                Spacer(minLength: 0)
                                if selected { Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold)) }
                            }
                            .padding(.horizontal, 10).frame(height: 30).contentShape(Rectangle())
                        }
                        .buttonStyle(QuietChromeButtonStyle(isActive: focused == index))
                        .focusable().focused($focused, equals: index).focusEffectDisabled()
                        .accessibilityAddTraits(selected ? .isSelected : []).help(description)
                        .id(index)
                    }
                }.padding(6)
            }
            .frame(width: width, height: min(300, CGFloat(options.count * 32 + 10)))
            .background(Radix.popoverSurface.color)
            .onAppear {
                let index = options.firstIndex { $0.id == selection } ?? 0
                focused = index
                proxy.scrollTo(index, anchor: .center)
            }
            .onChange(of: focused) { _, index in
                if let index { proxy.scrollTo(index) }
            }
            .onKeyPress(keys: [.upArrow, .downArrow, .return, .escape]) { key in
                if key.key == .escape { dismiss(); return .handled }
                guard let index = focused, options.indices.contains(index) else { return .ignored }
                if key.key == .return { choose(options[index].id) }
                else { focused = min(options.count - 1, max(0, index + (key.key == .upArrow ? -1 : 1))) }
                return .handled
            }
        }
    }
}

struct LilaDisclosureStyle: DisclosureGroupStyle {
    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { configuration.isExpanded.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
                        .rotationEffect(.degrees(configuration.isExpanded ? 90 : 0))
                    configuration.label
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Radix.textSecondary.color)
                .frame(minHeight: 24).contentShape(Rectangle())
            }
            .buttonStyle(QuietChromeButtonStyle())
            .accessibilityValue(configuration.isExpanded ? "已展开" : "已折叠")
            if configuration.isExpanded { configuration.content }
        }
    }
}
