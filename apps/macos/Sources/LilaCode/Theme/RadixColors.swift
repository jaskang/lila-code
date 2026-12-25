import AppKit
import SwiftUI

/// Strict @radix-ui/colors@3.0.0 12-step Light & Dark color palette for Lila Code.
/// Key design invariants:
/// - Light: frosted shell gray-2 (#f9f9f9), floating panes gray-1 (#fcfcfc), UI chips gray-3 (#f0f0f0)
/// - Dark: frosted shell gray-2 (#191919), selected sidebar gray-3 (#222222),
///         floating chat & right panes gray-1 (#111111) — strictly darker than sidebar!
///         PromptInput & popovers gray-2 (#191919) lifted gently above #111111 pane.
/// - Readable secondary text uses Step 11 (NEVER Step 9).
public enum Radix {
    public struct HexPair: Sendable, Equatable {
        public let light: UInt32
        public let dark: UInt32

        public init(light: UInt32, dark: UInt32) {
            self.light = light
            self.dark = dark
        }

        public var nsColor: NSColor {
            let l = light
            let d = dark
            return NSColor(name: nil) { appearance in
                let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                return NSColor(radixHex: isDark ? d : l)
            }
        }

        public var color: Color {
            Color(nsColor: nsColor)
        }
    }

    // MARK: - Neutral Gray Scale (Steps 1–12)
    public static let gray1  = HexPair(light: 0xFCFCFC, dark: 0x111111)
    public static let gray2  = HexPair(light: 0xF9F9F9, dark: 0x191919)
    public static let gray3  = HexPair(light: 0xF0F0F0, dark: 0x222222)
    public static let gray4  = HexPair(light: 0xE8E8E8, dark: 0x2A2A2A)
    public static let gray5  = HexPair(light: 0xE0E0E0, dark: 0x313131)
    public static let gray6  = HexPair(light: 0xD9D9D9, dark: 0x3A3A3A)
    public static let gray7  = HexPair(light: 0xCECECE, dark: 0x484848)
    public static let gray8  = HexPair(light: 0xBBBBBB, dark: 0x606060)
    public static let gray10 = HexPair(light: 0x838383, dark: 0x7B7B7B)
    public static let gray11 = HexPair(light: 0x646464, dark: 0xB4B4B4)
    public static let gray12 = HexPair(light: 0x202020, dark: 0xEEEEEE)

    // MARK: - Semantic Surfaces
    public static let sidebarShell     = gray2
    public static let sidebarSelected  = HexPair(light: 0xFCFCFC, dark: 0x222222)
    public static let paneBackground   = gray1
    public static let panelBackground  = gray2
    public static let inputBackground  = HexPair(light: 0xFCFCFC, dark: 0x191919)
    public static let popoverSurface   = HexPair(light: 0xFCFCFC, dark: 0x191919)
    public static let userBubble       = gray3
    public static let uiElement        = gray3
    public static let uiHover          = gray4
    public static let uiActive         = gray5
    public static let borderSubtle     = gray6
    public static let borderControl    = gray7
    public static let borderHover      = gray8
    public static let textPlaceholder  = gray10
    public static let textSecondary    = gray11
    public static let textPrimary      = gray12

    // MARK: - Accents (Blue / Jade / Amber / Red)
    public static let blue3  = HexPair(light: 0xE6F4FE, dark: 0x0D2847)
    public static let blue8  = HexPair(light: 0x5EB1EF, dark: 0x2870BD)
    public static let blue9  = HexPair(light: 0x0090FF, dark: 0x0090FF)
    public static let blue11 = HexPair(light: 0x0D74CE, dark: 0x70B8FF)

    public static let jade3  = HexPair(light: 0xE6F7ED, dark: 0x0F2E22)
    public static let jade9  = HexPair(light: 0x29A383, dark: 0x29A383)
    public static let jade11 = HexPair(light: 0x208368, dark: 0x1FD8A4)

    public static let amber3  = HexPair(light: 0xFFF7C2, dark: 0x302008)
    public static let amber7  = HexPair(light: 0xF3D673, dark: 0x694D1E)
    public static let amber9  = HexPair(light: 0xFFC53D, dark: 0xFFC53D)
    public static let amber11 = HexPair(light: 0xAB6400, dark: 0xFFCA16)

    public static let red3  = HexPair(light: 0xFEEBEC, dark: 0x3B1219)
    public static let red9  = HexPair(light: 0xE5484D, dark: 0xE5484D)
    public static let red11 = HexPair(light: 0xCE2C31, dark: 0xFF9592)

    // MARK: - Member Avatars (Step 3 bg + Step 6 ring + Step 11 ink)
    public struct AvatarPalette: Sendable {
        public let bg: HexPair
        public let ring: HexPair
        public let ink: HexPair
    }

    public static let tealAvatar = AvatarPalette(
        bg: HexPair(light: 0xE0F8F3, dark: 0x0D2D2A),
        ring: HexPair(light: 0xA1DED2, dark: 0x145750),
        ink: HexPair(light: 0x008573, dark: 0x0BD8B6)
    )

    public static let bronzeAvatar = AvatarPalette(
        bg: HexPair(light: 0xF6EDEA, dark: 0x262220),
        ring: HexPair(light: 0xDFCDC5, dark: 0x493E3A),
        ink: HexPair(light: 0x7D5E54, dark: 0xD4B3A5)
    )

    public static let plumAvatar = AvatarPalette(
        bg: HexPair(light: 0xFBEBFB, dark: 0x351A35),
        ring: HexPair(light: 0xE9C2EC, dark: 0x5E3061),
        ink: HexPair(light: 0x953EA3, dark: 0xE796F3)
    )

    public static let slateAvatar = AvatarPalette(
        bg: gray3,
        ring: gray6,
        ink: gray11
    )

    public static func avatarPalette(for name: String, hint: String? = nil) -> AvatarPalette {
        let h = (hint ?? "").lowercased()
        let n = name.lowercased()
        if h == "teal" || n == "lila" { return tealAvatar }
        if h == "bronze" || n == "antigravity" { return bronzeAvatar }
        if h == "plum" || n == "codex" { return plumAvatar }
        return slateAvatar
    }
}

public extension NSColor {
    convenience init(radixHex hex: UInt32, alpha: CGFloat = 1.0) {
        let r = CGFloat((hex >> 16) & 0xFF) / 255.0
        let g = CGFloat((hex >> 8) & 0xFF) / 255.0
        let b = CGFloat(hex & 0xFF) / 255.0
        self.init(srgbRed: r, green: g, blue: b, alpha: alpha)
    }
}
