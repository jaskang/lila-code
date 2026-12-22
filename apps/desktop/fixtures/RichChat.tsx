// Isolated NSH rendering probe. No store, Core, network or real message delivery.
import "../assets/fonts/Inter.ttf";
import "../assets/fonts/GeistMono.ttf";
import {
  cleanup,
  Clipboard,
  computed,
  Image,
  Picker,
  mount,
  signal,
  Scroll,
  Text,
  View,
  type ScrollRef,
} from "nsh";
import {
  createRichEditor,
  insertText,
  replaceSuggestion,
  RichEditor,
  RichEditorPlugin,
  starterKit,
  starterSchema,
  suggestion,
  TextView,
  withMention,
  type TextViewCodeBlock,
  type TextViewDocument,
  type TextViewInline,
  type TextViewCustomNode,
  type RichNodeJSON,
} from "nsh/base";
import { Button } from "nsh-longbridge";
import { Pane } from "../src/components/Surfaces";

const answer = [
  "已复现。生成回复时，**停止按钮**依赖草稿内容，导致用户输入后无法停止当前任务。",
  "",
  "- 请 @审查员 复核 `Composer.tsx:88` 的状态判断。",
  "- 保留草稿，按 **Shift + Enter** 换行。",
  "",
  "| 场景 | 期望 | 结果 |",
  "| --- | --- | --- |",
  "| 空草稿 | 停止 | 通过 |",
  "| 已输入文字 | 停止和插话 | 待修复 |",
  "",
  "```typescript apps/desktop/src/components/Composer.tsx",
  "const showStop = running;",
  "const canSteer = running && draft.trim().length > 0;",
  "```",
].join("\n");

const choices = {
  mention: ["Lila", "工程师", "审查员"],
  skill: ["dual-model-arch-flow", "cross-model-review", "desktop-ui-polish"],
};
type Kind = keyof typeof choices;
const prefix = { mention: "@", skill: "/" };
const reference = "rounded bg-info/10 text-info-foreground";
function inline(node: TextViewCustomNode) {
  return (
    <Text class={node.name === "skill" ? reference + " font-mono" : reference + " font-medium"}>
      {node.text}
    </Text>
  );
}

// Preserve the original atoms. A pasted string like "@工程师" stays plain text.
function sentDocument(doc: RichNodeJSON): TextViewDocument {
  const content: TextViewInline[] = [];
  function append(node: RichNodeJSON) {
    if (node.type === "mention" || node.type === "skill") {
      content.push({
        type: "custom",
        name: node.type,
        text: prefix[node.type] + node.attrs?.label,
        attributes: { id: String(node.attrs?.id) },
      });
    } else if (node.text) content.push({ type: "text", text: node.text });
    else if (node.type === "hard_break" || node.type === "hardBreak")
      content.push({ type: "break" });
    else node.content?.forEach(append);
  }
  doc.content?.forEach((block, i) => {
    if (i) content.push({ type: "break" });
    append(block);
  });
  return { blocks: [{ type: "paragraph", content }] };
}

// Keep TextView's syntax colors and horizontal scroll inside the prototype's code header.
function Code(props: { block: TextViewCodeBlock }) {
  const label = signal("复制");
  return (
    <View class="overflow-hidden rounded-lg border border-border bg-code">
      <View class="flex-row items-center border-b border-border px-3 py-1">
        <Text class="flex-1 truncate font-mono text-xs text-muted-foreground">
          {[props.block.language, props.block.meta].filter(Boolean).join(" · ")}
        </Text>
        <Button
          variant="ghost"
          size="xs"
          icon="copy"
          accessibilityLabel="复制代码"
          onPress={async () => {
            try {
              await Clipboard.writeText(props.block.code);
              label.set("已复制");
            } catch {
              label.set("复制失败");
            }
          }}
        >
          {label()}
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

type Attachment = { name: string; src?: string };
function AttachmentRow(props: { items: Attachment[]; remove?: (i: number) => void }) {
  return (
    <View class="flex-row flex-wrap items-center gap-2">
      <Each of={props.items} key="index">
        {(file, i) => (
          <View class="flex-row items-center gap-1 overflow-hidden rounded-lg border border-border">
            <If
              when={!!file().src}
              else={<Text class="max-w-[180px] truncate px-2 py-2 text-xs">{file().name}</Text>}
            >
              <Image class="h-14 w-20" src={file().src} accessibilityLabel={file().name} />
            </If>
            <If when={!!props.remove}>
              <Button
                size="xs"
                variant="ghost"
                icon="x"
                iconOnly
                accessibilityLabel={"移除 " + file().name}
                onPress={() => props.remove?.(i())}
              />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

function RichChat() {
  const sent = signal<{ body: TextViewDocument | null; files: Attachment[] }[]>([]);
  const files = signal<Attachment[]>([]);
  const urls = new Set<string>();
  cleanup(() => urls.forEach((url) => URL.revokeObjectURL(url)));
  // AppKit drops deliver file URLs. Only show names here, without opening the paths.
  function attach(items: { name: string; file: File | null }[], uris: string[] = []) {
    const paths = uris.map((uri) => ({ name: decodeURIComponent(uri.split("/").pop() || uri) }));
    files.set([
      ...files(),
      ...items.map(({ name, file }) => {
        const src = file?.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
        if (src) urls.add(src);
        return { name, src };
      }),
      ...paths,
    ]);
  }
  function remove(i: number) {
    const { src } = files()[i];
    if (src) {
      URL.revokeObjectURL(src);
      urls.delete(src);
    }
    files.set(files().filter((_, j) => i !== j));
  }
  const selectedText = signal("");
  const ready = signal(false);
  const height = signal(44);
  const active = signal<{ kind: Kind; query: string } | null>(null);
  const index = signal(0);
  const options = computed(() => {
    const m = active();
    return m ? choices[m.kind].filter((label) => label.toLowerCase().includes(m.query)) : [];
  });
  let scroll: ScrollRef | undefined;
  const keys = new RichEditorPlugin("chat").captureKeys(
    ["Enter", "ArrowDown", "ArrowUp", "Tab"],
    (key) => {
      if (editor.composing) return false;
      const count = options().length;
      if (count) {
        if (key === "Enter" || key === "Tab") pick(options()[index()]);
        else index.set((index() + (key === "ArrowUp" ? -1 : 1) + count) % count);
      } else if (key === "Enter") send();
      else return false;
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
  cleanup(
    editor.on("revision", () => {
      ready.set(!!editor.getText().trim());
      const kind = editor.suggestion("skill")?.active ? "skill" : "mention";
      const match = editor.suggestion(kind);
      active.set(match?.active ? { kind, query: match.query?.toLowerCase() ?? "" } : null);
      index.set(0);
    }),
  );
  function pick(label: string) {
    const kind = active()?.kind;
    if (!kind) return;
    editor.run(replaceSuggestion({ type: kind, attrs: { id: label, label } }, kind));
    editor.focus();
  }
  function insert(text: string) {
    editor.run(insertText(text));
    editor.focus();
  }
  function send() {
    if ((!ready() && !files().length) || editor.composing) return;
    sent.set([...sent(), { body: ready() ? sentDocument(editor.doc) : null, files: files() }]);
    files.set([]);
    editor.setContent("", "text");
    editor.focus();
    scroll?.scrollToEnd({ animated: false });
  }
  return (
    <View class="flex-1 bg-panel p-2 font-sans text-foreground">
      <Pane>
        <Scroll
          class="flex-1"
          ref={(r) => {
            scroll = r;
          }}
        >
          <View class="mx-auto w-full max-w-[810px] gap-4 px-6 py-5">
            <View class="self-end rounded-2xl bg-muted px-4 py-2">
              <Text class="text-sm">请检查生成回复时的输入框状态，并给出修改建议。</Text>
            </View>
            <View class="flex-row items-start gap-3">
              <View class="h-7 w-7 items-center justify-center rounded-full bg-avatar-teal/15">
                <Text class="text-sm font-semibold text-avatar-teal">工</Text>
              </View>
              <View class="flex-1 gap-2">
                <View class="h-7 flex-row items-center gap-2">
                  <Text class="text-sm font-semibold">工程师</Text>
                  <Text class="text-xs text-muted-foreground">GPT-5.4 · 高</Text>
                </View>
                <TextView
                  testID="answer"
                  markdown={answer}
                  selectable
                  classes={{ paragraph: "text-sm text-foreground" }}
                  extensions={[{ name: "mention", pattern: "@审查员" }]}
                  renderCustom={inline}
                  renderCodeBlock={(block) => <Code block={block} />}
                  onSelectionChange={(e) => {
                    if (e.text) selectedText.set(e.text);
                  }}
                />
                <If when={!!selectedText()}>
                  <View class="flex-row items-center">
                    <Button
                      size="xs"
                      variant="ghost"
                      onPress={() => {
                        insert("「" + selectedText() + "」");
                        selectedText.set("");
                      }}
                    >
                      引用选文
                    </Button>
                    <Text class="flex-1 truncate text-xs text-muted-foreground">
                      {selectedText()}
                    </Text>
                    <Button
                      size="xs"
                      iconOnly
                      icon="x"
                      variant="ghost"
                      accessibilityLabel="取消引用"
                      onPress={() => selectedText.set("")}
                    />
                  </View>
                </If>
              </View>
            </View>
            <Each of={sent()} key="index">
              {(message, i) => (
                <View class="max-w-[82%] self-end items-end gap-2" testID={"sent-" + i()}>
                  <If when={!!message().files.length}>
                    <AttachmentRow items={message().files} />
                  </If>
                  <If when={!!message().body}>
                    <View class="max-w-full rounded-2xl bg-muted px-4 py-2">
                      <TextView
                        document={message().body}
                        selectable
                        classes={{ paragraph: "text-sm text-foreground" }}
                        renderCustom={inline}
                      />
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
        <View class="mx-auto w-full max-w-[810px] px-6 py-4">
          <View
            class="gap-2 rounded-xl border border-input bg-input-background p-3 shadow-sm"
            testID="composer"
            onFileDrop={(e) => attach(e.files, e.uris)}
          >
            <If when={!!files().length}>
              <AttachmentRow items={files()} remove={remove} />
            </If>
            <RichEditor
              editor={editor}
              style={{ height: height() }}
              testID="draft"
              accessibilityLabel="消息"
              onPasteFiles={({ paste }) =>
                attach(
                  paste.files.map((f) => ({
                    name: f.name,
                    file: new File([f.data], f.name, { type: f.mime }),
                  })),
                  paste.uris,
                )
              }
              onContentSizeChange={({ contentSize }) =>
                height.set(Math.max(44, Math.min(128, Math.ceil(contentSize.height))))
              }
              classes={{
                content: "text-sm text-foreground",
                nodes: { mention: reference + " font-medium", skill: reference + " font-mono" },
              }}
              autoFocus
              placeholder="发给 Lila… 输入 @ 点名角色，输入 / 调用技能"
            />
            <View class="flex-row items-center gap-1">
              <Button
                size="xs"
                variant="ghost"
                iconOnly
                icon="upload"
                accessibilityLabel="添加附件"
                onPress={async () => attach(await Picker.pickFiles({ multiple: true }))}
              />
              <Button
                size="xs"
                variant="ghost"
                accessibilityLabel="点名"
                onPress={() => insert("@")}
              >
                @
              </Button>
              <Button
                size="xs"
                variant="ghost"
                accessibilityLabel="技能"
                onPress={() => insert("/")}
              >
                /
              </Button>
              <View class="flex-1" />
              <Button
                size="sm"
                iconOnly
                icon="arrow-right"
                style={{ transform: [{ rotate: "-90deg" }] }}
                class="rounded-full"
                disabled={!ready() && !files().length}
                accessibilityLabel="发送"
                onPress={send}
              />
            </View>
          </View>
          <If when={options().length > 0}>
            <View
              testID="candidates"
              class="absolute bottom-full left-6 w-[280px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
            >
              <Text class="px-2 py-1 text-xs text-muted-foreground">
                {active()?.kind === "skill" ? "选择编排技能" : "点名项目成员"}
              </Text>
              <Each of={options()} key={(label) => label}>
                {(name, i) => (
                  <View
                    onMouseEnter={() => index.set(i())}
                    onPress={() => pick(name())}
                    role="button"
                    accessibilityLabel={"选择 " + name()}
                    class={"rounded-md px-2 py-2 " + (index() === i() ? "bg-muted" : "")}
                  >
                    <Text class="text-sm">{(active()?.kind === "skill" ? "/" : "") + name()}</Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </Pane>
    </View>
  );
}
mount(() => <RichChat />);
