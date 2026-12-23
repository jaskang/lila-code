import { Clipboard, computed, signal, Text, View } from "nsh";
import { TextView, type TextViewCodeBlock, type TextViewCustomNode } from "nsh/base";
import { Button, Icon } from "nsh-longbridge";
import { selectResponder, spawnSubtaskFromMessage } from "../chat";
import {
  composerRevision,
  copyToClipboard,
  draftQuote,
  draftText,
  findQuery,
  focusMessageId,
  openChat,
  pending,
  rightPaneOpen,
  rightTab,
  roles,
  selectArtifact,
  tasks,
  workers,
} from "../store";
import type { AttachmentRef, HumanGate, MessageQuote, StreamEntry } from "../types";
import { SentAttachmentGallery } from "./Attachments";
import { ExecutionBlock } from "./ExecutionBlock";
import { PendingGatesGroup, ResolvedGateRow } from "./GateCard";
import { Avatar } from "./Members";

const inlineRefClass = "rounded bg-info/10 text-info-foreground";

function CodeBlockView(props: { block: TextViewCodeBlock }) {
  const copied = signal(false);
  const wrap = signal(false);

  return (
    <View class="overflow-hidden rounded-[10px] border border-border bg-code">
      <View class="flex-row items-center gap-1 border-b border-border px-3 py-1">
        <Text class="flex-1 truncate font-mono text-xs text-muted-foreground">
          {[props.block.language, props.block.meta].filter(Boolean).join(" · ") || "code"}
        </Text>
        <Button
          variant={wrap() ? "secondary" : "ghost"}
          size="xs"
          accessibilityLabel="切换自动换行"
          class="text-muted-foreground"
          onPress={() => wrap.set(!wrap())}
        >
          换行
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon="copy"
          accessibilityLabel="复制代码"
          class="text-muted-foreground"
          onPress={async () => {
            try {
              await Clipboard.writeText(props.block.code);
              copied.set(true);
              setTimeout(() => copied.set(false), 1600);
            } catch {
              // ignore
            }
          }}
        >
          {copied() ? "已复制" : "复制"}
        </Button>
      </View>
      <TextView
        selectable
        document={{ blocks: [{ type: "codeBlock", ...props.block }] }}
        classes={{
          codeBlock: "border-0 rounded-none bg-code",
          codeBlockCode: "font-mono text-xs text-code-foreground",
        }}
      />
    </View>
  );
}

function renderCustomInline(node: TextViewCustomNode) {
  return (
    <Text
      class={
        node.name === "skill" || node.name === "path"
          ? inlineRefClass + " font-mono"
          : inlineRefClass + " font-medium"
      }
    >
      {node.text}
    </Text>
  );
}

type MessageBlock =
  | { kind: "user"; id: string; turnIndex: number; entry: StreamEntry }
  | {
      kind: "assistant";
      id: string;
      workerId?: string;
      execution: StreamEntry[];
      prose: StreamEntry[];
      hasError: boolean;
    }
  | { kind: "task_card"; id: string; subtaskId: string; title: string; summary: string }
  | { kind: "context_cleared"; id: string };

export function buildMessageBlocks(entries: StreamEntry[]): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  let turnIndex = 0;

  let pendingExec: StreamEntry[] = [];
  let currentAssistant: Extract<MessageBlock, { kind: "assistant" }> | null = null;

  const flushAssistant = () => {
    if (currentAssistant) {
      blocks.push(currentAssistant);
      currentAssistant = null;
    } else if (pendingExec.length > 0) {
      blocks.push({
        kind: "assistant",
        id: `exec-${pendingExec[0].id}`,
        workerId: pendingExec[0].workerId,
        execution: pendingExec,
        prose: [],
        hasError: pendingExec.some((e) => Boolean(e.isError)),
      });
      pendingExec = [];
    }
  };

  for (const e of entries) {
    if (e.entryKind === "context_cleared") {
      flushAssistant();
      blocks.push({ kind: "context_cleared", id: e.id });
      continue;
    }
    if (e.entryKind === "task_card") {
      flushAssistant();
      const meta = e.metadata ?? {};
      blocks.push({
        kind: "task_card",
        id: e.id,
        subtaskId: String(meta.subtask_id ?? ""),
        title: String(meta.title ?? e.text),
        summary: String(meta.summary ?? ""),
      });
      continue;
    }
    if (e.role === "user") {
      flushAssistant();
      turnIndex += 1;
      blocks.push({ kind: "user", id: e.id, turnIndex, entry: e });
      continue;
    }
    if (e.isTool || e.isError) {
      if (currentAssistant && currentAssistant.prose.length === 0) {
        currentAssistant.execution.push(e);
        if (e.isError) currentAssistant.hasError = true;
      } else {
        flushAssistant();
        pendingExec.push(e);
      }
      continue;
    }
    if (!currentAssistant || currentAssistant.workerId !== e.workerId) {
      if (currentAssistant) blocks.push(currentAssistant);
      currentAssistant = {
        kind: "assistant",
        id: e.id,
        workerId: e.workerId,
        execution: pendingExec,
        prose: [e],
        hasError: pendingExec.some((x) => Boolean(x.isError)),
      };
      pendingExec = [];
    } else {
      currentAssistant.prose.push(e);
    }
  }
  flushAssistant();
  return blocks;
}

function UserMessageRow(props: {
  entry: StreamEntry;
  highlighted: boolean;
  onJumpQuote?: (msgId: string) => void;
}) {
  const expanded = signal(false);
  const meta = () =>
    (props.entry.metadata ?? {}) as {
      attachments?: AttachmentRef[];
      quote?: MessageQuote | null;
    };
  const atts = () => (Array.isArray(meta().attachments) ? meta().attachments! : []);
  const quote = () => meta().quote ?? null;
  const lines = () => props.entry.text.split("\n");
  const isLong = () => lines().length > 8 || props.entry.text.length > 480;
  const displayText = () =>
    !isLong() || expanded() ? props.entry.text : lines().slice(0, 8).join("\n").slice(0, 460) + "…";

  return (
    <View
      testID={`msg-${props.entry.id}`}
      class={`max-w-[82%] self-end items-end gap-1.5 ${
        props.highlighted ? "rounded-xl ring-2 ring-selection/50 p-1" : ""
      }`}
    >
      <SentAttachmentGallery items={atts()} />

      <If when={props.entry.text.trim().length > 0}>
        <View class="gap-1.5 rounded-[17px] bg-soft px-[15px] py-[9px]">
          <If when={Boolean(quote())}>
            <View
              role="button"
              accessibilityLabel="跳回引用原消息"
              class="border-l-2 border-foreground/25 pl-2"
              onPress={() => {
                if (quote()?.message_id) props.onJumpQuote?.(quote()!.message_id!);
              }}
            >
              <Text class="text-xs font-medium text-muted-foreground">{quote()?.author}</Text>
              <Text class="truncate text-xs text-muted-foreground">{quote()?.excerpt}</Text>
            </View>
          </If>
          <Text class="text-sm leading-relaxed text-foreground">{displayText()}</Text>
          <If when={isLong()}>
            <Button
              size="xs"
              variant="ghost"
              class="self-start px-0 text-xs text-muted-foreground"
              onPress={() => expanded.set(!expanded())}
            >
              {expanded() ? "收起 ↑" : "展开全文 ↓"}
            </Button>
          </If>
        </View>
      </If>

      <View class="flex-row items-center gap-0.5">
        <Button
          size="xs"
          variant="ghost"
          icon="copy"
          iconOnly
          accessibilityLabel="复制消息"
          iconClass="text-muted-foreground"
          onPress={() => void copyToClipboard(props.entry.text, "已复制消息")}
        />
        <Button
          size="xs"
          variant="ghost"
          accessibilityLabel="引用消息"
          labelClass="text-[12px] text-muted-foreground"
          onPress={() =>
            draftQuote.set({
              message_id: props.entry.id,
              author: "我",
              excerpt: props.entry.text.trim().slice(0, 140),
            })
          }
        >
          引用
        </Button>
      </View>
    </View>
  );
}

function AssistantMessageRow(props: {
  block: Extract<MessageBlock, { kind: "assistant" }>;
  isLast: boolean;
  running: boolean;
  findHit: boolean;
  onRerunTests: (cmd: string) => void;
}) {
  const selectedExcerpt = signal("");
  const worker = () => workers().find((w) => w.id === props.block.workerId);
  const authorName = () => worker()?.title ?? "Lila";
  const modelLabel = () => worker()?.model ?? "";
  const delegated = () =>
    props.block.workerId
      ? workers().filter((w) => w.parent_worker_id === props.block.workerId)
      : [];
  const fullMarkdown = () => props.block.prose.map((p) => p.text).join("\n\n");

  const otherRoles = computed(() => roles().filter((r) => r.name !== authorName()));

  return (
    <View class="flex-row items-start gap-[11px]">
      {/* 28px circular pastel robot avatar matching prototype .reply grid */}
      <Avatar name={authorName()} size="md" />
      <View class="flex-1 gap-2">
        <View class="h-7 flex-row items-center gap-2">
          <Text class="text-sm font-semibold text-foreground">{authorName()}</Text>
          <If when={!!modelLabel()}>
            <Text class="text-xs text-muted-foreground">{modelLabel()}</Text>
          </If>
        </View>

        <If when={props.block.execution.length > 0 || delegated().length > 0}>
          <ExecutionBlock
            id={props.block.id}
            entries={props.block.execution}
            delegated={delegated()}
            running={props.running && props.isLast}
            hasError={props.block.hasError}
            forceExpanded={props.findHit}
            onRerunTests={props.onRerunTests}
          />
        </If>

        <If when={fullMarkdown().trim().length > 0}>
          <TextView
            markdown={fullMarkdown()}
            selectable
            classes={{ paragraph: "text-sm leading-relaxed text-foreground" }}
            extensions={[
              { name: "mention", pattern: "@[\\w\\u4e00-\\u9fa5-]+" },
              { name: "skill", pattern: "/[a-z0-9-]+" },
              { name: "path", pattern: "[A-Za-z0-9_./-]+\\.[A-Za-z0-9]+:\\d+" },
            ]}
            renderCustom={renderCustomInline}
            renderCodeBlock={(block) => <CodeBlockView block={block} />}
            onSelectionChange={(e) => {
              selectedExcerpt.set(e.text?.trim() ?? "");
            }}
          />
        </If>

        <If when={selectedExcerpt().length > 0}>
          <View class="flex-row items-center gap-2 rounded-lg border border-border bg-panel px-2.5 py-1">
            <Button
              size="xs"
              variant="secondary"
              onPress={() => {
                draftQuote.set({
                  message_id: props.block.id,
                  author: authorName(),
                  excerpt: selectedExcerpt().slice(0, 180),
                });
                selectedExcerpt.set("");
              }}
            >
              引用选文
            </Button>
            <Text class="flex-1 truncate text-xs text-muted-foreground">{selectedExcerpt()}</Text>
            <Button
              size="xs"
              variant="ghost"
              icon="x"
              iconOnly
              accessibilityLabel="取消选文"
              onPress={() => selectedExcerpt.set("")}
            />
          </View>
        </If>

        <If when={fullMarkdown().trim().length > 0}>
          <View class="flex-row flex-wrap items-center gap-0.5 pt-0.5">
            <Button
              size="xs"
              variant="ghost"
              icon="copy"
              labelClass="text-[12px] text-muted-foreground"
              iconClass="text-muted-foreground"
              accessibilityLabel="复制回复"
              onPress={() => void copyToClipboard(fullMarkdown(), "已复制回复")}
            >
              复制
            </Button>
            <Button
              size="xs"
              variant="ghost"
              labelClass="text-[12px] text-muted-foreground"
              onPress={() =>
                draftQuote.set({
                  message_id: props.block.id,
                  author: authorName(),
                  excerpt: fullMarkdown().trim().slice(0, 160),
                })
              }
            >
              引用
            </Button>
            <Button
              size="xs"
              variant="ghost"
              icon="arrow-right"
              labelClass="text-[12px] text-muted-foreground"
              iconClass="text-muted-foreground"
              onPress={() => void spawnSubtaskFromMessage(fullMarkdown(), props.block.id)}
            >
              拆为任务
            </Button>
            <If when={otherRoles().length > 0}>
              <Button
                size="xs"
                variant="ghost"
                labelClass="text-[12px] text-muted-foreground"
                onPress={() => {
                  const target = otherRoles()[0];
                  draftQuote.set({
                    message_id: props.block.id,
                    author: authorName(),
                    excerpt: fullMarkdown().trim().slice(0, 160),
                  });
                  selectResponder(target.id, true);
                  draftText.set("请复核上述方案与改动，指出潜在风险与边界情况。");
                  composerRevision.set(composerRevision() + 1);
                }}
              >
                请他复核
              </Button>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}

export function MessageList(props: {
  entries: StreamEntry[];
  pendingGates: HumanGate[];
  resolvedGates: HumanGate[];
  running: boolean;
  onJumpToTurn?: (turnIndex: number) => void;
}) {
  const blocks = computed(() => buildMessageBlocks(props.entries));
  const query = computed(() => findQuery().trim().toLowerCase());

  const rerunTests = (cmd: string) => {
    draftText.set(`请重新运行测试并汇报结果：\`${cmd}\``);
    composerRevision.set(composerRevision() + 1);
  };

  return (
    <View class="gap-[18px]">
      <If when={props.resolvedGates.length > 0}>
        <View>
          <Each of={props.resolvedGates} key={(g) => g.id}>
            {(g) => <ResolvedGateRow gate={g()} />}
          </Each>
        </View>
      </If>

      <Each of={blocks()} key={(b) => b.id}>
        {(block, idx) => {
          const b = () => block();
          const isMatch = () => {
            const q = query();
            if (!q) return false;
            const cur = b();
            if (cur.kind === "user") return cur.entry.text.toLowerCase().includes(q);
            if (cur.kind === "assistant") {
              return (
                cur.prose.some((p) => p.text.toLowerCase().includes(q)) ||
                cur.execution.some(
                  (e) =>
                    e.text.toLowerCase().includes(q) ||
                    (e.toolDetail ?? "").toLowerCase().includes(q),
                )
              );
            }
            return false;
          };

          return (
            <View>
              <If when={b().kind === "context_cleared"}>
                <View class="flex-row items-center gap-3 py-1">
                  <View class="h-px flex-1 bg-border" />
                  <Text class="text-xs text-muted-foreground">上下文已清空</Text>
                  <View class="h-px flex-1 bg-border" />
                </View>
              </If>

              {/* Horizontal single-row task card matching prototype .task-thread-card */}
              <If when={b().kind === "task_card"}>
                {(() => {
                  const card = b() as Extract<MessageBlock, { kind: "task_card" }>;
                  const liveTask = () => tasks().find((t) => t.id === card.subtaskId);
                  const pendingCnt = () =>
                    pending().filter((g) => g.task_id === card.subtaskId).length;
                  return (
                    <View
                      role="button"
                      accessibilityLabel={`打开专项任务 ${card.title}`}
                      class="ml-[39px] flex-row items-center gap-2.5 rounded-xl border border-border bg-panel px-3 py-2.5 hover:bg-soft"
                      onPress={() => openChat(card.subtaskId)}
                    >
                      <View class="h-3.5 w-3.5 rounded-full border-[1.5px] border-info" />
                      <View class="flex-1 gap-0.5 overflow-hidden">
                        <Text class="truncate text-[13.5px] font-semibold text-foreground">
                          {card.title}
                        </Text>
                        <If when={!!card.summary}>
                          <Text class="truncate text-xs text-muted-foreground">
                            {card.summary}
                          </Text>
                        </If>
                      </View>
                      <Text
                        class={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                          pendingCnt() > 0
                            ? "bg-warning/15 text-warning-foreground"
                            : "bg-soft text-muted-foreground"
                        }`}
                      >
                        {liveTask()?.status === "archived"
                          ? "已归档"
                          : pendingCnt() > 0
                            ? `${pendingCnt()} 待确认`
                            : "进行中"}
                      </Text>
                      <Icon name="chevron-right" size="xs" class="text-muted-foreground" />
                    </View>
                  );
                })()}
              </If>

              <If when={b().kind === "user"}>
                <UserMessageRow
                  entry={(b() as Extract<MessageBlock, { kind: "user" }>).entry}
                  highlighted={focusMessageId() === b().id || isMatch()}
                  onJumpQuote={(msgId) => focusMessageId.set(msgId)}
                />
              </If>

              <If when={b().kind === "assistant"}>
                <AssistantMessageRow
                  block={b() as Extract<MessageBlock, { kind: "assistant" }>}
                  isLast={idx() === blocks().length - 1}
                  running={props.running}
                  findHit={isMatch()}
                  onRerunTests={rerunTests}
                />
              </If>
            </View>
          );
        }}
      </Each>

      {/* Pending approvals indented 39px to align with reply prose */}
      <PendingGatesGroup
        gates={props.pendingGates}
        indented={true}
        onOpenArtifact={(name, ver) => {
          const tid = props.pendingGates[0]?.task_id;
          if (tid) {
            rightTab.set("review");
            rightPaneOpen.set(true);
            void selectArtifact(tid, name, ver, true);
          }
        }}
      />
    </View>
  );
}
