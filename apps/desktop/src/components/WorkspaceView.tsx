import { computed, effect, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Icon,
  Input,
  ResizablePanel,
  ResizablePanelGroup,
  Separator,
  Spinner,
  Textarea,
} from "nsh-longbridge";
import {
  artifactCompareFrom,
  artifacts,
  attachedSkill,
  commandPaletteOpen,
  compareArtifactWithVersion,
  copyToClipboard,
  ensureAndSendPrompt,
  gates,
  gitDiff,
  inspectorWidth,
  interruptActiveWorker,
  loadTaskDetails,
  openActiveProjectInIde,
  pickAndAddProject,
  projects,
  removeTask,
  resolveHumanGate,
  rightPaneOpen,
  rightTab,
  saveHumanArtifactEdit,
  selectArtifact,
  selectedAccessLevel,
  selectedArtifactDiff,
  selectedArtifactName,
  selectedArtifactVersion,
  selectedArtifactVersions,
  selectedModelOption,
  selectedTaskId,
  selectedWorkerId,
  selectWorker,
  showArtifactDiff,
  showThoughts,
  sidebarOpen,
  skills,
  tasks,
  workers,
  workerStreams,
  type RightTab,
} from "../store";
import type { StreamEntry } from "../types";
import { BrandMark } from "./BrandMark";
import { MarkdownView } from "./MarkdownView";
import { ModelPickerPopover } from "./ModelPickerPopover";
import { QuotaPopover } from "./QuotaPopover";
import { RichDiffView } from "./RichDiffView";
import { WelcomeSetup } from "./WelcomeSetup";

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

const QUICK_PROMPTS: Array<{ title: string; subtitle: string; prompt: string }> = [
  {
    title: "理解仓库架构",
    subtitle: "快速梳理核心模块、数据流与关键入口",
    prompt: "请先调研当前仓库的目录结构、核心模块与数据流，并把结论整理成清晰的架构说明。",
  },
  {
    title: "审查当前改动",
    subtitle: "检查潜在 Bug、边界条件与回归风险",
    prompt: "请审查当前工作区的代码改动，按严重级别列出潜在 Bug、安全隐患与改进建议。",
  },
];

export function WorkspaceView() {
  const promptText = signal("");
  const gateComments = signal<Record<string, string>>({});
  const expandedToolGroups = signal<Record<string, boolean>>({});
  const editingArtifact = signal(false);
  const artifactDraft = signal("");
  const artifactChangeSummary = signal("");
  const savingArtifact = signal(false);

  let streamScrollRef: ScrollRef | null = null;

  const isRejectOption = (label: string): boolean => {
    const low = label.trim().toLowerCase();
    return (
      low.includes("reject") ||
      low.includes("decline") ||
      low.includes("cancel") ||
      low.includes("打回") ||
      low.includes("拒绝") ||
      low.includes("取消")
    );
  };

  const activeTask = computed(() => tasks().find((t) => t.id === selectedTaskId()) ?? null);
  const activeWorker = computed(() => workers().find((w) => w.id === selectedWorkerId()) ?? null);

  // Child workers delegated by the currently viewed worker (rendered inline as delegation cards)
  const delegatedChildren = computed(() => {
    const wid = selectedWorkerId();
    if (!wid) return [];
    return workers().filter((w) => w.parent_worker_id === wid);
  });

  const pendingGates = computed(() => {
    const tid = selectedTaskId();
    if (!tid) return [];
    return gates().filter((g) => g.task_id === tid && g.status === "pending");
  });

  const visibleStream = computed(() => {
    const wid = selectedWorkerId();
    if (!wid) return [];
    const list = workerStreams()[wid] ?? [];
    return showThoughts() ? list : list.filter((e) => !e.isThought);
  });

  const streamSegments = computed(() => groupStreamEntries(visibleStream()));
  const isRunning = computed(() => activeWorker()?.status === "running");

  const changedFileCount = computed(() => {
    const st = gitDiff()?.status_short?.trim();
    if (!st) return 0;
    return st.split("\n").filter((l) => l.trim().length > 0).length;
  });

  const hasInspectorUpdates = computed(
    () => artifacts().length > 0 || changedFileCount() > 0,
  );

  // Auto-scroll smoothly as streaming chunks arrive
  effect(() => {
    const list = visibleStream();
    const lastLen = list.length > 0 ? list[list.length - 1].text.length : 0;
    const running = isRunning();
    if ((list.length > 0 || running) && streamScrollRef) {
      streamScrollRef.scrollToEnd({ animated: false });
    }
    void lastLen;
  });

  const handleSend = async (steer = false) => {
    const val = promptText().trim();
    if (!val) return;
    promptText.set("");
    await ensureAndSendPrompt(val, steer);
  };

  const toggleToolGroup = (id: string) => {
    const cur = expandedToolGroups();
    expandedToolGroups.set({ ...cur, [id]: !cur[id] });
  };

  const startArtifactEdit = () => {
    const cur = selectedArtifactVersion();
    if (!cur) return;
    artifactDraft.set(cur.content);
    artifactChangeSummary.set("");
    editingArtifact.set(true);
    showArtifactDiff.set(false);
  };

  const commitArtifactEdit = async () => {
    const name = selectedArtifactName();
    if (!name) return;
    savingArtifact.set(true);
    const ok = await saveHumanArtifactEdit(name, artifactDraft(), artifactChangeSummary());
    savingArtifact.set(false);
    if (ok) {
      editingArtifact.set(false);
      artifactChangeSummary.set("");
    }
  };

  const conversationPane = () => (
    <View class="flex-1 overflow-hidden">
      {/* Multi-Agent Worker Switcher (only shown when >1 agent participates) */}
      <If when={workers().length > 1}>
        <View class="border-b border-border/50">
          <View class="mx-auto w-full max-w-[700px] flex-row flex-wrap items-center gap-1.5 px-7 py-2">
            <Text class="mr-1 text-xs text-muted-foreground/70">协作会话</Text>
            <Each of={workers()} key={(w) => w.id}>
              {(w) => {
                const active = () => selectedWorkerId() === w().id;
                return (
                  <View
                    class={`flex-row items-center gap-1.5 rounded-lg px-2.5 py-1 ${
                      active() ? "bg-secondary" : "hover:bg-surface"
                    }`}
                    onPress={() => selectWorker(w())}
                  >
                    <View class={`h-1.5 w-1.5 rounded-full ${workerDotClass(w().status)}`} />
                    <Text
                      class={`text-xs ${
                        active() ? "font-medium text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      {w().title}
                    </Text>
                    <Text class="text-xs text-muted-foreground/70">
                      {accessLabel(w().access_level)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>

      {/* Scrollable 700px Reading Stream */}
      <Scroll
        ref={(r) => {
          streamScrollRef = r;
        }}
        class="flex-1"
        contentClass={
          visibleStream().length === 0 && pendingGates().length === 0
            ? "grow justify-center"
            : ""
        }
      >
        <View class="mx-auto w-full max-w-[700px] gap-5 px-7 py-6">
          {/* Crisp Human Gate Cards (All Options + Optional Comment) */}
          <Each of={pendingGates()} key={(g) => g.id}>
            {(gate) => {
              const opts = () =>
                gate().options.length > 0 ? gate().options : ["批准继续", "打回"];
              const commentVal = () => gateComments()[gate().id] ?? "";
              const setCommentVal = (v: string) =>
                gateComments.set({ ...gateComments(), [gate().id]: v });
              return (
                <View class="gap-3 rounded-xl border border-warning/40 bg-card p-4">
                  <View class="gap-1.5">
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-2">
                        <View class="h-2 w-2 rounded-full bg-warning" />
                        <Text class="text-sm font-medium text-foreground">{gate().title}</Text>
                      </View>
                      <View class="rounded-md bg-warning/10 px-2 py-0.5">
                        <Text class="text-xs font-medium text-warning">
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
                            onPress={() => {
                              rightTab.set("artifacts");
                              rightPaneOpen.set(true);
                              const tid = selectedTaskId();
                              const art = artifacts().find((a) => a.name === refName());
                              if (tid && art) {
                                void selectArtifact(tid, art.name, art.latest_version);
                              }
                            }}
                          >
                            查看 {refName()}
                          </Button>
                        )}
                      </Each>
                    </View>
                  </If>

                  <Input
                    size="xs"
                    placeholder="可选：补充批注或修改建议，将随裁决传回 Agent…"
                    value={commentVal()}
                    onChange={({ value }) => setCommentVal(value)}
                  />

                  <View class="flex-row flex-wrap justify-end gap-1.5 pt-0.5">
                    <Each of={opts()} key={(opt) => opt}>
                      {(opt, idx) => {
                        const reject = () => isRejectOption(opt());
                        const isPrimary = () => idx() === 0 && !reject();
                        return (
                          <Button
                            variant={isPrimary() ? "default" : "ghost"}
                            size="xs"
                            class={
                              isPrimary()
                                ? ""
                                : reject()
                                  ? "text-destructive"
                                  : "text-muted-foreground"
                            }
                            onPress={() => {
                              const note = commentVal().trim() || undefined;
                              void resolveHumanGate(
                                gate(),
                                reject() ? "rejected" : "approved",
                                opt(),
                                note,
                              );
                            }}
                          >
                            {opt()}
                          </Button>
                        );
                      }}
                    </Each>
                  </View>
                </View>
              );
            }}
          </Each>

          {/* Inviting Empty State with Brand Anchor & 1-Click Starters */}
          <If when={visibleStream().length === 0 && !isRunning()}>
            <View class="gap-6 py-8">
              <View class="gap-3">
                <BrandMark size="md" />
                <View class="gap-1">
                  <Text class="text-xl font-semibold text-foreground">
                    {activeTask()?.title ?? "准备开始"}
                  </Text>
                  <Text class="text-sm text-muted-foreground">
                    直接在下方输入目标，或点选一个协作流与快捷指令开始。
                  </Text>
                </View>
              </View>

              <If when={skills().length > 0}>
                <View class="gap-2">
                  <Text class="text-xs font-medium text-muted-foreground">推荐编排技能</Text>
                  <View class="gap-2">
                    <Each of={skills().slice(0, 3)} key={(s) => s.name}>
                      {(sk) => (
                        <View
                          class={`gap-1 rounded-xl border px-4 py-3 ${
                            attachedSkill() === sk().name
                              ? "border-ring bg-surface"
                              : "border-border bg-card hover:bg-surface"
                          }`}
                          onPress={() => attachedSkill.set(sk().name)}
                        >
                          <View class="flex-row items-center justify-between">
                            <Text class="font-mono text-xs font-medium text-foreground">
                              /{sk().name}
                            </Text>
                            <Text class="text-xs text-muted-foreground/75">
                              {attachedSkill() === sk().name ? "已选中" : "点选挂载"}
                            </Text>
                          </View>
                          <If when={Boolean(sk().description)}>
                            <Text class="text-xs leading-relaxed text-muted-foreground">
                              {sk().description}
                            </Text>
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </If>

              <View class="gap-2">
                <Text class="text-xs font-medium text-muted-foreground">快速开始</Text>
                <View class="flex-row gap-2.5">
                  {QUICK_PROMPTS.map((item) => (
                    <View
                      class="flex-1 gap-1 rounded-xl border border-border bg-card px-3.5 py-3 hover:bg-surface"
                      onPress={() => void ensureAndSendPrompt(item.prompt, false)}
                    >
                      <Text class="text-xs font-medium text-foreground">{item.title}</Text>
                      <Text class="text-xs leading-relaxed text-muted-foreground">
                        {item.subtitle}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          </If>

          {/* Messages, Collapsible Tool Step Groups & Errors */}
          <Each of={streamSegments()} key={(seg) => seg.id}>
            {(seg) => (
              <View>
                {/* Collapsible Tool Step Group */}
                <If when={seg().kind === "tool_group"}>
                  {(() => {
                    const entries = () =>
                      seg().kind === "tool_group" ? (seg() as { entries: StreamEntry[] }).entries : [];
                    const isExpanded = () => Boolean(expandedToolGroups()[seg().id]);
                    const hasRunning = () => entries().some((e) => e.text.includes("running"));
                    return (
                      <View class="overflow-hidden rounded-xl border border-border/80 bg-surface/55">
                        <View
                          class="flex-row items-center justify-between px-3 py-2 hover:bg-surface"
                          onPress={() => toggleToolGroup(seg().id)}
                        >
                          <View class="flex-row items-center gap-2">
                            <If
                              when={hasRunning()}
                              else={
                                <Icon
                                  name="circle-check"
                                  size="xs"
                                  class="text-success/80"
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
                          <View class="gap-1.5 border-t border-border/60 px-3 py-2">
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
                                    <Text class="pl-3.5 font-mono text-xs text-muted-foreground/80">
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
                    return (
                      <View>
                        <If when={entry().role === "user"}>
                          <View class="flex-row justify-end">
                            <View class="max-w-[540px] rounded-2xl bg-surface px-4 py-2.5">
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
                              class="mt-0.5 text-destructive"
                            />
                            <Text class="flex-1 text-xs leading-relaxed text-destructive">
                              {entry().text}
                            </Text>
                          </View>
                        </If>

                        <If
                          when={
                            entry().role !== "user" && !entry().isTool && !entry().isError
                          }
                        >
                          <If
                            when={entry().isThought}
                            else={
                              <View class="gap-2">
                                <MarkdownView content={entry().text} />
                                <If when={entry().text.trim().length > 0 && !isRunning()}>
                                  <View class="flex-row items-center gap-1 pt-0.5">
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      icon="copy"
                                      class="text-muted-foreground/75"
                                      onPress={() =>
                                        void copyToClipboard(entry().text, "已复制回复内容")
                                      }
                                    >
                                      复制
                                    </Button>
                                  </View>
                                </If>
                              </View>
                            }
                          >
                            <View class="gap-1 border-l-2 border-border pl-3">
                              <Text class="text-xs font-medium text-muted-foreground/75">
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
              <Text class="text-xs font-medium text-muted-foreground">已委派协作子 Agent</Text>
              <View class="gap-2">
                <Each of={delegatedChildren()} key={(c) => c.id}>
                  {(child) => (
                    <View
                      class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-surface"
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
                            <Text class="rounded bg-surface px-1.5 py-0.5 text-xs text-muted-foreground">
                              {accessLabel(child().access_level)}
                            </Text>
                          </View>
                          <Text class="truncate font-mono text-xs text-muted-foreground/80">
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

          {/* Live Working Indicator */}
          <If when={isRunning()}>
            <View class="flex-row items-center gap-2 py-1">
              <Spinner size="xs" />
              <Text class="text-xs text-muted-foreground">
                {activeWorker()?.title ?? selectedModelOption()?.displayName ?? "模型"} 正在处理…
              </Text>
            </View>
          </If>
        </View>
      </Scroll>

      {/* Crisp 700px Focus-Highlighted PromptComposer */}
      <View class="mx-auto w-full max-w-[700px] px-7 pb-5 pt-2">
        <View
          class="gap-2 rounded-2xl border border-border bg-card px-4 py-3"
          focusWithinStyle={{ borderColor: "var(--ring)" }}
        >
          <If when={Boolean(attachedSkill())}>
            <View class="flex-row items-center gap-1.5">
              <View class="flex-row items-center gap-1.5 rounded-md bg-primary/10 px-2.5 py-0.5">
                <Text class="font-mono text-xs font-medium text-primary">
                  /{attachedSkill() ?? ""}
                </Text>
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  icon="x"
                  accessibilityLabel="移除技能"
                  onPress={() => attachedSkill.set(null)}
                />
              </View>
              <Text class="text-xs text-muted-foreground/80">发送时自动注入完整技能流程</Text>
            </View>
          </If>

          <Textarea
            variant="unstyled"
            size="sm"
            submitBehavior="submit"
            placeholder={
              isRunning()
                ? "输入补充指示，点击「插话」实时纠偏…"
                : "描述你想完成的任务…（Enter 发送，Shift+Enter 换行）"
            }
            value={promptText()}
            onChange={({ value }) => promptText.set(value)}
            onSubmit={() => void handleSend(isRunning())}
          />

          <View class="flex-row items-center justify-between pt-0.5">
            <View class="flex-row items-center gap-1.5">
              {/* Model Family Picker + Reasoning Effort Slider + GPT Fast Mode Toggle */}
              <ModelPickerPopover />

              {/* Clean Access Permission Toggle (Write vs Read-only) */}
              <Button
                variant="ghost"
                size="xs"
                class="text-muted-foreground"
                tooltip={
                  selectedAccessLevel() === "read-only"
                    ? "当前仅只读模式（点击切换为工作区可写）"
                    : "当前工作区可写模式（点击切换为仅只读）"
                }
                onPress={() =>
                  selectedAccessLevel.set(
                    selectedAccessLevel() === "read-only" ? "workspace" : "read-only",
                  )
                }
              >
                {selectedAccessLevel() === "read-only" ? "只读" : "可写"}
              </Button>

              <DropdownMenu
                placement="top"
                align="start"
                size="sm"
                trigger={
                  <Button variant="ghost" size="xs" icon="tag" class="text-muted-foreground">
                    技能
                  </Button>
                }
              >
                <DropdownMenuLabel>选择编排技能（.agents/skills）</DropdownMenuLabel>
                <Each of={skills()} key={(s) => s.name}>
                  {(sk) => (
                    <DropdownMenuItem onSelect={() => attachedSkill.set(sk().name)}>
                      /{sk().name}
                      {sk().description ? ` · ${sk().description.slice(0, 20)}…` : ""}
                    </DropdownMenuItem>
                  )}
                </Each>
              </DropdownMenu>

              <QuotaPopover />
            </View>

            <View class="flex-row items-center gap-1.5">
              <If
                when={isRunning()}
                else={
                  <Button
                    variant="default"
                    size="xs"
                    iconOnly
                    icon="arrow-right"
                    disabled={promptText().trim().length === 0}
                    accessibilityLabel="发送"
                    tooltip="发送（Enter）"
                    onPress={() => void handleSend(false)}
                  />
                }
              >
                <View class="flex-row items-center gap-1.5">
                  <If when={promptText().trim().length > 0}>
                    <Button variant="secondary" size="xs" onPress={() => void handleSend(true)}>
                      插话
                    </Button>
                  </If>
                  <Button
                    variant="destructive"
                    size="xs"
                    onPress={() => void interruptActiveWorker()}
                  >
                    停止
                  </Button>
                </View>
              </If>
            </View>
          </View>
        </View>
      </View>
    </View>
  );

  const inspectorPane = () => (
    <View class="flex-1 bg-background">
      <View class="h-11 flex-row items-center justify-between border-b border-border px-3">
        <View class="flex-row items-center gap-1">
          {(
            [
              ["artifacts", artifacts().length > 0 ? `工件 ${artifacts().length}` : "工件"],
              ["diff", changedFileCount() > 0 ? `Diff ${changedFileCount()}` : "Diff"],
              ["whiteboard", "白板"],
            ] as Array<[RightTab, string]>
          ).map(([id, label]) => (
            <Button
              variant={rightTab() === id ? "secondary" : "ghost"}
              size="xs"
              class={
                rightTab() === id ? "font-medium text-foreground" : "text-muted-foreground"
              }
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
          accessibilityLabel="关闭检查器"
          tooltip="收起检查器 (⌘I)"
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
                      selectedArtifactName() === art().name
                        ? "bg-surface"
                        : "hover:bg-surface/60"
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
                      <Text class="truncate text-xs font-medium text-foreground">
                        {art().name}
                      </Text>
                    </View>
                    <Text class="shrink-0 font-mono text-xs text-muted-foreground">
                      v{art().latest_version}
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
                              if (tid && name) void selectArtifact(tid, name, ver().version);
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
                      accessibilityLabel="复制工件内容"
                      tooltip="复制工件内容"
                      onPress={() =>
                        void copyToClipboard(
                          selectedArtifactVersion()?.content ?? "",
                          "已复制工件内容",
                        )
                      }
                    />
                  </View>
                </View>

                <Text class="text-xs text-muted-foreground/80">
                  作者：{selectedArtifactVersion()?.author ?? ""}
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
                        <View class="gap-1.5 py-8">
                          <Text class="text-xs font-medium text-foreground">暂无共享工件</Text>
                          <Text class="text-xs leading-relaxed text-muted-foreground">
                            Agent 写入的方案（如 spec.md）、评审意见与验收报告会自动沉淀并保留历史版本 Diff。
                          </Text>
                        </View>
                      }
                    >
                      <MarkdownView
                        content={selectedArtifactVersion()?.content ?? ""}
                        compact
                      />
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
                  placeholder="变更摘要（可选，例如：明确接口超时策略）"
                  value={artifactChangeSummary()}
                  onChange={({ value }) => artifactChangeSummary.set(value)}
                />
                <View class="flex-row justify-end gap-1.5">
                  <Button
                    variant="ghost"
                    size="xs"
                    onPress={() => editingArtifact.set(false)}
                  >
                    取消
                  </Button>
                  <Button
                    variant="default"
                    size="xs"
                    loading={savingArtifact()}
                    onPress={() => void commitArtifactEdit()}
                  >
                    保存新版本 (human)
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
          <View class="flex-row items-center justify-between border-b border-border/60 px-3.5 py-2">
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
            <RichDiffView
              diff={gitDiff()?.unified_diff?.trim() || gitDiff()?.status_short?.trim() || ""}
              emptyText="工作区干净，暂无未提交改动。"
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
                <View class="gap-1.5 py-4">
                  <Text class="text-xs font-medium text-foreground">任务白板</Text>
                  <Text class="text-xs leading-relaxed text-muted-foreground">
                    多 Agent 协作时，共享目标、已拍板决议与待决问题会实时同步在此，减少重复沟通。
                  </Text>
                </View>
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
                          <Text class="text-xs leading-relaxed text-warning">? {q()}</Text>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>
              </View>
            </If>

            <View class="gap-2">
              <Separator />
              <Text class="text-xs font-medium text-muted-foreground">
                参与成员（{workers().length}）
              </Text>
              <If
                when={workers().length > 0}
                else={<Text class="text-xs text-muted-foreground/75">暂无活跃成员</Text>}
              >
                <View class="gap-2">
                  <Each of={workers()} key={(w) => w.id}>
                    {(w) => (
                      <View
                        class="flex-row items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-surface"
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
          </View>
        </Scroll>
      </If>
    </View>
  );

  return (
    <View class="flex-1 overflow-hidden">
      <If
        when={projects().length === 0}
        else={
          <View class="flex-1">
            {/* Calm 44px Header */}
            <View
              desktop={{ windowDrag: true }}
              class="h-[44px] flex-row items-center justify-between border-b border-border/60 px-4"
              style={{ paddingLeft: sidebarOpen() ? 16 : 82 }}
            >
              <View class="flex-1 flex-row items-center gap-2 overflow-hidden">
                <If when={!sidebarOpen()}>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    icon="chevron-right"
                    accessibilityLabel="展开侧栏"
                    tooltip="展开侧栏 (⌘B)"
                    onPress={() => sidebarOpen.set(true)}
                  />
                </If>
                <Text class="truncate text-sm font-medium text-foreground">
                  {activeTask()?.title ?? "新对话"}
                </Text>
                <If when={Boolean(activeTask()?.branch)}>
                  <View class="rounded-md bg-surface px-2 py-0.5">
                    <Text class="font-mono text-xs text-muted-foreground">
                      {activeTask()?.branch ?? ""}
                    </Text>
                  </View>
                </If>
                <If when={isRunning()}>
                  <View class="flex-row items-center gap-1.5 pl-1">
                    <Spinner size="xs" />
                    <Text class="text-xs text-muted-foreground">运行中</Text>
                  </View>
                </If>
              </View>

              <View class="flex-row items-center gap-1">
                <If when={pendingGates().length > 0}>
                  <View class="mr-1 flex-row items-center gap-1.5 rounded-md bg-warning/10 px-2 py-0.5">
                    <View class="h-1.5 w-1.5 rounded-full bg-warning" />
                    <Text class="text-xs font-medium text-warning">
                      {pendingGates().length} 待确认
                    </Text>
                  </View>
                </If>

                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  icon="search"
                  accessibilityLabel="命令面板"
                  tooltip="命令面板 (⌘K)"
                  class="text-muted-foreground"
                  onPress={() => commandPaletteOpen.set(true)}
                />

                <Button
                  variant={rightPaneOpen() ? "secondary" : "ghost"}
                  size="xs"
                  icon="layout-dashboard"
                  class={rightPaneOpen() ? "text-foreground" : "text-muted-foreground"}
                  tooltip="切换检查器 (⌘I)"
                  onPress={() => {
                    const next = !rightPaneOpen();
                    rightPaneOpen.set(next);
                    if (next) {
                      const tid = selectedTaskId();
                      if (tid) void loadTaskDetails(tid);
                    }
                  }}
                >
                  {hasInspectorUpdates()
                    ? `检查器 (${artifacts().length + changedFileCount()})`
                    : "检查器"}
                </Button>

                <DropdownMenu
                  placement="bottom"
                  align="end"
                  size="sm"
                  trigger={
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      icon="ellipsis"
                      accessibilityLabel="更多操作"
                    />
                  }
                >
                  <DropdownMenuItem onSelect={() => showThoughts.set(!showThoughts())}>
                    {showThoughts() ? "隐藏思考过程" : "显示思考过程"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      const tid = selectedTaskId();
                      if (tid) void loadTaskDetails(tid);
                    }}
                  >
                    刷新工件与代码 Diff
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openActiveProjectInIde()}>
                    在 IDE 中打开仓库
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void pickAndAddProject()}>
                    添加代码仓库…
                  </DropdownMenuItem>
                  <If when={Boolean(selectedTaskId())}>
                    <DropdownMenuItem
                      onSelect={() => {
                        const tid = selectedTaskId();
                        if (tid) void removeTask(tid);
                      }}
                    >
                      删除当前任务
                    </DropdownMenuItem>
                  </If>
                </DropdownMenu>
              </View>
            </View>

            {/* Body: Draggable Split between Centered Conversation & Right Inspector */}
            <View class="flex-1 overflow-hidden">
              <If when={rightPaneOpen()} else={conversationPane()}>
                <ResizablePanelGroup axis="horizontal">
                  <ResizablePanel minSize={420}>{conversationPane()}</ResizablePanel>
                  <ResizablePanel
                    fixed
                    preferredSize={inspectorWidth()}
                    minSize={300}
                    maxSize={640}
                    onResize={({ size }) => inspectorWidth.set(size)}
                  >
                    {inspectorPane()}
                  </ResizablePanel>
                </ResizablePanelGroup>
              </If>
            </View>
          </View>
        }
      >
        <WelcomeSetup />
      </If>
    </View>
  );
}
