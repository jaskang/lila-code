# lila-code

Vendor-neutral 的多 Agent 编排工作台（ADE）：基于本地 Rust 宿主服务 `lila-core`，通过原生协议（`agy acp`、`codex app-server`）无损调度本机 `agy` 与 `codex`，并支持直接配置与调用各类 API 模型服务商，以共享版本化工件、平台级 MCP 工具与 `.agents/skills/` 驱动跨模型协作。

直接在浏览器打开[桌面设计原型](./docs/prototype.html)即可预览与操作。完整产品形态与架构设计见 [产品形态与架构设计文档v1.md](./docs/产品形态与架构设计文档v1.md)。

## 项目结构

- `crates/lila-protocol`：纯 Rust 协议类型（Project / Task / AgentProfile / ModelProvider / LocalAgentStatus / UsageSummary / WorkerSession / Artifact / HumanGate / QuotaSnapshot / `seq` EventEnvelope / MCP DTO）
- `crates/lila-core`：SQLite WAL 持久化、版本化工件 Diff、CAS 幂等审批与异步唤醒、`.agents/skills/` 扫描器、`agy` + `codex` 本地探测与双额度采集、三路异步 Runtime（`AgyAcpSession` / `CodexAppServerSession` / `ApiProviderSession`）、10 个 Lila Orchestrator MCP 工具、Axum HTTP + WebSocket 服务端
- `crates/lila-cli`：命令行入口（`serve` / `doctor` / `smoke` / `smoke --with-mcp` / `mcp-bridge`）
- `apps/desktop`：基于 `longbridge/nsh 0.10` + `nsh-longbridge` + `ext/lila-code-native` 的原生 macOS 桌面应用（[桌面设计规范](./DESIGN.md)、自动拉起本地 `lila-core`、空间与项目群聊、按需展开的成员和审阅侧栏、模型/服务商/本地 Agent/用量设置中心）
- `skills/`：官方内置 `.agents/skills/` 编排模板

## 在 Mac 上开始一次协作

1. 在左上角选择空间。点「项目」旁的「＋」打开代码仓库或创建无仓库项目。没有可用模型时，点输入框里的「配置模型」。在项目群聊写下目标，或点快捷操作填入草稿。
2. 在「空间角色」里添加成员，选择模型、支持的推理强度和提示词。点击右上角的成员头像展开侧栏。没有点名时由主助手回复，点名多人时按顺序接力。点已选成员可将其移到第一位。
3. 用 `⌘N` 另开话题，首次发送时自动取标题。`⌘K` 搜索当前空间的项目、话题、公开消息、模型和技能。`⌘I` 打开审阅，`⌘B` 切换左栏。
4. 从「待确认」打开审批卡，按送审时的文档版本做决定。代码改动覆盖整个 Git 工作区。已归档话题可恢复，移除项目会清除本地对话记录并保留磁盘文件。

### 数据范围

- 首次升级时，旧项目归入工作空间。原任务保留原 ID、消息、文档和审批，单独显示为话题。旧审批若没有可靠的文档版本，可要求重新送审。
- 同一对话内共享近期公开消息。空间概览默认汇总同空间项目的状态、概况和待确认事项。需要引用原文时，选中一条群消息并确认，发送前仍可编辑。空间划分控制应用提供的上下文，本机工具能访问的文件由各自的沙盒配置决定。
- 模型连接由本机共用。直连 API 只能处理发送给它的文本，首次在对话中使用时需确认。请检查附加的技能和文档是否适合共享。草稿在本次打开期间保留。

## 快速启动与验证

只需一个终端即可启动桌面端（App 会通过原生模块 `LilaHost.ensureCore` 自动检测并拉起本地 `lila-core`，无需再开第二个终端）：

```sh
# 1. 构建本地 lila-core / lila-cli 二进制（首次或后端有改动时执行）
cargo build -p lila-cli

# 2. 直接启动原生桌面应用（自动拉起 lila-core）
nsh run apps/desktop
# 或开发热重载模式：
# nsh dev apps/desktop

# 3. 一键打包独立 macOS 应用（内嵌 release 版 lila 二进制与内置 skills，双击即用）
./scripts/package-macos.sh
open "dist/Lila Code.app"
```

### 测试与诊断命令

```sh
# 运行 Rust Workspace 全部单元与集成测试
cargo test --workspace

# 检查 NSH 桌面端 TypeScript + Rust 原生模块并运行 UI 测试
nsh check apps/desktop
nsh test apps/desktop

# 检查本机 agy / codex 实时额度与发现的 Skills
cargo run -p lila-cli -- doctor

# 实测 agy acp 与 codex app-server 原生会话握手 + 动态 MCP 注入
cargo run -p lila-cli -- smoke --with-mcp
```
