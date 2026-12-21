import { signal, Text, View } from "nsh";
import { Icon } from "nsh-longbridge";

interface DiffLine {
  kind: "add" | "del" | "hunk" | "context";
  oldLine: string;
  newLine: string;
  text: string;
}

interface DiffFileSection {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

function parseUnifiedDiff(raw: string): DiffFileSection[] {
  const sections: DiffFileSection[] = [];
  const allLines = raw.replace(/\r\n/g, "\n").split("\n");

  let current: DiffFileSection | null = null;
  let oldNum = 0;
  let newNum = 0;

  const ensureSection = (path: string) => {
    current = { path, additions: 0, deletions: 0, lines: [] };
    sections.push(current);
  };

  for (const line of allLines) {
    if (line.startsWith("diff --git ")) {
      const m = / b\/(.+)$/.exec(line);
      ensureSection(m ? m[1] : line.slice(11));
      continue;
    }
    if (line.startsWith("--- ")) {
      continue;
    }
    if (line.startsWith("+++ ")) {
      if (!current) {
        const p = line.slice(4).replace(/^b\//, "").trim();
        ensureSection(p || "diff");
      }
      continue;
    }
    if (
      line.startsWith("index ") ||
      line.startsWith("new file") ||
      line.startsWith("deleted file")
    ) {
      continue;
    }
    if (line.startsWith("@@")) {
      if (!current) ensureSection("changes");
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldNum = Number(m[1]);
        newNum = Number(m[2]);
      }
      current!.lines.push({ kind: "hunk", oldLine: "", newLine: "", text: line });
      continue;
    }
    if (!current) {
      if (line.trim().length === 0) continue;
      ensureSection("changes");
    }
    if (current!.lines.length >= 260) {
      continue;
    }

    if (line.startsWith("+")) {
      current!.additions++;
      current!.lines.push({
        kind: "add",
        oldLine: "",
        newLine: newNum > 0 ? String(newNum++) : "+",
        text: line.slice(1),
      });
    } else if (line.startsWith("-")) {
      current!.deletions++;
      current!.lines.push({
        kind: "del",
        oldLine: oldNum > 0 ? String(oldNum++) : "-",
        newLine: "",
        text: line.slice(1),
      });
    } else {
      current!.lines.push({
        kind: "context",
        oldLine: oldNum > 0 ? String(oldNum++) : "",
        newLine: newNum > 0 ? String(newNum++) : "",
        text: line.startsWith(" ") ? line.slice(1) : line,
      });
    }
  }

  return sections;
}

/** Structured per-file collapsible Unified Diff viewer with line numbers and +/- counters. */
export function RichDiffView(props: { diff: string; emptyText?: string }) {
  const collapsedMap = signal<Record<string, boolean>>({});
  const sections = () => parseUnifiedDiff(props.diff);

  const toggleFile = (path: string) => {
    const cur = collapsedMap();
    collapsedMap.set({ ...cur, [path]: !cur[path] });
  };

  return (
    <If
      when={sections().length > 0}
      else={
        <Text class="text-xs leading-relaxed text-muted-foreground">
          {props.emptyText ?? "无未提交改动"}
        </Text>
      }
    >
      <View class="gap-3">
        <Each of={sections()} key={(s) => s.path}>
          {(sec) => {
            const isCollapsed = () => Boolean(collapsedMap()[sec().path]);
            return (
              <View class="overflow-hidden rounded-lg border border-border bg-card shadow-xs">
                {/* Collapsible File Header */}
                <View
                  class="flex-row items-center justify-between gap-2 px-3 py-2 hover:bg-accent"
                  onPress={() => toggleFile(sec().path)}
                >
                  <View class="flex-1 flex-row items-center gap-1.5 overflow-hidden">
                    <Icon
                      name={isCollapsed() ? "chevron-right" : "chevron-down"}
                      size="xs"
                      class="text-muted-foreground"
                    />
                    <Text class="truncate font-mono text-xs font-medium text-foreground">
                      {sec().path}
                    </Text>
                  </View>
                  <View class="shrink-0 flex-row items-center gap-1.5">
                    <If when={sec().additions > 0}>
                      <Text class="font-mono text-xs font-medium text-success-foreground">
                        +{sec().additions}
                      </Text>
                    </If>
                    <If when={sec().deletions > 0}>
                      <Text class="font-mono text-xs font-medium text-destructive-foreground">
                        -{sec().deletions}
                      </Text>
                    </If>
                  </View>
                </View>

                <If when={!isCollapsed()}>
                  <View class="border-t border-border py-1">
                    <Each of={sec().lines} key="index">
                      {(line) => {
                        const l = () => line();
                        const rowBg = () => {
                          if (l().kind === "add") return "bg-success/10";
                          if (l().kind === "del") return "bg-destructive/10";
                          if (l().kind === "hunk") return "bg-info/8";
                          return "";
                        };
                        const textTone = () => {
                          if (l().kind === "add") return "text-success-foreground";
                          if (l().kind === "del") return "text-destructive-foreground";
                          if (l().kind === "hunk") return "text-info-foreground";
                          return "text-foreground/90";
                        };
                        const prefix = () =>
                          l().kind === "add" ? "+" : l().kind === "del" ? "-" : " ";
                        return (
                          <View class={`flex-row items-start gap-2 px-2 py-0.5 ${rowBg()}`}>
                            <If when={l().kind !== "hunk"}>
                              <Text class="w-7 shrink-0 text-right font-mono text-xs text-muted-foreground">
                                {l().newLine || l().oldLine}
                              </Text>
                            </If>
                            <Text class={`flex-1 font-mono text-xs ${textTone()}`}>
                              {l().kind === "hunk" ? l().text : `${prefix()}${l().text}`}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    </If>
  );
}
