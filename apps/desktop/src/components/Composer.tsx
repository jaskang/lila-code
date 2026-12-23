import { cleanup, computed, effect, Picker, Scroll, signal, Text, View } from "nsh";
import {
  createRichEditor,
  insertText,
  replaceSuggestion,
  RichEditor,
  RichEditorPlugin,
  starterKit,
  starterSchema,
  suggestion,
  withMention,
} from "nsh/base";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Icon,
  Popover,
  Progress,
  Separator,
  Spinner,
} from "nsh-longbridge";
import {
  accessLabel,
  activeResponder,
  addReference,
  busy,
  cancelQueuedItem,
  clearCurrentContext,
  compactCurrentContext,
  describeRoleModel,
  effectiveAccess,
  failure,
  job,
  modelFor,
  removeReference,
  retryFailed,
  selectResponder,
  sending,
  sendQueuedItem,
  setSkillChoice,
  stop,
  submit,
} from "../chat";
import {
  activeProject,
  artifacts,
  attachedSkill,
  composerRevision,
  contextUsage,
  coreConnected,
  currentQueue,
  dialog,
  draftAttachments,
  draftQuote,
  draftReferences,
  draftText,
  gitDiff,
  localAgentsLoading,
  modelFamilies,
  openSettings,
  roles,
  selectedAccessLevel,
  skills,
  taskFiles,
} from "../store";
import type { AccessLevel } from "../types";
import { DraftAttachmentRow, fileToDraftAttachment, uint8ToBase64 } from "./Attachments";
import { Avatar } from "./Members";

type CandidateItem =
  | { kind: "role"; id: string; label: string; detail: string }
  | { kind: "diff"; id: string; label: string; detail: string }
  | { kind: "artifact"; id: string; label: string; detail: string }
  | { kind: "file"; id: string; label: string; detail: string }
  | { kind: "skill"; id: string; label: string; detail: string };

const referenceAtomClass = "rounded bg-info/10 text-info-foreground";

const repoPrompts = [
  {
    title: "理解仓库",
    prompt: "请先调研当前仓库的目录结构、核心模块与数据流，并把结论整理成清晰的架构说明。",
  },
  {
    title: "审查改动",
    prompt: "请审查当前工作区的代码改动，按严重级别列出潜在 Bug、安全隐患与改进建议。",
  },
];
const blankPrompts = [{ title: "梳理目标与下一步", prompt: "帮我梳理项目目标，并制定下一步计划。" }];

function parseChangedFiles(statusShort?: string): string[] {
  if (!statusShort) return [];
  return statusShort
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.replace(/^[A-Z?]{1,2}\s+/, "").trim())
    .filter(Boolean);
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function shortAccessLabel(level: AccessLevel): string {
  if (level === "read-only") return "只读";
  if (level === "full") return "完全权限";
  return "可写";
}

export function Composer(props: { empty: boolean }) {
  const expanded = signal(false);
  const queueOpen = signal(false);
  const editorHeight = signal(44);
  const activeSuggestion = signal<{ kind: "mention" | "skill"; query: string } | null>(null);
  const candidateIndex = signal(0);
  const createdUrls = new Set<string>();

  cleanup(() => {
    createdUrls.forEach((u) => URL.revokeObjectURL(u));
  });

  const candidates = computed<CandidateItem[]>(() => {
    const sug = activeSuggestion();
    if (!sug) return [];
    const q = sug.query.toLowerCase();

    if (sug.kind === "skill") {
      return skills()
        .filter(
          (s) =>
            !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
        )
        .slice(0, 12)
        .map((s) => ({
          kind: "skill",
          id: s.name,
          label: s.name,
          detail: s.description,
        }));
    }

    const out: CandidateItem[] = [];
    for (const r of roles()) {
      if (!q || r.name.toLowerCase().includes(q) || r.prompt.toLowerCase().includes(q)) {
        out.push({
          kind: "role",
          id: r.id,
          label: r.name,
          detail: describeRoleModel(r),
        });
      }
    }
    for (const f of parseChangedFiles(gitDiff()?.status_short).slice(0, 8)) {
      if (!q || f.toLowerCase().includes(q)) {
        out.push({ kind: "diff", id: f, label: f, detail: "改动文件" });
      }
    }
    for (const a of artifacts().slice(0, 8)) {
      if (!q || a.name.toLowerCase().includes(q)) {
        out.push({ kind: "artifact", id: a.name, label: a.name, detail: `文档 v${a.latest_version}` });
      }
    }
    for (const tf of taskFiles().slice(0, 12)) {
      if (!q || tf.path.toLowerCase().includes(q) || tf.name.toLowerCase().includes(q)) {
        if (!out.some((x) => x.label === tf.path)) {
          out.push({ kind: "file", id: tf.path, label: tf.path, detail: tf.dir || "仓库文件" });
        }
      }
    }
    return out.slice(0, 14);
  });

  let syncingFromStore = false;

  const keys = new RichEditorPlugin("lila-composer").captureKeys(
    ["Enter", "ArrowDown", "ArrowUp", "Tab", "Escape"],
    (key) => {
      if (editor.composing) return false;
      const list = candidates();
      if (list.length > 0) {
        if (key === "Escape") {
          activeSuggestion.set(null);
          return true;
        }
        if (key === "Enter" || key === "Tab") {
          const picked = list[candidateIndex()];
          if (picked) applyCandidate(picked);
          return true;
        }
        if (key === "ArrowDown" || key === "ArrowUp") {
          const next = (candidateIndex() + (key === "ArrowUp" ? -1 : 1) + list.length) % list.length;
          candidateIndex.set(next);
          return true;
        }
      }
      if (key === "Escape" && expanded()) {
        expanded.set(false);
        return true;
      }
      if (key === "Enter") {
        void submit();
        return true;
      }
      return false;
    },
  );
  keys.capturing = true;

  const editor = createRichEditor({
    schema: withMention(withMention(starterSchema()), { name: "skill", char: "/" }),
    plugins: [
      keys,
      suggestion({ key: "mention", char: "@", anyPrefix: true }),
      suggestion({ key: "skill", char: "/", anyPrefix: true }),
      starterKit(),
    ],
  });

  function applyCandidate(item: CandidateItem) {
    if (item.kind === "skill") {
      setSkillChoice(item.id, true);
      editor.run(
        replaceSuggestion({ type: "skill", attrs: { id: item.id, label: item.label } }, "skill"),
      );
    } else if (item.kind === "role") {
      selectResponder(item.id, true);
      editor.run(
        replaceSuggestion(
          { type: "mention", attrs: { id: item.id, label: item.label } },
          "mention",
        ),
      );
    } else {
      addReference(item.label);
      editor.run(
        replaceSuggestion(
          { type: "mention", attrs: { id: item.id, label: item.label } },
          "mention",
        ),
      );
    }
    activeSuggestion.set(null);
    editor.focus();
  }

  cleanup(
    editor.on("revision", () => {
      if (!syncingFromStore) {
        draftText.set(editor.getText());
      }
      const skillSug = editor.suggestion("skill");
      const mentionSug = editor.suggestion("mention");
      if (skillSug?.active) {
        activeSuggestion.set({ kind: "skill", query: skillSug.query ?? "" });
      } else if (mentionSug?.active) {
        activeSuggestion.set({ kind: "mention", query: mentionSug.query ?? "" });
      } else {
        activeSuggestion.set(null);
      }
      candidateIndex.set(0);
    }),
  );

  effect(() => {
    composerRevision();
    const target = draftText();
    if (editor.getText() !== target) {
      syncingFromStore = true;
      editor.setContent(target, "text");
      syncingFromStore = false;
    }
  });

  async function attachFiles(
    items: Array<{ name: string; file: File | null }>,
    uris: string[] = [],
  ) {
    const next = [...draftAttachments()];
    for (const item of items) {
      const built = await fileToDraftAttachment(item.name, item.file);
      if (built.previewUrl) createdUrls.add(built.previewUrl);
      next.push(built);
    }
    for (const uri of uris) {
      const name = decodeURIComponent(uri.split("/").pop() || uri);
      next.push({ name, mime: "application/octet-stream", size: 0, isImage: false });
    }
    draftAttachments.set(next);
  }

  function removeAttachment(idx: number) {
    const list = draftAttachments();
    const target = list[idx];
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
      createdUrls.delete(target.previewUrl);
    }
    draftAttachments.set(list.filter((_, i) => i !== idx));
  }

  const responder = computed(() => activeResponder());
  const missingModel = computed(() => !modelFor(responder()));
  const canSend = computed(
    () =>
      coreConnected() &&
      !sending() &&
      !missingModel() &&
      (draftText().trim().length > 0 || draftAttachments().length > 0),
  );
  const effAccess = computed(() => effectiveAccess(selectedAccessLevel(), responder()));
  const accessCapped = computed(() => effAccess() !== selectedAccessLevel());

  const ctxPct = computed(() => {
    const c = contextUsage();
    return c ? Math.round(c.ratio * 100) : 0;
  });

  function chooseAccess(level: AccessLevel) {
    if (level === "full" && selectedAccessLevel() !== "full") {
      dialog("fullAccessConfirm");
      return;
    }
    selectedAccessLevel.set(level);
  }

  return (
    <View class="mx-auto w-full max-w-[840px] gap-2 px-7 pb-5 pt-2.5">
      {/* Centered empty hero matching prototype #empty-hero */}
      <If when={props.empty && Boolean(activeProject())}>
        <View class="mb-2 items-center gap-1">
          <Text class="text-lg font-semibold text-foreground">{activeProject()?.name}</Text>
          <Text class="text-[13px] text-muted-foreground">
            {activeProject()?.is_git_repo
              ? "直接在此讨论或改动代码，需要并行推进时可将任意回复拆为专项任务"
              : "直接开始对话，梳理目标、起草文档或拆分专项任务"}
          </Text>
        </View>
      </If>

      {/* Failure recovery banner */}
      <If when={!!failure()}>
        <View class="flex-row items-center gap-2 rounded-xl border border-input bg-background px-3.5 py-2">
          <Icon name="triangle-alert" size="xs" class="text-destructive-foreground" />
          <Text class="flex-1 truncate text-[13px] text-destructive-foreground">{failure()}</Text>
          <Button variant="outline" size="xs" onPress={retryFailed}>
            重试当前
          </Button>
        </View>
      </If>

      {/* Running status strip matching prototype #relay-strip */}
      <If when={busy()}>
        <View class="flex-row items-center gap-2 px-1">
          <Spinner size="xs" />
          <Text class="flex-1 truncate text-[12.5px] text-muted-foreground">
            {job()?.names[0] ? `${job()!.names[0]} 执行中` : "正在生成回复…"}
          </Text>
          <Button variant="ghost" size="xs" onPress={() => void stop()}>
            停止本轮
          </Button>
        </View>
      </If>

      {/* Queued follow-up messages */}
      <If when={currentQueue().length > 0}>
        <View class="rounded-xl border border-border bg-panel px-3 py-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <View
              role="button"
              class="flex-1 flex-row items-center gap-1.5"
              accessibilityLabel="展开待发送队列"
              onPress={() => queueOpen.set(!queueOpen())}
            >
              <Icon
                name={queueOpen() ? "chevron-down" : "chevron-right"}
                size="xs"
                class="text-muted-foreground"
              />
              <Text class="text-xs font-medium text-foreground">
                待发送 {currentQueue().length} 条
              </Text>
              <Text class="text-xs text-muted-foreground">
                {busy() ? "本轮结束后依次发送" : "任务已停止，可手动发送或取消"}
              </Text>
            </View>
          </View>
          <If when={queueOpen()}>
            <View class="mt-2 gap-1.5 border-t border-border pt-2">
              <Each of={currentQueue()} key={(q) => q.id}>
                {(item, i) => (
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs text-muted-foreground">{i() + 1}</Text>
                    <Text class="flex-1 truncate text-xs text-foreground">{item().text}</Text>
                    <If when={!busy()}>
                      <Button
                        size="xs"
                        variant="outline"
                        onPress={() => void sendQueuedItem(item().id)}
                      >
                        发送
                      </Button>
                    </If>
                    <Button
                      size="xs"
                      variant="ghost"
                      icon="x"
                      iconOnly
                      accessibilityLabel="取消排队消息"
                      onPress={() => void cancelQueuedItem(item().id)}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>

      {/* Main Composer Card matching prototype #composer (16px radius, subtle border & shadow) */}
      <View
        testID="composer"
        class={`gap-1.5 rounded-2xl border bg-input-background px-3 pb-2.5 pt-2.5 shadow-xs ${
          busy() ? "border-info/45" : "border-input"
        }`}
        onFileDrop={(e) => void attachFiles(e.files, e.uris)}
      >
        {/* Quote bar */}
        <If when={Boolean(draftQuote())}>
          <View class="flex-row items-center gap-2 rounded-lg bg-soft px-2.5 py-1.5">
            <Text class="text-xs font-medium text-foreground">{draftQuote()?.author}</Text>
            <Text class="flex-1 truncate text-xs text-muted-foreground">{draftQuote()?.excerpt}</Text>
            <Button
              size="xs"
              variant="ghost"
              iconOnly
              icon="x"
              accessibilityLabel="取消引用"
              onPress={() => draftQuote.set(null)}
            />
          </View>
        </If>

        {/* Draft attachments */}
        <DraftAttachmentRow items={draftAttachments()} onRemove={removeAttachment} />

        {/* Active skill & file reference pills */}
        <If when={Boolean(attachedSkill()) || draftReferences().length > 0}>
          <View class="flex-row flex-wrap items-center gap-1">
            <If when={Boolean(attachedSkill())}>
              <Button
                size="xs"
                variant="secondary"
                iconEnd="x"
                accessibilityLabel={`移除技能 ${attachedSkill()}`}
                onPress={() => setSkillChoice(null)}
              >
                /{attachedSkill()}
              </Button>
            </If>
            <Each of={draftReferences()} key={(r) => r}>
              {(refName) => (
                <Button
                  size="xs"
                  variant="secondary"
                  iconEnd="x"
                  accessibilityLabel={`移除引用 ${refName()}`}
                  onPress={() => removeReference(refName())}
                >
                  @{refName()}
                </Button>
              )}
            </Each>
          </View>
        </If>

        {/* RichEditor + corner expand button */}
        <View class="flex-row items-start gap-1">
          <View class="flex-1">
            <RichEditor
              editor={editor}
              testID="draft"
              accessibilityLabel="消息"
              style={{ height: expanded() ? 220 : editorHeight() }}
              onPasteFiles={({ paste }) => {
                const next = [...draftAttachments()];
                for (const f of paste.files) {
                  const dataBase64 = uint8ToBase64(f.data);
                  const isImage = f.mime.startsWith("image/");
                  const blob = new Blob([f.data], { type: f.mime });
                  const previewUrl = isImage ? URL.createObjectURL(blob) : undefined;
                  if (previewUrl) createdUrls.add(previewUrl);
                  next.push({
                    name: f.name,
                    mime: f.mime,
                    size: f.data.length,
                    isImage,
                    previewUrl,
                    dataBase64,
                  });
                }
                draftAttachments.set(next);
              }}
              onContentSizeChange={({ contentSize }) =>
                editorHeight.set(Math.max(44, Math.min(128, Math.ceil(contentSize.height))))
              }
              classes={{
                content: "text-sm text-foreground",
                nodes: {
                  mention: referenceAtomClass + " font-medium",
                  skill: referenceAtomClass + " font-mono",
                },
              }}
              autoFocus
              placeholder={
                !coreConnected()
                  ? "本地服务已断连，草稿已保留…"
                  : "输入消息… @ 切换角色或引用文件，/ 调用技能"
              }
            />
          </View>
          <If when={editorHeight() > 64 || expanded()}>
            <Button
              size="xs"
              variant="ghost"
              iconOnly
              icon={expanded() ? "chevron-down" : "chevron-up"}
              accessibilityLabel={expanded() ? "收起输入框" : "展开输入框"}
              class="text-muted-foreground"
              onPress={() => expanded.set(!expanded())}
            />
          </If>
        </View>

        {/* Bottom tools bar matching prototype .tools */}
        <View class="flex-row flex-wrap items-center gap-0.5 pt-0.5">
          <Button
            size="xs"
            variant="ghost"
            iconOnly
            icon="upload"
            accessibilityLabel="添加附件"
            class="text-muted-foreground"
            onPress={async () => {
              const picked = await Picker.pickFiles({ multiple: true }).catch(() => []);
              if (picked.length) await attachFiles(picked);
            }}
          />
          <Button
            size="xs"
            variant="ghost"
            accessibilityLabel="切换角色或引用文件"
            class="px-1.5 text-muted-foreground"
            onPress={() => {
              editor.run(insertText("@"));
              editor.focus();
            }}
          >
            @
          </Button>
          <Button
            size="xs"
            variant="ghost"
            accessibilityLabel="选择技能"
            class="px-1.5 text-muted-foreground"
            onPress={() => {
              editor.run(insertText("/"));
              editor.focus();
            }}
          >
            /
          </Button>

          {/* Compact Responder Chip with mini robot avatar */}
          <DropdownMenu
            placement="top"
            align="start"
            trigger={
              <View
                role="button"
                accessibilityLabel="当前响应者"
                class="ml-0.5 flex-row items-center gap-1.5 rounded-[7px] bg-muted px-2 py-1 hover:bg-accent"
              >
                <Avatar name={responder()?.name ?? "Lila"} size="xs" />
                <Text class="text-xs font-medium text-foreground">
                  {responder()?.name ?? "Lila"}
                </Text>
                <Text class="max-w-[240px] truncate text-[11.5px] text-muted-foreground">
                  {describeRoleModel(responder())}
                </Text>
              </View>
            }
          >
            <DropdownMenuLabel>本轮响应角色（单响应者）</DropdownMenuLabel>
            <Each of={roles()} key={(r) => r.id}>
              {(r) => (
                <DropdownMenuItem onSelect={() => selectResponder(r().id, true)}>
                  {`${r().name}${r().lead ? "（默认）" : ""} · ${describeRoleModel(r())}`}
                </DropdownMenuItem>
              )}
            </Each>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => openSettings("roles")}>管理角色…</DropdownMenuItem>
          </DropdownMenu>

          <View class="flex-1" />

          {/* Compact Context indicator */}
          <Popover
            placement="top"
            align="end"
            trigger={
              <Button
                size="xs"
                variant="ghost"
                accessibilityLabel="上下文占用"
                class={ctxPct() >= 80 ? "text-warning-foreground" : "text-muted-foreground"}
              >
                <View class="flex-row items-center gap-1">
                  <View
                    class={`h-2.5 w-2.5 rounded-full border-[1.5px] ${
                      ctxPct() >= 80 ? "border-warning" : "border-muted-foreground/60"
                    }`}
                  />
                  <Text class="text-xs text-muted-foreground">{ctxPct()}%</Text>
                </View>
              </Button>
            }
          >
            <View class="w-[244px] gap-2.5 p-1">
              <View class="flex-row items-center justify-between">
                <Text class="text-xs font-medium text-foreground">主对话上下文估算</Text>
                <Text class="font-mono text-xs text-muted-foreground">{ctxPct()}%</Text>
              </View>
              <Progress value={ctxPct()} trackClass="h-1.5" />
              <Text class="text-xs text-muted-foreground">
                {`${formatTokenCount(contextUsage()?.used_tokens ?? 0)} / ${formatTokenCount(contextUsage()?.max_tokens ?? 200000)} tokens`}
              </Text>
              <Separator />
              <View class="flex-row items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  class="flex-1"
                  disabled={busy()}
                  onPress={() => void compactCurrentContext()}
                >
                  压缩上下文
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  class="flex-1"
                  disabled={busy()}
                  onPress={() => void clearCurrentContext()}
                >
                  清空上下文
                </Button>
              </View>
            </View>
          </Popover>

          {/* Compact Turn Access Cap */}
          <DropdownMenu
            placement="top"
            align="end"
            trigger={
              <Button
                size="xs"
                variant="ghost"
                iconEnd="chevrons-up-down"
                accessibilityLabel="本轮权限上限"
                class={
                  selectedAccessLevel() === "full"
                    ? "bg-warning/15 text-warning-foreground"
                    : "text-muted-foreground"
                }
              >
                {accessCapped()
                  ? `${shortAccessLabel(effAccess())}（受限）`
                  : shortAccessLabel(selectedAccessLevel())}
              </Button>
            }
          >
            <DropdownMenuLabel>本轮权限上限（与角色上限取较严）</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => chooseAccess("read-only")}>只读</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => chooseAccess("workspace")}>工作区可写</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => chooseAccess("full")}>完全权限…</DropdownMenuItem>
          </DropdownMenu>

          {/* Model missing CTA or circular solid Send / Steer */}
          <If
            when={!missingModel()}
            else={
              <Button
                size="xs"
                loading={localAgentsLoading()}
                icon="settings"
                class="ml-1"
                onPress={() => openSettings("models")}
              >
                配置模型
              </Button>
            }
          >
            <If
              when={!busy()}
              else={
                <View class="ml-1 flex-row items-center gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canSend()}
                    onPress={() => void submit("steer")}
                  >
                    立即补充
                  </Button>
                  <Button
                    size="xs"
                    disabled={!canSend()}
                    onPress={() => void submit("enqueue")}
                  >
                    稍后发送
                  </Button>
                </View>
              }
            >
              <Button
                iconOnly
                class="ml-1 h-[30px] w-[30px] rounded-full"
                icon="arrow-right"
                style={{ transform: [{ rotate: "-90deg" }] }}
                size="sm"
                accessibilityLabel="发送"
                disabled={!canSend()}
                onPress={() => void submit("send")}
              />
            </If>
          </If>
        </View>
      </View>

      {/* External @ / / candidate popover */}
      <If when={candidates().length > 0}>
        <View
          testID="candidates"
          class="absolute bottom-full left-7 mb-1 w-[340px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
        >
          <Text class="px-2 py-1 text-xs font-medium text-muted-foreground">
            {activeSuggestion()?.kind === "skill" ? "选择编排技能" : "角色、文件与文档"}
          </Text>
          <Scroll class="max-h-[220px]">
            <Each of={candidates()} key={(c) => `${c.kind}:${c.id}`}>
              {(item, i) => (
                <View
                  role="button"
                  accessibilityLabel={`选择 ${item().label}`}
                  onMouseEnter={() => candidateIndex.set(i())}
                  onPress={() => applyCandidate(item())}
                  class={`flex-row items-center gap-2 rounded-lg px-2 py-1.5 ${
                    candidateIndex() === i() ? "bg-muted" : ""
                  }`}
                >
                  <If when={item().kind === "role"}>
                    <Avatar name={item().label} size="xs" />
                  </If>
                  <If when={item().kind !== "role"}>
                    <Icon
                      name={item().kind === "skill" ? "tag" : "file"}
                      size="xs"
                      class="text-muted-foreground"
                    />
                  </If>
                  <Text class="truncate text-[13px] text-foreground">
                    {(item().kind === "skill" ? "/" : item().kind === "role" ? "@" : "") +
                      item().label}
                  </Text>
                  <Text class="flex-1 truncate text-right text-xs text-muted-foreground">
                    {item().detail}
                  </Text>
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      </If>

      {/* Bordered subtle starter prompt pills matching prototype #prompts */}
      <If when={props.empty && !draftText() && !attachedSkill() && modelFamilies().length > 0}>
        <View class="mt-2 flex-row flex-wrap items-center justify-center gap-2">
          <Each
            of={activeProject()?.is_git_repo ? repoPrompts : blankPrompts}
            key={(item) => item.title}
          >
            {(item) => (
              <View
                role="button"
                accessibilityLabel={item().title}
                class="rounded-full border border-border bg-panel px-3 py-1.5 hover:bg-soft"
                onPress={() => {
                  draftText.set(item().prompt);
                  composerRevision.set(composerRevision() + 1);
                  editor.focus();
                }}
              >
                <Text class="text-[12.5px] text-muted-foreground">{item().title}</Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
