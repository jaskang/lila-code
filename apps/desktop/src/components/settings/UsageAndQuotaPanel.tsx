import { Text, View } from "nsh";
import { Button, Separator } from "nsh-longbridge";
import {
  quota,
  quotaLoading,
  refreshQuota,
  refreshUsage,
  usageRange,
  usageSummary,
} from "../../store";
import type { UsageRange } from "../../types";
import { QuotaMeterRow } from "../QuotaPopover";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatLatency(ms: number): string {
  if (!ms) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms}ms`;
}

export function UsageAndQuotaPanel() {
  return (
    <View class="gap-6">
      {/* Live Quotas — Flat Side-by-Side Hairline Container */}
      <View class="gap-2">
        <View class="flex-row items-center justify-between">
          <Text class="text-[13.5px] font-semibold text-foreground">订阅额度</Text>
          <Button
            variant="outline"
            size="sm"
            loading={quotaLoading()}
            onPress={() => void refreshQuota(true)}
          >
            刷新
          </Button>
        </View>

        <View class="flex-row rounded-xl border border-border bg-background">
          {/* Antigravity */}
          <View class="flex-1 gap-3 p-4">
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-medium text-foreground">Antigravity</Text>
            </View>
            <If
              when={Boolean(quota()?.agy.available)}
              else={
                <Text class="text-xs text-muted-foreground">
                  {quota()?.agy.error ?? (quotaLoading() ? "正在读取…" : "暂无额度数据")}
                </Text>
              }
            >
              <View class="gap-3">
                <Each of={quota()?.agy.groups ?? []} key={(g) => g.name}>
                  {(grp) => (
                    <View class="gap-2">
                      <Text class="text-xs text-muted-foreground">{grp().name}</Text>
                      <Each of={grp().buckets} key={(b) => b.id}>
                        {(b) => <QuotaMeterRow bucket={b} />}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>

          <View class="w-px bg-border" />

          {/* Codex */}
          <View class="flex-1 gap-3 p-4">
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-medium text-foreground">Codex</Text>
              <Text class="text-xs text-muted-foreground">{quota()?.codex.plan_label ?? ""}</Text>
            </View>
            <If
              when={Boolean(quota()?.codex.available)}
              else={
                <Text class="text-xs text-muted-foreground">
                  {quota()?.codex.error ?? (quotaLoading() ? "正在读取…" : "暂无额度数据")}
                </Text>
              }
            >
              <View class="gap-3">
                <Each of={quota()?.codex.groups ?? []} key={(g) => g.name}>
                  {(grp) => (
                    <View class="gap-2">
                      <Each of={grp().buckets} key={(b) => b.id}>
                        {(b) => <QuotaMeterRow bucket={b} />}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </View>
      </View>

      {/* Local Usage Analytics — Single Unified 4-Column Metric Strip */}
      <View class="gap-2">
        <View class="flex-row items-center justify-between">
          <Text class="text-[13.5px] font-semibold text-foreground">本地用量</Text>
          <View class="flex-row items-center gap-0.5 rounded-[9px] bg-soft p-[3px]">
            {(
              [
                ["today", "今日"],
                ["days7", "7 天"],
                ["days30", "30 天"],
              ] as Array<[UsageRange, string]>
            ).map(([r, label]) => {
              const active = () => usageRange() === r;
              return (
                <View
                  role="button"
                  accessibilityLabel={label}
                  class={`h-6 items-center justify-center rounded-[6px] px-2.5 ${
                    active() ? "border border-border bg-background" : "hover:bg-accent"
                  }`}
                  onPress={() => void refreshUsage(r)}
                >
                  <Text
                    class={`text-[12px] ${
                      active() ? "font-medium text-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {label}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>

        <View class="flex-row rounded-xl border border-border bg-background">
          <View class="flex-1 gap-1 px-4 py-3.5">
            <Text class="text-xs text-muted-foreground">轮次</Text>
            <Text class="text-lg font-semibold text-foreground">
              {usageSummary()?.total_turns ?? 0}
            </Text>
          </View>
          <View class="w-px bg-border" />
          <View class="flex-1 gap-1 px-4 py-3.5">
            <Text class="text-xs text-muted-foreground">输入</Text>
            <Text class="text-lg font-semibold text-foreground">
              {formatTokens(usageSummary()?.total_input_tokens ?? 0)}
            </Text>
          </View>
          <View class="w-px bg-border" />
          <View class="flex-1 gap-1 px-4 py-3.5">
            <Text class="text-xs text-muted-foreground">输出</Text>
            <Text class="text-lg font-semibold text-foreground">
              {formatTokens(usageSummary()?.total_output_tokens ?? 0)}
            </Text>
          </View>
          <View class="w-px bg-border" />
          <View class="flex-1 gap-1 px-4 py-3.5">
            <Text class="text-xs text-muted-foreground">平均耗时</Text>
            <Text class="text-lg font-semibold text-foreground">
              {formatLatency(usageSummary()?.avg_latency_ms ?? 0)}
            </Text>
          </View>
        </View>

        <View class="rounded-xl border border-border bg-background">
          <If
            when={(usageSummary()?.by_model.length ?? 0) > 0}
            else={
              <View class="px-4 py-6">
                <Text class="text-xs text-muted-foreground">暂无调用记录</Text>
              </View>
            }
          >
            <Each of={usageSummary()?.by_model ?? []} key={(m) => `${m.source_label}:${m.model}`}>
              {(row, idx) => (
                <View>
                  <If when={idx() > 0}>
                    <Separator />
                  </If>
                  <View class="flex-row items-center justify-between px-4 py-2.5">
                    <View class="gap-0.5">
                      <Text class="font-mono text-xs font-medium text-foreground">
                        {row().model}
                      </Text>
                      <Text class="text-xs text-muted-foreground">{row().source_label}</Text>
                    </View>
                    <View class="flex-row items-center gap-4">
                      <Text class="text-xs text-muted-foreground">{row().turns} 轮</Text>
                      <Text class="font-mono text-xs text-foreground">
                        {formatTokens(row().input_tokens + row().output_tokens)}
                      </Text>
                    </View>
                  </View>
                </View>
              )}
            </Each>
          </If>
        </View>
      </View>
    </View>
  );
}
