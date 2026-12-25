import SwiftUI

enum AppShortcut: String, CaseIterable {
    case search = "全局搜索"
    case find = "查找当前对话"
    case folder = "打开本地目录"
    case ide = "在 IDE 中打开当前项目"
    case sidebar = "切换左侧栏"
    case project = "切换项目设置"
    case settings = "打开全局设置"

    var title: String { rawValue }
    var key: Character {
        switch self {
        case .search: "k"
        case .find: "f"
        case .folder: "o"
        case .ide: "o"
        case .sidebar: "b"
        case .project: "i"
        case .settings: ","
        }
    }
    var shortcut: KeyboardShortcut {
        KeyboardShortcut(KeyEquivalent(key), modifiers: self == .ide ? [.command, .shift] : .command)
    }
    var label: String { (self == .ide ? "⇧⌘" : "⌘") + key.uppercased() }
}
