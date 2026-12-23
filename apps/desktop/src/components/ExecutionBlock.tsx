import { signal, Text, View } from "nsh";
import { Button, Icon, Spinner } from "nsh-longbridge";
import { accessLabel, retryFailed, selectResponder } from "../chat";
import { diffFocusFile, rightPaneOpen, rightTab, roles } from "../store";
import type { StreamEntry, WorkerSession } from "../types";
import { Avatar } from "./Members";

function workerStatusDot(status: string): string {
  if (status === "running" || status === "starting") return "bg-info";
  if (status === "waiting_approval") return "bg-warning";
  if (status === "failed") return "bg-destructive";
  if (status === "idle" || status === "completed") return "bg-success";
  return "bg-muted-foreground/40";
}

function workerStatusText(status: string): string {
  if (status === "running" || status === "starting") return "执行中";
  if (status === "waiting_approval") return "待审批";
  if (status === "failed") return "失败";
  if (status === "idle" || status === "completed") return "已完成";
  if (status === "closed") return "已结束";
  return status;
}

interface ParsedTestRow {
  name: string;
  passed: boolean;
  expected?: string;
  actual?: string;
  location?: string;
}

function extractTestRows(entry: StreamEntry): ParsedTestRow[] {
  const meta = entry.metadata;
  if (!meta || typeof meta !== "object") return [];
  const tests = (meta as { tests?: unknown }).tests;
  if (!Array.isArray(tests)) return [];
  return tests
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
    .map((t) => ({
      name: String(t.name ?? ""),
      passed: Boolean(t.passed),
      expected: typeof t.expected === "string" ? t.expected : undefined,
      actual: typeof t.actual === "string" ? t.actual : undefined,
      location: typeof t.location === "string" ? t.location : undefined,
    }))
    .filter((t) => t.name.length > 0);
}

/**
 * Continuous transparent collapsible "执行过程" flow matching prototype `.trace`:
 * Transparent bg, 16px icons, 8px gap, 14px/20px summary; auto-expanded when running or failed.
 */
export function ExecutionBlock(props: {
  id: string;
  entries: StreamEntry[];
  delegated?: WorkerSession[];
  running: boolean;
  hasError: boolean;
  forceExpanded?: boolean;
  onRerunTests?: (command: string) => void;
}) {
  const manualToggle = signal<boolean | null>(null);
  const expandedChildren = signal<Record<string, boolean>>({});
  const showPassedTests = signal(false);

  const isOpen = () => {
    if (manualToggle() !== null) return manualToggle()!;
    if (props.forceExpanded) return true;
    return props.running || props.hasError;
  };

  const summary = () => {
    const toolCount = props.entries.filter((e) => e.isTool).length;
    const subCount = props.delegated?.length ?? 0;
    const parts: string[] = [];
    if (toolCount > 0) parts.push(`${toolCount} 项工具调用`);
    if (subCount > 0) parts.push(`${subCount} 位成员协作`);
    if (props.hasError) parts.push("存在异常");
    if (parts.length === 0) parts.push("执行过程");
    return parts.join(" · ");
  };

  return (
    <View class="gap-1.5">
      <View
        role="button"
        accessibilityLabel={`执行过程 ${summary()}`}
        class="flex-row items-center gap-2 py-0.5"
        onPress={() => manualToggle.set(!isOpen())}
      >
        <If
          when={props.running}
          else={
            <Icon
              name={isOpen() ? "chevron-down" : "chevron-right"}
              size="xs"
              class={props.hasError ? "text-destructive-foreground" : "text-muted-foreground"}
            />
          }
        >
          <Spinner size="xs" />
        </If>
        <Text
          class={`text-sm ${
            props.hasError ? "font-medium text-destructive-foreground" : "text-muted-foreground"
          }`}
        >
          {summary()}
        </Text>
      </View>

      <If when={isOpen()}>
        <View class="ml-2 gap-2 border-l border-border pl-3.5">
          {/* Sub-Agent Collaboration Timeline */}
          <If when={(props.delegated?.length ?? 0) > 0}>
            <View class="gap-2.5">
              <Each of={props.delegated ?? []} key={(w) => w.id}>
                {(w) => {
                  const logOpen = () => Boolean(expandedChildren()[w().id]);
                  const matchedRole = () => roles().find((r) => r.name === w().title);
                  return (
                    <View class="gap-1">
                      <View class="flex-row items-center gap-2">
                        <Avatar name={w().title} size="sm" />
                        <View class={`h-1.5 w-1.5 rounded-full ${workerStatusDot(w().status)}`} />
                        <Text class="text-[13px] font-medium text-foreground">{w().title}</Text>
                        <Text class="truncate font-mono text-xs text-muted-foreground">
                          {w().model}
                        </Text>
                        <Text class="text-xs text-muted-foreground">
                          {accessLabel(w().access_level)} · {workerStatusText(w().status)}
                        </Text>
                        <View class="flex-1" />
                        <If when={Boolean(matchedRole())}>
                          <Button
                            size="xs"
                            variant="ghost"
                            class="text-muted-foreground"
                            onPress={() => selectResponder(matchedRole()!.id, true)}
                          >
                            @ 插话
                          </Button>
                        </If>
                        <Button
                          size="xs"
                          variant="ghost"
                          class="text-muted-foreground"
                          onPress={() =>
                            expandedChildren.set({
                              ...expandedChildren(),
                              [w().id]: !logOpen(),
                            })
                          }
                        >
                          {logOpen() ? "收起日志" : "日志"}
                        </Button>
                      </View>
                      <If when={logOpen()}>
                        <View class="ml-7 rounded-lg bg-muted px-3 py-2">
                          <Text class="font-mono text-xs text-muted-foreground">
                            {`${w().profile_id} · ${w().status}`}
                          </Text>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Tool calls & error records */}
          <Each of={props.entries} key={(e) => e.id}>
            {(entry) => {
              const testRows = () => extractTestRows(entry());
              const failedTests = () => testRows().filter((t) => !t.passed);
              const passedTests = () => testRows().filter((t) => t.passed);
              return (
                <View class="gap-1">
                  <View class="flex-row items-center gap-2">
                    <Icon
                      name={entry().isError ? "triangle-alert" : "info"}
                      size="xs"
                      class={
                        entry().isError ? "text-destructive-foreground" : "text-muted-foreground"
                      }
                    />
                    <Text
                      class={`flex-1 text-[13px] ${
                        entry().isError ? "text-destructive-foreground" : "text-muted-foreground"
                      }`}
                    >
                      {entry().text}
                    </Text>
                    <If when={entry().isError}>
                      <Button size="xs" variant="outline" onPress={retryFailed}>
                        重试当前
                      </Button>
                    </If>
                  </View>

                  <If when={!!entry().toolDetail}>
                    <Text class="pl-5 font-mono text-xs text-muted-foreground">
                      {entry().toolDetail}
                    </Text>
                  </If>

                  <If when={testRows().length > 0}>
                    <View class="ml-5 gap-1.5 rounded-lg border border-border bg-panel p-2.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-xs font-medium text-foreground">
                          测试结果：{passedTests().length} 通过 / {failedTests().length} 失败
                        </Text>
                        <View class="flex-row items-center gap-1">
                          <If when={passedTests().length > 0}>
                            <Button
                              size="xs"
                              variant="ghost"
                              onPress={() => showPassedTests.set(!showPassedTests())}
                            >
                              {showPassedTests() ? "收起通过项" : `展开通过 (${passedTests().length})`}
                            </Button>
                          </If>
                          <If when={failedTests().length > 0 && Boolean(props.onRerunTests)}>
                            <Button
                              size="xs"
                              variant="outline"
                              onPress={() =>
                                props.onRerunTests?.(entry().toolDetail ?? "重新运行失败测试")
                              }
                            >
                              重新运行测试
                            </Button>
                          </If>
                        </View>
                      </View>
                      <Each of={failedTests()} key={(t) => t.name}>
                        {(t) => (
                          <View class="gap-0.5 rounded bg-destructive/8 px-2 py-1.5">
                            <View class="flex-row items-center justify-between gap-2">
                              <Text class="font-mono text-xs font-medium text-destructive-foreground">
                                ✗ {t().name}
                              </Text>
                              <If when={!!t().location}>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onPress={() => {
                                    diffFocusFile.set(t().location!.split(":")[0]);
                                    rightTab.set("review");
                                    rightPaneOpen.set(true);
                                  }}
                                >
                                  {t().location}
                                </Button>
                              </If>
                            </View>
                            <If when={!!t().expected || !!t().actual}>
                              <Text class="font-mono text-xs text-muted-foreground">
                                {`期望：${t().expected ?? "—"}  |  实际：${t().actual ?? "—"}`}
                              </Text>
                            </If>
                          </View>
                        )}
                      </Each>
                      <If when={showPassedTests()}>
                        <Each of={passedTests()} key={(t) => t.name}>
                          {(t) => (
                            <Text class="font-mono text-xs text-success-foreground">
                              ✓ {t().name}
                            </Text>
                          )}
                        </Each>
                      </If>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
