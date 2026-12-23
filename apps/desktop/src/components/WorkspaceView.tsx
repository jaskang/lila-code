import { computed, effect, linkedSignal, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import {
  Button,
  Icon,
  Input,
  ResizablePanel,
  ResizablePanelGroup,
} from "nsh-longbridge";
import { busy as isRunning } from "../chat";
import {
  activeProject,
  activeTask,
  artifacts,
  bootApp,
  coreConnected,
  dialog,
  findBarOpen,
  findQuery,
  focusGate,
  gates,
  gitDiff,
  openChat,
  pickAndAddProject,
  projects,
  rightPaneOpen,
  rightTab,
  roles,
  scrollOffsetByTask,
  selectedTaskId,
  showThoughts,
  sidebarOpen,
  systemEntries,
  togglePanel,
  whiteboardOpenByTask,
  workers,
  workerStreams,
} from "../store";
import { ImageLightbox } from "./Attachments";
import { Composer } from "./Composer";
import { Avatar, Members } from "./Members";
import { buildMessageBlocks, MessageList } from "./MessageList";
import { ReviewDrawer, ReviewModal } from "./ReviewDrawer";
import { summarizeDiffStats } from "./RichDiffView";
import { Pane } from "./Surfaces";

export function WorkspaceView() {
  const width = signal(1000);
  const reviewWidth = signal(340);
  const narrow = computed(() => width() < 850);
  const scrolled = linkedSignal(() => {
    const tid = selectedTaskId();
    return tid ? (scrollOffsetByTask.get(tid) ?? 0) > 4 : false;
  });
  const follow = linkedSignal(() => {
    selectedTaskId();
    return true as boolean;
  });
  const activeTurnIndex = signal(1);
  const hasNewProgress = linkedSignal(() => {
    selectedTaskId();
    return false as boolean;
  });

  let streamScrollRef: ScrollRef | null = null;
  let lastY = 0;
  let scheduled = false;

  const isSubtask = computed(() => {
    const p = activeProject();
    const t = activeTask();
    return Boolean(p && t && t.id !== p.chat_id);
  });

  const taskGates = computed(() => {
    const tid = selectedTaskId();
    if (!tid) return [];
    const focus = focusGate();
    return gates()
      .filter((g) => g.task_id === tid)
      .sort((a, b) => Number(b.id === focus) - Number(a.id === focus));
  });

  const pendingGates = computed(() => taskGates().filter((g) => g.status === "pending"));
  const resolvedGates = computed(() => taskGates().filter((g) => g.status !== "pending"));

  const visibleStream = computed(() => {
    const workerEntries = workers()
      .filter((w) => !w.parent_worker_id)
      .flatMap((w) =>
        (workerStreams()[w.id] ?? [])
          .filter((e) => showThoughts() || !e.isThought)
          .map((e) => ({ ...e, workerId: w.id })),
      );
    return [...workerEntries, ...systemEntries()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  });

  const userTurns = computed(() =>
    buildMessageBlocks(visibleStream()).filter((b) => b.kind === "user"),
  );

  const participantRoles = computed(() => {
    const names = new Set<string>();
    for (const w of workers()) {
      if (w.title) names.add(w.title);
    }
    return roles().filter((r) => names.has(r.name));
  });

  const diffStats = computed(() => summarizeDiffStats(gitDiff()?.unified_diff ?? ""));
  const hasReviewItems = computed(
    () => pendingGates().length > 0 || diffStats().files > 0 || artifacts().length > 0,
  );

  const empty = computed(
    () =>
      !visibleStream().length &&
      !pendingGates().length &&
      !resolvedGates().length &&
      !isRunning(),
  );

  const whiteboard = computed(() => activeTask()?.whiteboard ?? null);
  const hasWhiteboard = computed(() => {
    const wb = whiteboard();
    if (!wb) return false;
    return Boolean(
      wb.goal?.trim() ||
        wb.status_note?.trim() ||
        wb.decisions.length > 0 ||
        wb.open_questions.length > 0,
    );
  });
  const wbOpen = computed(() => Boolean(whiteboardOpenByTask()[selectedTaskId() ?? ""]));

  const followAfterLayout = () => {
    if (scheduled || !follow()) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      if (follow()) streamScrollRef?.scrollToEnd({ animated: false });
    }, 16);
  };

  effect(() => {
    const tid = selectedTaskId();
    lastY = tid ? (scrollOffsetByTask.get(tid) ?? 0) : 0;
    if (tid && lastY > 0) {
      setTimeout(() => {
        if (selectedTaskId() === tid) {
          streamScrollRef?.scrollTo({ y: lastY, animated: false });
        }
      }, 24);
    }
  });

  effect(() => {
    if (visibleStream().length > 0 && follow()) {
      followAfterLayout();
    }
  });

  const jumpToTurn = (turnIdx: number) => {
    activeTurnIndex.set(turnIdx);
    follow.set(false);
    const total = Math.max(1, userTurns().length);
    const ratio = (turnIdx - 1) / Math.max(1, total - 1);
    streamScrollRef?.scrollTo({ y: Math.round(ratio * 1200), animated: false });
  };

  const mainPane = () => (
    <View class="flex-1 overflow-hidden">
      {/* Main Header (h-[46px] -> 29px centerline; 1px hairline appears only on scroll) */}
      <View
        desktop={{ windowDrag: true }}
        class={`h-[46px] flex-row items-center gap-2 px-3 ${
          scrolled() ? "border-b border-border" : ""
        }`}
        style={{ paddingLeft: sidebarOpen() ? 12 : 80 }}
      >
        <If when={!sidebarOpen()}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="chevron-right"
            accessibilityLabel="展开侧栏"
            onPress={() => sidebarOpen.set(true)}
          />
        </If>

        {/* Title or Subtask Breadcrumb */}
        <View class="flex-1 flex-row items-center gap-1.5 overflow-hidden">
          <If
            when={isSubtask()}
            else={
              <View class="flex-row items-center gap-2 overflow-hidden">
                <Text class="truncate text-sm font-semibold text-foreground">
                  {activeProject()?.name ?? "Lila Code"}
                </Text>
                <If when={Boolean(activeProject()?.is_git_repo && activeProject()?.branch)}>
                  <View class="flex-row items-center gap-1 rounded-md bg-muted px-1.5 py-0.5">
                    <Icon name="tag" size="xs" class="text-muted-foreground" />
                    <Text class="font-mono text-xs text-muted-foreground">
                      {activeProject()?.branch}
                    </Text>
                  </View>
                </If>
              </View>
            }
          >
            <Button
              variant="ghost"
              size="sm"
              icon="chevron-left"
              labelClass="text-muted-foreground"
              iconClass="text-muted-foreground"
              accessibilityLabel={`返回主群聊 ${activeProject()?.name ?? ""}`}
              onPress={() => {
                if (activeProject()) openChat(activeProject()!.chat_id);
              }}
            >
              {activeProject()?.name ?? "项目"}
            </Button>
            <Text class="text-xs text-muted-foreground">/</Text>
            <Text class="flex-1 truncate text-sm font-semibold text-foreground">
              {activeTask()?.title ?? ""}
            </Text>
          </If>
        </View>

        {/* Right Header Controls: Find (⌘F), Participating Roles, Permanent Review button */}
        <If when={Boolean(activeProject())}>
          <View class="flex-row items-center gap-1">
            <Button
              variant={findBarOpen() ? "secondary" : "ghost"}
              size="sm"
              iconOnly
              icon="search"
              iconClass="text-muted-foreground"
              accessibilityLabel="对话内查找"
              onPress={() => findBarOpen.set(!findBarOpen())}
            />

            <Button
              variant={rightPaneOpen() && rightTab() === "members" ? "secondary" : "ghost"}
              size="sm"
              accessibilityLabel="角色"
              onPress={() => togglePanel(true)}
            >
              <If
                when={participantRoles().length > 0}
                else={<Text class="text-[13px] text-foreground">角色</Text>}
              >
                <View class="flex-row items-center gap-1">
                  <Each of={participantRoles().slice(0, 3)} key={(r) => r.id}>
                    {(r) => <Avatar name={r().name} size="sm" />}
                  </Each>
                </View>
              </If>
            </Button>

            <Button
              variant={rightPaneOpen() && rightTab() === "review" ? "secondary" : "ghost"}
              size="sm"
              icon="file"
              iconClass={hasReviewItems() ? "text-foreground" : "text-muted-foreground"}
              accessibilityLabel="审阅"
              onPress={() => togglePanel(false)}
            >
              <View class="flex-row items-center gap-1.5">
                <Text
                  class={`text-[13px] ${hasReviewItems() ? "text-foreground" : "text-muted-foreground"}`}
                >
                  审阅
                </Text>
                <If when={pendingGates().length > 0}>
                  <View class="h-[17px] min-w-[17px] items-center justify-center rounded-full bg-warning px-1.5">
                    <Text class="text-[11px] font-semibold text-white">
                      {pendingGates().length}
                    </Text>
                  </View>
                </If>
                <If when={pendingGates().length === 0 && diffStats().files > 0}>
                  <View class="flex-row items-center gap-1">
                    <Text class="font-mono text-xs text-diff-add">+{diffStats().additions}</Text>
                    <Text class="font-mono text-xs text-diff-del">−{diffStats().deletions}</Text>
                  </View>
                </If>
              </View>
            </Button>
          </View>
        </If>
      </View>

      {/* Core Disconnected Lightweight Banner (never blocks history) */}
      <If when={!coreConnected()}>
        <View class="flex-row items-center justify-between gap-2 border-b border-warning/25 bg-warning/10 px-4 py-1.5">
          <Text class="text-xs text-warning-foreground">
            本地服务已断连，历史记录与草稿已保留
          </Text>
          <Button size="xs" variant="outline" onPress={() => void bootApp()}>
            立即重连
          </Button>
        </View>
      </If>

      {/* In-Conversation Find Bar (⌘F) */}
      <If when={findBarOpen()}>
        <View class="flex-row items-center gap-2 border-b border-border bg-panel px-4 py-1.5">
          <Icon name="search" size="xs" class="text-muted-foreground" />
          <View class="flex-1">
            <Input
              autoFocus
              accessibilityLabel="查找对话内容"
              placeholder="查找当前对话关键词…"
              value={findQuery()}
              onChange={({ value }) => findQuery.set(value)}
            />
          </View>
          <Button
            size="xs"
            variant="ghost"
            iconOnly
            icon="x"
            accessibilityLabel="关闭查找"
            onPress={() => {
              findBarOpen.set(false);
              findQuery.set("");
            }}
          />
        </View>
      </If>

      {/* Empty Workspace Onboarding (when zero projects exist) */}
      <If
        when={projects().length > 0 && Boolean(activeProject())}
        else={
          <View class="flex-1 items-center justify-center gap-4 px-8">
            <View class="items-center gap-1.5">
              <Text class="text-lg font-semibold text-foreground">开始一个本地项目</Text>
              <Text class="text-sm text-muted-foreground">
                打开已有本地目录，或直接新建空白目录开始多 Agent 协作
              </Text>
            </View>
            <View class="flex-row items-center gap-2.5">
              <Button icon="folder" onPress={() => void pickAndAddProject()}>
                打开本地目录
              </Button>
              <Button variant="outline" icon="plus" onPress={() => dialog("project")}>
                新建空白项目
              </Button>
            </View>
          </View>
        }
      >
        {/* Collapsible Read-Only Task Summary Bar matching prototype #task-summary */}
        <If when={hasWhiteboard()}>
          <View class="mx-auto w-full max-w-[840px] px-7 pt-1">
            <View class="border-b border-border/70 pb-1">
              <View
                role="button"
                accessibilityLabel="任务摘要"
                class="flex-row items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-accent"
                onPress={() => {
                  const tid = selectedTaskId();
                  if (!tid) return;
                  whiteboardOpenByTask.set({ ...whiteboardOpenByTask(), [tid]: !wbOpen() });
                }}
              >
                <Icon
                  name={wbOpen() ? "chevron-down" : "chevron-right"}
                  size="xs"
                  class="text-muted-foreground"
                />
                <Text class="text-[13px] font-medium text-foreground">任务摘要</Text>
                <Text class="flex-1 truncate text-xs text-muted-foreground">
                  {`${whiteboard()?.decisions.length ?? 0} 项决议 · ${whiteboard()?.open_questions.length ?? 0} 个待确认问题`}
                </Text>
              </View>
              <If when={wbOpen()}>
                <View class="gap-1.5 px-2 pb-2 pt-1">
                  <If when={!!whiteboard()?.goal}>
                    <View class="flex-row gap-4">
                      <Text class="w-12 text-xs text-muted-foreground">目标</Text>
                      <Text class="flex-1 text-[13px] text-foreground">{whiteboard()?.goal}</Text>
                    </View>
                  </If>
                  <If when={(whiteboard()?.decisions.length ?? 0) > 0}>
                    <View class="flex-row gap-4">
                      <Text class="w-12 text-xs text-muted-foreground">已确认</Text>
                      <View class="flex-1 gap-0.5">
                        <Each of={whiteboard()?.decisions ?? []} key={(_, i) => String(i)}>
                          {(d) => <Text class="text-[13px] text-foreground">• {d()}</Text>}
                        </Each>
                      </View>
                    </View>
                  </If>
                  <If when={(whiteboard()?.open_questions.length ?? 0) > 0}>
                    <View class="flex-row gap-4">
                      <Text class="w-12 text-xs text-muted-foreground">待确认</Text>
                      <View class="flex-1 gap-0.5">
                        <Each of={whiteboard()?.open_questions ?? []} key={(_, i) => String(i)}>
                          {(q) => (
                            <Text class="text-[13px] text-warning-foreground">• {q()}</Text>
                          )}
                        </Each>
                      </View>
                    </View>
                  </If>
                  <If when={!!whiteboard()?.status_note}>
                    <Text class="text-xs text-muted-foreground">{whiteboard()?.status_note}</Text>
                  </If>
                </View>
              </If>
            </View>
          </View>
        </If>

        {/* Conversation Body + Left Turn Tick Rail */}
        <If
          when={!empty()}
          else={
            <View class="flex-1 justify-center">
              <Composer empty={true} />
            </View>
          }
        >
          <View class="relative flex-1 flex-row overflow-hidden">
            {/* Left Turn Tick Navigation Rail (shown from 2nd turn) */}
            <If when={userTurns().length >= 2}>
              <View
                testID="turn-rail"
                class="w-6 shrink-0 items-center justify-center gap-3.5 py-4"
              >
                <Each of={userTurns()} key={(t) => t.id}>
                  {(turn) => {
                    const idx = () => (turn() as { turnIndex: number }).turnIndex;
                    const active = () => activeTurnIndex() === idx();
                    const preview = () =>
                      (turn() as { entry: { text: string } }).entry.text.trim().slice(0, 36) ||
                      "附件消息";
                    return (
                      <View
                        role="button"
                        accessibilityLabel={`第 ${idx()} 轮：${preview()}`}
                        class="items-center justify-center py-1"
                        onPress={() => jumpToTurn(idx())}
                      >
                        <View
                          class={`h-[2px] rounded-full ${
                            active() ? "w-4 bg-foreground" : "w-2 bg-muted-foreground/45"
                          }`}
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            {/* Message Feed */}
            <Scroll
              accessibilityLabel="对话消息"
              class="flex-1"
              ref={(r) => {
                streamScrollRef = r;
              }}
              onScroll={({ offset, contentSize, size }) => {
                const y = Math.abs(offset.y);
                scrolled.set(y > 4);
                const tid = selectedTaskId();
                if (tid) scrollOffsetByTask.set(tid, y);
                if (contentSize.height - size.height - y < 28) {
                  follow.set(true);
                  hasNewProgress.set(false);
                } else if (y + 1 < lastY) {
                  follow.set(false);
                }
                lastY = y;
              }}
            >
              <View
                class="mx-auto w-full max-w-[850px] px-6 py-5"
                onLayout={followAfterLayout}
              >
                <MessageList
                  entries={visibleStream()}
                  pendingGates={pendingGates()}
                  resolvedGates={resolvedGates()}
                  running={isRunning()}
                  onJumpToTurn={jumpToTurn}
                />
              </View>
            </Scroll>

            {/* Jump-to-bottom "有新进展" pill when scrolled up */}
            <If when={!follow() && hasNewProgress()}>
              <View class="absolute bottom-3 right-6">
                <Button
                  size="xs"
                  variant="outline"
                  icon="chevron-down"
                  onPress={() => {
                    follow.set(true);
                    hasNewProgress.set(false);
                    streamScrollRef?.scrollToEnd({ animated: false });
                  }}
                >
                  有新进展
                </Button>
              </View>
            </If>
          </View>

          <Composer empty={false} />
        </If>
      </If>
    </View>
  );

  const rightContent = () =>
    rightTab() === "members" ? <Members narrow={narrow()} /> : <ReviewDrawer />;

  return (
    <View
      class="relative flex-1"
      onLayout={({ bounds }) => {
        if (bounds.size.width > 0) width.set(bounds.size.width);
      }}
    >
      <If
        when={rightPaneOpen() && !narrow()}
        else={
          <View class="relative flex-1">
            <Pane>{mainPane()}</Pane>
            {/* Narrow-window overlay drawer with subtle scrim */}
            <If when={rightPaneOpen() && narrow()}>
              <View class="absolute inset-0 flex-row">
                <View
                  role="button"
                  accessibilityLabel="关闭抽屉"
                  class="flex-1 bg-dialog-overlay"
                  onPress={() => rightPaneOpen.set(false)}
                />
                <View class="w-[360px] max-w-[88%]">
                  <Pane secondary>{rightContent()}</Pane>
                </View>
              </View>
            </If>
          </View>
        }
      >
        {/* The 1pt drag handle sits between 3pt and 2pt of padding = 6pt exact gutter. */}
        <ResizablePanelGroup axis="horizontal" handleAccessibilityLabel="调整审阅宽度">
          <ResizablePanel minSize={420}>
            <View class="flex-1 pr-[3px]">
              <Pane>{mainPane()}</Pane>
            </View>
          </ResizablePanel>
          <ResizablePanel
            preferredSize={reviewWidth()}
            minSize={268}
            maxSize={520}
            fixed
            onResize={({ size }) => reviewWidth.set(size)}
          >
            <View class="flex-1 pl-[2px]">
              <Pane secondary>{rightContent()}</Pane>
            </View>
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>

      <ReviewModal />
      <ImageLightbox />
    </View>
  );
}
