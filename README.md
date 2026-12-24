# Lila Code

**Lila Code** 是一个面向个人开发者的**100% 原生 macOS AI 项目群聊桌面客户端**（**SwiftUI + AppKit / TextKit 2 + Go 本地守护进程**，零 WebView），将你本机订阅的 **Antigravity (`agy`)** 与 **Codex (`codex`)** 汇入同一个项目群聊中自然协作。

## 核心特点

- **100% 原生 macOS 质感与 120Hz 动效**：采用 SwiftUI + AppKit（`NSVisualEffectView` 原生毛玻璃、`TextKit 2` 跨段落选文与悬浮引用胶囊、SF Symbols 原生图标过渡、弹簧动效），无任何 WebView / Electron 壳。
- **每个项目一个永久群聊 + 顶部个人助理 `Lila`**：不再在每个项目下堆积几十个失联的旧对话，上下文始终连续可检索（`⌘K` 覆盖消息、`.md` 文档、`.lila/memory.md` 与 `.lila/rules.md`）。
- **明确分工，自然协作**：群内固定 **Lila**（主助理）、**Antigravity**（方案与 `.md` 文档）、**Codex**（实现与测试）。引用任意消息或划词弹出悬浮胶囊并 `@成员` 即可精准指派。
- **活记忆与「翻篇」**：项目记忆保存在 `.lila/memory.md`，群规保存在 `.lila/rules.md`。聊长了点击「翻篇」即可清空底层上下文并自动重装记忆与群规，历史消息完整保留。
- **读并发 + 写串行保护**：同一项目内，只读调研/方案任务可并发执行，代码写入任务自动通过项目级写锁串行保护。
- **专注对话与 `.md` 方案，代码回归 IDE**：不内置冗余的代码 Diff 面板，点击即可在 Zed / Cursor / VS Code 中打开项目；聊天中出现的 `.md` 链接与裸 `.md` 文件名均可直接点击在右侧阅读器中打开。
- **严格 Radix UI Colors v3 视觉体系**：保留外层浮动大面板卡片感，内部消息流去卡片化，深色模式主对话区（`#111111`）深于侧栏（`#191919`）。

## 对话操作

- `⌘F` 在当前对话中逐条查找。按回车前往下一条，按 Esc 退出。用 `⌘K` 跨项目搜索并定位原消息。
- 成员运行时，回车或发送按钮会补充给当前成员。点名其他成员时会保留草稿，等待当前任务结束后再发送。
- 用回形针选择附件，单个文件最多 15 MB。发送时 Core 将副本存入本地数据目录，并把副本路径传给引擎。引擎能否读取文件取决于其权限。
- 翻篇时可填写摘要，保存成功后才切换上下文。留空时只保留原有记忆。聊天、记忆与群规的未保存草稿按项目保留到本次退出。
- 从 0.2.0 升级时，若客户端提示 Core 版本过旧，请先等现有任务结束，退出客户端，停止旧的 `lila-core serve` 进程，再运行 `./scripts/run-macos.sh`。

## 仓库结构

- `core/`：本地 Go 守护进程 `lila-core`（纯 Go SQLite WAL 存储、HTTP + WebSocket 事件流、真实 `agy acp --stdio` 与 `codex app-server --stdio` 适配、`.lila/memory.md` & `.lila/rules.md` 读写与注入、项目级写锁、MCP Bridge、统一搜索与额度采集）。
- `apps/macos/`：100% 原生 macOS 客户端 `LilaCode`（Swift 6.2+ SwiftUI + AppKit TextKit 2、自动拉起本地 `lila-core`、Radix UI Colors v3 动态色板、原生划词悬浮引用胶囊）。
- `scripts/run-macos.sh`：一键编译 Go `lila-core` 并启动原生 macOS 客户端。
- `docs/prototype.html` 与 `DESIGN.md`：已定稿的交互原型与视觉设计基线。

## 本地开发与验证

```bash
# 1. 运行 Go 核心测试并编译本地守护进程
cd core && go test -v ./... && go build -o ../bin/lila-core ./cmd/lila-core

# 2. 编译并运行原生 macOS 应用单元测试（Swift Testing）
cd apps/macos && swift build && swift test

# 3. 一键启动 Lila Code（自动构建并运行 Go Core + 原生 macOS 客户端）
./scripts/run-macos.sh
```
