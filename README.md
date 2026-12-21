# lila-code

Vendor-neutral 的多 Agent 编排工作台（ADE）：基于本地 Rust 宿主服务 `lila-core`，通过原生协议（`agy acp`、`codex app-server`）无损调度本机 `agy` 与 `codex`，并支持直接配置与调用各类 API 模型服务商，以共享版本化工件、平台级 MCP 工具与 `.agents/skills/` 驱动跨模型协作。

完整产品形态与架构设计见 [产品形态与架构设计文档v1.md](./docs/产品形态与架构设计文档v1.md)。

## 项目结构

- `crates/lila-protocol`：纯 Rust 协议类型（Project / Task / AgentProfile / ModelProvider / LocalAgentStatus / UsageSummary / WorkerSession / Artifact / HumanGate / QuotaSnapshot / `seq` EventEnvelope / MCP DTO）
- `crates/lila-core`：SQLite WAL 持久化、版本化工件 Diff、CAS 幂等审批与异步唤醒、`.agents/skills/` 扫描器、`agy` + `codex` 本地探测与双额度采集、三路异步 Runtime（`AgyAcpSession` / `CodexAppServerSession` / `ApiProviderSession`）、10 个 Lila Orchestrator MCP 工具、Axum HTTP + WebSocket 服务端
- `crates/lila-cli`：命令行入口（`serve` / `doctor` / `smoke` / `smoke --with-mcp` / `mcp-bridge`）
- `apps/desktop`：基于 `longbridge/nsh 0.10` + `nsh-longbridge` + `ext/lila-code-native` 的原生 macOS 桌面应用（Rex `Merino Dark/Light` 极简视觉、自动拉起本地 `lila-core`、Welcome Setup、700px 居中流式对话、按需审查抽屉、模型/服务商/本地 Agent/用量设置中心）
- `skills/`：官方内置 `.agents/skills/` 编排模板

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
