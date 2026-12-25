# 从 Alma 看 Lila Code 的下一步

对照 [Alma 560f6fd](https://github.com/yetone/alma/tree/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9) 与 Lila Code 工作区（基于 `9c19d89`，含未提交改动）。Alma 仅查阅源码、测试与复盘。本地单独运行 Swift 合并逻辑和 Go 内存数据库实验，未跑完整客户端或真实模型。

最值得先做的两件事是修复回复回退，以及让用户打开 Lila 就能处理所有项目里等他决定的事情。前者可以用共享样例验收，后者可以复用已有的确认卡片。

## 产品上优先学什么

### 让 Lila 回答「现在哪件事需要我？」

Alma 的 [Lead](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/docs/lead.md#L116-L134) 把不同执行端的提问和授权请求放进同一种卡片。用户可以就地回答，服务端在[提交前再核对一次问题 ID](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/lead/ask.go#L307-L346)。[桌面侧栏](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/desktop-native/internal/app/hds_attention.go#L1-L7)还保留正在看的会话的位置，状态变化不会把它移走。[Swarm 停滞监测](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/swarm/core.go#L408-L465)另有规则，成员仍在工作、启动或有待投递消息时不会仅因安静了三分钟就报警。

Lila 已有[各项目待确认数](../apps/macos/Sources/LilaCode/Views/SidebarView.swift#L108-L123)、[全局确认数据](../apps/macos/Sources/LilaCode/Services/AppStore.swift#L330-L345)和[版本校验](../core/internal/store/store.go#L1025-L1035)。建议点击顶部 Lila 时优先显示一条可更新的摘要，例如「等你决定 2 · 正在执行 3」。展开只看待处理项，列出项目、成员、请求、影响范围和原消息入口。普通完成不亮提醒，已处理的请求自动移出。由 Core 汇总结构化状态，无需把所有项目的对话发给模型。

### 换成员、压缩、重启后还能接上同一件事

Alma 把[当前工作](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/compaction/activework.go#L28-L63)和长期记忆分开。模型漏写时，[代码补齐](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/compaction/activework.go#L398-L445)未完事项、已承诺但未交付的部分、下一步和关键标识。[长度上限](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/compaction/checkpoint.go#L18-L31)约束反复压缩时的增长。[PM-357](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/postmortem/357-compaction-drops-active-task.md)还测试了多次压缩后说「继续」能否真的前进。

Lila 已支持[按话题、成员和引擎恢复会话](../core/internal/service/context.go#L11-L37)，[协作开发](../core/internal/service/collaboration.go#L81-L111)的交接报告则在本轮中拼接。建议按项目、话题、任务在 Core 保存短交接记录，引用原始消息和命令事件。例如「修复已写入，测试未跑，下一步验证中文文件名，仅限当前工作树」。重启后允许从未验证的一步继续，先核对工作树。主动停止的任务保持停止，[翻篇](../core/internal/service/service.go#L805-L840)默认不带回旧任务。长期约定仍留在 `.lila/memory.md`。

### 把执行结束、验证通过和交付完成分开

Alma 的 [Lead](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/docs/lead.md#L135-L162) 单列 PR 阶段，[Rearview](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/docs/rearview-design.md#L8-L24) 区分有回执、明确失败和未知，[同一步重试成功也保留失败痕迹](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/rearview/ledger.go#L147-L168)。这套思路可以直接用在协作结果上。

Lila 已检查[最近一条命令状态](../core/internal/service/service.go#L968-L975)和[实现、审查双方的 PASS](../core/internal/service/collaboration.go#L55-L114)。成功执行 `git status` 也可能满足命令成功这一项。建议把约定的验证步骤关联到工具调用 ID 和退出状态，结果摘要显示类似「已修改 · 单测通过 · UI 未验证」，点开能回到原始证据。只有任务涉及发布时才展示交付状态。

## 工程上优先学什么

### 1. 让 Go 和 Swift 回放同一组消息事件

**Alma 已有**　[13 个 JSON 用例](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/shared/lib/__fixtures__/deltaAccumulator.cases.json) 由 [桌面 Go](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/desktop-native/internal/api/delta_contract_test.go#L68-L99)、[iOS Swift](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/ios-native/AlmaTests/DeltaContractTests.swift#L45-L75) 和 [Android Kotlin](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/android-native/app/src/test/java/me/yetone/alma/chat/DeltaContractTest.kt#L40-L66) 读取。用例按步骤注入增量和快照，检查中间状态与最终文本。[两个相邻用例](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/shared/lib/__fixtures__/deltaAccumulator.cases.json#L144-L214) 约定旧快照不能截断新文本，更新的权威快照可以把长草稿改短，再接上缓存的后续增量。

**Lila 现状与复现**　[Go 生成历史记录](../core/internal/store/store.go#L725-L756) 时保留首段 ID、推进 seq。[Swift 追加文本](../apps/macos/Sources/LilaCode/Services/AppStore.swift#L1083-L1104) 时保留首段 ID 和 seq。[RoomLedger](../apps/macos/Sources/LilaCode/Models/RoomLedger.swift#L34-L43) 发现快照中已有该 ID 就跳过实时记录，未比较写入时间。[现有测试](../apps/macos/Tests/LilaCodeTests/LilaCodeTests.swift#L136-L165) 使用两个不同 ID。直接调用本地 `reconcile`，固定请求开始时间为 t0、实时写入时间为 t0 + 2 秒，结果如下。

| 实时记录 | 旧快照 | 实测合并文本 | 期望 |
| --- | --- | --- | --- |
| ev-11 · AB | ev-11-srv · A | AB | AB |
| ev-11 · AB | ev-11 · A | A | AB |

**另一个实测反例**　同一个 worker 依次产生「我先查。」「检查（工具）」「查完了，这是结果。」。旧快照只覆盖前两项。当前[按 worker 和思考标志回找文本的逻辑](../apps/macos/Sources/LilaCode/Models/RoomLedger.swift#L64-L80)合并后只剩「查完了，这是结果。」「检查（工具）」。[Go 端在工具调用处断开文本](../core/internal/store/store.go#L758-L784)，Swift 合并也应保留这条边界。

**建议**　[Alma 的 Swift 实现](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/ios-native/Alma/Chat/ThreadLedger.swift#L210-L245)在同 ID 分支比较实时写入与请求时间。Lila 可把稳定的消息段 ID 和已应用的最新事件序号分开保存，按版本合并。先把这两个反例加入回归测试。再让 Go 从事件重建快照，让 Swift 按相同样本回放实时事件和延迟快照，比较消息 ID、文本、顺序和最后应用的事件序号。补测重复投递、两名 worker 交错输出、工具调用前后分段。Lila 的 [seq 是全局自增值](../core/internal/store/store.go#L96-L104)，[按房间取事件](../core/internal/store/store.go#L617-L634) 时跳号合法，不能直接套用 Alma 的单条消息连续序号规则。

### 2. 用事故现场的配置和时序写回归测试

**Alma 已有**　[PM-474](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/postmortem/474-five-days-of-chat-and-nothing-remembered.md#L10-L30) 记录用户开了记忆却五天没有记录。生产者和消费者的单测都通过，中间层重建事件时漏掉了提示字段。[对应的 Go 契约测试](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/contract/ct_memory_without_embedder_test.go#L15-L92) 使用模拟模型，通过真实服务发起多轮对话，检查数据库落盘、无向量时的检索、下一轮模型收到的上下文、WebSocket 提示和恢复配置后的向量补写。

**Lila 已有与建议**　[复盘 003](postmortem/003-live-stream-vs-snapshot-and-ambient-cpu.md) 已记载流式竞态。[加载房间](../apps/macos/Sources/LilaCode/Services/AppStore.swift#L406-L424) 会等待多项请求后才合并快照。建议用可控的响应顺序重现该场景，先截留包含 A 的 HTTP 响应，推送 B，再放行旧响应，最后加载最新快照。每一步都检查可见文本，确保 AB 不曾回退、也没有重复。复盘中直接链接用例，注明修复前的失败输出。

### 3. 用任务产物独立评判 Agent 是否完成工作

**Alma 已有**　[评测流程](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/eval/README.md#L15-L30) 从客户端同一通道发送任务，使用任务自身的验证器。[运行器](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/eval/runner.mjs#L313-L350) 分开记录是否结束、是否通过、耗时与异常，超时也执行验证，保存逐题日志和结果。已有结果会按任务 ID 跳过，比较不同模型或版本时应分开存放。

**Lila 已有与建议**　[Go 模拟执行测试](../core/internal/service/execution_test.go#L195-L221) 检查只读参数和有限重试，[可选的 Swift 实测](../apps/macos/Tests/LilaCodeTests/LiveExecutionTests.swift#L5-L40) 检查隔离 Core 的回复、模型和翻篇。建议复用隔离入口，先用两个临时仓库任务比较版本。只读调研要求定位指定符号且文件树不变，协作修复要求独立测试通过且只修改允许的文件。分别报告任务通过率、超时、环境错误和耗时，按提交、模型和任务版本保存结果。

### 4. 永久群聊按需加载历史

Alma 的 [Go 服务](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/threadshttp/b22.go#L322-L335)支持按消息窗口读取，[Swift 端](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/ios-native/Alma/Chat/ThreadModel.swift#L858-L884)用首条消息 ID 向前翻页，返回时先检查锚点是否仍在原位。Lila 的 [ListTranscript](../core/internal/store/store.go#L654-L678) 持锁回放该房间全部事件，[打开房间](../apps/macos/Sources/LilaCode/Services/AppStore.swift#L406-L425)和[拼装模型上下文](../core/internal/service/context.go#L77-L93)都会用到它。

本机用 Go 测试覆盖文件在仓库外构造 SQLite 内存库。每轮一条用户消息、99 个相同的短增量，每轮独立 worker。各规模预热一次后取 7 次中位数，并校验重建条数。只测 Store 读取与重建，未含 HTTP、Swift 解码或 UI 渲染。

| 房间事件数 | 重建记录数 | 单次耗时 |
| ---: | ---: | ---: |
| 1,000 | 20 | 0.83 ms |
| 10,000 | 200 | 6.62 ms |
| 100,000 | 2,000 | 64.76 ms |

建议保留原始事件，另存可重建的消息索引，打开项目先取最近一屏，向上翻页和搜索定位再按消息锚点补载。模型上下文按话题与游标取需要的片段。不能对原始事件简单取最后 N 条，否则可能从一条长回复中间开始。

### 5. 发送结果不明时，先查回执再决定是否重试

Alma iOS 的[发件箱](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/ios-native/Alma/Chat/SendOutbox.swift#L1-L37)保留未确认文本，普通附件不在其内。Go 的[幂等缓存](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/server-go/internal/idempotent/idempotent.go#L1-L46)让同键请求复用结果，默认十分钟、进程内有效。它无法单独保证跨重启只执行一次。

Lila 的[失败草稿恢复](../apps/macos/Sources/LilaCode/Services/AppStore.swift#L524-L595)能避免覆盖用户新输入，但[发送协议](../core/internal/protocol/types.go#L326-L349)没有携带这次发送的稳定 ID。建议生成 clientMessageID，由 Core 持久化接收凭证并回传，响应丢失后先查凭证。验收时断掉已受理请求的响应，同 ID 重试只对应一项任务。用户主动连发两次「继续」则对应两条独立消息。执行结果未知时保留人工确认，避免重放写操作。

## 关于截图里的性能结论

[PM-429](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/postmortem/429-desktop-a-spinner-kept-the-gpu-awake.md)测的是桌面 Mygo 的 Metal 渲染，修复用 CPU 绘制小块。[PM-432](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/postmortem/432-ios-waiting-marks-woke-the-app-every-frame.md)的 Core Animation 测量和 [PM-449](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/postmortem/449-ios-streaming-reply-laid-out-again-every-step.md)的流式对比来自 iOS 模拟器。Lila [合并约 85 毫秒的增量](../apps/macos/Sources/LilaCode/Services/AppStore.swift#L1053-L1083)后，[仍会在视图求值时解析 Markdown](../apps/macos/Sources/LilaCode/Views/NativeMarkdownView.swift#L30-L66)。实际体验需要在 macOS 上测量。建议按 [PM-399](https://github.com/yetone/alma/blob/560f6fd04fcb49c8d1f34ef3cd8cdcda179bccf9/postmortem/399-android-streamed-reply-stops-halfway.md) 同时记录已收到和已显示的字符数，配合首字延迟、掉帧、输入响应、完成时文本一致性和等待期进程 CPU，避免把文字停止刷新误认为性能提升。
