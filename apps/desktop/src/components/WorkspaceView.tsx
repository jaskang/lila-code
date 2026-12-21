import { Pane } from "./Surfaces";
import { computed, linkedSignal, effect, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import {
  Button,
  DropdownMenu,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuItem,
  Icon,
  Input,
  Separator,
  ResizablePanel,
  ResizablePanelGroup,
  Spinner,
  Textarea,
} from "nsh-longbridge";
import {
  activeProject,
  coreBootNote,
  dialog,
  focusGate,
  newTopic,
  togglePanel,
  artifactCompareFrom,
  artifacts,
  compareArtifactWithVersion,
  copyToClipboard,
  gates,
  gitDiff,
  loadTaskDetails,
  openActiveProjectInIde,
  resolveHumanGate,
  rightPaneOpen,
  rightTab,
  saveHumanArtifactEdit,
  selectArtifact,
  selectedArtifactDiff,
  selectedArtifactName,
  selectedArtifactVersion,
  selectedArtifactVersions,
  selectedTaskId,
  showArtifactDiff,
  showThoughts,
  sidebarOpen,
  tasks,
  workers,
  workerStreams,
  type RightTab,
} from "../store";
import type { StreamEntry } from "../types";
import { SpaceOverview } from "./SpaceOverview";
import { MarkdownView } from "./MarkdownView";
import { RichDiffView } from "./RichDiffView";
import { archiveTopic, busy as isRunning, members } from "../chat";
import { Avatar, Members } from "./Members";
import { ChildControls } from "./ChildControls";
import { Composer } from "./Composer";

function accessLabel(level: string): string {
  if (level === "read-only") return "只读";
  if (level === "workspace") return "可写";
  return "完全";
}

function workerStatusLabel(status: string): string {
  if (status === "running") return "执行中";
  if (status === "waiting_approval") return "等待确认";
  if (status === "failed") return "出错";
  if (status === "idle") return "就绪";
  if (status === "closed") return "已结束";
  return status;
}

function workerDotClass(status: string): string {
  if (status === "running") return "bg-info";
  if (status === "waiting_approval") return "bg-warning";
  if (status === "failed") return "bg-destructive";
  if (status === "idle") return "bg-success";
  return "bg-muted-foreground/40";
}

type StreamSegment =
  | { kind: "entry"; id: string; entry: StreamEntry }
  | { kind: "tool_group"; id: string; entries: StreamEntry[] };

function groupStreamEntries(entries: StreamEntry[]): StreamSegment[] {
  const out: StreamSegment[] = [];
  for (const e of entries) {
    if (e.isTool) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "tool_group") {
        prev.entries.push(e);
      } else {
        out.push({ kind: "tool_group", id: `tg-${e.id}`, entries: [e] });
      }
    } else {
      out.push({ kind: "entry", id: e.id, entry: e });
    }
  }
  return out;
}

export function WorkspaceView() {
  const width = signal(1000);
  const reviewWidth = signal(400);
  const narrow = computed(() => width() < 850);
  const childId = linkedSignal(() => {
    selectedTaskId();
    return "" as string;
  });
  const follow = linkedSignal(() => {
    selectedTaskId();
    return true as boolean;
  });
  const overview = computed(() => !!activeProject()?.overview);
  const selectWorker = (w: { id: string }) => {
    childId.set(w.id);
    rightPaneOpen.set(false);
  };
  const gateComments = signal<Record<string, string>>({});
  const expandedToolGroups = signal<Record<string, boolean>>({});
  const editingArtifact = linkedSignal(() => {
    selectedTaskId();
    selectedArtifactName();
    return false as boolean;
  });
  const artifactDraft = signal("");
  const artifactChangeSummary = signal("");
  const savingArtifact = signal(false);

  let streamScrollRef: ScrollRef | null = null;

  const isRejectOption = (label: string): boolean => {
    const low = label.trim().toLowerCase();
    return (
      low.includes("deny") ||
      low.includes("reject") ||
      low.includes("decline") ||
      low.includes("cancel") ||
      low.includes("打回") ||
      low.includes("拒绝") ||
      low.includes("取消")
    );
  };

  const activeTask = computed(() => tasks().find((t) => t.id === selectedTaskId()) ?? null);
  const title = computed(() => {
    const project = activeProject();
    if (!project) return "";
    if (project.overview) return "空间概览";
    const topic = activeTask()?.title ?? "新话题";
    return !sidebarOpen() && topic !== project.name ? `${project.name} / ${topic}` : topic;
  });
  const delegatedChildren = computed(() =>
    workers().filter((w) => w.parent_worker_id && !childId()),
  );
  const pendingGates = computed(() => {
    const tid = selectedTaskId();
    if (!tid) return [];
    const focus = focusGate();
    return gates()
      .filter((g) => g.task_id === tid && g.status === "pending")
      .sort((a, b) => Number(b.id === focus) - Number(a.id === focus));
  });

  const visibleStream = computed(() =>
    workers()
      .filter((w) => (childId() ? w.id === childId() : !w.parent_worker_id))
      .flatMap((w) =>
        (workerStreams()[w.id] ?? [])
          .filter((e) => showThoughts() || !e.isThought)
          .map((e) => ({ ...e, workerId: w.id })),
      )
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)),
  );
  const empty = computed(
    () =>
      !childId() &&
      !visibleStream().length &&
      !pendingGates().length &&
      !delegatedChildren().length &&
      !isRunning(),
  );
  const streamSegments = computed(() => groupStreamEntries(visibleStream()));
  const changedFileCount = computed(() => {
    const st = gitDiff()?.status_short?.trim();
    if (!st) return 0;
    return st.split("\n").filter((l) => l.trim().length > 0).length;
  });

  const jump = () => {
    follow.set(false);
    streamScrollRef?.scrollTo({ y: 0, animated: false });
  };

  let lastY = 0;
  let scheduled = false;
  const followAfterLayout = () => {
    if (scheduled || !follow()) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      if (follow()) streamScrollRef?.scrollToEnd({ animated: false });
    }, 16);
  };
  effect(() => {
    const id = focusGate();
    if (id)
      setTimeout(() => {
        if (focusGate() === id) jump();
      }, 20);
  });
  effect(() => {
    selectedTaskId();
    childId();
    lastY = 0;
  });
  effect(() => {
    if (visibleStream().length && follow()) followAfterLayout();
  });
  const toggleToolGroup = (id: string) => {
    const cur = expandedToolGroups();
    expandedToolGroups.set({ ...cur, [id]: !cur[id] });
  };

  let editBase = 0;
  const startArtifactEdit = () => {
    const cur = selectedArtifactVersion();
    if (!cur) return;
    editBase = cur.version;
    artifactDraft.set(cur.content);
    artifactChangeSummary.set("");
    editingArtifact.set(true);
    showArtifactDiff.set(false);
  };

  const commitArtifactEdit = async () => {
    const name = selectedArtifactName();
    if (!name) return;
    savingArtifact.set(true);
    const ok = await saveHumanArtifactEdit(
      name,
      artifactDraft(),
      artifactChangeSummary(),
      editBase,
    );
    savingArtifact.set(false);
    if (ok) {
      editingArtifact.set(false);
      artifactChangeSummary.set("");
    }
  };

  const conversationPane = () => (
    <View class="flex-1">
      <If when={!!childId()}>
        <Button variant="secondary" icon="chevron-left" onPress={() => childId.set("")}>
          返回群聊
        </Button>
      </If>
      <Scroll
        accessibilityLabel="对话消息"
        onScroll={({ offset, contentSize, size }) => {
          const y = Math.abs(offset.y);
          // Growing content moves the bottom without the reader scrolling up.
          if (contentSize.height - size.height - y < 28) follow.set(true);
          else if (y + 1 < lastY) follow.set(false);
          lastY = y;
        }}
        ref={(r) => {
          streamScrollRef = r;
        }}
        class="flex-1"
        contentClass={empty() && overview() ? "grow justify-center" : ""}
      >
        <View class="mx-auto w-full max-w-[850px] gap-6 px-6 py-6" onLayout={followAfterLayout}>
          {/* Crisp Human Gate Cards (All Options + Optional Comment) */}
          <Each of={pendingGates()} key={(g) => g.id}>
            {(gate) => {
              const opts = () =>
                gate().kind === "human_review"
                  ? ["Approve", "Revise", "Reject"]
                  : gate().options.length
                    ? gate().options
                    : ["Approve", "Decline"];
              const commentVal = () => gateComments()[gate().id] ?? "";
              const setCommentVal = (v: string) =>
                gateComments.set({ ...gateComments(), [gate().id]: v });
              return (
                <View class="gap-4 rounded-lg border border-border bg-card p-4 shadow-xs">
                  <View class="gap-1.5">
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-2">
                        <View class="h-2 w-2 rounded-full bg-warning" />
                        <Text class="text-sm font-medium text-foreground">{gate().title}</Text>
                      </View>
                      <View class="rounded-sm bg-warning/10 px-2 py-0.5">
                        <Text class="text-xs font-medium text-warning-foreground">
                          {gate().kind === "permission_approval" ? "权限确认" : "人工审阅"}
                        </Text>
                      </View>
                    </View>
                    <Text class="text-sm leading-relaxed text-muted-foreground">
                      {gate().summary}
                    </Text>
                  </View>

                  <If when={gate().artifact_refs.length > 0}>
                    <View class="flex-row flex-wrap gap-1.5">
                      <Each of={gate().artifact_refs} key={(r) => r}>
                        {(refName) => (
                          <Button
                            variant="secondary"
                            size="xs"
                            icon="file"
                            disabled={!gate().metadata?.artifact_versions?.[refName()]}
                            onPress={() => {
                              rightTab.set("artifacts");
                              rightPaneOpen.set(true);
                              const tid = selectedTaskId();
                              const art = artifacts().find((a) => a.name === refName());
                              const version = gate().metadata?.artifact_versions?.[refName()];
                              if (tid && art && version) {
                                editingArtifact.set(false);
                                void selectArtifact(tid, art.name, version, true);
                              }
                            }}
                          >
                            {refName()} ·{" "}
                            {gate().metadata?.artifact_versions?.[refName()]
                              ? `送审 v${gate().metadata?.artifact_versions?.[refName()]}`
                              : "缺少送审版本"}
                          </Button>
                        )}
                      </Each>
                    </View>
                  </If>

                  <Input
                    size="xs"
                    placeholder="审阅意见（可选）"
                    value={commentVal()}
                    onChange={({ value }) => setCommentVal(value)}
                  />

                  <View class="flex-row flex-wrap justify-end gap-1.5 pt-0.5">
                    <Each of={opts()} key={(opt) => opt}>
                      {(opt, idx) => {
                        const option = () => gate().metadata?.options?.[idx()];
                        const revise = () =>
                          gate().kind === "human_review" &&
                          /^(revise|request changes|要求修改|修改)$/i.test(opt());
                        const reject = () =>
                          isRejectOption(opt()) || !!option()?.kind?.includes("reject");
                        const isPrimary = () => idx() === 0 && !reject();
                        return (
                          <Button
                            variant={isPrimary() ? "default" : "ghost"}
                            disabled={
                              !reject() &&
                              !revise() &&
                              gate().artifact_refs.some(
                                (n) => !gate().metadata?.artifact_versions?.[n],
                              )
                            }
                            size="xs"
                            class={
                              isPrimary()
                                ? ""
                                : reject()
                                  ? "text-destructive-foreground"
                                  : "text-muted-foreground"
                            }
                            onPress={() => {
                              const note = commentVal().trim() || undefined;
                              void resolveHumanGate(
                                gate(),
                                reject()
                                  ? "rejected"
                                  : revise()
                                    ? "revision_requested"
                                    : "approved",
                                option()?.optionId ?? opt(),
                                note,
                              );
                            }}
                          >
                            {opt() === "Approve"
                              ? "批准"
                              : revise()
                                ? "要求修改"
                                : ["Reject", "Decline"].includes(opt())
                                  ? "拒绝"
                                  : opt()}
                          </Button>
                        );
                      }}
                    </Each>
                  </View>
                </View>
              );
            }}
          </Each>

          <If when={empty() && overview()}>
            <SpaceOverview />
          </If>

          {/* Messages, Collapsible Tool Step Groups & Errors */}
          <Each of={streamSegments()} key={(seg) => seg.id}>
            {(seg) => (
              <View>
                {/* Collapsible Tool Step Group */}
                <If when={seg().kind === "tool_group"}>
                  {(() => {
                    const entries = () =>
                      seg().kind === "tool_group"
                        ? (seg() as { entries: StreamEntry[] }).entries
                        : [];
                    const isExpanded = () => Boolean(expandedToolGroups()[seg().id]);
                    const hasRunning = () => entries().some((e) => e.text.includes("running"));
                    return (
                      <View class="overflow-hidden rounded-xl border border-border bg-muted">
                        <View
                          class="flex-row items-center justify-between px-3 py-2 hover:bg-accent"
                          onPress={() => toggleToolGroup(seg().id)}
                        >
                          <View class="flex-row items-center gap-2">
                            <If
                              when={hasRunning()}
                              else={
                                <Icon
                                  name="circle-check"
                                  size="xs"
                                  class="text-success-foreground"
                                />
                              }
                            >
                              <Spinner size="xs" />
                            </If>
                            <Text class="text-xs font-medium text-muted-foreground">
                              {hasRunning()
                                ? `正在执行工具步骤（${entries().length}）`
                                : `已完成 ${entries().length} 步工具调用`}
                            </Text>
                          </View>
                          <Icon
                            name={isExpanded() ? "chevron-up" : "chevron-down"}
                            size="xs"
                            class="text-muted-foreground"
                          />
                        </View>
                        <If when={isExpanded()}>
                          <View class="gap-1.5 border-t border-border px-3 py-2">
                            <Each of={entries()} key={(e) => e.id}>
                              {(item) => (
                                <View class="gap-0.5">
                                  <View class="flex-row items-center gap-2">
                                    <View
                                      class={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                        item().text.includes("completed")
                                          ? "bg-success/80"
                                          : "bg-info/80"
                                      }`}
                                    />
                                    <Text class="font-mono text-xs text-foreground/85">
                                      {item().text}
                                    </Text>
                                  </View>
                                  <If when={Boolean(item().toolDetail)}>
                                    <Text class="pl-3.5 font-mono text-xs text-muted-foreground">
                                      {item().toolDetail ?? ""}
                                    </Text>
                                  </If>
                                </View>
                              )}
                            </Each>
                          </View>
                        </If>
                      </View>
                    );
                  })()}
                </If>

                {/* Single Message Entry */}
                <If when={seg().kind === "entry"}>
                  {(() => {
                    const entry = () => (seg() as { entry: StreamEntry }).entry;
                    const author = () => workers().find((w) => w.id === entry().workerId);
                    return (
                      <View>
                        <If when={entry().role === "user"}>
                          <View class="flex-row justify-end">
                            <View class="max-w-[85%] rounded-2xl bg-secondary px-4 py-2.5">
                              <Text class="text-sm leading-relaxed text-foreground">
                                {entry().text}
                              </Text>
                            </View>
                          </View>
                        </If>

                        <If when={Boolean(entry().isError)}>
                          <View class="flex-row items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-2.5">
                            <Icon
                              name="triangle-alert"
                              size="xs"
                              class="mt-0.5 text-destructive-foreground"
                            />
                            <Text class="flex-1 text-xs leading-relaxed text-destructive-foreground">
                              {entry().text}
                            </Text>
                          </View>
                        </If>

                        <If when={entry().role !== "user" && !entry().isTool && !entry().isError}>
                          <If
                            when={entry().isThought}
                            else={
                              <View class="gap-2">
                                <View class="flex-row items-center gap-2">
                                  <Avatar name={author()?.title ?? "Lila"} />
                                  <Text
                                    class="text-sm font-semibold text-foreground"
                                    tooltip={author()?.model}
                                  >
                                    {author()?.title}
                                  </Text>
                                </View>
                                <View class="pl-10">
                                  <MarkdownView content={entry().text} />
                                </View>
                                <If when={entry().text.trim().length > 0 && !isRunning()}>
                                  <View class="flex-row items-center gap-1 pl-10">
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      icon="copy"
                                      iconOnly
                                      accessibilityLabel="复制回复"
                                      tooltip="复制回复"
                                      class="text-muted-foreground"
                                      onPress={() =>
                                        void copyToClipboard(entry().text, "已复制回复内容")
                                      }
                                    />
                                    <If when={!overview() && !childId()}>
                                      <Button
                                        variant="ghost"
                                        size="xs"
                                        class="text-muted-foreground"
                                        onPress={() => newTopic(activeProject()?.id, entry().text)}
                                      >
                                        转为话题
                                      </Button>
                                    </If>
                                  </View>
                                </If>
                              </View>
                            }
                          >
                            <View class="gap-1 border-l-2 border-border pl-3">
                              <Text class="text-xs font-medium text-muted-foreground">
                                思考过程
                              </Text>
                              <Text class="text-xs leading-relaxed text-muted-foreground">
                                {entry().text}
                              </Text>
                            </View>
                          </If>
                        </If>
                      </View>
                    );
                  })()}
                </If>
              </View>
            )}
          </Each>

          {/* Inline Delegated Sub-Agent Cards (visible in Lead's conversation) */}
          <If when={delegatedChildren().length > 0}>
            <View class="gap-2 pt-1">
              <Text class="text-xs font-medium text-muted-foreground">协作任务</Text>
              <View class="gap-2">
                <Each of={delegatedChildren()} key={(c) => c.id}>
                  {(child) => (
                    <View
                      class="flex-row items-center justify-between gap-3 rounded-lg border border-border bg-card shadow-xs px-3.5 py-2.5 hover:bg-accent"
                      onPress={() => selectWorker(child())}
                    >
                      <View class="flex-1 flex-row items-center gap-2.5 overflow-hidden">
                        <If
                          when={child().status === "running"}
                          else={
                            <View
                              class={`h-2 w-2 shrink-0 rounded-full ${workerDotClass(child().status)}`}
                            />
                          }
                        >
                          <Spinner size="xs" />
                        </If>
                        <View class="flex-1 gap-0.5 overflow-hidden">
                          <View class="flex-row items-center gap-2">
                            <Text class="truncate text-xs font-medium text-foreground">
                              {child().title}
                            </Text>
                            <Text class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              {accessLabel(child().access_level)}
                            </Text>
                          </View>
                          <Text class="truncate font-mono text-xs text-muted-foreground">
                            {child().model} · {workerStatusLabel(child().status)}
                          </Text>
                        </View>
                      </View>
                      <Button
                        variant="ghost"
                        size="xs"
                        iconEnd="arrow-right"
                        class="text-muted-foreground"
                        onPress={() => selectWorker(child())}
                      >
                        查看
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>
        </View>
      </Scroll>
      <If when={!follow()}>
        <Button
          class="mx-auto"
          variant="secondary"
          icon="chevron-down"
          size="xs"
          onPress={() => {
            follow.set(true);
            streamScrollRef?.scrollToEnd();
          }}
        >
          回到最新
        </Button>
      </If>
      <If when={!childId()} else={<ChildControls id={childId()} />}>
        <Composer empty={empty()} />
        <If when={empty() && !overview()}>
          <View class="flex-1" />
        </If>
      </If>
    </View>
  );

  const inspectorPane = () => (
    <View class="flex-1">
      <View desktop={{ windowDrag: true }} class="h-11 flex-row items-center justify-between px-3">
        <View class="flex-row items-center gap-1">
          {(
            [
              ["artifacts", artifacts().length > 0 ? `文档 ${artifacts().length}` : "文档"],
              ["diff", changedFileCount() > 0 ? `代码改动 ${changedFileCount()}` : "代码改动"],
              ["whiteboard", "项目概况"],
            ] as Array<[RightTab, string]>
          ).map(([id, label]) => (
            <Button
              variant={rightTab() === id ? "secondary" : "ghost"}
              size="xs"
              class={rightTab() === id ? "font-medium text-foreground" : "text-muted-foreground"}
              onPress={() => {
                rightTab.set(id);
                editingArtifact.set(false);
                const tid = selectedTaskId();
                if (tid && id === "diff") void loadTaskDetails(tid);
              }}
            >
              {label}
            </Button>
          ))}
        </View>
        <Button
          variant="ghost"
          size="xs"
          iconOnly
          icon="x"
          accessibilityLabel="关闭审阅"
          tooltip="收起审阅 (⌘I)"
          onPress={() => rightPaneOpen.set(false)}
        />
      </View>

      {/* Artifacts Tab: Multi-Version Picker, Arbitrary Version Diff & Direct Human Editing */}
      <If when={rightTab() === "artifacts"}>
        <View class="flex-1 overflow-hidden">
          <If when={artifacts().length > 0}>
            <View class="gap-0.5 border-b border-border px-3 py-2">
              <Each of={artifacts()} key={(a) => a.id}>
                {(art) => (
                  <View
                    class={`flex-row items-center justify-between rounded-lg px-2.5 py-1.5 ${
                      selectedArtifactName() === art().name ? "bg-muted" : "hover:bg-accent"
                    }`}
                    onPress={() => {
                      editingArtifact.set(false);
                      const tid = selectedTaskId();
                      if (tid) {
                        void selectArtifact(tid, art().name, art().latest_version);
                      }
                    }}
                  >
                    <View class="flex-row items-center gap-1.5 overflow-hidden">
                      <Icon name="file" size="xs" class="text-muted-foreground" />
                      <Text class="truncate text-xs font-medium text-foreground">{art().name}</Text>
                    </View>
                    <Text class="shrink-0 font-mono text-xs text-muted-foreground">
                      最新 v{art().latest_version}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <Scroll class="flex-1 px-4 py-3.5">
            <If when={Boolean(selectedArtifactVersion())}>
              <View class="mb-3 gap-2">
                <View class="flex-row items-center justify-between gap-1.5">
                  <View class="flex-row items-center gap-1">
                    {/* Version Switcher Dropdown */}
                    <DropdownMenu
                      placement="bottom"
                      align="start"
                      size="sm"
                      trigger={
                        <Button
                          variant="secondary"
                          size="xs"
                          iconEnd="chevron-down"
                          class="font-mono text-foreground"
                        >
                          v{selectedArtifactVersion()?.version ?? 1}
                        </Button>
                      }
                    >
                      <DropdownMenuLabel>切换版本</DropdownMenuLabel>
                      <Each of={selectedArtifactVersions()} key={(v) => String(v.version)}>
                        {(ver) => (
                          <DropdownMenuItem
                            onSelect={() => {
                              editingArtifact.set(false);
                              const tid = selectedTaskId();
                              const name = selectedArtifactName();
                              if (tid && name) void selectArtifact(tid, name, ver().version, true);
                            }}
                          >
                            {selectedArtifactVersion()?.version === ver().version ? "✓ " : ""}v
                            {ver().version} · {ver().author}
                          </DropdownMenuItem>
                        )}
                      </Each>
                    </DropdownMenu>

                    {/* Compare Against Arbitrary Older Version */}
                    <If when={selectedArtifactVersions().length > 1}>
                      <DropdownMenu
                        placement="bottom"
                        align="start"
                        size="sm"
                        trigger={
                          <Button
                            variant={showArtifactDiff() ? "secondary" : "ghost"}
                            size="xs"
                            iconEnd="chevron-down"
                            class="text-muted-foreground"
                          >
                            {showArtifactDiff() && artifactCompareFrom()
                              ? `v${artifactCompareFrom()} → v${selectedArtifactVersion()?.version}`
                              : "对比"}
                          </Button>
                        }
                      >
                        <DropdownMenuLabel>对比历史版本</DropdownMenuLabel>
                        <DropdownMenuItem onSelect={() => showArtifactDiff.set(false)}>
                          查看当前全文
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <Each
                          of={selectedArtifactVersions().filter(
                            (v) => v.version !== selectedArtifactVersion()?.version,
                          )}
                          key={(v) => String(v.version)}
                        >
                          {(ver) => (
                            <DropdownMenuItem
                              onSelect={() => {
                                editingArtifact.set(false);
                                void compareArtifactWithVersion(ver().version);
                              }}
                            >
                              与 v{ver().version} 对比（{ver().author}）
                            </DropdownMenuItem>
                          )}
                        </Each>
                      </DropdownMenu>
                    </If>
                  </View>

                  <View class="flex-row items-center gap-0.5">
                    <If when={!editingArtifact()}>
                      <Button
                        variant="ghost"
                        size="xs"
                        class="text-muted-foreground"
                        disabled={
                          artifacts().find((a) => a.name === selectedArtifactName())
                            ?.latest_version !== selectedArtifactVersion()?.version
                        }
                        onPress={() => startArtifactEdit()}
                      >
                        编辑
                      </Button>
                    </If>
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      icon="copy"
                      accessibilityLabel="复制文档内容"
                      tooltip="复制文档内容"
                      onPress={() =>
                        void copyToClipboard(
                          selectedArtifactVersion()?.content ?? "",
                          "已复制文档内容",
                        )
                      }
                    />
                  </View>
                </View>

                <Text class="text-xs text-muted-foreground">
                  {pendingGates().some(
                    (g) =>
                      g.metadata?.artifact_versions?.[selectedArtifactName() ?? ""] ===
                      selectedArtifactVersion()?.version,
                  )
                    ? "送审版本 · "
                    : ""}
                  作者 {selectedArtifactVersion()?.author ?? ""}
                  {selectedArtifactVersion()?.change_summary
                    ? ` · ${selectedArtifactVersion()?.change_summary}`
                    : ""}
                </Text>
              </View>
            </If>

            {/* Inline Human Artifact Editor */}
            <If
              when={editingArtifact()}
              else={
                <If
                  when={showArtifactDiff() && Boolean(selectedArtifactDiff())}
                  else={
                    <If
                      when={Boolean(selectedArtifactVersion())}
                      else={
                        <Text class="py-8 text-center text-sm text-muted-foreground">暂无文档</Text>
                      }
                    >
                      <MarkdownView content={selectedArtifactVersion()?.content ?? ""} compact />
                    </If>
                  }
                >
                  <RichDiffView
                    diff={selectedArtifactDiff()?.unified_diff ?? ""}
                    emptyText="两个版本内容完全一致。"
                  />
                </If>
              }
            >
              <View class="gap-3">
                <Textarea
                  size="xs"
                  value={artifactDraft()}
                  onChange={({ value }) => artifactDraft.set(value)}
                  class="min-h-[280px] font-mono"
                />
                <Input
                  size="xs"
                  placeholder="变更摘要（可选）"
                  value={artifactChangeSummary()}
                  onChange={({ value }) => artifactChangeSummary.set(value)}
                />
                <View class="flex-row justify-end gap-1.5">
                  <Button variant="ghost" size="xs" onPress={() => editingArtifact.set(false)}>
                    取消
                  </Button>
                  <Button
                    variant="default"
                    size="xs"
                    loading={savingArtifact()}
                    onPress={() => void commitArtifactEdit()}
                  >
                    保存新版本
                  </Button>
                </View>
              </View>
            </If>
          </Scroll>
        </View>
      </If>

      {/* Code Diff Tab with Per-File Collapsible RichDiffView */}
      <If when={rightTab() === "diff"}>
        <View class="flex-1 overflow-hidden">
          <View class="flex-row items-center justify-between border-b border-border px-3.5 py-2">
            <Text class="font-mono text-xs text-muted-foreground">
              {gitDiff()?.branch ?? "HEAD"} · {changedFileCount()} 个文件
            </Text>
            <View class="flex-row items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                class="text-muted-foreground"
                onPress={() => {
                  const tid = selectedTaskId();
                  if (tid) void loadTaskDetails(tid);
                }}
              >
                刷新
              </Button>
              <Button
                variant="ghost"
                size="xs"
                class="text-muted-foreground"
                onPress={() => openActiveProjectInIde()}
              >
                打开 IDE
              </Button>
            </View>
          </View>
          <Scroll class="flex-1 px-3.5 py-3">
            <Text class="mb-3 text-xs leading-relaxed text-muted-foreground">
              包含整个工作区的未提交改动。未跟踪文件仅显示名称。
            </Text>
            <If when={!!gitDiff()?.status_short}>
              <Text class="mb-3 font-mono text-xs text-foreground">{gitDiff()?.status_short}</Text>
            </If>
            <RichDiffView
              diff={gitDiff()?.unified_diff?.trim() || ""}
              emptyText={
                !gitDiff()
                  ? "此项目没有可读取的 Git 工作区"
                  : changedFileCount()
                    ? "暂无可显示的行级差异"
                    : "无未提交改动"
              }
            />
          </Scroll>
        </View>
      </If>

      {/* Whiteboard Tab */}
      <If when={rightTab() === "whiteboard"}>
        <Scroll class="flex-1 px-4 py-4">
          <View class="gap-5">
            <If
              when={
                Boolean(activeTask()?.whiteboard.goal) ||
                Boolean(activeTask()?.whiteboard.status_note) ||
                (activeTask()?.whiteboard.decisions.length ?? 0) > 0 ||
                (activeTask()?.whiteboard.open_questions.length ?? 0) > 0
              }
              else={
                <Text class="py-4 text-center text-sm text-muted-foreground">暂无项目概况</Text>
              }
            >
              <View class="gap-4">
                <If when={Boolean(activeTask()?.whiteboard.goal)}>
                  <View class="gap-1.5">
                    <Text class="text-xs font-medium text-muted-foreground">目标</Text>
                    <Text class="text-xs leading-relaxed text-foreground">
                      {activeTask()?.whiteboard.goal ?? ""}
                    </Text>
                  </View>
                </If>

                <If when={Boolean(activeTask()?.whiteboard.status_note)}>
                  <View class="gap-1.5">
                    <Separator />
                    <Text class="text-xs font-medium text-muted-foreground">当前进展</Text>
                    <Text class="text-xs leading-relaxed text-foreground">
                      {activeTask()?.whiteboard.status_note ?? ""}
                    </Text>
                  </View>
                </If>

                <If when={(activeTask()?.whiteboard.decisions.length ?? 0) > 0}>
                  <View class="gap-2">
                    <Separator />
                    <Text class="text-xs font-medium text-muted-foreground">已确认决议</Text>
                    <View class="gap-1.5">
                      <Each of={activeTask()?.whiteboard.decisions ?? []} key={(d) => d}>
                        {(d) => (
                          <Text class="text-xs leading-relaxed text-foreground">· {d()}</Text>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>

                <If when={(activeTask()?.whiteboard.open_questions.length ?? 0) > 0}>
                  <View class="gap-2">
                    <Separator />
                    <Text class="text-xs font-medium text-muted-foreground">待决问题</Text>
                    <View class="gap-1.5">
                      <Each of={activeTask()?.whiteboard.open_questions ?? []} key={(q) => q}>
                        {(q) => (
                          <Text class="text-xs leading-relaxed text-warning-foreground">
                            ? {q()}
                          </Text>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>
              </View>
            </If>

            <If when={workers().length > 0}>
              <View class="gap-2">
                <Separator />
                <Text class="text-xs font-medium text-muted-foreground">会话记录</Text>
                <Each of={workers()} key={(w) => w.id}>
                  {(w) => (
                    <View
                      class="flex-row items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-accent"
                      onPress={() => selectWorker(w())}
                    >
                      <View class="flex-row items-center gap-2 overflow-hidden">
                        <View
                          class={`h-1.5 w-1.5 shrink-0 rounded-full ${workerDotClass(w().status)}`}
                        />
                        <Text class="truncate text-xs font-medium text-foreground">
                          {w().title}
                        </Text>
                      </View>
                      <Text class="shrink-0 font-mono text-xs text-muted-foreground">
                        {accessLabel(w().access_level)} · {w().model}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </Scroll>
      </If>
    </View>
  );

  const sideContent = () => (
    <If when={rightTab() === "members"} else={inspectorPane()}>
      <Members narrow={narrow()} />
    </If>
  );

  const mainPane = () => (
    <Pane>
      <View
        desktop={{ windowDrag: true }}
        class="h-11 flex-row items-center gap-1 pr-2"
        style={{ paddingLeft: sidebarOpen() ? 14 : 76 }}
      >
        <If when={!sidebarOpen()}>
          <Button
            size="xs"
            variant="ghost"
            iconOnly
            icon="chevron-right"
            accessibilityLabel="展开侧栏"
            onPress={() => sidebarOpen.set(true)}
          />
        </If>
        <View class="flex-1 flex-row items-center gap-2 overflow-hidden">
          <Text class="truncate text-sm font-semibold text-foreground">{title()}</Text>
          <If when={!overview() && !!gitDiff()?.branch}>
            <Text class="truncate font-mono text-xs text-muted-foreground">
              {gitDiff()?.branch}
            </Text>
          </If>
        </View>
        <If when={pendingGates().length > 0}>
          <Button
            size="xs"
            variant="secondary"
            class="text-warning-foreground"
            onPress={() => {
              rightPaneOpen.set(false);
              jump();
            }}
          >
            待确认 {pendingGates().length}
          </Button>
        </If>
        <If when={!!activeProject() && !overview()}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="plus"
            accessibilityLabel="新话题"
            tooltip="新话题 (⌘N)"
            onPress={() => newTopic()}
          />
          <View
            class={`h-9 flex-row items-center gap-1 rounded-lg px-2 ${rightPaneOpen() && rightTab() === "members" ? "bg-secondary" : "hover:bg-accent"}`}
            onPress={() => togglePanel(true)}
            role="button"
            accessibilityLabel="群成员"
            tooltip="群成员"
          >
            <Each of={members().slice(0, 4)} key={(r) => r.id}>
              {(r) => <Avatar name={r().name} small />}
            </Each>
            <If when={!members().length}>
              <Icon name="user" size="sm" />
            </If>
            <If when={members().length > 4}>
              <Text class="text-xs text-muted-foreground">+{members().length - 4}</Text>
            </If>
          </View>
          <Button
            variant={rightPaneOpen() && rightTab() !== "members" ? "secondary" : "ghost"}
            size="sm"
            icon="file"
            onPress={() => togglePanel()}
          >
            审阅
          </Button>
          <DropdownMenu
            align="end"
            trigger={
              <Button
                variant="ghost"
                iconOnly
                icon="ellipsis"
                size="xs"
                accessibilityLabel="更多操作"
              />
            }
          >
            <DropdownMenuItem onSelect={openActiveProjectInIde}>在 IDE 中打开</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => dialog("roles")}>管理空间角色</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => showThoughts.set(!showThoughts())}>
              {showThoughts() ? "隐藏思考过程" : "显示思考过程"}
            </DropdownMenuItem>
            <If when={!!selectedTaskId() && activeProject()?.chat_id !== selectedTaskId()}>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void archiveTopic(selectedTaskId()!)}>
                归档当前话题
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => dialog("removeTopic", selectedTaskId()!)}>
                永久删除话题…
              </DropdownMenuItem>
            </If>
          </DropdownMenu>
        </If>
      </View>
      <If
        when={!!activeProject()}
        else={
          <View class="flex-1 items-center justify-center gap-3">
            <Spinner size="sm" />
            <Text class="text-sm text-muted-foreground">{coreBootNote()}</Text>
          </View>
        }
      >
        <If when={rightPaneOpen() && narrow()} else={conversationPane()}>
          {sideContent()}
        </If>
      </If>
    </Pane>
  );

  const split = computed(() => !!activeProject() && rightPaneOpen() && !narrow());
  return (
    <View
      class="flex-1"
      onLayout={({ bounds }) => width.set(bounds.size.width)}
      onKeyDown={(e) => {
        if (e.key === "Escape") rightPaneOpen.set(false);
      }}
    >
      <If
        when={split() && rightTab() !== "members"}
        else={
          <View class="flex-1 flex-row gap-2">
            {mainPane()}
            <If when={split()}>
              <View class="w-[282px]">
                <Pane secondary>{sideContent()}</Pane>
              </View>
            </If>
          </View>
        }
      >
        {/* The 1pt drag handle sits between 4pt and 3pt of padding. */}
        <ResizablePanelGroup axis="horizontal" handleAccessibilityLabel="调整审阅宽度">
          <ResizablePanel minSize={454}>
            <View class="flex-1 pr-1">{mainPane()}</View>
          </ResizablePanel>
          <ResizablePanel
            fixed
            preferredSize={reviewWidth()}
            minSize={363}
            maxSize={Math.min(720, width() - 454)}
            onResize={({ size }) => reviewWidth.set(size)}
          >
            <View class="flex-1 pl-[3px]">
              <Pane secondary>{sideContent()}</Pane>
            </View>
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>
  );
}
