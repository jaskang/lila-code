import { Text, View } from "nsh";
import { Button, Separator } from "nsh-longbridge";
import { copyToClipboard } from "../store";

interface MdBlock {
  kind: "heading" | "code" | "quote" | "list" | "hr" | "paragraph";
  level?: 1 | 2 | 3;
  text?: string;
  lang?: string;
  content?: string;
  lines?: string[];
  ordered?: boolean;
  items?: string[];
}

function cleanInlineMarkers(raw: string): string {
  // Strip noisy Markdown link syntax `[label](url)` -> `label (url)` and bold/italic markers
  return raw
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1");
}

function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i++;
      continue;
    }

    // Fenced code block ```lang
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", lang, content: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    // Headings (# / ## / ###)
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      const level = Math.min(3, hMatch[1].length) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, text: cleanInlineMarkers(hMatch[2].trim()) });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(cleanInlineMarkers(lines[i].trim().replace(/^>\s?/, "")));
        i++;
      }
      blocks.push({ kind: "quote", lines: quoteLines });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(cleanInlineMarkers(lines[i].replace(/^\s*[-*+]\s+/, "").trim()));
        i++;
      }
      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(cleanInlineMarkers(lines[i].replace(/^\s*\d+\.\s+/, "").trim()));
        i++;
      }
      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }

    // Regular paragraph (group contiguous plain lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const t = cur.trim();
      if (
        t.length === 0 ||
        t.startsWith("```") ||
        /^(#{1,3})\s+/.test(t) ||
        t.startsWith(">") ||
        /^[-*+]\s+/.test(t) ||
        /^\d+\.\s+/.test(t) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(t)
      ) {
        break;
      }
      paraLines.push(cleanInlineMarkers(cur));
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: "paragraph", text: paraLines.join("\n") });
    }
  }

  return blocks;
}

/** Lightweight native Markdown renderer tailored for Linear × Apple Notes reading rhythm. */
export function MarkdownView(props: { content: string; compact?: boolean }) {
  const blocks = () => parseMarkdown(props.content);
  const bodySize = () => (props.compact ? "text-xs" : "text-sm");

  return (
    <View class={props.compact ? "gap-2.5" : "gap-3.5"}>
      <Each of={blocks()} key="index">
        {(block) => {
          const b = () => block();
          return (
            <View>
              <If when={b().kind === "heading"}>
                <Text
                  class={
                    b().level === 1
                      ? "pt-1 text-base font-semibold text-foreground"
                      : b().level === 2
                        ? "pt-1 text-sm font-semibold text-foreground"
                        : "text-xs font-semibold text-foreground/95"
                  }
                >
                  {b().text ?? ""}
                </Text>
              </If>

              <If when={b().kind === "hr"}>
                <View class="py-1">
                  <Separator />
                </View>
              </If>

              <If when={b().kind === "quote"}>
                <View class="gap-1 border-l-2 border-primary/40 bg-surface/50 py-1.5 pl-3 pr-2">
                  <Text class={`${bodySize()} leading-relaxed text-muted-foreground`}>
                    {(b().lines ?? []).join("\n")}
                  </Text>
                </View>
              </If>

              <If when={b().kind === "list"}>
                <View class="gap-1.5 pl-1">
                  <Each of={b().items ?? []} key="index">
                    {(item, idx) => (
                      <View class="flex-row items-start gap-2">
                        <Text
                          class={`${bodySize()} shrink-0 font-mono text-muted-foreground/80`}
                        >
                          {b().ordered ? `${idx() + 1}.` : "•"}
                        </Text>
                        <Text class={`flex-1 ${bodySize()} leading-relaxed text-foreground`}>
                          {item()}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              <If when={b().kind === "code"}>
                <View class="overflow-hidden rounded-xl border border-border bg-surface">
                  <View class="flex-row items-center justify-between border-b border-border/70 px-3 py-1.5">
                    <Text class="font-mono text-xs text-muted-foreground">
                      {b().lang || "code"}
                    </Text>
                    <Button
                      variant="ghost"
                      size="xs"
                      icon="copy"
                      class="text-muted-foreground"
                      onPress={() => {
                        void copyToClipboard(b().content ?? "", "已复制代码");
                      }}
                    >
                      复制
                    </Button>
                  </View>
                  <View class="px-3.5 py-2.5">
                    <Text class="font-mono text-xs leading-relaxed text-foreground/95">
                      {b().content ?? ""}
                    </Text>
                  </View>
                </View>
              </If>

              <If when={b().kind === "paragraph"}>
                <Text class={`${bodySize()} leading-relaxed text-foreground`}>
                  {b().text ?? ""}
                </Text>
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
