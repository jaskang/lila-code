import AppKit
import SwiftUI

/// Coherent Apple Fluid Interfaces motion system:
/// - Critically damped springs (`bounce: 0`, damping ratio 1.0) by default — graceful, interruptible, zero toy bounce
/// - Slight physical lift (`bounce: 0.14`) reserved strictly for arriving floating affordances
public enum AppleMotion {
    public static let press  = Animation.spring(duration: 0.20, bounce: 0.0)
    public static let micro  = Animation.spring(duration: 0.24, bounce: 0.0)
    public static let panel  = Animation.spring(duration: 0.34, bounce: 0.0)
    public static let pop    = Animation.spring(duration: 0.30, bounce: 0.14)
    public static let reduce = Animation.easeInOut(duration: 0.18)
}

/// Tactile Force Touch trackpad feedback reserved strictly for meaningful commit moments
/// (copy confirmed, message sent, gate approved). Safe no-op on hardware without Force Touch.
public enum AppleHaptics {
    public static func commit() {
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
    }

    public static func impact() {
        NSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)
    }
}

/// Native macOS translucent sidebar vibrancy backdrop (`NSVisualEffectView`),
/// automatically degrading to solid Radix surface when Reduce Transparency is enabled.
public struct VisualEffectBackground: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    public let material: NSVisualEffectView.Material
    public let blendingMode: NSVisualEffectView.BlendingMode

    public init(
        material: NSVisualEffectView.Material = .sidebar,
        blendingMode: NSVisualEffectView.BlendingMode = .behindWindow
    ) {
        self.material = material
        self.blendingMode = blendingMode
    }

    public var body: some View {
        if reduceTransparency {
            Radix.sidebarShell.color
        } else {
            VisualEffectRepresentable(material: material, blendingMode: blendingMode)
        }
    }
}

private struct VisualEffectRepresentable: NSViewRepresentable {
    let material: NSVisualEffectView.Material
    let blendingMode: NSVisualEffectView.BlendingMode

    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = material
        view.blendingMode = blendingMode
        view.state = .active
        return view
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.blendingMode = blendingMode
    }
}

/// Floating outer content card (.pane) with 10pt continuous radius, precision 0.5pt rim,
/// subtle top-edge light catch in dark mode, and dual-layer ambient/key shadow.
public struct FloatingPane<Content: View>: View {
    @Environment(\.colorScheme) private var colorScheme
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        content
            .background(Radix.paneBackground.color)
            .clipShape(shape)
            .overlay(
                shape.strokeBorder(
                    colorScheme == .dark ? Radix.borderSubtle.color : Radix.borderControl.color.opacity(0.85),
                    lineWidth: 0.5
                )
            )
            .overlay {
                if colorScheme == .dark {
                    shape.strokeBorder(
                        LinearGradient(
                            colors: [Color.white.opacity(0.08), Color.white.opacity(0.015), .clear],
                            startPoint: .top,
                            endPoint: .bottom
                        ),
                        lineWidth: 0.5
                    )
                    .allowsHitTesting(false)
                }
            }
            .shadow(
                color: Color.black.opacity(colorScheme == .dark ? 0.46 : 0.07),
                radius: 2.5,
                x: 0,
                y: 1
            )
            .shadow(
                color: Color.black.opacity(colorScheme == .dark ? 0.36 : 0.06),
                radius: 12,
                x: 0,
                y: 4
            )
    }
}

/// Radix Step 3 bg + Step 6 ring + Step 11 ink circular member avatar.
public struct MemberAvatar: View {
    public let name: String
    public var colorHint: String?
    public var size: CGFloat = 28

    public init(name: String, colorHint: String? = nil, size: CGFloat = 28) {
        self.name = name
        self.colorHint = colorHint
        self.size = size
    }

    public var body: some View {
        let pal = Radix.avatarPalette(for: name, hint: colorHint)
        let initial = name.trimmingCharacters(in: .whitespacesAndNewlines).first.map { String($0).uppercased() } ?? "L"
        ZStack {
            Circle()
                .fill(pal.bg.color)
            Circle()
                .strokeBorder(pal.ring.color, lineWidth: 0.75)
            Text(initial)
                .font(.system(size: size * 0.43, weight: .semibold, design: .rounded))
                .foregroundStyle(pal.ink.color)
        }
        .frame(width: size, height: size)
    }
}

/// 120Hz GPU-accelerated shimmer text sweep (automatically quiet static text when Reduce Motion is enabled).
public struct ShimmerText: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public let text: String
    public var font: Font = .system(size: 12.5, weight: .medium)

    public init(_ text: String, font: Font = .system(size: 12.5, weight: .medium)) {
        self.text = text
        self.font = font
    }

    public var body: some View {
        if reduceMotion {
            Text(text)
                .font(font)
                .foregroundStyle(Radix.textSecondary.color)
        } else {
            TimelineView(.animation) { timeline in
                let phase = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.8) / 1.8
                let start = phase * 2.4 - 0.7
                Text(text)
                    .font(font)
                    .foregroundStyle(Radix.textSecondary.color)
                    .overlay {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: max(0, start - 0.22)),
                                .init(color: Radix.textPrimary.color.opacity(0.92), location: max(0, min(1, start))),
                                .init(color: .clear, location: min(1, start + 0.22)),
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .mask {
                            Text(text).font(font)
                        }
                    }
            }
        }
    }
}

/// Instant pointer-down tactile press detent (critically damped, zero overshoot).
public struct SubtlePressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(reduceMotion ? 1.0 : (configuration.isPressed ? 0.965 : 1.0))
            .opacity(configuration.isPressed ? 0.84 : 1.0)
            .animation(AppleMotion.press, value: configuration.isPressed)
    }
}

/// Native macOS quiet chrome button with immediate hover fill + instant pointer-down feedback.
public struct QuietChromeButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false
    public var cornerRadius: CGFloat
    public var isActive: Bool

    public init(cornerRadius: CGFloat = 7, isActive: Bool = false) {
        self.cornerRadius = cornerRadius
        self.isActive = isActive
    }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(
                        configuration.isPressed
                            ? Radix.uiActive.color
                            : (isActive ? Radix.uiElement.color : (hovering ? Radix.uiHover.color.opacity(0.75) : .clear))
                    )
            )
            .scaleEffect(reduceMotion ? 1.0 : (configuration.isPressed ? 0.965 : 1.0))
            .animation(AppleMotion.press, value: configuration.isPressed)
            .animation(.easeOut(duration: 0.12), value: hovering)
            .onHover { hovering = $0 }
    }
}

/// Cohesive Radix v3 monochrome primary action button (gray-12 fill + inverted ink, tactile 0.97 press).
public struct PrimaryActionButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false
    public var compact: Bool

    public init(compact: Bool = false) {
        self.compact = compact
    }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 12 : 13, weight: .medium))
            .foregroundStyle(Radix.paneBackground.color)
            .padding(.horizontal, compact ? 11 : 14)
            .padding(.vertical, compact ? 5.5 : 7)
            .background(
                RoundedRectangle(cornerRadius: compact ? 7 : 8, style: .continuous)
                    .fill(Radix.textPrimary.color.opacity(hovering ? 0.88 : 1.0))
            )
            .opacity(isEnabled ? 1.0 : 0.42)
            .scaleEffect(reduceMotion ? 1.0 : (configuration.isPressed ? 0.97 : 1.0))
            .animation(AppleMotion.press, value: configuration.isPressed)
            .animation(.easeOut(duration: 0.12), value: hovering)
            .onHover { hovering = $0 }
    }
}

/// Cohesive Radix v3 monochrome secondary action button (gray-3 fill + gray-7 rim, tactile 0.97 press).
public struct SecondaryActionButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false
    public var compact: Bool
    public var destructive: Bool

    public init(compact: Bool = false, destructive: Bool = false) {
        self.compact = compact
        self.destructive = destructive
    }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 12 : 13, weight: .medium))
            .foregroundStyle(destructive ? Radix.red11.color : Radix.textPrimary.color)
            .padding(.horizontal, compact ? 10 : 13)
            .padding(.vertical, compact ? 5.5 : 7)
            .background(
                RoundedRectangle(cornerRadius: compact ? 7 : 8, style: .continuous)
                    .fill(
                        configuration.isPressed
                            ? Radix.uiActive.color
                            : (hovering ? (destructive ? Radix.red3.color : Radix.uiHover.color) : Radix.uiElement.color)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: compact ? 7 : 8, style: .continuous)
                            .strokeBorder(destructive ? Radix.red9.color.opacity(0.35) : Radix.borderControl.color, lineWidth: 0.5)
                    )
            )
            .opacity(isEnabled ? 1.0 : 0.45)
            .scaleEffect(reduceMotion ? 1.0 : (configuration.isPressed ? 0.97 : 1.0))
            .animation(AppleMotion.press, value: configuration.isPressed)
            .animation(.easeOut(duration: 0.12), value: hovering)
            .onHover { hovering = $0 }
    }
}

/// Forces the enclosing AppKit `NSScrollView` to use trackless `.overlay` scrollbars (no opaque gutter)
/// and native vertical rubber-band bounce elasticity, even with an external mouse connected.
public struct OverlayScrollBridge: NSViewRepresentable {
    public var suppressIndicators: Bool

    public init(suppressIndicators: Bool = false) {
        self.suppressIndicators = suppressIndicators
    }

    public func makeNSView(context: Context) -> BridgeView {
        BridgeView()
    }

    public func updateNSView(_ nsView: BridgeView, context: Context) {
        nsView.suppressIndicators = suppressIndicators
        nsView.configureEnclosingScrollView()
    }

    public final class BridgeView: NSView {
        var suppressIndicators = false
        private weak var attachedScrollView: NSScrollView?
        private var styleObserver: Any?

        public override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                configureEnclosingScrollView()
            } else {
                removeObserver()
            }
        }

        public override func viewDidMoveToSuperview() {
            super.viewDidMoveToSuperview()
            configureEnclosingScrollView()
        }

        func configureEnclosingScrollView() {
            guard let sv = enclosingScrollView ?? findSiblingScrollView() else { return }
            applyStyle(to: sv)
            if attachedScrollView !== sv {
                removeObserver()
                attachedScrollView = sv
                styleObserver = NotificationCenter.default.addObserver(
                    forName: NSScroller.preferredScrollerStyleDidChangeNotification,
                    object: nil,
                    queue: .main
                ) { [weak self] _ in
                    Task { @MainActor [weak self] in
                        guard let sv = self?.attachedScrollView else { return }
                        self?.applyStyle(to: sv)
                    }
                }
            }
        }

        private func applyStyle(to sv: NSScrollView) {
            let scroller: TracklessOverlayScroller
            if let existing = sv.verticalScroller as? TracklessOverlayScroller {
                scroller = existing
            } else {
                scroller = TracklessOverlayScroller()
                scroller.scrollerStyle = .overlay
                sv.verticalScroller = scroller
            }
            if scroller.suppressDuringResize != suppressIndicators {
                scroller.suppressDuringResize = suppressIndicators
                scroller.needsDisplay = true
            }
            if sv.scrollerStyle != .overlay {
                sv.scrollerStyle = .overlay
            }
            if sv.verticalScrollElasticity != .allowed {
                sv.verticalScrollElasticity = .allowed
            }
            if sv.horizontalScrollElasticity != .none {
                sv.horizontalScrollElasticity = .none
            }
            if sv.drawsBackground { sv.drawsBackground = false }
            if sv.contentView.drawsBackground { sv.contentView.drawsBackground = false }
        }

        private func findSiblingScrollView() -> NSScrollView? {
            guard let parent = superview else { return nil }
            func walk(_ view: NSView) -> NSScrollView? {
                if let sv = view as? NSScrollView { return sv }
                for child in view.subviews {
                    if let found = walk(child) { return found }
                }
                return nil
            }
            return walk(parent)
        }

        private func removeObserver() {
            if let obs = styleObserver {
                NotificationCenter.default.removeObserver(obs)
                styleObserver = nil
            }
        }
    }
}

/// Custom overlay `NSScroller` that renders ONLY a clean translucent capsule knob —
/// completely suppressing macOS's hover slot background and hairline border while preserving
/// native overlay auto-fade, drag-to-scroll, and rubber-band bounce.
private final class TracklessOverlayScroller: NSScroller {
    var suppressDuringResize = false
    private var hovering = false
    private var tracking: NSTrackingArea?

    override class var isCompatibleWithOverlayScrollers: Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        hovering = true
        needsDisplay = true
        super.mouseEntered(with: event)
    }

    override func mouseExited(with event: NSEvent) {
        hovering = false
        needsDisplay = true
        super.mouseExited(with: event)
    }

    override func drawKnobSlot(in slotRect: NSRect, highlight flag: Bool) {
        // Intentionally empty: zero track background and zero border even on hover.
    }

    override func draw(_ dirtyRect: NSRect) {
        // Bypass AppKit's hover bezel/border completely and draw only the capsule knob.
        drawKnob()
    }

    override func drawKnob() {
        guard !suppressDuringResize else { return }
        let knob = rect(for: .knob)
        guard knob.height > 4, knob.width > 2 else { return }

        let width: CGFloat = hovering ? 7.0 : 5.5
        let insetX = max(2.0, bounds.width - width - 3.5)
        let pillRect = NSRect(
            x: insetX,
            y: knob.minY + 3,
            width: width,
            height: max(18, knob.height - 6)
        )
        let path = NSBezierPath(roundedRect: pillRect, xRadius: width / 2, yRadius: width / 2)
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let color: NSColor = isDark
            ? NSColor.white.withAlphaComponent(hovering ? 0.36 : 0.22)
            : NSColor.black.withAlphaComponent(hovering ? 0.32 : 0.18)
        color.setFill()
        path.fill()
    }
}

/// Invisible-at-rest 6pt seam resize handle between floating panes:
/// - Shows native `resizeLeftRight` cursor + subtle 2pt vertical grip pill on hover/drag
/// - 1:1 direct manipulation in global coordinate space (zero jitter or grab jump)
/// - Double-click resets cleanly to default width
public struct PaneResizeHandle: View {
    public let onDragStart: () -> Void
    public let onDragChanged: (CGFloat) -> Void
    public let onDragEnd: () -> Void
    public let onDoubleTapReset: () -> Void

    @State private var hovering = false
    @State private var dragging = false

    public init(
        onDragStart: @escaping () -> Void,
        onDragChanged: @escaping (CGFloat) -> Void,
        onDragEnd: @escaping () -> Void,
        onDoubleTapReset: @escaping () -> Void
    ) {
        self.onDragStart = onDragStart
        self.onDragChanged = onDragChanged
        self.onDragEnd = onDragEnd
        self.onDoubleTapReset = onDoubleTapReset
    }

    public var body: some View {
        ZStack {
            ResizeCursorView()
            Capsule()
                .fill(dragging ? Radix.textSecondary.color : Radix.borderHover.color)
                .frame(width: dragging ? 2.5 : 2, height: dragging ? 56 : 38)
                .opacity(hovering || dragging ? 0.9 : 0)
                .animation(.easeOut(duration: 0.12), value: hovering)
                .animation(.easeOut(duration: 0.12), value: dragging)
                .allowsHitTesting(false)
        }
        .frame(width: 8)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture(count: 2) {
            AppleHaptics.impact()
            onDoubleTapReset()
        }
        .gesture(
            DragGesture(minimumDistance: 1, coordinateSpace: .global)
                .onChanged { value in
                    if !dragging {
                        dragging = true
                        onDragStart()
                    }
                    NSCursor.resizeLeftRight.set()
                    onDragChanged(value.translation.width)
                }
                .onEnded { _ in
                    dragging = false
                    onDragEnd()
                }
        )
    }
}

/// Native AppKit cursor-rect view (`addCursorRect`) so macOS reliably renders `resizeLeftRight`
/// across hover and mouse-move without being overridden by `NSWindow.resetCursorRects`.
private struct ResizeCursorView: NSViewRepresentable {
    func makeNSView(context: Context) -> CursorNSView {
        CursorNSView()
    }

    func updateNSView(_ nsView: CursorNSView, context: Context) {
        nsView.window?.invalidateCursorRects(for: nsView)
    }

    final class CursorNSView: NSView {
        override func resetCursorRects() {
            super.resetCursorRects()
            addCursorRect(bounds, cursor: .resizeLeftRight)
        }

        override func setFrameSize(_ newSize: NSSize) {
            super.setFrameSize(newSize)
            window?.invalidateCursorRects(for: self)
        }
    }
}
