# 001: 打开右侧面板导致主对话区反复跳动

## 现象
点击聊天流中的 `.md` 文档链接打开右侧阅读面板时，主对话区发生剧烈上下跳动。

## 根因
1. **TextKit 2 宽度互相拉锯**：`NSTextView` 启用 `widthTracksTextView = true` 后，AppKit 在每次 `layout()` 把 `textContainer.containerSize.width` 重置回旧 `bounds.width`，与 SwiftUI `sizeThatFits(width:)` 传入的新宽度反复乒乓。
2. **`LazyVStack` + `.defaultScrollAnchor(.bottom)` 估算振荡**：宽度变化使视口上方未挂载的 `NSViewRepresentable` 估算高度变化，底部锚点不断重算偏移量。
3. **水平缩放误触发 `contentGrew` 滚底**：窗口或侧栏调宽让正文重新折行增高，`onScrollGeometryChange` 误判为新消息到达，在动画每帧排队执行异步 `scrollToBottom`。

## 修复与防线
- [NativeMarkdownView.swift](../../apps/macos/Sources/LilaCode/Views/NativeMarkdownView.swift)：关闭 `widthTracksTextView` 与 `isVerticallyResizable`，按整像素宽度精确缓存 `measuredSize`。
- [ChatPaneView.swift](../../apps/macos/Sources/LilaCode/Views/ChatPaneView.swift)：消息流使用精确布局的 `VStack`；`onScrollGeometryChange` 检测 `visibleWidth` 变化时直接跳过自动滚底，并取消未完成的旧滚动任务。
- 拖拽调宽期间通过 `AppStore.isResizingPanes` 静默屏蔽 `TracklessOverlayScroller` 绘制，防止内容高度变化闪出滚动条。
