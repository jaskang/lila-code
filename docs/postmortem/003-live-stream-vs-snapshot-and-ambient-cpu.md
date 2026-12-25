# 003: 流式对账竞态、等待动画主线程唤醒与本地端口防护

## 背景与防线（借鉴 `yetone/alma` PM-011 / PM-429 / PM-432 / PM-448 / PM-449）

1. **禁止用 HTTP 快照直接覆盖实时聊天数组**
   - [RoomLedger.swift](../../apps/macos/Sources/LilaCode/Models/RoomLedger.swift) 记录每条实时写入时间 `liveWrites` 与回滚墓碑 `tombstones`。
   - `AppStore.loadRoomDetails` 在发起 HTTP 请求前先捕获 `requestedAt`，回来后必须走 `roomLedger.reconcile(current:snapshot:requestedAt:)`，确保滞后快照绝不抹除或截断已到达的流式回复与乐观用户消息。
   - **同 ID 升级与跨工具隔离**：相同事件 ID 的实时写入若晚于 `requestedAt`，保留更长实时文本；非同 ID 合并严格限于紧邻末尾的同 worker 文本段，绝不越过工具调用边界覆盖前文。双端共享用例见 [snapshot-reconcile.json](../../shared/fixtures/snapshot-reconcile.json) 与 [message-stream.json](../../shared/fixtures/message-stream.json)。

5. **消息发送幂等（`client_message_id`）与持久化回执**
   - Go Core SQLite 表 `client_receipts` 原子占位去重（[store.go](../../core/internal/store/store.go)、[execution.go](../../core/internal/service/execution.go)），校验失败自动释放 pending 占位允许修正后重试；已受理后重复提交直接返回已有回执，绝不重复建任务。
   - Swift `ChatDraft` 携带唯一 `clientMessageID`，断线时自动查询 `GET /v1/rooms/{id}/receipts/{client_id}` 核对是否已受理，真正失败回退草稿时保留同一 `clientMessageID` 以便幂等重试。回归测试见 [fixtures_test.go](../../core/internal/service/fixtures_test.go)。

2. **等待态循环动画不得使用 SwiftUI `TimelineView(.animation)`**
   - [NativeComponents.swift](../../apps/macos/Sources/LilaCode/Views/Components/NativeComponents.swift) 中 `ShimmerText` 与 `AmbientThinkingDots` 统一走原生 `CALayer` / `CAAnimation`（限帧 `30fps`），交由 WindowServer 渲染进程执行，主线程零唤醒。

3. **高频流式输出节流与前缀冻结**
   - `AppStore` 对 `worker_message_delta` 做首字 0ms 直出 + 后续 ~85ms 合帧，并缓存 `groupedBlocks`。
   - `NativeMarkdownView` 在 `isStreaming == true` 时通过 `MarkdownBlockParser.splitStreamingProse` 冻结已完成段落，仅重排末尾活跃段；完成后合并为单块 TextKit 2 保留跨段选文。

4. **本地 HTTP/WS 服务防御浏览器跨站与 DNS 重绑定**
   - [server.go](../../core/internal/server/server.go) 强制校验 `Host` 为回环地址、`Origin` 为空或本机回环、禁止 `Origin: null` 与 `Sec-Fetch-Site: cross-site / same-site`，并配齐单测 [server_test.go](../../core/internal/server/server_test.go)。
