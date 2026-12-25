# Lila Code Postmortems

记录 `lila-code` 在原生 macOS（SwiftUI + AppKit / TextKit 2）与 Go 本地核心开发中踩过的真实坑与根因修复。修改相关模块前先快速浏览对应复盘，避免重复踩坑。

| 编号 | 领域 | 主题 |
| --- | --- | --- |
| [001](001-textkit2-pane-resize-jitter.md) | macOS UI / TextKit 2 | 打开右侧面板导致主对话区反复跳动 |
| [002](002-composer-mention-outside-click-race.md) | macOS UI / Composer | 点击输入框聚焦导致 `@` 弹窗闪现与外部关闭冲突 |
| [003](003-live-stream-vs-snapshot-and-ambient-cpu.md) | SwiftUI / Go Core | 流式对账竞态、等待动画主线程唤醒与本地端口防护 |
