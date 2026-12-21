# Lila Code 桌面设计规范

## 先在原型里设计

[桌面原型](docs/prototype.html) 是桌面 UI 的设计基准。先在这个文件中调整布局、样式和交互，确认后再同步到原生组件。直接用浏览器打开即可。原型使用示例数据，刷新复原，不读写真实项目。

默认显示已有对话。评审时可通过顶部模拟菜单栏的「**演示场景**」菜单，或直接打开 URL 片段预览各核心运行态与边界态：[多 Agent 运行中 / Steer](docs/prototype.html#running)、[待审批 HumanGate](docs/prototype.html#gate)、[并行双模型验收](docs/prototype.html#parallel)、[接力失败恢复](docs/prototype.html#error)、[空白话题](docs/prototype.html#blank)、[空间概览](docs/prototype.html#overview)、[审阅抽屉](docs/prototype.html#review)、[群成员](docs/prototype.html#members)、[命令面板](docs/prototype.html#find)、[全局设置](docs/prototype.html#settings)、[无可用模型](docs/prototype.html#no-model)、[Core 断连](docs/prototype.html#offline) 或 [深色模式](docs/prototype.html#dark/gate)。桌面壁纸、系统菜单栏和程序坞仅用于预览窗口效果。

### 核心信息架构与交互规范

- **空间切换与侧栏树**　红绿灯所在行只保留窗口控件和收起侧栏按钮，空间选择器独占下一行。切换空间后恢复该空间上次打开的对话与草稿。项目行左侧提供独立折叠箭头，支持同时展开多个项目；点击项目行进入该项目的固定**主群聊**（发消息不会拆分为新话题），新建独立话题统一由 `+` 或 `⌘N` 触发。新建项目支持切换「打开代码仓库」与「创建无仓库项目」。
- **侧栏状态与空间概览**　话题行按运行状态展示呼吸点（运行中）、琥珀色圆点与计数（等待人工确认）或红点（执行失败）；悬停或键盘聚焦话题行时在右侧轻显 `···` 快捷操作。空间概览顶部展示可折叠的「空间状态概览」区（有待审批事项时置顶聚合提醒），发送消息后摘要区不消失。
- **多 Agent 过程与人工审批**　思考与工具调用在执行中展示紧凑动态进度，完成后自动折叠为单行摘要胶囊；子 Agent / 并行验收以正文内容列作为容器（`≥ 540px` 双列并排、窄区单列堆叠），并支持一键「插话 / 接管」；多成员接力显示进度条，失败时支持「重试当前 / 跳过继续」。人工确认（`HumanGate`）、权限审批（`PermissionRequest`）与失败恢复卡片均与回复正文左边界齐平（对齐内容列而非头像），并与侧栏、顶栏「审阅」按钮及审阅抽屉形成联动提醒；处理完成后原地收敛为单行审计记录。
- **输入区（Composer）与模型归属**　模型、推理强度和快速模式完全归属到 **Bot（角色）配置**（每个角色可绑定独立模型，或选择「跟随默认模型」沿用空间/全局默认），对话输入区不放模型下拉选择器，消除双重来源心智负担。输入区左侧保留纯粹的 `@`（点名角色）与 `/`（一级 Skill 入口，选中技能以可移除胶囊挂在输入区顶部而不覆盖草稿），右侧保留额度、三档权限（只读 / 可写 / 带风险提示的完全权限）与发送按钮。Agent 运行中不禁用输入框：输入为空时主按钮为方形「停止」，输入文字后切换为「中途纠偏（Steer）」。仅在无任何可用模型时，输入区显示「配置模型」引导按钮。
- **右侧抽屉（审阅与群成员）**　侧栏与右侧抽屉均支持边缘拖拽调宽（`#right` 范围 `268px–520px`），窄屏下以带遮罩的浮层呈现。审阅抽屉分为三栏：**文档**（工件列表、`v1 → v2` Diff / 全文预览切换、放大查看与底部同步审批条）、**代码改动**（文件统计、全部展开/折叠、放大查看与 `Open in IDE`）与**白板**（目标 / 已确认决议 / 待确认问题）。群成员抽屉清晰区分「本项目成员」与「空间其他角色」，点击左侧展开职责与编辑入口，右侧独立 `@` 按钮用于快速点名。
- **空间设置与全局设置**　[空间设置](docs/prototype.html#space-settings) 在主面板管理名称、空间角色、项目、新话题权限与模型覆盖。[全局设置](docs/prototype.html#settings) 通过独立对话框打开（`⌘,`），收口为 4 大分组——**模型与本地 Agent**、**用量与额度**（含多时间窗口进度条与重置时间）、**技能与 MCP**、**外观与通用**（含 Core 服务状态与快捷键）。编辑路径、服务商或技能统一采用对话框内部推入子视图（带返回按钮），避免模态弹窗叠弹窗。
- **富文本排版与边界态**　工程回复支持带语言/文件名顶栏与一键复制的代码块，以及可点击的行内工件/代码引用胶囊（直接联动打开右侧审阅抽屉）。本地 Core 断连时在顶栏下方展示轻量警示条与「立即重连」按钮，不遮挡历史内容。命令面板 `⌘K` 支持关键词高亮、待审批项与技能直达。

桌面端采用 Rex 的中性灰配色和分栏，参考 Fog 的窗口留白与浮层。字体和控件尺寸沿用 [coss/ui](https://coss.com/ui/docs/styling)。使用 NSH 和 nsh-longbridge 原生渲染。

## 先简化任务

每次改动都要让用户更容易完成任务，让开发者少维护一套逻辑，让智能体能明确识别动作并验证结果。

- **布局**　每个场景只突出一个任务。空对话把输入框放在中央，有消息后把空间让给正文。删掉标语、操作教程和重复标签。删完看不懂，先改布局和动作名称。
- **信息**　只在需要决定时显示相关信息。保留权限范围、数据去向、费用、删除后果和可处理的错误。回复头标注使用模型，回复底部操作栏默认隐藏并在悬停、聚焦或末条时渐显。图标按钮提供明确的可访问名称。
- **实现**　同一动作共用一条状态更新路径。侧栏、命令面板和页面标题共用[设置定义](apps/desktop/src/settings.ts)。先复用现有控件，有实际重复再抽象。
- **验证**　用动作名称操作界面，检查草稿内容、收件人顺序、权限和切换后的状态。移除提示文案后，用户与智能体仍应能走完流程。

## 窗口与配色

[theme.json](apps/desktop/theme.json) 统一定义颜色与尺寸。[Surfaces.tsx](apps/desktop/src/components/Surfaces.tsx) 提供工作区和设置共用的内容面板 `Pane`。

- **窗框**　以 Rex 的中性色为基础。浅色原型在模糊的桌面上叠加 91% 白色，侧栏文字用 #27292C，当前项用白底和轻阴影。原生端对齐时以实际材质效果为准。
- **面板**　主面板用白色，成员和审阅面板用 #FAFAFA。面板外侧和相邻面板之间留 8 点，圆角 10 点，边线 0.5 点，阴影向下偏移 2 点、模糊 10 点。窗口红绿灯、侧栏收起按钮、主顶栏标题与右侧抽屉标题统一对齐在同一水平中线（距窗顶 31px）。顶栏在消息区发生滚动后显现 `1px` 极细底边线。窄窗口只显示一个面板，抽屉展开时叠加柔和遮罩。
- **材质**　毛玻璃仅用于窗口底层，透过侧栏与面板间隙可见。按钮、工具栏和导航项不再叠加玻璃。输入框、命令面板、弹窗和选择器使用实色背景与轻阴影，并严格约束在应用窗框内。
- **阅读**　消息、代码和审阅内容保持不透明。命令选中行和键盘焦点用 Rex 的蓝色 #3477F5。
- **深色**　沿用同一层级，窗框、主面板和次面板分别为 #181818、#242424 和 #202020。头像采用低饱和度深色底与暗化面罩，开关关闭态与代码 Diff 红绿双色均有独立深色 Token。
- **微动效**　开关滑动、弹窗淡入、按钮微按压采用 `150ms–180ms cubic-bezier(0.2, 0, 0, 1)` 克制动效，并遵守 `prefers-reduced-motion: reduce`。

| 用途 | 使用方式 |
| --- | --- |
| 工作区、卡片、弹出层 | 主面板用 `background`，次面板用 `panel`，内容卡片用 `card`，浮层用 `popover` |
| 导航 | `sidebar` 和 `sidebar-foreground`，当前项用 `sidebar-accent` 和 `sidebar-accent-foreground` |
| 主操作 | `primary` 配 `primary-foreground`，随明暗外观反转 |
| 描边、输入、键盘焦点 | `border`、`input`、`ring`。它们有独立的透明度与用途 |
| 次级内容 | 辅助文字用 `muted-foreground`，浅底用 `muted`，悬停用 `accent` |
| 代码与状态 | 代码用 `code` 和 `code-foreground`。状态标记用 `success`、`warning`、`info`、`destructive`，浅底上的文字用对应的 `-foreground`。实心危险按钮用白字 |

状态信息同时提供文字或图标。标题栏、消息、成员列表和角色编辑中的头像统一使用圆形，颜色采用低饱和度的固定色相。

## 字体与布局

- 使用安装预设的 [Inter](https://github.com/google/fonts/tree/main/ofl/inter) 作为正文与标题字体，[Geist Mono](https://github.com/google/fonts/tree/main/ofl/geistmono) 用于代码、路径和标识符。字形缺失时由系统回退。字体和许可位于 [assets/fonts](apps/desktop/assets/fonts)。
- 辅助文字用 `text-xs`（12/16），正文和桌面控件用 `text-sm`（14/20），标题用 `text-base` 或 `text-xl`。字重随角色使用常规、中等、半粗体或粗体。
- 间距基准为 4px。紧邻元素常用 `gap-1` 或 `gap-2`，内容分组常用 `gap-4` 和 `gap-6`。控件高度由组件的尺寸属性决定。

## 组件

| 组件 | 桌面端映射 |
| --- | --- |
| [按钮](https://coss.com/ui/r/button.json) 和 [输入框](https://coss.com/ui/r/input.json) | 默认高度 32px，`sm` 28px，`xs` 24px，`lg` 36px。常规圆角 `rounded-lg`，描边控件用轻阴影 |
| [消息输入区](https://coss.com/ui/r/composer.json) | `rounded-xl border border-input bg-input-background p-2 shadow-sm` |
| [卡片](https://coss.com/ui/r/card.json) | `rounded-lg border border-border bg-card shadow-xs` |
| [弹出层](https://coss.com/ui/r/popover.json) 和 [对话框](https://coss.com/ui/r/dialog.json) | 分别使用 `rounded-lg` 和 `rounded-xl`，共用不透明的 `popover` 底色 |

NSH 按 10px 基准推导圆角。原生库按控件类型提供统一圆角和分级阴影，Web 组件的个别尺寸圆角、伪元素高光与多层内阴影使用原生近似效果。

## 验证

执行 `nsh check apps/desktop`、`nsh test apps/desktop`。在 macOS 上用 `nsh test --target macos apps/desktop` 检查实际控件。使用 [Workspace 测试场景](apps/desktop/fixtures/Workspace.tsx) 对照明暗模式、窄窗口、键盘焦点和状态文案。
