# Lila Code — 设计与交互基线

> 本文件与可交互原型 [docs/prototype.html](docs/prototype.html) 共同构成 Lila Code 桌面端的唯一视觉与交互基线。

## 1. 产品定位：精致的 AI 项目群聊

Lila Code 是一个围绕**单一连续群聊流**组织的多 AI 编程协作桌面客户端：

- **每个项目只有一个永久群聊**：左侧侧栏仅展示顶部的个人助理 **Lila**（跨项目汇总与主动提醒），以及下方扁平的 **项目** 列表。彻底移除多空间、项目下嵌套子话题树和手动“新建空白话题”。
- **清晰的成员分工与自然协作**：每个项目群内固定有三位成员——**Lila**（主助理，Teal）、**Antigravity**（方案与 `.md` 文档，Bronze）、**Codex**（工程实现与测试，Plum）。用户通过**引用回复 + `@成员`**自然指派，不提供硬编码的“交给 Codex”快捷按钮。
- **活记忆（`.lila/memory.md`）+ 手动「翻篇」**：重要决策与项目背景持久化在项目仓库的 `.lila/memory.md` 中；点击输入区「翻篇」会旋转底层本地 `agy` / `codex` 上下文，保留聊天历史并插入一条安静的 `翻篇 · 已存入记忆` 分割线，随后重新注入 `.lila/rules.md` 与 `.lila/memory.md`。
- **群规（`.lila/rules.md`）与硬边界确认**：协作自治边界通过自然语言写在 `.lila/rules.md` 中；而提 PR、外部工具回复、敏感命令由 `lila-core` 强制拦截并在聊天流中渲染极简的确认项，确认后折叠为单行 `✓` 记录。
- **不内置代码 Diff，`.md` 文档是一等公民**：代码改动统一在用户偏好的外部 IDE（Zed / Cursor / VS Code）查看；`.md` 方案文档在消息中以内联胶囊呈现，点击在右侧浮动 `.pane` 阅读（支持版本切换、划词引用回群聊与放大弹窗阅读）。

## 2. 布局与卡片感边界

- **外层卡片感（仅限主大区域）**：半透明窗口底衬（macOS sidebar vibrancy）+ `8pt` 缝隙（支持左右 1:1 拖拽调宽）+ `12pt` 连续圆角、`0.5pt` 细边与双层柔和阴影的浮动 `.pane`（主群聊区 + 右侧项目设置 / `.md` 文档阅读区）。
- **对话内容完全去卡片化**：AI 回复正文直接落在主面板底色上，不包边框卡片；用户消息采用右对齐 Step 3 柔和气泡；执行过程折叠为透明无底纹的 `Trace` 行（固定左右内边距配合负外边距，悬停零抖动）；复制/回复按钮仅用图标并固定置于每条消息下方。

## 3. 严格 Radix UI Colors v3 12 阶色彩规范

`apps/macos/Sources/LilaCode/Theme/RadixColors.swift` 严格采用 `@radix-ui/colors@3.0.0` 官方色值与 12 阶语义规范，并通过动态 `NSColor(name:)` 实时响应 macOS 浅色/深色外观切换：

| 语义层级 | Light (`Radix Light`) | Dark (`Radix Dark`) |
| --- | --- | --- |
| 窗口与侧栏底色 (`--sidebar`) | `gray-2` (`#f9f9f9`) | `gray-2` (`#191919`) |
| 侧栏选中项 (`--sidebar-accent`) | `gray-1` (`#fcfcfc`) | `gray-3` (`#222222`) |
| 主群聊与右侧浮动面板 (`--background`) | `gray-1` (`#fcfcfc`) | **`gray-1` (`#111111`)**（严格深于侧栏） |
| 输入框与浮层 (`--input-background` / `--popover`) | `gray-1` (`#fcfcfc`) | `gray-2` (`#191919`)（相对 `#111111` 面板轻抬） |
| 用户气泡 / UI 胶囊 (`--soft` / `--muted`) | `gray-3` (`#f0f0f0`) → hover `gray-4` (`#e8e8e8`) | `gray-3` (`#222222`) → hover `gray-4` (`#2a2a2a`) |
| 分割线 / 非交互边框 (`--border`) | `gray-6` (`#d9d9d9`) | `gray-6` (`#3a3a3a`) |
| 交互元素边框 (`--input`) | `gray-7` (`#cecece`) | `gray-7` (`#484848`) |
| 焦点环 (`--ring`) | `blue-8` (`#5eb1ef`) | `blue-8` (`#2870bd`) |
| 辅助文字与图标 (`--muted-foreground`) | `gray-11` (`#646464`)（严禁使用 `gray-9`） | `gray-11` (`#b4b4b4`) |
| 主文字与实心主按钮 (`--foreground` / `--primary`) | `gray-12` (`#202020`) | `gray-12` (`#eeeeee`) |
| 成员头像（Step 3 底 + Step 6 环 + Step 11 字） | Lila `Teal` · Antigravity `Bronze` · Codex `Plum` | Lila `Teal` · Antigravity `Bronze` · Codex `Plum` |

## 4. 界面区域清单

1. **左侧栏**：顶部收起按钮 → `搜索 ⌘K` → 个人助理 `Lila` → `项目`（1 群聊 / 项目）→ 底部极简订阅额度（`agy` / `codex`）与全局设置齿轮（`⌘,`）。
2. **主群聊顶部**：房间名 + `进行中 N`（仅在运行或待确认时显示） ｜ 重叠成员头像堆叠（点击查看成员与引擎）+ 单个 `项目设置` 图标按钮。
3. **右侧浮动面板**：
   - **项目设置**（`记忆` / `群规` / `通用` 三标签，切换零闪烁）
   - **`.md` 文档阅读器**（版本切换、划词引用回群聊、IDE 打开、放大弹窗）
4. **底部输入区（`PromptInput`）**：内嵌引用条与附件 → 自适应高度富文本编辑器 → 精简工具栏（`📎`、`@`、`翻篇`、发送/停止）。
5. **全局设置（`⌘,`）**：三页精简结构——`引擎与 IDE`（`agy` / `codex` + 外部 IDE）、`外部接入`（Asana / GitHub）、`外观与通用`（主题、Core 状态与快捷键）。
