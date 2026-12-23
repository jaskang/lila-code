import { signal, Text, View } from "nsh";
import { Button, Icon, Input, Separator } from "nsh-longbridge";
import {
  coreConnected,
  resolveHumanGate,
  reviewModalGate,
  rightPaneOpen,
  rightTab,
  selectArtifact,
} from "../store";
import type { HumanGate } from "../types";

export function extractCommandInfo(gate: HumanGate): { command: string; scope: string } {
  const params = gate.metadata?.params as Record<string, unknown> | undefined;
  const toolCall = gate.metadata?.toolCall as Record<string, unknown> | undefined;
  const rawInput = toolCall?.rawInput as Record<string, unknown> | undefined;
  const rawCmd = params?.command ?? rawInput?.command ?? toolCall?.title ?? gate.summary;
  const command = Array.isArray(rawCmd)
    ? rawCmd.map(String).join(" ")
    : typeof rawCmd === "string"
      ? rawCmd
      : gate.summary;
  const cwd =
    typeof params?.cwd === "string"
      ? params.cwd
      : typeof rawInput?.cwd === "string"
        ? rawInput.cwd
        : "";
  return { command: command.trim() || gate.title, scope: cwd };
}

function gateDecisionSummary(gate: HumanGate): { label: string; tone: string } {
  switch (gate.status) {
    case "approved":
      return { label: `已批准 · ${gate.title}`, tone: "text-success-foreground" };
    case "revision_requested":
      return { label: `已要求修改 · ${gate.title}`, tone: "text-warning-foreground" };
    case "rejected":
      return { label: `已拒绝 · ${gate.title}`, tone: "text-destructive-foreground" };
    case "cancelled":
      return { label: `已取消 · ${gate.title}`, tone: "text-muted-foreground" };
    default:
      return { label: gate.title, tone: "text-foreground" };
  }
}

export function GateDecisionBar(props: {
  gate: HumanGate;
  disabled?: boolean;
  disabledHint?: string;
  showExpand?: boolean;
  onExpand?: () => void;
}) {
  const commentOpen = signal(false);
  const commentText = signal("");
  const busy = signal(false);

  const act = async (
    status: HumanGate["status"],
    option: string,
    allowScope?: "once" | "task_pattern",
  ) => {
    if (busy() || props.disabled || !coreConnected()) return;
    busy.set(true);
    try {
      await resolveHumanGate(
        props.gate,
        status,
        option,
        commentText().trim() || undefined,
        allowScope,
      );
      commentOpen.set(false);
      commentText.set("");
    } finally {
      busy.set(false);
    }
  };

  const handleRevisionClick = () => {
    if (!commentOpen()) {
      commentOpen.set(true);
      return;
    }
    if (!commentText().trim()) {
      commentOpen.set(true);
      return;
    }
    void act("revision_requested", "Revise");
  };

  return (
    <View class="gap-2.5">
      <If when={props.disabled && !!props.disabledHint}>
        <Text class="text-xs text-warning-foreground">{props.disabledHint}</Text>
      </If>

      <If when={props.gate.kind === "human_review" && commentOpen()}>
        <Input
          autoFocus
          accessibilityLabel="审批批注"
          placeholder="写下具体修改建议或批注…"
          value={commentText()}
          onChange={({ value }) => commentText.set(value)}
        />
      </If>

      <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
        {/* Left: annotate toggle (HumanReview) or expand */}
        <View class="flex-row items-center gap-1">
          <If when={props.gate.kind === "human_review"}>
            <Button
              size="xs"
              variant="ghost"
              labelClass="text-[12.5px] text-muted-foreground"
              onPress={() => commentOpen.set(!commentOpen())}
            >
              {commentOpen() ? "收起批注" : "添加批注"}
            </Button>
          </If>
          <If when={props.showExpand && props.gate.kind === "human_review"}>
            <Button
              size="xs"
              variant="ghost"
              icon="eye"
              labelClass="text-[12.5px] text-muted-foreground"
              iconClass="text-muted-foreground"
              onPress={() => props.onExpand?.()}
            >
              放大查看
            </Button>
          </If>
        </View>

        {/* Right: 3-tier unified decision buttons matching prototype `.gate-actions` */}
        <View class="flex-row flex-wrap items-center gap-1.5">
          <If
            when={props.gate.kind === "permission_approval"}
            else={
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy() || props.disabled || !coreConnected()}
                  labelClass="text-[12.5px] text-muted-foreground"
                  class="hover:bg-destructive/10"
                  onPress={() => void act("rejected", "Reject")}
                >
                  拒绝
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy() || props.disabled || !coreConnected()}
                  onPress={handleRevisionClick}
                >
                  {commentOpen() ? "提交修改建议" : "要求修改"}
                </Button>
                <Button
                  size="sm"
                  disabled={busy() || props.disabled || !coreConnected()}
                  onPress={() => void act("approved", "Approve")}
                >
                  批准并继续
                </Button>
              </>
            }
          >
            <Button
              size="sm"
              variant="ghost"
              disabled={busy() || props.disabled || !coreConnected()}
              labelClass="text-[12.5px] text-muted-foreground"
              class="hover:bg-destructive/10"
              onPress={() => void act("rejected", "Decline")}
            >
              拒绝
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy() || props.disabled || !coreConnected()}
              onPress={() => void act("approved", "Approve", "task_pattern")}
            >
              本话题允许同类
            </Button>
            <Button
              size="sm"
              disabled={busy() || props.disabled || !coreConnected()}
              onPress={() => void act("approved", "Approve", "once")}
            >
              允许本次
            </Button>
          </If>
        </View>
      </View>
    </View>
  );
}

/**
 * Unified approval group card matching prototype `.decision-group`:
 * Indented 39px to align with reply prose left edge, 1px hairline border, 14px radius, zero shadow.
 */
export function PendingGatesGroup(props: {
  gates: HumanGate[];
  indented?: boolean;
  onOpenArtifact?: (name: string, ver?: number) => void;
}) {
  return (
    <If when={props.gates.length > 0}>
      <View
        testID="pending-gates"
        class={`overflow-hidden rounded-[14px] border border-input bg-background px-4 ${
          props.indented !== false ? "ml-[39px]" : ""
        }`}
      >
        <Each of={props.gates} key={(g) => g.id}>
          {(gate, i) => {
            const cmd = () => extractCommandInfo(gate());
            const versions = () => gate().metadata?.artifact_versions ?? {};
            const isPerm = () => gate().kind === "permission_approval";
            return (
              <View>
                <If when={i() > 0}>
                  <Separator />
                </If>
                <View class="gap-2.5 py-3.5">
                  <View class="gap-1">
                    <View class="flex-row items-center gap-2">
                      <Icon
                        name={isPerm() ? "triangle-alert" : "file"}
                        size="xs"
                        class={isPerm() ? "text-warning-foreground" : "text-muted-foreground"}
                      />
                      <Text class="flex-1 text-[14.5px] font-semibold text-foreground">
                        {gate().title}
                      </Text>
                    </View>
                    <If when={!!gate().summary.trim() && !isPerm()}>
                      <Text class="text-[13px] leading-relaxed text-muted-foreground">
                        {gate().summary}
                      </Text>
                    </If>
                  </View>

                  <If
                    when={isPerm()}
                    else={
                      <If when={gate().artifact_refs.length > 0}>
                        <View class="flex-row flex-wrap items-center gap-2">
                          <Each of={gate().artifact_refs} key={(r) => r}>
                            {(refName) => {
                              const v = () => versions()[refName()];
                              return (
                                <View
                                  role="button"
                                  accessibilityLabel={`查看文档 ${refName()}`}
                                  class="flex-row items-center gap-1.5 rounded-md py-0.5 hover:bg-accent"
                                  onPress={() => {
                                    if (props.onOpenArtifact) {
                                      props.onOpenArtifact(refName(), v());
                                    } else {
                                      rightTab.set("review");
                                      rightPaneOpen.set(true);
                                      void selectArtifact(gate().task_id, refName(), v(), true);
                                    }
                                  }}
                                >
                                  <Text class="text-[12.5px] font-medium text-foreground">
                                    {refName()}
                                  </Text>
                                  <If when={!!v()}>
                                    <Text class="text-xs text-muted-foreground">v{v()}</Text>
                                  </If>
                                  <Text class="text-xs text-muted-foreground">·</Text>
                                  <Text class="text-[12.5px] text-info-foreground">查看差异</Text>
                                  <Icon
                                    name="chevron-right"
                                    size="xs"
                                    class="text-info-foreground"
                                  />
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>
                    }
                  >
                    <View class="flex-row items-start gap-2 rounded-lg bg-muted px-2.5 py-2">
                      <Text class="font-mono text-xs text-muted-foreground">$</Text>
                      <View class="flex-1 gap-0.5">
                        <Text class="font-mono text-xs text-foreground">{cmd().command}</Text>
                        <If when={!!cmd().scope}>
                          <Text class="font-mono text-xs text-muted-foreground">
                            {cmd().scope}
                          </Text>
                        </If>
                      </View>
                    </View>
                  </If>

                  <GateDecisionBar
                    gate={gate()}
                    showExpand={!isPerm()}
                    onExpand={() => {
                      reviewModalGate.set(gate());
                      const firstArt = gate().artifact_refs[0];
                      if (firstArt) {
                        const v = versions()[firstArt];
                        void selectArtifact(gate().task_id, firstArt, v, true);
                      }
                    }}
                  />
                </View>
              </View>
            );
          }}
        </Each>
      </View>
    </If>
  );
}

/** Resolved approval collapses into a quiet indented trace record matching `.gate-record`. */
export function ResolvedGateRow(props: { gate: HumanGate }) {
  const open = signal(false);
  const info = () => gateDecisionSummary(props.gate);

  return (
    <View class="ml-[39px] border-b border-border/60 py-1.5">
      <View
        role="button"
        accessibilityLabel={`审批记录 ${props.gate.title}`}
        class="flex-row items-center gap-2"
        onPress={() => open.set(!open())}
      >
        <Icon
          name={props.gate.status === "approved" ? "check" : "info"}
          size="xs"
          class={info().tone}
        />
        <Text class="flex-1 truncate text-[13px] text-muted-foreground">{info().label}</Text>
        <If when={props.gate.artifact_refs.length > 0}>
          <Text class="text-xs text-muted-foreground">{props.gate.artifact_refs[0]}</Text>
        </If>
        <Icon
          name={open() ? "chevron-down" : "chevron-right"}
          size="xs"
          class="text-muted-foreground"
        />
      </View>
      <If when={open()}>
        <View class="ml-2 mt-1.5 gap-1 border-l border-border pl-3 pb-1">
          <If when={!!props.gate.summary}>
            <Text class="text-xs text-muted-foreground">{props.gate.summary}</Text>
          </If>
          <If when={!!props.gate.decision_comment}>
            <Text class="text-xs text-foreground">批注：{props.gate.decision_comment}</Text>
          </If>
        </View>
      </If>
    </View>
  );
}
