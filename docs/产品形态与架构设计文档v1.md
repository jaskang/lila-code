# lila-code 产品形态与架构设计文档（v1）

> **定位**：面向工程与知识工作的 **Vendor-neutral 多 Agent 编排工作台（ADE）**。  
> 以 **BYOS（Bring Your Own Subscription）** 方式无损接入本机 `agy`（Gemini 4 Neon 等）与 `codex`（GPT Astra 等），用**共享上下文工件层 + 平台级 MCP 编排原语 + `.agents/skills/`**，彻底解决单任务内跨模型切换与上下文割裂问题，并为二期**手机端远程控制**与**多任务并行调度**奠定统一底座。

---

## 1. 产品定位与核心原则

### 1.1 我们解决什么问题
- **核心痛点（P0）**：在同一开发任务中需要发挥不同模型/工具的优势（如用 Neon 做架构设计与全局审视，用 Astra 做代码挑刺、工程实施与测试验证），但目前必须在多个客户端间频繁切换，靠手工复制粘贴或生成临时文件来搬运上下文。
- **演进痛点（P1 / 二期）**：离开电脑时的远程状态查看、方案审批与指令下发（手机端遥控），以及同时并行推进多个隔离任务（Git Worktree 并发调度）。

### 1.2 四条不可动摇的设计原则
1. **平台做通用底座，流程由 Skill 定义**：不在产品 UI 或 Core 中写死任何具体开发流程（如固定的五步表单）。「Neon 设计 ⇄ Astra 审方案 → Neon 修订 → Astra 实施 → 双模型并行验收」只是基于平台原语编写的内置 Skill。
2. **原生无损接入，只做加法不做替换**：不调裸模型 API 重造 Coding Agent Loop，而是直接通过官方协议驱动本机 `agy` 和 `codex` 进程，100% 保留它们自带的文件/终端工具、沙盒、Skills、Plugins、MCP 与账号体系，再通过动态挂载 **Lila MCP Server** 为它们叠加跨 Agent 协作能力。
3. **共享状态归属平台，而非绑定单家 CLI**：Task 状态、版本化共享工件（Artifacts）、白板（Whiteboard）、审批记录和事件流统一由 `lila-core` 托管，跨 Agent 交接不再靠全量互喂聊天记录。
4. **Core 与 UI 彻底解耦，多端平等接入**：桌面端（一期）与手机端（二期）均作为纯网络瘦客户端，通过同一套 HTTP + WebSocket 事件流协议连接本地常驻 `lila-core`，禁止桌面端走特权 IPC 后门。

### 1.3 明确的非目标（Non-Goals）
- 不替代专业代码编辑器（如 Zed / VS Code / JetBrains）：本应用聚焦于编排调度、Spec 审阅、Diff 验收与人机审批，手改代码一键 `Open in IDE`。
- 不自建通用 LLM 工具执行引擎，不二次转售模型 Token。
- 一期不做跨机器分布式集群调度或云端托管沙盒。

---

## 2. 本机协议实测结论（技术可行性锚点）

在确定架构前，已对本机环境完成实测验证：

| 依赖组件 | 本机实测版本 | 实测确认的核心能力 |
| :--- | :--- | :--- |
| **Rust 工具链** | `rustc 1.99.1` / `cargo 1.99.1` | 已就绪，可直接采用 Rust 2024 Workspace |
| **`agy` (`agy acp --stdio`)** | `1.5.25` | 实测 `initialize` 与 `session/new` 握手通过：<br>• `protocolVersion: 1`，默认 `--include-default-customizations=true`<br>• `sessionCapabilities`: 原生支持 `resume` / `fork` / `load` / `list` / `close` / `additionalDirectories`<br>• `session/new` 原生支持 `cwd`、`mcpServers`，返回可用 `models`（`gemini-4-neon-*`、`carbon`、`hydrogen`、`orchestrator`、`claude-*`）、`modes`（`default`、`accept-edits`、`auto`、`plan`）与 `configOptions`<br>• `_meta.antigravity.systemPrompt.append: true`（支持干净追加任务级编排说明）<br>• 支持 `--process-per-session` 与 `--sandbox` |
| **`agy` 额度采集** | `agy usage --json` | 直接输出结构化 JSON（`command.data.groups[]` → `buckets[]`，含 `5h` / `weekly` 窗口的 `remaining_fraction` 与 ISO-8601 `reset_time`） |
| **`codex` (`codex app-server`)** | `0.174.0` | 原生支持 `stdio://` / `unix://` / `ws://` 与 `generate-json-schema`（已导出完整 v2 Schema，110 个客户端请求 / 10 个服务端审批与工具回调 / 87 个流式通知）：<br>• 线程与执行：`thread/start`、`thread/resume`、`thread/fork`、`thread/read`、`thread/revert`、`turn/start`、`turn/steer`（中途纠偏）、`turn/interrupt`、`review/start`<br>• 动态工具与 MCP：启动时 `-c mcp_servers.<name>=...` 临时注入（不污染 `~/.codex/config.toml`），同时协议自带 `item/tool/call` 动态工具回调<br>• 审批冒泡：`item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`、`item/tool/requestUserInput`<br>• 额度与技能：`account/rateLimits/read`、`account/rateLimits/updated`、`account/usage/read`、`model/list`、`skills/list`、`skills/extraRoots/set` |

---

## 3. 核心领域模型（Domain Model）

```mermaid
erDiagram
    PROJECT ||--o{ TASK : contains
    PROJECT ||--o{ AGENT_PROFILE : overrides
    TASK ||--o{ WORKER_SESSION : runs
    TASK ||--o{ ARTIFACT : owns
    ARTIFACT ||--o{ ARTIFACT_VERSION : tracks
    TASK ||--o{ HUMAN_GATE : pauses_on
    TASK ||--o{ EVENT_LOG : appends
    WORKER_SESSION ||--o{ PERMISSION_REQUEST : raises
```

| 实体 | 职责与核心字段 |
| :--- | :--- |
| **`Project`** | 对应一个本地 Git 仓库路径；自动扫描 `<repo>/.agents/skills/`（合并全局 `~/.agents/skills/`）并可配置项目级默认 `AgentProfile` 与工作流偏好。 |
| **`Task`** | 用户的核心工作单元。绑定 `workspace_path`（一期默认项目根目录，二期可选自动创建 Git Worktree）、当前 Lead Worker、Whiteboard 摘要与单调递增的事件流（`seq`）。 |
| **`AgentProfile`** | 命名的角色预设，将底层 Runtime 细节抽象为语义角色（例：`neon-architect` = `agy` + `gemini-4-neon-high` + `plan/read-only`；`astra-reviewer` = `codex` + `gpt-astra` + `read-only`；`astra-builder` = `codex` + `gpt-astra` + `workspace`）。 |
| **`WorkerSession`** | 一次真实的底层 `agy acp` 或 `codex app-server` 会话实例。记录 `runtime_kind`、`native_session_id`、父调用者 `parent_worker_id`（形成调用树）、`access_level` 与运行状态（`running` / `waiting_approval` / `idle` / `completed` / `failed`）。**每个 Worker 均实时可见，且允许用户随时点入插话或接管。** |
| **`Artifact`** | Task 级共享文档（如 `spec.md`、`plan-review.md`、`acceptance.md`）。每次写入自动生成不可变 **`ArtifactVersion`（v1, v2, v3...）**，记录作者（`worker_id` 或 `human`）与变更摘要，前端自动渲染版本间 Diff。 |
| **`HumanGate` / `PermissionRequest`** | 持久化且幂等的人机交互对象（`pending → approved / rejected / commented`）。覆盖 Skill 主动发起的「方案确认/分歧裁决」以及底层 Agent 冒泡的「命令/文件写权限审批」，确保桌面与手机端操作状态严格一致。 |
| **`EventLog`** | SQLite 持久化的按 `seq` 排序的追加日志。所有流式输出、状态跃迁、工件变更与审批事件均先落盘再广播，支持任意客户端断线重连后携带 `last_seq` 秒级补齐。 |

---

## 4. 系统架构设计

```mermaid
flowchart TB
    subgraph Clients["瘦客户端层 (纯网络协议，无特权 IPC)"]
        Desktop["一期: lila-desktop\nRust + GPUI + gpui-kit 1.0"]
        Mobile["二期: lila-mobile\n(nsh / 原生 / Mobile Web)\nvia Tailscale / 加密 Relay"]
        CLI["lila-cli\nDaemon 启停 / 状态 / 调试"]
    end

    subgraph Core["lila-core (常驻本地 Rust Daemon)"]
        API["HTTP + WebSocket API\n(Bearer Token / 设备配对)"]
        EventBus["Event Log & Broadcaster\n(SQLite + seq 增量同步)"]
        Orchestrator["Task / Artifact / Gate Manager\n& NotificationSink"]
        McpSrv["Lila Orchestrator MCP Server\n(按 Task 鉴权路由)"]
        SkillMgr["Skill Registry\n(~/.agents/skills & repo/.agents/skills)"]
        QuotaMgr["Quota Collector\n(agy usage + codex rateLimits)"]
        GitMgr["Git & Diff Engine\n(gix/git2 + 二期 Worktree)"]

        subgraph Adapters["Runtime Adapter Layer"]
            AgyAdp["AgyAcpAdapter\n(ACP JSON-RPC over stdio)"]
            CodexAdp["CodexAppServerAdapter\n(Codex v2 JSON-RPC)"]
        end
    end

    subgraph Runtimes["本机原生 Agent 进程 (BYOS · 100% 保留自带能力)"]
        Agy["agy acp --stdio\n(Gemini 4 Neon 等)"]
        Codex["codex app-server\n(GPT Astra 等)"]
    end

    Desktop <-->|HTTP / WS| API
    Mobile -.->|TLS + Token| API
    CLI <-->|HTTP / WS| API

    API <--> EventBus
    API <--> Orchestrator
    Orchestrator <--> EventBus
    Orchestrator <--> McpSrv
    Orchestrator <--> SkillMgr
    Orchestrator <--> GitMgr
    API <--> QuotaMgr

    Orchestrator <--> AgyAdp
    Orchestrator <--> CodexAdp
    AgyAdp <--> Agy
    CodexAdp <--> Codex

    Agy <-->|MCP Tool Calls| McpSrv
    Codex <-->|MCP Tool Calls| McpSrv
```

### 4.1 运行时接入与权限映射策略

所有子 Agent 调用必须显式携带 `access_level`，由 Adapter 翻译为各 Runtime 的原生安全边界：

| 平台权限档位 | 适用场景 | `agy acp` 映射策略 | `codex app-server` 映射策略 |
| :--- | :--- | :--- | :--- |
| **`read-only`** | 架构设计、方案审核、交叉验收 | `mode = plan`（或拦截所有写/命令类权限请求直接拒绝） | `sandboxPolicy = read-only`，禁止文件写入与修改型命令 |
| **`workspace`** | 常规代码实施、运行测试 | `mode = default` 或 `accept-edits` + `--sandbox`；危险命令冒泡至 `PermissionRequest` | `sandboxPolicy = workspace-write`；越权或高危命令通过 `requestApproval` 冒泡给用户 |
| **`full`** | 用户显式授权的特殊维护任务 | `mode = auto`（高危动作仍可拦截） | 宽松审批策略，仅限用户显式开启 |

---

## 5. 平台级 Lila MCP 协作工具契约

`lila-core` 为每个运行中的 Task 暴露统一的本地 MCP 端点（附带 `task_id` 与 `caller_worker_id` 上下文令牌），让任何主控 Agent（无论是 `agy` 还是 `codex`）都能通过纯 Markdown Skill 驱动跨模型协作：

| MCP 工具名 | 核心参数 | 语义与行为 |
| :--- | :--- | :--- |
| `lila_list_profiles` | 无 | 返回当前项目可用的异构 Agent Profile 列表、对应模型及健康/额度状态。 |
| `lila_invoke_agent` | `profile`, `prompt`, `access_level`, `artifact_refs[]`, `session_mode` (`fresh` \| `resume:<worker_id>`) | 拉起或续接指定异构 Agent；自动在 UI 创建/激活实时可见的 Worker 块；自动将引用的最新 Artifact 路径/摘要注入目标上下文；返回 `worker_id`、最终摘要与新产出的 Artifact 列表。 |
| `lila_parallel_agents` | `calls[]`（同 `invoke_agent` 参数数组） | 并发扇出多个异构 Agent（如 `neon-verifier(fresh)` + `astra-verifier(fresh)` 同时验收），在 UI 并排实时流式呈现，汇总全部结果返回主控。 |
| `lila_artifact_write` | `name`, `content`, `change_summary` | 创建或更新 Task 共享工件，自动递增版本号（`v1 → v2`），记录作者并触发桌面端 Diff 刷新。 |
| `lila_artifact_read` | `name`, `version?` | 读取指定工件的最新版或历史版本内容。 |
| `lila_artifact_diff` | `name`, `from_version`, `to_version` | 获取某工件两个版本之间的结构化 Unified Diff，避免重读全文。 |
| `lila_task_context_read` | `worker_id?`, `limit?`, `query?` | 借鉴 T3 Code `t3_thread_read`：允许接力 Agent 按需反查同 Task 内其他 Worker 的关键消息、工具结果或决议，防止上下文过载。 |
| `lila_whiteboard_update` | `goal?`, `decisions[]?`, `open_questions[]?`, `status_note?` | 借鉴 SuperHive 白板：更新当前 Task 的共享公共事实。 |
| `lila_request_human_review` | `title`, `summary`, `artifact_refs[]?`, `options[]?` | 创建持久化 `HumanGate`，暂停当前调用并向桌面端（及二期手机端）发送提醒；用户批准、拒绝或填写批注后，将人类裁决结果作为工具返回值交回主控 Agent。 |

---

## 6. `.agents/skills/` 体系与首个内置 Skill 运转示例

### 6.1 Skill 发现与优先级
1. **仓库级**：`<repo>/.agents/skills/<skill-name>/SKILL.md`（最高优先级，可覆盖团队规范）
2. **用户全局级**：`~/.agents/skills/<skill-name>/SKILL.md`
3. **内置编排 Skills**：随 `lila-code` 分发的官方编排模板（用户可一键复制到 `~/.agents/skills/` 自定义微调）

> 由于遵循通用 `.agents/skills/` 规范，`lila-code` UI、`agy`、`codex` 三方天然共享同一份 Skill 文件，零重复维护。

### 6.2 内置 Skill 示例：`dual-model-arch-flow` 执行时序
下面展示了你的高频工作流如何在**零硬编码 UI 流程**的前提下，由一份标准 Skill 驱动运行：

```mermaid
sequenceDiagram
    actor User as 开发者 (桌面 / 二期手机)
    participant Lead as Lead: Neon (agy acp)
    participant Core as lila-core (MCP + Artifacts)
    participant Rev as Worker: Astra (codex · read-only)
    participant Build as Worker: Astra (codex · workspace)
    participant VerN as Verifier: Neon (fresh · read-only)
    participant VerA as Verifier: Astra (fresh · read-only)

    User->>Lead: 发起任务 + /dual-model-arch-flow
    Lead->>Core: lila_artifact_write("spec.md", v1)
    Lead->>Core: lila_invoke_agent(astra-reviewer, read-only, ["spec.md"])
    Core->>Rev: 启动只读审核 (UI 实时流式展示)
    Rev->>Core: lila_artifact_write("plan-review.md", v1)
    Rev-->>Lead: 返回审核摘要与风险点
    Lead->>Core: lila_artifact_write("spec.md", v2)
    Lead->>Core: lila_request_human_review("确认 Spec v2", diff v1->v2)
    Core-->>User: 弹出 Human Gate 卡片 + Spec v1->v2 Diff
    User->>Core: 点击「批准并实施」(可附批注)
    Core-->>Lead: 返回人类裁决

    Lead->>Core: lila_invoke_agent(astra-builder, workspace, ["spec.md"])
    Core->>Build: 实施代码与测试 (越权命令自动冒泡给用户审批)
    Build-->>Lead: 返回变更摘要与测试结果

    Lead->>Core: lila_parallel_agents([neon-verifier(fresh), astra-verifier(fresh)])
    par 并行双模型验收
        Core->>VerN: 对照 spec.md 与 git diff 做架构/需求验收
    and
        Core->>VerA: 对照 git diff 做代码质量/边界/测试验收
    end
    VerN-->>Core: 验收报告 A
    VerA-->>Core: 验收报告 B
    Core-->>Lead: 汇总双模型验收结果
    Lead->>Core: lila_artifact_write("acceptance.md", v1)
    Lead-->>User: 呈现双模型联合验收结论与最终 Code Diff
```

---

## 7. 桌面端视觉系统与交互设计（Rex Merino × Lila Desktop Design System v2.1 · NSH）

> 融合 **Rex (`huacnlee/nex`) `Merino Dark` / `Merino Light` 实色极简壳体** 与 **`lila-agent/DESIGN.md`（Lila Desktop Design System v2.1）的克制语义色与居中对话流**，基于 `longbridge/nsh 0.10`（AppKit 原生渲染）与 `longbridge/nsh-longbridge` 组件库构建，所有主题令牌统一收敛在 `apps/desktop/theme.json`。

### 7.1 视觉原则与一体式窗壳
- **实色极简外壳 + 锐利 1px 边界（零模糊大卡片阴影）**：
  - **Light（Merino Light）**：`#e2e2e4` 浅灰侧栏托起 `#ffffff` 纯白全高圆角工作区大卡片 + `#d1d2d5` 锐利 `1px` 实线边界（无外阴影）；
  - **Dark（Merino Dark）**：`#1b1d20` 深炭侧栏托起 `#101214` 墨黑工作区大卡片 + `#2e3135` 锐利 `1px` 实线边界；
  - 语义色严格克制：`info`（经典蓝）、`success`（翡翠绿）、`warning`（琥珀金）、`destructive`（珊瑚红）。
- **Rex 式极简三态视图**：
  - **首次引导（Welcome Setup）**：无项目时呈现干净引导页，展示本机 `agy` / `codex` 自动探测结果与原生 macOS 文件夹选择器（`LilaHost.pickFolder()`）。
  - **工作台（Workspace）**：隐藏式 macOS 标题栏（`height: 40`, 交通灯居中对齐）；左侧 `240px` 极简侧栏（新建任务 / 项目与任务树 / 底部极简设置、用量与浅深色切换图标）；右侧全高圆角主卡承载 `700px` 居中阅读流、`ActionCard` 人类审批卡片、底部 `PromptComposer`（内置角色/模型/直连 API 服务商选择器与紧凑 `QuotaPopover` 额度浮层），以及默认收起、按需展开的右侧审查抽屉（共享工件 Diff / 代码 Diff / 白板与成员）。
  - **设置中心（Settings）**：统一 4 大分组——**模型与本地 Agent**（本机 `agy`/`codex` 探测与路径配置、API 模型服务商 CRUD 与连通测试、Agent 角色配置）、**用量与额度**（订阅剩余进度条 + 本地 Token/轮次/延迟汇总）、**技能与 MCP**（`.agents/skills/` 浏览 + Lila MCP 状态）、**外观与通用**（浅色/深色/跟随系统 + Core 连接状态）。
- **零双终端自动宿主启动**：桌面端通过 `ext/lila-code-native`（Rust `#[module] LilaHost`）在启动时自动探测并拉起本地 `lila serve`，无需用户手动开启两个终端；同时保持严格的网络边界（所有业务数据仍只走 HTTP + WebSocket）。

---

## 8. 仓库结构与二期手机端预留

### 8.1 Rust Workspace + NSH 桌面端模块划分

```text
lila-code/
├── Cargo.toml                  # Rust Workspace 根配置
├── crates/
│   ├── lila-protocol/          # 纯数据结构 crate：API DTO、WS 事件信封(seq)、Provider/Usage/Artifact/Gate/Quota 类型
│   ├── lila-core/              # 本地常驻宿主 Daemon
│   │   ├── server.rs           # Axum HTTP + WebSocket 服务、Bearer 鉴权
│   │   ├── store.rs            # SQLite WAL（Projects, Tasks, Workers, Artifacts, Gates, EventLog, Providers, Profiles, Usage）
│   │   ├── runtime/            # AgyAcpSession + CodexAppServerSession + ApiProviderSession
│   │   ├── local_agents.rs     # 本机 agy / codex 版本、模型与可用性探测
│   │   ├── mcp.rs              # Lila Orchestrator MCP Server（10 个平台编排/工件/Gate 工具）
│   │   ├── skills.rs           # .agents/skills/ 扫描与优先级合并
│   │   ├── quota.rs            # agy usage + codex rateLimits 采集
│   │   └── git.rs              # Git 状态与 Unified Diff
│   └── lila-cli/               # 命令行入口（serve / doctor / smoke / mcp-bridge）
├── apps/
│   └── desktop/                # 一期原生 macOS 桌面端（longbridge/nsh 0.10 + nsh-longbridge + Rust ext/）
│       ├── nsh.json            # App 配置、主题绑定与本地网络白名单
│       ├── theme.json          # Rex Merino Dark/Light + Lila 语义色令牌
│       ├── App.tsx             # 原生窗壳、侧栏 + 圆角主卡片路由
│       ├── ext/lila-code-native/ # Rust 原生模块（ensureCore 自动拉起 Core + macOS 原生文件夹选择器）
│       └── src/                # api.ts / store.ts / Workspace / Settings / WelcomeSetup / QuotaPopover
└── skills/                     # 官方内置编排 Skills（遵循 SKILL.md 规范）
    ├── dual-model-arch-flow/SKILL.md
    └── cross-model-review/SKILL.md
```

### 8.2 二期手机端远程控制的架构预留清单
| 预留维度 | 一期即落地的设计 | 二期接入收益 |
| :--- | :--- | :--- |
| **统一协议层** | `apps/desktop` 仅通过 HTTP/WS 连接 `lila-core`，严禁直连 SQLite 或子进程 | 手机端（可直接基于同一套 `nsh` TSX 代码或原生客户端）复用 100% 后端逻辑与 `lila-protocol` |
| **断点续传** | 所有流式输出与状态变更带全局 `seq` 落盘，WS 握手支持 `?after_seq=N` | 手机锁屏/切网重连后零丢失增量同步 |
| **幂等审批** | `HumanGate` 与 `PermissionRequest` 带唯一 ID 与版本校验（CAS 更新） | 手机点批准后桌面端毫秒级同步消卡，杜绝重复执行 |
| **安全与通道** | 从第一天区分本地 loopback 令牌与远端设备配对令牌 | 二期仅增加外网传输层（Tailscale 直连或加密 Relay + 扫码配对） |

---

## 9. 分期里程碑规划

### Phase 1（MVP — 已完成）
- **M1：Core 协议与三路 Runtime 打通**：`lila-protocol`、`lila-core`、`lila-cli`；`agy acp`、`codex app-server` 与直连 `ApiProvider`（OpenAI / Gemini / DeepSeek / Anthropic / OpenAI-Compatible）全部贯通。
- **M2：Lila MCP 编排总线 + 共享工件 + `.agents/skills/`**：10 个核心编排/工件/Gate 工具、版本化 Artifact + Diff、CAS 幂等 Human Gate、内置 `dual-model-arch-flow` / `cross-model-review` Skills。
- **M3：`nsh 0.10 + nsh-longbridge` 桌面工作台**：自动拉起本地 `lila-core`、Welcome Setup、居中流式对话与 `PromptComposer`（支持本地 Agent 与 API 服务商同台直选）、紧凑 `QuotaPopover`、按需审查抽屉与完整 4 分组 Settings。

### Phase 2（远程控制 + 并行调度 + 体验深化）
- **手机端远程控制**：设备扫码配对、远程传输通道（Tailscale / 加密 Relay）、移动端视图（可复用 `nsh`）与 Push/IM 通知。
- **多任务并发调度**：Task 级自动 Git Worktree 隔离、多任务并发监控面板、Diff 逐行划词批注回传 Agent。
- **生态扩展**：按需增加更多 ACP / CLI Runtime（如 Claude Code、OpenCode）与自定义 Skill 编辑管理界面。
