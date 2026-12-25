import AppKit
import QuartzCore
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

/// Zero-wake Core Animation shimmer text sweep (inspired by Alma PM-429 & PM-432):
/// Runs entirely inside WindowServer's QuartzCore render server capped at 30fps — 0% main-thread CPU
/// while waiting for AI replies. Falls back to static secondary text when Reduce Motion is enabled.
public struct ShimmerText: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public let text: String
    public var font: Font = .system(size: 12.5, weight: .medium)
    public var nsFont: NSFont

    public init(_ text: String, font: Font = .system(size: 12.5, weight: .medium), size: CGFloat = 12.5, weight: NSFont.Weight = .medium) {
        self.text = text
        self.font = font
        self.nsFont = NSFont.systemFont(ofSize: size, weight: weight)
    }

    public var body: some View {
        if reduceMotion {
            Text(text)
                .font(font)
                .foregroundStyle(Radix.textSecondary.color)
        } else {
            AmbientShimmerRepresentable(text: text, font: nsFont)
                .fixedSize()
        }
    }
}

private struct AmbientShimmerRepresentable: NSViewRepresentable {
    let text: String
    let font: NSFont

    func makeNSView(context: Context) -> ShimmerLabelView {
        ShimmerLabelView(text: text, font: font)
    }

    func updateNSView(_ nsView: ShimmerLabelView, context: Context) {
        nsView.update(text: text, font: font)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: ShimmerLabelView, context: Context) -> CGSize? {
        nsView.measuredSize(maxWidth: proposal.width)
    }

    final class ShimmerLabelView: NSView {
        private let baseLabel = NSTextField(labelWithString: "")
        private let highlightLabel = NSTextField(labelWithString: "")
        private let maskGradient = CAGradientLayer()

        init(text: String, font: NSFont) {
            super.init(frame: .zero)
            wantsLayer = true

            for lbl in [baseLabel, highlightLabel] {
                lbl.isEditable = false
                lbl.isBordered = false
                lbl.drawsBackground = false
                lbl.lineBreakMode = .byTruncatingTail
                lbl.maximumNumberOfLines = 1
                lbl.cell?.usesSingleLineMode = true
                lbl.cell?.wraps = false
                lbl.wantsLayer = true
                addSubview(lbl)
            }

            maskGradient.colors = [
                NSColor.clear.cgColor,
                NSColor.white.cgColor,
                NSColor.clear.cgColor,
            ]
            maskGradient.startPoint = CGPoint(x: 0, y: 0.5)
            maskGradient.endPoint = CGPoint(x: 1, y: 0.5)
            maskGradient.locations = [-0.4, -0.2, 0.0]
            highlightLabel.layer?.mask = maskGradient

            update(text: text, font: font)
            startSweepAnimation()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        func update(text: String, font: NSFont) {
            if baseLabel.stringValue != text || baseLabel.font != font {
                baseLabel.stringValue = text
                baseLabel.font = font
                highlightLabel.stringValue = text
                highlightLabel.font = font
                invalidateIntrinsicContentSize()
                needsLayout = true
            }
            applyColors()
        }

        func measuredSize(maxWidth: CGFloat?) -> CGSize {
            let font = baseLabel.font ?? NSFont.systemFont(ofSize: 12.5, weight: .medium)
            let attrs: [NSAttributedString.Key: Any] = [.font: font]
            let measured = (baseLabel.stringValue as NSString).size(withAttributes: attrs)
            let intrinsic = baseLabel.intrinsicContentSize
            // Add generous 6pt horizontal breathing room so CJK glyphs + ellipsis never truncate prematurely
            let rawWidth = ceil(max(measured.width, intrinsic.width)) + 6
            let width = maxWidth.map { min(rawWidth, $0) } ?? rawWidth
            let height = ceil(max(measured.height, intrinsic.height))
            return CGSize(width: width, height: height)
        }

        private func applyColors() {
            baseLabel.textColor = Radix.textSecondary.nsColor
            highlightLabel.textColor = Radix.textPrimary.nsColor
        }

        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            applyColors()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                startSweepAnimation()
            } else {
                maskGradient.removeAnimation(forKey: "lila.shimmer")
            }
        }

        override var intrinsicContentSize: NSSize {
            measuredSize(maxWidth: nil)
        }

        override func layout() {
            super.layout()
            baseLabel.frame = bounds
            highlightLabel.frame = bounds
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            maskGradient.frame = bounds
            CATransaction.commit()
        }

        private func startSweepAnimation() {
            guard maskGradient.animation(forKey: "lila.shimmer") == nil else { return }
            let anim = CABasicAnimation(keyPath: "locations")
            anim.fromValue = [-0.55, -0.28, -0.02]
            anim.toValue = [1.02, 1.28, 1.55]
            anim.duration = 1.8
            anim.repeatCount = .infinity
            anim.isRemovedOnCompletion = false
            anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            anim.preferredFrameRateRange = CAFrameRateRange(minimum: 20, maximum: 30, preferred: 30)
            maskGradient.add(anim, forKey: "lila.shimmer")
        }
    }
}

/// Zero-wake Core Animation three-dot breathing indicator (30fps render-server animation, 0% main-thread CPU).
public struct AmbientThinkingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init() {}

    public var body: some View {
        if reduceMotion {
            HStack(spacing: 3.5) {
                ForEach(0..<3, id: \.self) { _ in
                    Circle()
                        .fill(Radix.textSecondary.color.opacity(0.55))
                        .frame(width: 4.5, height: 4.5)
                }
            }
        } else {
            ThinkingDotsRepresentable()
                .frame(width: 21, height: 10)
        }
    }
}

private struct ThinkingDotsRepresentable: NSViewRepresentable {
    func makeNSView(context: Context) -> DotsView { DotsView() }
    func updateNSView(_ nsView: DotsView, context: Context) { nsView.updateColors() }

    final class DotsView: NSView {
        private var dots: [CALayer] = []

        override init(frame frameRect: NSRect) {
            super.init(frame: frameRect)
            wantsLayer = true
            guard let root = layer else { return }
            for i in 0..<3 {
                let dot = CALayer()
                dot.frame = CGRect(x: CGFloat(i) * 8.0, y: 2.75, width: 4.5, height: 4.5)
                dot.cornerRadius = 2.25
                dot.opacity = 0.35
                root.addSublayer(dot)
                dots.append(dot)
            }
            updateColors()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        func updateColors() {
            let color = Radix.textSecondary.nsColor.cgColor
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            for dot in dots {
                dot.backgroundColor = color
            }
            CATransaction.commit()
        }

        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            updateColors()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                startAnimations()
            } else {
                for dot in dots { dot.removeAnimation(forKey: "lila.pulse") }
            }
        }

        private func startAnimations() {
            let baseTime = CACurrentMediaTime()
            for (idx, dot) in dots.enumerated() {
                guard dot.animation(forKey: "lila.pulse") == nil else { continue }
                let opacityAnim = CAKeyframeAnimation(keyPath: "opacity")
                opacityAnim.values = [0.28, 1.0, 0.28]
                opacityAnim.keyTimes = [0.0, 0.5, 1.0]

                let scaleAnim = CAKeyframeAnimation(keyPath: "transform.scale")
                scaleAnim.values = [0.82, 1.05, 0.82]
                scaleAnim.keyTimes = [0.0, 0.5, 1.0]

                let group = CAAnimationGroup()
                group.animations = [opacityAnim, scaleAnim]
                group.duration = 1.35
                group.beginTime = baseTime + Double(idx) * 0.2
                group.repeatCount = .infinity
                group.isRemovedOnCompletion = false
                group.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                group.preferredFrameRateRange = CAFrameRateRange(minimum: 20, maximum: 30, preferred: 30)
                dot.add(group, forKey: "lila.pulse")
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
