import { computed, Scroll, signal, Text, View } from "nsh";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Textarea,
} from "nsh-longbridge";
import {
  artifacts,
  attachedSkill,
  ensureAndSendPrompt,
  gates,
  gitDiff,
  interruptActiveWorker,
  loadTaskDetails,
  profiles,
  projects,
  resolveHumanGate,
  rightPaneOpen,
  rightTab,
  selectArtifact,
  selectedArtifactDiff,
  selectedArtifactName,
  selectedArtifactVersion,
  selectedComposerProfileId,
  selectedTaskId,
  selectedWorkerId,
  showArtifactDiff,
  showThoughts,
  sidebarOpen,
  skills,
  tasks,
  workers,
  workerStreams,
  type RightTab,
} from "../store";
import { QuotaPopover } from "./QuotaPopover";
import { WelcomeSetup } from "./WelcomeSetup";

function ColoredDiff(props: { diff: string }) {
  const lines = () => props.diff.split("\n").slice(0, 350);
  return (
    <View class="gap-0.5">
      <Each of={lines()} key="index">
        {(line) => {
          const text = () => line();
          const cls = () => {
            const l = text();
            if (l.startsWith("+") && !l.startsWith("+++")) return "bg-success/10 text-success";
            if (l.startsWith("-") && !l.startsWith("---"))
              return "bg-destructive/10 text-destructive";
            if (l.startsWith("@@")) return "bg-info/10 text-info";
            return "text-foreground";
          };
          return (
            <View class={`rounded px-1.5 py-0.5 ${cls()}`}>
              <Text class="font-mono text-xs">{text() || " "}</Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export function WorkspaceView() {
  const promptText = signal("");

  const activeTask = computed(() => tasks().find((t) => t.id === selectedTaskId()) ?? null);
  const activeWorker = computed(() => workers().find((w) => w.id === selectedWorkerId()) ?? null);
  const activeProfile = computed(
    () => profiles().find((p) => p.id === selectedComposerProfileId()) ?? profiles()[0] ?? null,
  );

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

  const isRunning = computed(() => activeWorker()?.status === "running");

  const localProfiles = computed(() =>
    profiles().filter((p) => p.runtime === "agy" || p.runtime === "codex"),
  );
  const apiProfiles = computed(() => profiles().filter((p) => p.runtime === "api-provider"));

  const handleSend = async (steer = false) => {
    const val = promptText().trim();
    if (!val) return;
    promptText.set("");
    await ensureAndSendPrompt(val, steer);
  };

  return (
    <View class="flex-1 overflow-hidden">
      <If
        when={projects().length === 0}
        else={
          <View class="flex-1">
            {/* Rex-style sleek 40px borderless header */}
            <View
              desktop={{ windowDrag: true }}
              class="h-10 flex-row items-center justify-between px-3.5"
              style={{ paddingLeft: sidebarOpen() ? 14 : 82 }}
            >
              <View class="flex-row items-center gap-2">
                <If when={!sidebarOpen()}>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    icon="chevron-right"
                    accessibilityLabel="展开侧栏"
                    onPress={() => sidebarOpen.set(true)}
                  />
                </If>
                <Text class="text-sm font-medium text-foreground">
                  {activeTask()?.title ?? "新对话"}
                </Text>
                <If when={Boolean(activeTask()?.branch)}>
                  <Badge variant="secondary">{activeTask()?.branch ?? ""}</Badge>
                </If>
              </View>

              <View class="flex-row items-center gap-1">
                <If when={pendingGates().length > 0}>
                  <Badge variant="outline" class="border-warning text-warning">
                    {pendingGates().length} 待拍板
                  </Badge>
                </If>
                <Button
                  variant={rightPaneOpen() && rightTab() === "artifacts" ? "secondary" : "ghost"}
                  size="xs"
                  iconOnly
                  icon="file"
                  accessibilityLabel="共享工件"
                  onPress={() => {
                    rightTab.set("artifacts");
                    rightPaneOpen.set(true);
                  }}
                />
                <Button
                  variant={rightPaneOpen() && rightTab() === "diff" ? "secondary" : "ghost"}
                  size="xs"
                  iconOnly
                  icon="archive"
                  accessibilityLabel="代码 Diff"
                  onPress={() => {
                    rightTab.set("diff");
                    rightPaneOpen.set(true);
                    const tid = selectedTaskId();
                    if (tid) void loadTaskDetails(tid);
                  }}
                />
                <Button
                  variant={rightPaneOpen() ? "secondary" : "ghost"}
                  size="xs"
                  iconOnly
                  icon="layout-dashboard"
                  accessibilityLabel="切换右侧栏"
                  onPress={() => rightPaneOpen.set(!rightPaneOpen())}
                />
              </View>
            </View>

            {/* Body: Main 700px Centered Conversation + Optional Right Inspector */}
            <View class="flex-1 flex-row overflow-hidden">
              <View class="flex-1">
                {/* Delegated Worker Threads strip (shown only when >1 worker participates) */}
                <If when={workers().length > 1}>
                  <View class="mx-auto w-full max-w-[700px] flex-row flex-wrap items-center gap-1.5 px-6 pb-2">
                    <Text class="text-xs text-muted-foreground">当前任务协作席位：</Text>
                    <Each of={workers()} key={(w) => w.id}>
                      {(w) => (
                        <Button
                          variant={selectedWorkerId() === w().id ? "default" : "secondary"}
                          size="xs"
                          onPress={() => {
                            selectedWorkerId.set(w().id);
                            selectedComposerProfileId.set(w().profile_id);
                          }}
                        >
                          {w().status === "running" ? "● " : ""}
                          {w().title}
                        </Button>
                      )}
                    </Each>
                  </View>
                </If>

                {/* Scrollable 700px Reading Stream */}
                <Scroll class="flex-1">
                  <View class="mx-auto w-full max-w-[700px] gap-4 px-6 py-5">
                    {/* ActionCard for Pending Human Gates (lila-agent recipe) */}
                    <Each of={pendingGates()} key={(g) => g.id}>
                      {(gate) => {
                        const approveLabel = () => gate().options[0] ?? "批准继续";
                        return (
                          <View class="gap-2 rounded-xl bg-surface p-2">
                            <View class="gap-2 rounded-lg bg-background p-3.5">
                              <View class="flex-row items-center gap-2">
                                <Badge variant="outline" class="border-warning text-warning">
                                  待你拍板
                                </Badge>
                                <Text class="text-sm font-semibold text-foreground">
                                  {gate().title}
                                </Text>
                              </View>
                              <Text class="text-sm text-muted-foreground">{gate().summary}</Text>
                              <If when={gate().artifact_refs.length > 0}>
                                <View class="flex-row flex-wrap gap-1.5 pt-1">
                                  <Each of={gate().artifact_refs} key={(r) => r}>
                                    {(refName) => (
                                      <Button
                                        variant="outline"
                                        size="xs"
                                        icon="file"
                                        onPress={() => {
                                          rightTab.set("artifacts");
                                          rightPaneOpen.set(true);
                                          const tid = selectedTaskId();
                                          const art = artifacts().find(
                                            (a) => a.name === refName(),
                                          );
                                          if (tid && art) {
                                            void selectArtifact(
                                              tid,
                                              art.name,
                                              art.latest_version,
                                            );
                                          }
                                        }}
                                      >
                                        查看 {refName()}
                                      </Button>
                                    )}
                                  </Each>
                                </View>
                              </If>
                            </View>
                            <View class="flex-row justify-end gap-2 px-1.5 pb-0.5">
                              <Button
                                variant="secondary"
                                size="xs"
                                onPress={() =>
                                  void resolveHumanGate(gate(), "rejected", "打回")
                                }
                              >
                                打回
                              </Button>
                              <Button
                                variant="default"
                                size="xs"
                                onPress={() =>
                                  void resolveHumanGate(gate(), "approved", approveLabel())
                                }
                              >
                                {approveLabel()}
                              </Button>
                            </View>
                          </View>
                        );
                      }}
                    </Each>

                    {/* Clean Empty Conversation State */}
                    <If when={visibleStream().length === 0}>
                      <View class="items-center gap-3 py-16">
                        <Text class="text-lg font-semibold text-foreground">
                          {activeTask()
                            ? `准备就绪 · ${activeTask()?.title}`
                            : "输入任务开始多 Agent 编排"}
                        </Text>
                        <Text class="text-center text-sm text-muted-foreground">
                          在下方输入框选择 Neon、Astra 或已配置的服务商模型，或挂载一个编排 Skill 自动协同执行。
                        </Text>
                        <If when={skills().length > 0}>
                          <View class="flex-row flex-wrap justify-center gap-2 pt-2">
                            <Each of={skills().slice(0, 3)} key={(s) => s.name}>
                              {(sk) => (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  icon="tag"
                                  onPress={() => attachedSkill.set(sk().name)}
                                >
                                  /{sk().name}
                                </Button>
                              )}
                            </Each>
                          </View>
                        </If>
                      </View>
                    </If>

                    {/* Messages & TraceLines */}
                    <Each of={visibleStream()} key={(e) => e.id}>
                      {(entry) => (
                        <View>
                          <If when={entry().role === "user"}>
                            <View class="flex-row justify-end">
                              <View class="max-w-[560px] rounded-2xl bg-surface px-4 py-2.5">
                                <Text class="text-sm text-foreground">{entry().text}</Text>
                              </View>
                            </View>
                          </If>
                          <If when={entry().isTool}>
                            <View class="flex-row items-center gap-2 rounded-lg px-2 py-1 hover:bg-surface">
                              <View class="h-1.5 w-1.5 rounded-full bg-muted-foreground" />
                              <Text class="text-xs text-muted-foreground">{entry().text}</Text>
                            </View>
                          </If>
                          <If when={entry().role !== "user" && !entry().isTool}>
                            <View class="gap-1">
                              <If when={entry().isThought}>
                                <Text class="text-xs font-medium text-muted-foreground">
                                  思考过程
                                </Text>
                              </If>
                              <Text
                                class={`text-sm ${
                                  entry().isThought
                                    ? "text-muted-foreground"
                                    : "text-foreground"
                                }`}
                              >
                                {entry().text}
                              </Text>
                            </View>
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </Scroll>

                {/* Centered 700px PromptComposer (`bg-card rounded-2xl border border-input`) */}
                <View class="mx-auto w-full max-w-[700px] px-6 pb-4 pt-1">
                  <View class="gap-2 rounded-2xl border border-input bg-card px-3.5 py-2.5">
                    <If when={Boolean(attachedSkill())}>
                      <View class="flex-row items-center gap-1.5">
                        <Badge variant="secondary">技能: /{attachedSkill() ?? ""}</Badge>
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          icon="x"
                          accessibilityLabel="移除技能"
                          onPress={() => attachedSkill.set(null)}
                        />
                      </View>
                    </If>

                    <Textarea
                      variant="unstyled"
                      size="sm"
                      submitBehavior="submit"
                      placeholder="描述你的开发任务，Enter 发送，Shift+Enter 换行…"
                      value={promptText()}
                      onChange={({ value }) => promptText.set(value)}
                      onSubmit={() => void handleSend(false)}
                    />

                    {/* Compact Bottom Composer Toolbar */}
                    <View class="flex-row items-center justify-between pt-0.5">
                      <View class="flex-row items-center gap-1">
                        <DropdownMenu
                          placement="top"
                          align="start"
                          size="sm"
                          trigger={
                            <Button
                              variant="secondary"
                              size="xs"
                              iconEnd="chevron-down"
                            >
                              {activeProfile()?.display_name ?? "选择模型 / Agent"}
                            </Button>
                          }
                        >
                          <DropdownMenuLabel>本机 Coding Agents</DropdownMenuLabel>
                          <DropdownMenuGroup>
                            <Each of={localProfiles()} key={(p) => p.id}>
                              {(prof) => (
                                <DropdownMenuItem
                                  onSelect={() => {
                                    selectedComposerProfileId.set(prof().id);
                                    const existing = workers().find(
                                      (w) => w.profile_id === prof().id,
                                    );
                                    if (existing) selectedWorkerId.set(existing.id);
                                  }}
                                >
                                  {prof().display_name} · {prof().model}
                                </DropdownMenuItem>
                              )}
                            </Each>
                          </DropdownMenuGroup>

                          <If when={apiProfiles().length > 0}>
                            <View>
                              <DropdownMenuSeparator />
                              <DropdownMenuLabel>模型服务商 API（直连对话）</DropdownMenuLabel>
                              <DropdownMenuGroup>
                                <Each of={apiProfiles()} key={(p) => p.id}>
                                  {(prof) => (
                                    <DropdownMenuItem
                                      onSelect={() => {
                                        selectedComposerProfileId.set(prof().id);
                                        const existing = workers().find(
                                          (w) => w.profile_id === prof().id,
                                        );
                                        if (existing) selectedWorkerId.set(existing.id);
                                      }}
                                    >
                                      {prof().display_name} · {prof().model}
                                    </DropdownMenuItem>
                                  )}
                                </Each>
                              </DropdownMenuGroup>
                            </View>
                          </If>
                        </DropdownMenu>

                        <DropdownMenu
                          placement="top"
                          align="start"
                          size="sm"
                          trigger={
                            <Button
                              variant="ghost"
                              size="xs"
                              icon="tag"
                              class="text-muted-foreground"
                            >
                              技能
                            </Button>
                          }
                        >
                          <DropdownMenuLabel>.agents/skills</DropdownMenuLabel>
                          <Each of={skills()} key={(s) => s.name}>
                            {(sk) => (
                              <DropdownMenuItem onSelect={() => attachedSkill.set(sk().name)}>
                                /{sk().name}
                              </DropdownMenuItem>
                            )}
                          </Each>
                        </DropdownMenu>

                        <QuotaPopover />
                      </View>

                      <View class="flex-row items-center gap-1.5">
                        <If when={isRunning()}>
                          <View class="flex-row items-center gap-1">
                            <Button
                              variant="secondary"
                              size="xs"
                              onPress={() => void handleSend(true)}
                            >
                              插话纠偏
                            </Button>
                            <Button
                              variant="destructive"
                              size="xs"
                              onPress={() => void interruptActiveWorker()}
                            >
                              停止
                            </Button>
                          </View>
                        </If>
                        <Button
                          variant="default"
                          size="xs"
                          icon="arrow-right"
                          onPress={() => void handleSend(false)}
                        >
                          发送
                        </Button>
                      </View>
                    </View>
                  </View>
                </View>
              </View>

              {/* Collapsible Right Inspector */}
              <If when={rightPaneOpen()}>
                <View class="w-[372px] shrink-0 gap-3 border-l border-border bg-background p-3.5">
                  <View class="flex-row items-center justify-between">
                    <View class="flex-row items-center gap-1">
                      {(
                        [
                          ["artifacts", "共享工件"],
                          ["diff", "代码 Diff"],
                          ["whiteboard", "白板"],
                        ] as Array<[RightTab, string]>
                      ).map(([id, label]) => (
                        <Button
                          variant={rightTab() === id ? "secondary" : "ghost"}
                          size="xs"
                          onPress={() => {
                            rightTab.set(id);
                            if (id === "diff") {
                              const tid = selectedTaskId();
                              if (tid) void loadTaskDetails(tid);
                            }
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
                      accessibilityLabel="关闭右栏"
                      onPress={() => rightPaneOpen.set(false)}
                    />
                  </View>

                  <If when={rightTab() === "artifacts"}>
                    <View class="flex-1 gap-2.5 overflow-hidden">
                      <If when={artifacts().length > 0}>
                        <View class="gap-1">
                          <Each of={artifacts()} key={(a) => a.id}>
                            {(art) => (
                              <View
                                class={`flex-row items-center justify-between rounded-lg px-2.5 py-1.5 ${
                                  selectedArtifactName() === art().name
                                    ? "bg-surface"
                                    : "hover:bg-surface"
                                }`}
                                onPress={() => {
                                  const tid = selectedTaskId();
                                  if (tid) {
                                    void selectArtifact(
                                      tid,
                                      art().name,
                                      art().latest_version,
                                    );
                                  }
                                }}
                              >
                                <Text class="text-xs font-medium text-foreground">
                                  {art().name}
                                </Text>
                                <Text class="text-xs text-muted-foreground">
                                  v{art().latest_version} · {art().latest_author}
                                </Text>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>

                      <If when={Boolean(selectedArtifactDiff())}>
                        <View class="flex-row justify-end">
                          <Button
                            variant="outline"
                            size="xs"
                            onPress={() => showArtifactDiff.set(!showArtifactDiff())}
                          >
                            {showArtifactDiff() ? "查看全文" : "对比上一版 Diff"}
                          </Button>
                        </View>
                      </If>

                      <Scroll class="flex-1 rounded-xl bg-surface p-3">
                        <If
                          when={showArtifactDiff() && Boolean(selectedArtifactDiff())}
                          else={
                            <If
                              when={Boolean(selectedArtifactVersion())}
                              else={
                                <Text class="text-xs text-muted-foreground">
                                  Neon 与 Astra 通过 Lila MCP 产出的 spec.md、plan-review.md、acceptance.md 会自动沉淀在这里，并保留每个版本的 Diff。
                                </Text>
                              }
                            >
                              <View class="gap-2">
                                <Text class="text-xs text-muted-foreground">
                                  v{selectedArtifactVersion()?.version ?? 1} ·{" "}
                                  {selectedArtifactVersion()?.author ?? ""}
                                </Text>
                                <Text class="text-xs text-foreground">
                                  {selectedArtifactVersion()?.content ?? ""}
                                </Text>
                              </View>
                            </If>
                          }
                        >
                          <ColoredDiff diff={selectedArtifactDiff()?.unified_diff ?? ""} />
                        </If>
                      </Scroll>
                    </View>
                  </If>

                  <If when={rightTab() === "diff"}>
                    <View class="flex-1 gap-2 overflow-hidden">
                      <View class="flex-row items-center justify-between">
                        <Text class="text-xs text-muted-foreground">工作区变更</Text>
                        <Button
                          variant="ghost"
                          size="xs"
                          onPress={() => {
                            const tid = selectedTaskId();
                            if (tid) void loadTaskDetails(tid);
                          }}
                        >
                          刷新
                        </Button>
                      </View>
                      <Scroll class="flex-1 rounded-xl bg-surface p-3">
                        <ColoredDiff
                          diff={
                            gitDiff()?.unified_diff?.trim() ||
                            gitDiff()?.status_short?.trim() ||
                            "工作区干净，暂无未提交改动。"
                          }
                        />
                      </Scroll>
                    </View>
                  </If>

                  <If when={rightTab() === "whiteboard"}>
                    <Scroll class="flex-1">
                      <View class="gap-3">
                        <If when={Boolean(activeTask()?.whiteboard.goal)}>
                          <View class="gap-1">
                            <Text class="text-xs font-medium text-muted-foreground">
                              任务目标
                            </Text>
                            <View class="rounded-lg bg-surface p-2.5">
                              <Text class="text-xs text-foreground">
                                {activeTask()?.whiteboard.goal ?? ""}
                              </Text>
                            </View>
                          </View>
                        </If>
                        <If when={(activeTask()?.whiteboard.decisions.length ?? 0) > 0}>
                          <View class="gap-1">
                            <Text class="text-xs font-medium text-muted-foreground">
                              已拍板决议
                            </Text>
                            <Each
                              of={activeTask()?.whiteboard.decisions ?? []}
                              key={(d) => d}
                            >
                              {(d) => (
                                <View class="rounded-lg bg-surface px-2.5 py-1.5">
                                  <Text class="text-xs text-foreground">✓ {d()}</Text>
                                </View>
                              )}
                            </Each>
                          </View>
                        </If>
                        <View class="gap-1">
                          <Text class="text-xs font-medium text-muted-foreground">
                            当前任务协作席位
                          </Text>
                          <If
                            when={workers().length > 0}
                            else={
                              <Text class="text-xs text-muted-foreground">
                                尚未启动 Agent 席位
                              </Text>
                            }
                          >
                            <View class="gap-1">
                              <Each of={workers()} key={(w) => w.id}>
                                {(w) => (
                                  <View class="flex-row items-center justify-between rounded-lg bg-surface px-2.5 py-1.5">
                                    <Text class="text-xs font-medium text-foreground">
                                      {w().title}
                                    </Text>
                                    <Text class="text-xs text-muted-foreground">
                                      {w().model}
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
