import AppKit
import SwiftUI
import Testing
@testable import LilaCode

@MainActor
struct FormControlTests {
    private func size(_ view: some View, width: CGFloat = 210) -> NSSize {
        NSHostingView(rootView: view.frame(width: width)).fittingSize
    }

    @Test func alignedSettingsRowsDoNotResizeOnEditOrDisable() {
        let path = String(repeating: "/目录/cli", count: 30)
        let choices = [LilaChoice("auto", "自动检测"), LilaChoice("long", path)]
        let field = TextField("CLI", text: .constant(path)).formField()
        let select = LilaSelect(label: "IDE", selection: .constant("long"), options: choices)
        let button = Button("保存配置") {}.buttonStyle(.lilaPrimary)
        let expected = NSSize(width: 210, height: 32)
        #expect(size(field) == expected)
        #expect(size(field.disabled(true)) == expected)
        #expect(size(select) == expected)
        #expect(size(select.disabled(true)) == expected)
        #expect(size(button) == expected)
        #expect(size(button.disabled(true)) == expected)
        #expect(size(SecureField("密码", text: .constant("")).formField()) == expected)
    }

    @Test func multilineFormKeepsRoomForNotesAndErrors() {
        func note(invalid: Bool) -> NSSize {
            size(TextField("摘要", text: .constant("第一行\n第二行"), axis: .vertical)
                .lineLimit(3...6).formField(multiline: true, invalid: invalid))
        }
        #expect(note(invalid: false).height > 60)
        #expect(note(invalid: true) == note(invalid: false))
    }

    @Test func optionalEngineAndLongModelListsFitInPopover() {
        let engines: [LilaChoice<RuntimeKind?>] = [.init(nil, "自动"), .init(.codex, "Codex"), .init(.agy, "Antigravity")]
        let list = ChoiceList(options: engines, selection: nil, choose: { _ in })
        #expect(size(list, width: 256).height == 106)
        let models = (0..<100).map { LilaChoice($0, "model-\($0)") }
        let many = ChoiceList(options: models, selection: 99, choose: { _ in })
        #expect(size(many, width: 256).height == 300)
        let empty = LilaSelect(label: "模型", selection: .constant("missing"), options: [])
        #expect(size(empty).height == 32)
    }

    @Test func themeSegmentsKeepSameSizeInEveryMode() {
        for choice in ThemeChoice.allCases {
            let segments = LilaSegments(label: "外观主题", selection: .constant(choice),
                                        options: ThemeChoice.allCases.map { .init($0, $0.rawValue) })
            #expect(size(segments, width: 220).height == 34)
        }
    }
}

extension FormControlTests {
    @Test func choiceListNavigatesFromCurrentValueAndCommitsOnReturn() async throws {
        // Route events directly to a hidden window, without acquiring keyboard focus from the user's app.
        _ = NSApplication.shared
        let window = NSWindow(contentRect: NSRect(x: -1000, y: -1000, width: 300, height: 180),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        var choices: [String] = []
        let list = ChoiceList(options: [LilaChoice("a", "A"), .init("b", "B"), .init("c", "C")],
                              selection: "b", choose: { choices.append($0) })
        let host = NSHostingView(rootView: list)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(100))

        func press(_ characters: String, _ code: UInt16) async throws {
            let event = try #require(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: code == 36 ? [] : [.function, .numericPad],
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code))
            window.sendEvent(event)
            try await Task.sleep(for: .milliseconds(45))
        }

        try await press("\u{F701}", 125) // Down
        #expect(choices.isEmpty)
        try await press("\r", 36)
        try await press("\u{F700}", 126) // Up
        try await press("\r", 36)
        #expect(choices == ["c", "b"])
    }
}
