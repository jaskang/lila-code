import { computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
import { TextView } from "nsh/base";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Icon,
  Popover,
  Select,
  Separator,
} from "nsh-longbridge";
import {
  activeProject,
  artifactCompareFrom,
  artifacts,
  compareArtifactWithVersion,
  copyToClipboard,
  diffFocusFile,
  gates,
  gitDiff,
  loadTaskDetails,
  openActiveProjectInIde,
  reviewModalArtifactName,
  reviewModalGate,
  rightPaneOpen,
  selectArtifact,
  selectedArtifactDiff,
  selectedArtifactName,
  selectedArtifactVersion,
  selectedArtifactVersions,
  selectedTaskId,
  showArtifactDiff,
  workerStreams,
} from "../store";
import type { HumanGate } from "../types";
import { extractCommandInfo, GateDecisionBar } from "./GateCard";
import { RichDiffView, summarizeDiffStats } from "./RichDiffView";
import { raisedDialogStyle } from "./Surfaces";

function artifactGateBadge(
  name: string,
  taskGates: HumanGate[],
): { label: string; cls: string } | null {
  const related = taskGates.find((g) => g.artifact_refs.includes(name));
  if (!related) return null;
  if (related.status === "pending") {
    return { label: "待确认", cls: "bg-warning/15 text-warning-foreground" };
  }
  if (related.status === "approved") {
    return { label: "已批准", cls: "bg-success/15 text-success-foreground" };
  }
  if (related.status === "revision_requested") {
    return { label: "需修改", cls: "bg-info/15 text-info-foreground" };
  }
  return { label: "已拒绝", cls: "bg-destructive/15 text-destructive-foreground" };
}

type DrawerDetail =
  | null
  | { kind: "gate"; gateId: string }
  | { kind: "doc"; name: string };

/**
 * Single-pane list ↔ detail Review Drawer matching prototype `#right`:
 * - List view: 3 collapsible hairline-separated groups (待处理 / 代码改动 / 方案与文档).
 * - Detail view: pushed in-drawer with `← 审阅` back button, read-only document/command body,
 *   and pinned bottom `.drawer-foot` approval bar when reviewing a pending gate.
 */
export function ReviewDrawer() {
  const diffScope = signal<"workspace" | "topic">("workspace");
  const closedGroups = signal<Record<string, boolean>>({});
  const detail = linkedSignal<DrawerDetail>(() => {
    selectedTaskId();
    return null;
  });

  const tid = () => selectedTaskId() ?? "";
  const taskGates = computed(() => gates().filter((g) => g.task_id === tid()));
  const pendingGates = computed(() => taskGates().filter((g) => g.status === "pending"));
  const diffStats = computed(() => summarizeDiffStats(gitDiff()?.unified_diff ?? ""));
  const hasDiff = computed(() => diffStats().files > 0);
  const hasAnyContent = computed(
    () => pendingGates().length > 0 || hasDiff() || artifacts().length > 0,
  );

  const toggleGroup = (key: string) => {
    closedGroups.set({ ...closedGroups(), [key]: !closedGroups()[key] });
  };
  const isGroupOpen = (key: string) => !closedGroups()[key];

  const topicMentionedFiles = computed<string[] | null>(() => {
    if (diffScope() === "workspace") return null;
    const mentioned = new Set<string>();
    const allEntries = Object.values(workerStreams()).flat();
    const statusLines = (gitDiff()?.status_short ?? "")
      .split("\n")
      .map((l) => l.trim().replace(/^[A-Z?]{1,2}\s+/, "").trim())
      .filter(Boolean);
    for (const file of statusLines) {
      if (
        allEntries.some(
          (e) => e.text.includes(file) || (e.toolDetail ?? "").includes(file),
        )
      ) {
        mentioned.add(file);
      }
    }
    return Array.from(mentioned);
  });

  const activeGate = computed(() => {
    const d = detail();
    if (d?.kind === "gate") {
      return pendingGates().find((g) => g.id === d.gateId) ?? null;
    }
    if (d?.kind === "doc") {
      return pendingGates().find((g) => g.artifact_refs.includes(d.name)) ?? null;
    }
    return null;
  });

  const submittedVersionForActive = computed(() => {
    const g = activeGate();
    const name = selectedArtifactName();
    if (!g || !name) return null;
    return g.metadata?.artifact_versions?.[name] ?? null;
  });

  const viewingHistoricalForGate = computed(() => {
    const subVer = submittedVersionForActive();
    const curVer = selectedArtifactVersion()?.version;
    return subVer !== null && curVer !== undefined && subVer !== curVer;
  });

  const openGateDetail = (gate: HumanGate) => {
    if (gate.kind === "human_review" && gate.artifact_refs[0]) {
      const name = gate.artifact_refs[0];
      const v = gate.metadata?.artifact_versions?.[name];
      showArtifactDiff.set(false);
      void selectArtifact(gate.task_id, name, v, true);
    }
    detail.set({ kind: "gate", gateId: gate.id });
  };

  const openDocDetail = (name: string, ver?: number) => {
    showArtifactDiff.set(false);
    if (tid()) void selectArtifact(tid(), name, ver, false);
    detail.set({ kind: "doc", name });
  };

  const headerTitle = computed(() => {
    const d = detail();
    if (!d) return "审阅";
    if (d.kind === "doc") return d.name;
    const g = activeGate();
    if (!g) return "审阅";
    return g.kind === "permission_approval" ? "命令授权" : g.artifact_refs[0] ?? g.title;
  });

  return (
    <View class="flex-1 overflow-hidden">
      {/* Drawer Header (h-[46px] -> 29px centerline) */}
      <View
        desktop={{ windowDrag: true }}
        class="h-[46px] flex-row items-center gap-1.5 border-b border-border px-3"
      >
        <If when={detail() !== null}>
          <Button
            variant="ghost"
            size="sm"
            icon="chevron-left"
            accessibilityLabel="返回审阅列表"
            labelClass="text-muted-foreground"
            iconClass="text-muted-foreground"
            class="px-1.5"
            onPress={() => detail.set(null)}
          >
            审阅
          </Button>
        </If>
        <Text class="flex-1 truncate text-sm font-semibold text-foreground">{headerTitle()}</Text>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="x"
          accessibilityLabel="关闭审阅"
          iconClass="text-muted-foreground"
          onPress={() => rightPaneOpen.set(false)}
        />
      </View>

      {/* Main Scroll Body: List view OR Detail view */}
      <If
        when={detail() === null}
        else={
          <View class="flex-1 overflow-hidden">
            <Scroll class="flex-1">
              <View class="gap-3 p-3.5">
                <If
                  when={activeGate()?.kind === "permission_approval"}
                  else={
                    /* Read-only Artifact / Proposal Detail */
                    <View class="gap-3">
                      <If when={Boolean(activeGate()?.summary)}>
                        <Text class="text-[13px] leading-relaxed text-muted-foreground">
                          {activeGate()?.summary}
                        </Text>
                      </If>

                      <View class="flex-row flex-wrap items-center justify-between gap-1.5">
                        <View class="flex-row items-center gap-1.5">
                          <If when={selectedArtifactVersions().length > 1}>
                            <Select
                              value={String(selectedArtifactVersion()?.version ?? 1)}
                              items={selectedArtifactVersions().map((v) => ({
                                value: String(v.version),
                                title: `v${v.version}${
                                  submittedVersionForActive() === v.version ? "（送审版）" : ""
                                }`,
                              }))}
                              onChange={({ value }) => {
                                const n = Number(value);
                                if (n && selectedArtifactName()) {
                                  void selectArtifact(tid(), selectedArtifactName()!, n, true);
                                }
                              }}
                            />
                          </If>
                          <If when={selectedArtifactVersions().length <= 1}>
                            <Text class="text-xs text-muted-foreground">
                              v{selectedArtifactVersion()?.version ?? 1} · {selectedArtifactVersion()?.author ?? ""}
                            </Text>
                          </If>
                        </View>
                        <View class="flex-row items-center gap-0.5">
                          <If when={selectedArtifactVersions().length > 1}>
                            <Button
                              size="xs"
                              variant={showArtifactDiff() ? "secondary" : "ghost"}
                              onPress={() => {
                                const next = !showArtifactDiff();
                                showArtifactDiff.set(next);
                                const curV = selectedArtifactVersion()?.version ?? 1;
                                if (next && !selectedArtifactDiff() && curV > 1) {
                                  void compareArtifactWithVersion(curV - 1);
                                }
                              }}
                            >
                              对比
                            </Button>
                          </If>
                          <Button
                            size="xs"
                            variant="ghost"
                            icon="copy"
                            iconOnly
                            accessibilityLabel="复制文档内容"
                            onPress={() =>
                              void copyToClipboard(
                                selectedArtifactVersion()?.content ?? "",
                                "已复制文档内容",
                              )
                            }
                          />
                          <Button
                            size="xs"
                            variant="ghost"
                            onPress={() => openActiveProjectInIde()}
                          >
                            IDE
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            icon="eye"
                            iconOnly
                            accessibilityLabel="放大查看文档"
                            onPress={() => {
                              if (activeGate()) {
                                reviewModalGate.set(activeGate());
                              } else {
                                reviewModalArtifactName.set(selectedArtifactName());
                              }
                            }}
                          />
                        </View>
                      </View>

                      <View class="rounded-[10px] border border-border bg-panel p-3.5">
                        <If
                          when={showArtifactDiff() && Boolean(selectedArtifactDiff())}
                          else={
                            <TextView
                              markdown={selectedArtifactVersion()?.content ?? ""}
                              selectable
                              classes={{ paragraph: "text-[13px] leading-relaxed text-foreground" }}
                            />
                          }
                        >
                          <View class="gap-1.5">
                            <Text class="text-xs text-muted-foreground">
                              对比 v{artifactCompareFrom()} → v{selectedArtifactVersion()?.version}
                            </Text>
                            <RichDiffView
                              diff={selectedArtifactDiff()?.unified_diff ?? ""}
                              showFileActions={false}
                            />
                          </View>
                        </If>
                      </View>
                    </View>
                  }
                >
                  {/* Command Approval Detail */}
                  {(() => {
                    const g = activeGate();
                    const cmd = g ? extractCommandInfo(g) : { command: "", scope: "" };
                    return (
                      <View class="gap-3">
                        <Text class="text-sm font-semibold text-foreground">{g?.title}</Text>
                        <View class="rounded-lg bg-soft p-3">
                          <Text class="font-mono text-xs text-foreground">$ {cmd.command}</Text>
                          <If when={!!cmd.scope}>
                            <Text class="mt-1 font-mono text-xs text-muted-foreground">
                              范围：{cmd.scope}
                            </Text>
                          </If>
                        </View>
                        <If when={!!g?.summary}>
                          <Text class="text-[13px] leading-relaxed text-muted-foreground">
                            {g?.summary}
                          </Text>
                        </If>
                      </View>
                    );
                  })()}
                </If>
              </View>
            </Scroll>

            {/* Pinned bottom approval footer matching prototype `.drawer-foot` */}
            <If when={Boolean(activeGate())}>
              <View class="gap-2 border-t border-border bg-background px-3.5 py-3">
                <If
                  when={viewingHistoricalForGate()}
                  else={
                    <GateDecisionBar
                      gate={activeGate()!}
                      showExpand={activeGate()!.kind === "human_review"}
                      onExpand={() => reviewModalGate.set(activeGate())}
                    />
                  }
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="flex-1 text-xs text-muted-foreground">
                      当前查看 v{selectedArtifactVersion()?.version}，切回送审版 v
                      {submittedVersionForActive()} 后可审批
                    </Text>
                    <Button
                      size="sm"
                      variant="outline"
                      onPress={() => {
                        if (selectedArtifactName() && submittedVersionForActive()) {
                          void selectArtifact(
                            tid(),
                            selectedArtifactName()!,
                            submittedVersionForActive()!,
                            true,
                          );
                        }
                      }}
                    >
                      切回送审版
                    </Button>
                  </View>
                </If>
              </View>
            </If>
          </View>
        }
      >
        {/* List View */}
        <Scroll class="flex-1">
          <View class="gap-1 p-3">
            <If
              when={hasAnyContent()}
              else={
                <View class="items-center gap-2.5 py-12">
                  <Text class="text-[13px] text-muted-foreground">
                    当前对话暂无待确认项、文档或未提交改动
                  </Text>
                  <Button
                    size="xs"
                    variant="outline"
                    icon="loader-circle"
                    onPress={() => {
                      if (tid()) void loadTaskDetails(tid());
                    }}
                  >
                    刷新工作区
                  </Button>
                </View>
              }
            >
              {/* Group 1: 待处理 */}
              <If when={pendingGates().length > 0}>
                <View class="pb-2">
                  <View
                    role="button"
                    accessibilityLabel="折叠待处理"
                    class="h-8 flex-row items-center gap-1.5 rounded-lg px-1.5 hover:bg-accent"
                    onPress={() => toggleGroup("requests")}
                  >
                    <Icon
                      name={isGroupOpen("requests") ? "chevron-down" : "chevron-right"}
                      size="xs"
                      class="text-muted-foreground"
                    />
                    <Text class="text-[13px] font-semibold text-foreground">待处理</Text>
                    <View class="h-[17px] min-w-[17px] items-center justify-center rounded-full bg-warning px-1.5">
                      <Text class="text-[11px] font-semibold text-white">
                        {pendingGates().length}
                      </Text>
                    </View>
                  </View>
                  <If when={isGroupOpen("requests")}>
                    <View class="mt-0.5 gap-0.5">
                      <Each of={pendingGates()} key={(g) => g.id}>
                        {(g) => (
                          <View
                            role="button"
                            accessibilityLabel={`审阅 ${g().title}`}
                            class="flex-row items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-accent"
                            onPress={() => openGateDetail(g())}
                          >
                            <Icon
                              name={g().kind === "permission_approval" ? "triangle-alert" : "file"}
                              size="xs"
                              class="text-warning-foreground"
                            />
                            <View class="flex-1 gap-0.5 overflow-hidden">
                              <Text class="truncate text-[13px] font-medium text-foreground">
                                {g().title}
                              </Text>
                              <Text class="truncate text-xs text-muted-foreground">
                                {g().kind === "permission_approval"
                                  ? "命令授权"
                                  : g().artifact_refs[0]
                                    ? `${g().artifact_refs[0]} · 方案确认`
                                    : "方案确认"}
                              </Text>
                            </View>
                            <Icon name="chevron-right" size="xs" class="text-muted-foreground" />
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              </If>

              {/* Group 2: 代码改动 */}
              <If when={activeProject()?.is_git_repo || hasDiff()}>
                <View class={pendingGates().length > 0 ? "border-t border-border pt-2.5 pb-2" : "pb-2"}>
                  <View
                    role="button"
                    accessibilityLabel="折叠代码改动"
                    class="h-8 flex-row items-center gap-1.5 rounded-lg px-1.5 hover:bg-accent"
                    onPress={() => toggleGroup("changes")}
                  >
                    <Icon
                      name={isGroupOpen("changes") ? "chevron-down" : "chevron-right"}
                      size="xs"
                      class="text-muted-foreground"
                    />
                    <Text class="text-[13px] font-semibold text-foreground">代码改动</Text>
                    <Text class="text-xs text-muted-foreground">{diffStats().files}</Text>
                    <View class="flex-1" />
                    <If when={hasDiff()}>
                      <View class="flex-row items-center gap-1.5">
                        <Text class="font-mono text-xs text-diff-add">
                          +{diffStats().additions}
                        </Text>
                        <Text class="font-mono text-xs text-diff-del">
                          −{diffStats().deletions}
                        </Text>
                      </View>
                    </If>
                  </View>
                  <If when={isGroupOpen("changes")}>
                    <View class="mt-1 gap-2">
                      <View class="flex-row items-center justify-between px-1">
                        <Popover
                          placement="bottom"
                          align="start"
                          trigger={
                            <Button
                              size="xs"
                              variant="ghost"
                              iconEnd="chevron-down"
                              class="px-1.5 text-xs text-muted-foreground"
                            >
                              {diffScope() === "workspace" ? "工作区" : "本话题"}
                            </Button>
                          }
                        >
                          <View class="w-[164px] gap-1 p-1">
                            <Button
                              size="xs"
                              variant={diffScope() === "workspace" ? "secondary" : "ghost"}
                              class="justify-start"
                              onPress={() => diffScope.set("workspace")}
                            >
                              整个工作区
                            </Button>
                            <Button
                              size="xs"
                              variant={diffScope() === "topic" ? "secondary" : "ghost"}
                              class="justify-start"
                              onPress={() => diffScope.set("topic")}
                            >
                              仅本话题涉及
                            </Button>
                          </View>
                        </Popover>
                      </View>
                      <RichDiffView
                        diff={gitDiff()?.unified_diff ?? ""}
                        filterPaths={topicMentionedFiles()}
                        focusFile={diffFocusFile()}
                        emptyText={
                          diffScope() === "topic"
                            ? "本话题暂未直接提及当前改动文件"
                            : "工作区暂无未提交改动"
                        }
                      />
                    </View>
                  </If>
                </View>
              </If>

              {/* Group 3: 方案与文档 */}
              <If when={artifacts().length > 0}>
                <View
                  class={
                    pendingGates().length > 0 || activeProject()?.is_git_repo || hasDiff()
                      ? "border-t border-border pt-2.5"
                      : ""
                  }
                >
                  <View
                    role="button"
                    accessibilityLabel="折叠方案与文档"
                    class="h-8 flex-row items-center gap-1.5 rounded-lg px-1.5 hover:bg-accent"
                    onPress={() => toggleGroup("docs")}
                  >
                    <Icon
                      name={isGroupOpen("docs") ? "chevron-down" : "chevron-right"}
                      size="xs"
                      class="text-muted-foreground"
                    />
                    <Text class="text-[13px] font-semibold text-foreground">方案与文档</Text>
                    <Text class="text-xs text-muted-foreground">{artifacts().length}</Text>
                  </View>
                  <If when={isGroupOpen("docs")}>
                    <View class="mt-0.5 gap-0.5">
                      <Each of={artifacts()} key={(a) => a.id}>
                        {(art) => {
                          const badge = () => artifactGateBadge(art().name, taskGates());
                          return (
                            <View
                              role="button"
                              accessibilityLabel={`查看文档 ${art().name}`}
                              class="flex-row items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-accent"
                              onPress={() => openDocDetail(art().name, art().latest_version)}
                            >
                              <Icon name="file" size="xs" class="text-muted-foreground" />
                              <View class="flex-1 gap-0.5 overflow-hidden">
                                <Text class="truncate text-[13px] font-medium text-foreground">
                                  {art().name}
                                </Text>
                                <Text class="truncate text-xs text-muted-foreground">
                                  {art().latest_author}
                                </Text>
                              </View>
                              <If when={Boolean(badge())}>
                                <View class={`rounded px-1.5 py-0.5 ${badge()!.cls}`}>
                                  <Text class="text-[11px] font-medium">{badge()!.label}</Text>
                                </View>
                              </If>
                              <Text class="text-xs text-muted-foreground">
                                v{art().latest_version}
                              </Text>
                              <Icon name="chevron-right" size="xs" class="text-muted-foreground" />
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              </If>
            </If>
          </View>
        </Scroll>
      </If>
    </View>
  );
}

/**
 * Wide Zoom Review Modal: shows full read-only document/diff + identical approval bar at bottom.
 */
export function ReviewModal() {
  const gate = () => reviewModalGate();
  const standaloneArtifact = () => reviewModalArtifactName();
  const isOpen = () => Boolean(gate()) || Boolean(standaloneArtifact());

  const submittedVersion = computed(() => {
    const g = gate();
    const name = selectedArtifactName();
    if (!g || !name) return null;
    return g.metadata?.artifact_versions?.[name] ?? null;
  });

  const versionMismatch = computed(() => {
    const sub = submittedVersion();
    const cur = selectedArtifactVersion()?.version;
    return sub !== null && cur !== undefined && sub !== cur;
  });

  const close = () => {
    reviewModalGate.set(null);
    reviewModalArtifactName.set(null);
  };

  return (
    <Dialog
      open={isOpen()}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <DialogContent
        style={raisedDialogStyle()}
        class="w-[780px] max-w-[92%] gap-0 overflow-hidden rounded-2xl border border-dialog-border p-0"
      >
        <View class="flex-row items-center justify-between gap-2 border-b border-border px-5 py-3.5">
          <DialogTitle class="flex-1 truncate text-[15.5px] font-semibold text-foreground">
            {gate()?.title ?? selectedArtifactName() ?? "审阅详情"}
          </DialogTitle>
          <View class="flex-row items-center gap-1.5">
            <If when={selectedArtifactVersions().length > 1}>
              <Select
                value={String(selectedArtifactVersion()?.version ?? 1)}
                items={selectedArtifactVersions().map((v) => ({
                  value: String(v.version),
                  title: `v${v.version}${submittedVersion() === v.version ? "（送审版）" : ""}`,
                }))}
                onChange={({ value }) => {
                  const n = Number(value);
                  const tid = selectedTaskId();
                  if (n && tid && selectedArtifactName()) {
                    void selectArtifact(tid, selectedArtifactName()!, n, true);
                  }
                }}
              />
            </If>
            <Button
              size="xs"
              variant="ghost"
              icon="copy"
              onPress={() =>
                void copyToClipboard(selectedArtifactVersion()?.content ?? "", "已复制文档内容")
              }
            >
              复制
            </Button>
            <Button size="xs" variant="ghost" onPress={() => openActiveProjectInIde()}>
              IDE
            </Button>
          </View>
        </View>

        <Scroll class="max-h-[440px] bg-panel px-6 py-4">
          <If
            when={Boolean(selectedArtifactVersion())}
            else={
              <Text class="text-sm leading-relaxed text-foreground">
                {gate()?.summary ?? "暂无文档正文"}
              </Text>
            }
          >
            <TextView
              markdown={selectedArtifactVersion()?.content ?? ""}
              selectable
              classes={{ paragraph: "text-sm leading-relaxed text-foreground" }}
            />
          </If>
        </Scroll>

        <If when={Boolean(gate())}>
          <View class="border-t border-border bg-background px-5 py-3">
            <If
              when={versionMismatch()}
              else={<GateDecisionBar gate={gate()!} />}
            >
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-muted-foreground">
                  当前查看历史版本 v{selectedArtifactVersion()?.version ?? ""}，切回送审版 v
                  {submittedVersion() ?? ""} 后可审批
                </Text>
                <Button
                  size="xs"
                  variant="outline"
                  onPress={() => {
                    const tid = selectedTaskId();
                    if (tid && selectedArtifactName() && submittedVersion()) {
                      void selectArtifact(tid, selectedArtifactName()!, submittedVersion()!, true);
                    }
                  }}
                >
                  切回送审版 v{submittedVersion()}
                </Button>
              </View>
            </If>
          </View>
        </If>
      </DialogContent>
    </Dialog>
  );
}
