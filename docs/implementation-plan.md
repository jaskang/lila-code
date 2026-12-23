# Lila Code 设计稿落地实施计划（Astra 交付版）

> **设计基准**：[DESIGN.md](../DESIGN.md)、[docs/prototype.html](./prototype.html)、[apps/desktop/AGENTS.md](../apps/desktop/AGENTS.md)  
> **技术栈**：Rust (`crates/lila-protocol`, `crates/lila-core`, `crates/lila-cli`, `apps/desktop/ext/lila-code-native`) + NSH / `nsh-longbridge` (`apps/desktop`)  
> **实施策略**：分 3 期增量落地。每一期都保持 `cargo test --workspace`、`nsh check apps/desktop`、`nsh test apps/desktop` 全绿，避免一次性大爆炸重构。

---

## 0. 开工前必读：设计红线与约束

开始编码前，先确认以下红线不可违背：

1. **先冻结基线**：保持当前 [DESIGN.md](../DESIGN.md) 与 [docs/prototype.html](./prototype.html) 为唯一 UI/交互规范来源，开工前先提交现有未提交的设计稿改动（或确保实施过程中不意外回退它们）。
2. **禁止保留旧心智**：
   - 彻底移除多空间切换与「空间概览」。
   - 彻底移除所有手动「新建空白话题」入口（含侧栏项目悬停 `+`、顶栏 `+`、`⌘N` 菜单项）。专项任务只能由回复「拆为任务」或外部自动接单生成。
   - 彻底移除设置中的裸 API 服务商配置，仅保留本地 `codex` / `agy` 订阅检测与路径配置。
   - 移除前端多接收者接力与「转交（handoff）」控件，每轮只指定单一响应者（多 Agent 协作由主协调通过内置 MCP 与技能调度）。
   - 审阅抽屉「方案与文档」保持只读 + 对比 + 复制 + 「在 IDE 中打开」，不提供抽屉内多行文本框编辑。
   - 外部接入设置不提供复杂分诊/路由规则表单（需求识别与拆任务交由项目 Rules / Skills）。
3. **材质与视觉红线**：
   - 毛玻璃仅允许用于 [Shell.tsx](../apps/desktop/src/Shell.tsx) 窗口底层；内部按钮、输入框、弹窗、浮层、卡片一律实色不透明。
   - 对话面板与审阅面板底色一致（浅 `#FFFFFF` / 深 `#242424`），面板间距 `6px`、圆角 `10px`、边线 `0.5px`、双层阴影；红绿灯、侧栏收起按钮、主顶栏标题、右侧抽屉标题对齐距窗顶 `29px` 同一水平中线。
   - 控件优先复用 `nsh-longbridge` 与 [theme.json](../apps/desktop/theme.json) 语义变量；富文本输入与渲染直接沿用 [RichChat.tsx](../apps/desktop/fixtures/RichChat.tsx) 已验证的 `RichEditor` + `TextView` 模式。

---

## Phase 1：骨架重构与核心工作流闭环（优先交付）

**目标**：完成信息架构切换（项目主群聊 + 活跃专项任务）、单响应者 `RichEditor` 输入区、`TextView` 消息流与折叠执行过程、统一审批卡片与只读审阅抽屉、以及 6 项统一设置窗口。跑通本地多 Agent 编码全流程。

### WP1.1 协议、存储与后端核心改造（`lila-protocol` + `lila-core`）

涉及文件：
- [crates/lila-protocol/src/domain.rs](../crates/lila-protocol/src/domain.rs)
- [crates/lila-protocol/src/chat.rs](../crates/lila-protocol/src/chat.rs)
- [crates/lila-protocol/src/api.rs](../crates/lila-protocol/src/api.rs)
- [crates/lila-protocol/src/events.rs](../crates/lila-protocol/src/events.rs)
- [crates/lila-core/src/store.rs](../crates/lila-core/src/store.rs)
- [crates/lila-core/src/store/spaces.rs](../crates/lila-core/src/store/spaces.rs)
- [crates/lila-core/src/service/spaces.rs](../crates/lila-core/src/service/spaces.rs)
- [crates/lila-core/src/service/chat.rs](../crates/lila-core/src/service/chat.rs)
- [crates/lila-core/src/server.rs](../crates/lila-core/src/server.rs)

改动清单：
1. **扁平化项目与全局角色（去多空间、去空间概览）**：
   - 数据库兼容迁移：不再自动创建 `overview = 1` 项目；保留历史用户的项目和任务，提供统一快照接口（如 `GET /v1/workspace` 或改造现有 snapshot），聚合所有非 overview 项目、全局角色、任务列表、待处理 Gates、活动态与失败态。
   - `ChatRole` 增加 `max_access: AccessLevel`（默认 `Workspace`）与可选 `avatar_color: Option<String>`；全局角色跨所有项目共用，确保全局唯一一个 `lead = true` 的默认主协调角色。
   - 新建项目接口统一接收本地目录 `root_path`（选择已有目录，或由用户指定路径/名称自动创建本地空白目录）；项目视图返回 `is_git_repo: bool` 与 `branch: Option<String>`，供前端按是否为 Git 仓库自然显隐分支与代码改动。
2. **主群聊与专项任务（「拆为任务」与群内任务卡片）**：
   - `Task` 增加字段：
     - `kind`: `main_chat` | `subtask`
     - `parent_task_id: Option<String>`
     - `source_message_id: Option<String>`
     - `origin: Option<TaskOrigin>`（`{ platform, label, url }`，为 Phase 3 外部来源预留）
   - 新增接口 `POST /v1/tasks/{task_id}/spawn-subtask`：从主群聊某条回复创建独立专项任务（继承项目目录、可带初始目标/摘要），并在主群聊 transcript 中写入一条结构化任务卡片条目（`entry_kind: "task_card"`，携带新 `task_id`、标题、摘要与状态）。
   - **归档守卫**：`PATCH /v1/tasks/{task_id}` 请求将 `status` 更新为 `archived` 时，Core 强制检查是否存在运行中 worker、待审批 `HumanGate` 或未清空待发队列；任一成立则返回 `409 Conflict` 并给出明确中文原因。允许归档任务通过 `PATCH` 恢复为 `active`。
3. **单响应者对话、权限上限、清空上下文与运行中排队/插话**：
   - 改造 `GroupMessage` 与 `POST /v1/tasks/{task_id}/chat`：
     - 改为单响应者 `responder: ChatRecipient`（可同时附带 `references` 文件/文档引用与 `skill`），移除前端多接收者接力与 `handoff`。
     - 删除 `chat.rs` 中禁止 `AccessLevel::Full` 的限制；实际传给 worker 的权限取 `min(req.access, role.max_access)`。
     - 支持 `mode: "send" | "enqueue" | "steer"`：
       - 空闲时 `send` 立即执行。
       - 运行中 `enqueue` 进入任务级待发送队列（新增 `GET /v1/tasks/{id}/queue`、`DELETE /v1/tasks/{id}/queue/{item_id}`、`POST /v1/tasks/{id}/queue/{item_id}/send`），当前回合**正常结束**后按序自动发送；若用户手动「停止本轮」，则**保留队列**不自动发，由用户在 UI 决定发送或取消。
       - 运行中 `steer` 调用当前活跃 worker 的 `send_prompt(..., steer = true)` 立即补充。
     - 新增 `POST /v1/tasks/{task_id}/context/clear`：仅在非运行态允许；关闭并清空该任务关联 worker 的 `native_session_id`，并在 transcript 中追加一条 `context_cleared` 分段线记录（保留历史聊天记录、Artifacts 与 Whiteboard）。
4. **统一审批校验与同类命令放行**：
   - `GateKind` 预留 `OutboundApproval` 变体（Phase 3 启用）。
   - `ResolveGateRequest` 增加可选 `allow_scope: Option<"once" | "task_pattern">`；当命令授权选择「本话题允许同类」时，将匹配模式记录到该任务白名单中，后续同任务同类命令自动放行。
   - 保持 `expected_version` 乐观锁校验，断连重连后必须先同步最新状态再允许提交审批。

---

### WP1.2 窗口外壳、Theme 与侧栏重塑（`apps/desktop`）

涉及文件：
- [apps/desktop/theme.json](../apps/desktop/theme.json)
- [apps/desktop/src/Shell.tsx](../apps/desktop/src/Shell.tsx)
- [apps/desktop/src/components/Surfaces.tsx](../apps/desktop/src/components/Surfaces.tsx)
- [apps/desktop/src/components/Sidebar.tsx](../apps/desktop/src/components/Sidebar.tsx)
- [apps/desktop/src/components/QuotaPopover.tsx](../apps/desktop/src/components/QuotaPopover.tsx)
- [apps/desktop/App.tsx](../apps/desktop/App.tsx)
- 删除：`apps/desktop/src/components/SpaceOverview.tsx`

改动清单：
1. **视觉与几何规范对齐**：
   - 按 [DESIGN.md](../DESIGN.md) 校对 [theme.json](../apps/desktop/theme.json) 浅/深色 Token（含深色头像低饱和底、开关关闭态、Diff 红绿双色）。
   - [Surfaces.tsx](../apps/desktop/src/components/Surfaces.tsx) 的 `Pane` 对齐 `10px` 圆角、`0.5px` 边线、双层阴影（`y:1 blur:3` + `y:4 blur:12`），容器四周与面板间隙统一 `6px`。
   - 对齐窗口红绿灯、侧栏收起按钮、主顶栏标题、右侧抽屉标题均落在距窗顶 `29px` 的同一水平中线。
2. **新侧栏结构**：
   - 顶行：红绿灯留白 + 仅保留「收起侧栏」按钮（移除空间下拉框）。
   - 顶部操作区：
     - 「待处理」入口（仅在存在待审批或失败任务时显示，带计数；点击展示按项目分组的待审批项与失败任务，点击直达对应卡片）。
     - 「搜索 `⌘K`」入口。
   - 项目与活跃任务树：
     - 项目标题栏右侧保留新建项目入口（「打开本地目录」「新建空白项目」）。
     - 每个项目行本身即主群聊，点击直达，悬停仅轻显 `···`（重命名/在 IDE 打开/移除项目），**无 `+` 按钮**。
     - 项目下方用竖向连接线仅挂出**进行中（未归档）的专项任务**，采用任务/状态图标（非聊天气泡）；主群聊与子任务各自独立展示状态点（运行呼吸点、待确认琥珀点+计数、失败红点）；悬停任务行仅轻显 `···`（重命名/归档）。
     - 键盘导航：上下键在侧栏导航项间移动，左右键在项目主群聊与下方任务间跳转，回车打开。
   - 侧栏底栏：
     - 左侧仅显示**主助理所用本地订阅供应商图标 + 各窗口最低剩余百分比**（`< 20%` 琥珀色），临时切换响应角色不改变此处显示；悬停/键盘聚焦弹出所有订阅各窗口余额对比，点击查看重置时间并进入设置「用量与额度」。
     - 右侧仅保留设置齿轮（`⌘,`）。
3. **菜单栏与空态**：
   - [App.tsx](../apps/desktop/App.tsx) 移除 `新话题 (⌘N)` 菜单项；新增 `查找对话 (⌘F)` 预留快捷键（Phase 2 接线）。
   - 无项目时，主工作区居中展示「打开本地目录」与「新建空白项目」空态引导。

---

### WP1.3 输入区（Composer）迁移至 `RichEditor`

涉及文件：
- [apps/desktop/src/components/Composer.tsx](../apps/desktop/src/components/Composer.tsx)
- [apps/desktop/src/chat.ts](../apps/desktop/src/chat.ts)
- [apps/desktop/src/store.ts](../apps/desktop/src/store.ts)

改动清单：
1. **富文本编辑器与行内原子节点**：
   - 参照 [RichChat.tsx](../apps/desktop/fixtures/RichChat.tsx)，将 `Textarea` 替换为 `RichEditor`。
   - `@` 候选列表支持：切换本轮唯一响应角色、引用改动文件、共享文档及仓库源码文件；`/` 候选列表支持按名称或用途筛选技能。
   - 候选浮层在编辑区外展开，回车/Tab 确认，作为可整项退格删除的行内节点插入；每轮限定 1 个响应角色 + 1 个技能，重复选择时提示替换。
   - 支持长草稿展开编辑，`Esc` 收起。
2. **输入区控件布局**：
   - 左侧依次：附件按钮（Phase 2 接入完整多模态，Phase 1 可预留图标或禁用态）、`@`、`/`、当前响应者胶囊（默认显示主协调角色及模型，点击快速切换）。
   - 右侧依次：主对话上下文占用环与百分比（点击弹出估算用量，提供「清空上下文」，运行中禁用；「压缩上下文」在 Phase 2 接通）、权限上限选择器（标注为本轮上限，与角色权限取较严者；切换到「完全权限」时弹出确认提示）、发送按钮。
3. **运行中排队与插话**：
   - 运行中在输入区上方固定进度行与「停止本轮」按钮。
   - 有输入内容时，回车默认「稍后发送」加入待发队列；点击「立即补充」或 `⌘↵` 触发 `steer`。
   - 队列非空时展示折叠队列条，支持展开查看、逐项取消，以及手动停止后决定发送或取消。
4. **边界态与按话题持久化草稿**：
   - 无可用模型时显示「配置模型」按钮直达设置。
   - Core 断连时禁用发送并完整保留草稿。
   - 按 `task_id` 独立保存草稿文档、响应者、技能与权限选择。

---

### WP1.4 对话主区、折叠执行过程、任务卡片与统一审批

涉及文件：
- [apps/desktop/src/components/WorkspaceView.tsx](../apps/desktop/src/components/WorkspaceView.tsx)（建议拆分为 `ChatHeader.tsx`、`MessageList.tsx`、`ExecutionBlock.tsx`、`GateCard.tsx`、`ReviewDrawer.tsx`、`TaskSummaryBar.tsx`，避免单文件继续膨胀超过 1200 行）
- [apps/desktop/src/components/Members.tsx](../apps/desktop/src/components/Members.tsx)

改动清单：
1. **顶栏与断连条**：
   - 项目主群聊顶栏显示项目名（Git 仓库附带分支）；专项任务顶栏显示面包屑 `← 项目名 / 任务名`，点击项目名一键返回主群聊。
   - 消息区发生滚动后，顶栏显现 `1px` 极细底边线。
   - 右侧展示**本话题实际参与的角色头像**（无其他成员参与时显示简洁「角色」按钮，点击打开角色抽屉查看职责、权限上限、编辑和切换本轮响应者）+ 常驻「审阅」按钮（无内容时低存在感，优先显示待处理数，其次显示代码增删统计）。
   - 本地 Core 断连时在顶栏下方展示轻量警示条与「立即重连」按钮，不遮挡历史对话。
2. **任务摘要栏（Whiteboard）**：
   - 仅当 `whiteboard` 有内容时在对话顶部显示只读折叠行（列出决议数和待确认问题数），点击展开查看目标、已确认决议与待确认问题，按话题记住展开态，无编辑表单。
3. **消息流渲染（`TextView`）与消息操作**：
   - 将正文渲染从旧 [MarkdownView.tsx](../apps/desktop/src/components/MarkdownView.tsx) 迁移到 `TextView`（复用 [RichChat.tsx](../apps/desktop/fixtures/RichChat.tsx) 的自定义代码块工具栏：语言+路径、换行开关、复制，保留表格、代码语法着色和行内引用高亮）。
   - 超过 8 行的用户消息默认折叠并带底部渐隐遮罩；悬停/聚焦展示「复制」「引用」（不提供历史消息编辑重发）。
   - AI 回复头标注使用模型；底部操作栏默认隐藏，悬停/聚焦/末条时渐显，提供「复制」「引用」「拆为任务」「请他复核」（不提供重新生成版本切换）。
   - 渲染主群聊内的**专项任务卡片**（点击直接进入对应专项任务）和「上下文已清空」分段线。
   - 每个话题独立记住阅读滚动位置与展开项；仅在底部时跟随新输出，上翻或选文时停止跟随并显示「有新进展」回底按钮。
4. **连贯「执行过程」折叠流**：
   - 透明底、`16px` 图标、`8px` 间隔、`14px/20px` 摘要；将主控工具调用与子 Agent 委派/验收记录合并在正文前的单段「执行过程」中，结论/表格/代码块留在正文区。
   - 执行中与失败时自动展开，完成后自动折叠，用户手动展开/收起优先。失败时提供「重试当前」。
5. **统一审批卡片**：
   - 左对齐回复正文，共用 `1px` 细边框、`14px` 圆角、无投影，多项审批间用内缩细线分隔。
   - 方案确认统一为：「拒绝 / 要求修改（未填批注直接展开并聚焦批注框，展开后按钮切为提交修改建议）/ 批准并继续」。
   - 命令授权统一为：「拒绝 / 本话题允许同类 / 允许本次」，始终展示完整命令与影响范围。
   - 审批完成后收起为可展开的单行记录，并与侧栏「待处理」、顶栏「审阅」按钮及审阅抽屉实时联动。

---

### WP1.5 审阅抽屉与放大审阅弹窗

涉及文件：
- 新建/拆分：`apps/desktop/src/components/ReviewDrawer.tsx`、`apps/desktop/src/components/ReviewModal.tsx`
- 复用：[apps/desktop/src/components/RichDiffView.tsx](../apps/desktop/src/components/RichDiffView.tsx)

改动清单：
1. 抽屉宽度 `268–520px` 可拖拽（`ResizablePanel`），窄窗（`< 850px`）切换为带柔和遮罩的浮层；头尾固定、中部独立滚动。
2. 抽屉分组固定为：**「待处理」「代码改动」「方案与文档」**；无内容时展示空态与刷新按钮。
3. **待处理**：点击在原抽屉内查看送审版本或命令；点「放大查看」打开宽审阅弹窗，弹窗底部保留与消息流完全一致的审批操作栏，看完可直接决策；切换看历史版本时禁用审批并明确提示切回送审版后可审批。
4. **代码改动**：默认展示整个工作区未提交改动，通过 `Popover` 切换筛选「仅本话题涉及的文件」；文件行显示文件名与父目录，展开展示 [RichDiffView](../apps/desktop/src/components/RichDiffView.tsx) 并提供「引用到对话」「路径」「IDE」操作。
5. **方案与文档**：行内标注审批状态，点击以只读 `TextView` 阅读全文，支持版本对比、复制与「在 IDE 中打开」（彻底移除旧版内联 `Textarea` 编辑保存逻辑）。
6. 版本选择、批注草稿与折叠状态按 `(task_id, item_id)` 持久保存。

---

### WP1.6 统一设置窗口（先落前 6 项）

涉及文件：
- [apps/desktop/src/settings.ts](../apps/desktop/src/settings.ts)
- [apps/desktop/src/components/SettingsView.tsx](../apps/desktop/src/components/SettingsView.tsx)
- [apps/desktop/src/components/settings/ModelsAndAgentsPanel.tsx](../apps/desktop/src/components/settings/ModelsAndAgentsPanel.tsx)
- [apps/desktop/src/components/settings/UsageAndQuotaPanel.tsx](../apps/desktop/src/components/settings/UsageAndQuotaPanel.tsx)
- [apps/desktop/src/components/settings/SkillsAndMcpPanel.tsx](../apps/desktop/src/components/settings/SkillsAndMcpPanel.tsx)
- [apps/desktop/src/components/settings/AppearancePanel.tsx](../apps/desktop/src/components/settings/AppearancePanel.tsx)
- 新增：`RolesSettingsPanel.tsx`、`ProjectsArchivePanel.tsx`

改动清单：
1. **独立设置窗口**：由 `⌘,` 或侧栏底栏齿轮打开独立原生设置窗口（通过 `nsh/desktop` 挂载独立 `<Window id="settings">`，同时保证 `SettingsView` 本身可被 fixture/单测独立渲染验证）。
2. **左侧平铺 6 项**（Phase 3 补充第 7 项「外部接入」）：
   - **模型与本地 Agent**：全局默认模型选择（按本地可用模型家族 + 推理强度 + Fast 开关）+ 本机 `codex`/`agy` 检测状态与二进制路径配置；**删除**裸 API 服务商列表、新增/编辑/测试弹窗。
   - **角色**：全局角色列表，窗内推入子页编辑（名称、职责、模型/推理/快速模式或跟随全局默认、权限上限、设为默认主协调），支持删除非默认角色。
   - **项目与归档**：已关联项目列表 + 已归档任务列表（支持一键「恢复并打开」）。
   - **用量与额度**：订阅各窗口余额与重置时间 + 7/30 天 token 统计。
   - **技能与编排**：只读浏览仓库/全局/内置技能、窗内预览 `SKILL.md`、在外部 IDE 中打开，以及内置 MCP 编排总线状态展示。
   - **外观与通用**：浅色/深色/跟随系统主题、新话题默认权限上限、本地 `lila-core` 服务状态与日志路径、快捷键速查。
3. **窗内推入与未保存拦截**：所有编辑表单均在设置窗内推入，不叠加模态 Dialog；点击返回、切换左侧分组、按 `Esc` 或关闭窗口时，若表单有脏状态共用统一的未保存确认提示。

---

### WP1.7 Phase 1 验证与测试

- 后端测试（`cargo test --workspace`）：
  - 归档守卫测试（运行中 worker / pending gate / 非空队列拒绝归档）。
  - 拆为任务测试（生成 `subtask` + 主群聊写入 `task_card`）。
  - 清空上下文测试（重置 `native_session_id` + 写入分段线 + 保留历史与 artifacts）。
  - 单响应者权限上限计算测试（`min(turn_access, role.max_access)` 与 `Full` 放行）。
  - 命令授权「本话题允许同类」匹配放行测试。
- 桌面测试（`nsh check apps/desktop`、`nsh test apps/desktop`、macOS 上 `nsh test --target macos apps/desktop`）：
  - 更新 [fixtures/Workspace.tsx](../apps/desktop/fixtures/Workspace.tsx) 与 [App.test.tsx](../apps/desktop/App.test.tsx)：覆盖空项目引导、项目主群聊、拆为任务与面包屑返回、单响应者 `@`/`/` 行内原子节点、运行中排队与停止保留队列、审批卡片与审阅抽屉联动、设置 6 项及未保存拦截、窄窗与深色模式。
  - 保持 [RichChat.test.tsx](../apps/desktop/RichChat.test.tsx) 全部通过。

---

## Phase 2：附件、富交互与工程细节补齐

**目标**：补齐高频工程交互细节——消息附件全链路、对话内查找、选文引用、轮次刻度导航、结构化执行时间线与上下文压缩。

### WP2.1 消息附件全链路（图片与文件）

1. **宿主与后端**：
   - [apps/desktop/ext/lila-code-native/src/lib.rs](../apps/desktop/ext/lila-code-native/src/lib.rs)：新增原生多选文件/图片对话框及剪贴板图片读取。
   - `lila-core`：新增附件落盘存储（`<data_dir>/attachments/<task_id>/<id>`）与接口 `POST /v1/tasks/{id}/attachments`、`GET /v1/attachments/{id}`；`GroupMessage` 携带 `attachments: Vec<AttachmentRef>`，并透传图片/文件上下文给 `codex` / `agy` 运行时。
2. **桌面 UI**：
   - 输入区支持回形针多选、拖拽入框、粘贴截图；草稿正文上方仅在有附件时显示缩略图或带文件名/大小的卡片（可预览与逐项移除，随草稿保存，支持纯附件发送）。
   - 发送后附件独立排列在文字气泡上方、右边缘与正文对齐；单图按原比例，多附件等高换行，超过 4 个折叠为前 3 + 余数可展开；长文件名保留尾部与扩展名；纯附件不显示空气泡。
   - 图片预览灯箱贴合原图边缘，右上角悬浮下载/关闭，多图显示左右箭头与张数，支持方向键/滑动循环切换并跳过普通文件。

### WP2.2 查找（`⌘F`）、选文引用与对话轮次刻度导航

1. **对话内查找**：顶栏放大镜或 `⌘F` 呼出查找条；回车下一处、`⇧↵` 上一处；命中折叠执行记录时自动展开对应记录。
2. **引用交互**：支持选中消息内文字引用选文或整条引用；引用条显示在输入草稿上方可单独取消；发送后在消息中渲染引用块，点击跳回原消息并短暂高亮。
3. **左侧轮次刻度导航**：从第 2 轮起在消息区左侧居中显示短横线刻度列（线宽 `2px`、中心间距 `16px`、触控 `24px`）；每轮用户发言对应一条刻度，当前轮加长加深并随滚动更新；悬停/键盘聚焦显示轮次与提问摘要（纯附件显示文件名）；点击或回车定位到该轮开头，支持上下键、`Home`/`End` 浏览，长对话可独立滚动。

### WP2.3 结构化执行时间线、行号跳转与上下文压缩

1. **结构化执行事件**：
   - 扩展 `CoreEvent` / `TranscriptEntry` 携带结构化元数据，支持在「执行过程」内渲染：
     - **计划分组**（待处理 / 已完成）。
     - **代码改动统计**（增删行数与可点击文件）。
     - **测试结果**（通过项默认收起；失败项展示期望/实际、可跳转行号，旁侧提供「重新运行测试」按钮）。
     - **多 Agent 协作时间线**（成员头像间用细线连接，展示角色、模型、权限、状态与摘要，日志独立展开，点击「@ 插话」切换本轮响应者）。
2. **行号引用与悬停预览**：
   - 正文与测试失败项中的 `path:line`、文档、角色、提交引用支持悬停/聚焦预览（`Esc` 或滚动收起），点击定位审阅抽屉对应文件行 / 文档 / 角色 / Diff。
3. **上下文真实估算与压缩**：
   - `lila-core` 汇总本轮会话输入/输出 token 与模型上下文窗口上限，返回实时占比。
   - 新增 `POST /v1/tasks/{id}/context/compact`（优先调用底层 runtime 压缩原语，不支持时由主协调生成结构化摘要并重置 session）。
4. **命令面板 `⌘K` 强化**：[CommandPalette.tsx](../apps/desktop/src/components/CommandPalette.tsx) 支持搜索结果关键词高亮、待处理审批/失败项直达、技能直达。

---

## Phase 3：外部接入与 `OutboundApproval` 外发硬审批

**目标**：落地零云端中继的本机外部接入架构与外发硬审批闭环。

### WP3.1 `OutboundApproval` 协议与审批卡片

1. 启用 `GateKind::OutboundApproval`，`metadata` 规范化为 `{ platform, target_label, target_id, status_transition, draft_content }`。
2. 消息流审批卡、审阅抽屉与放大审阅弹窗共用统一文案 **「取消 / 编辑 / 发送」**；卡片头展示平台图标、目标与状态流转，正文仅放拟发出内容，支持原位或抽屉内直接编辑草稿后再提交外发。

### WP3.2 本机连接器与自定义 MCP 注册表（`crates/lila-core/src/integrations/`）

> **边界原则**：Lila 底座只负责核心连接、数据白名单、MCP 能力统一共享与外发硬审批，**不在设置里维护复杂路由规则或分诊表单**。

建议按以下顺序逐个接入：
1. **自定义 MCP 与应用目录**：支持注册本机 stdio / HTTP MCP 工具并按角色权限统一注入 `codex` / `agy`。
2. **GitHub 接入**：直接检测并复用本机 `gh` 登录态，暴露内置只读/写操作 MCP（公开评论/PR 回复等写动作默认走 `OutboundApproval`）。
3. **Asana 接入**：个人访问令牌（PAT）本机加密存储、定时增量轮询、白名单项目/成员过滤、按角色权限通过内置 MCP 共享；拉取到新需求时在默认归属项目主群聊插入带来源标注的任务卡片。
4. **WhatsApp 本机连接器**：独立本机子进程运行多设备协议扫码关联（支持会话白名单、默认归属项目、碎片消息防抖聚合与防重），所有外发消息强制经由 `OutboundApproval` 挂起人工确认。

### WP3.3 设置第 7 项「外部接入」与来源胶囊

1. [settings.ts](../apps/desktop/src/settings.ts) 补齐第 7 项「外部接入」，实现窗内推入的 WhatsApp 扫码关联、Asana PAT 配置、GitHub `gh` 状态、应用目录与自定义 MCP 管理页。
2. 专项任务顶栏支持展示可点击的来源胶囊（如 WhatsApp 会话、Asana 工单、GitHub Issue/PR）。

---

## 交付与验收检查表（供 Astra 自检）

每个 WP 完成后，Astra 应依次核对：
- [ ] 是否严格遵守 [DESIGN.md](../DESIGN.md) 与 [docs/prototype.html](./prototype.html) 的文案、按钮层级、圆角间距与明暗外观？
- [ ] 是否做到了「无多空间、无空间概览、无手动新建空白话题、无裸 API 服务商、无抽屉内文档多行编辑」？
- [ ] `cargo test --workspace` 全绿？
- [ ] `nsh check apps/desktop` 与 `nsh test apps/desktop` 全绿（macOS 环境下补跑 `nsh test --target macos apps/desktop`）？
- [ ] 所有可交互图标按钮均具备清晰的可访问名称（`accessibilityLabel`），且关键动作在测试中通过动作名称实操验证？
