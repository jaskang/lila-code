# 003: 流式对账竞态、等待动画主线程唤醒与本地端口防护

## 背景与防线（借鉴 `yetone/alma` PM-011 / PM-429 / PM-432 / PM-448 / PM-449）

1. **禁止用 HTTP 快照直接覆盖实时聊天数组**
   - [RoomLedger.swift](../../apps/macos/Sources/LilaCode/Models/RoomLedger.swift) 记录每条实时写入时间 `liveWrites` 与回滚墓碑 `tombstones`。
   - `AppStore.loadRoomDetails` 发起请求前捕获 `requestedAt`。快照返回后，`RoomLedger` 按首个事件序号排序，按最新序号及实时写入时间判断新旧。多个成员交错发言时分别维护文本段，工具调用和成员回合结束会关闭该成员的文本段。
   - 刷新后的窗口与原窗口不相交时，按分页游标向前读取直到遇到上次确认的消息。搜索旧消息只向前补页，保留实时尾部。
   - [message-stream.json](../../shared/fixtures/message-stream.json) 在两端重放相同原始事件。[snapshot-reconcile.json](../../shared/fixtures/snapshot-reconcile.json) 在 Go 检查快照和增量结果，在 Swift 检查合并结果，草稿与回滚墓碑仅适用于客户端。

2. **等待态2. **等待态循环动画不得使用 SwiftUI `TimelineView(.animation)`**
   - [NativeComponents.swift](../../apps/macos/Sources/LilaCode/Views/Components/NativeComponents.swift) 中 `ShimmerText` 与 `AmbientThinkingDots` 统一走原生 `CALayer` / `CAAnimation`（限帧 `30fps`），减少 SwiftUI 逐帧求值。实际 CPU 占用和唤醒次数需通过 Instruments 测量。

3. **高频流式输出节流与前缀冻结**
   - `AppStore` 对 `worker_message_delta` 做首字 0ms 直出 + 后续 ~85ms 合帧，并缓存 `groupedBlocks`。
   - `NativeMarkdownView` 在 `isStreaming == true` 时通过 `MarkdownBlockParser.splitStreamingProse` 冻结已完成段落，仅重排末尾活跃段；完成后合并为单块 TextKit 2 保留跨段选文。

4. **本地 HTTP/WS 服务防御浏览器跨站与 DNS 重绑定**
   - [server.go](../../core/internal/server/server.go) 强制校验 `Host` 为回环地址、`Origin` 为空或本机回环、禁止 `Origin: null` 与 `Sec-Fetch-Site: cross-site / same-site`，并配齐单测 [server_test.go](../../core/internal/server/server_test.go)。

5. **发送回执与重试**
   - `pending` 表示占位。Core 在同一笔事务中写入用户消息和 `accepted` 回执，提交后再广播。验证失败释放占位，重启时对照旧版用户事件恢复回执。向运行中的引擎补充指令后若结果不明，不自动重放。
   - 客户端用 `client_message_id` 关联乐观气泡与持久消息。原样重试会复用 ID 和已上传的附件，内容或执行参数变化时换用新 ID。受理回执只表明 Core 已记录请求，任务完成和验证另行判断。
   - 相关回归测试见 [recovery_test.go](../../core/internal/store/recovery_test.go)、[reliability_test.go](../../core/internal/service/reliability_test.go) 和 [ReliabilityTests.swift](../../apps/macos/Tests/LilaCodeTests/ReliabilityTests.swift)。
