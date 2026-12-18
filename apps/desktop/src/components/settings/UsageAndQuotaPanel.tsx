import { Text, View } from "nsh";
import { Badge, Button, Separator } from "nsh-longbridge";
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
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${ms} ms`;
}

export function UsageAndQuotaPanel() {
  return (
    <View class="gap-7">
      {/* Live Plan & Shared Quotas */}
      <View class="gap-3">
        <View class="flex-row items-center justify-between">
          <View class="gap-0.5">
            <Text class="text-sm font-semibold text-foreground">实时套餐与共享额度</Text>
            <Text class="text-xs text-muted-foreground">
              实时读取本机 Antigravity 与 Codex CLI 的账号额度周期
            </Text>
          </View>
          <Button
            variant="outline"
            size="xs"
            loading={quotaLoading()}
            onPress={() => void refreshQuota(true)}
          >
            刷新额度
          </Button>
        </View>

        <View class="flex-row gap-3">
          {/* Antigravity Quota Card */}
          <View class="flex-1 gap-3 rounded-xl bg-surface p-4">
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-medium text-foreground">Antigravity (agy)</Text>
              <Badge variant={quota()?.agy.available ? "secondary" : "outline"}>
                {quota()?.agy.available ? "正常" : "不可用"}
              </Badge>
            </View>
            <If
              when={Boolean(quota()?.agy.available)}
              else={
                <Text class="text-xs text-muted-foreground">
                  {quota()?.agy.error ?? "正在读取 Antigravity 额度…"}
                </Text>
              }
            >
              <View class="gap-3">
                <Each of={quota()?.agy.groups ?? []} key={(g) => g.name}>
                  {(grp) => (
                    <View class="gap-2">
                      <Text class="text-xs font-medium text-muted-foreground">
                        {grp().name}
                      </Text>
                      <Each of={grp().buckets} key={(b) => b.id}>
                        {(b) => <QuotaMeterRow bucket={b} />}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>

          {/* Codex Quota Card */}
          <View class="flex-1 gap-3 rounded-xl bg-surface p-4">
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-medium text-foreground">Codex CLI</Text>
              <Badge variant={quota()?.codex.available ? "secondary" : "outline"}>
                {quota()?.codex.plan_label ?? (quota()?.codex.available ? "正常" : "不可用")}
              </Badge>
            </View>
            <If
              when={Boolean(quota()?.codex.available)}
              else={
                <Text class="text-xs text-muted-foreground">
                  {quota()?.codex.error ?? "正在读取 Codex 共享额度…"}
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

      {/* Local Usage Analytics */}
      <View class="gap-3">
        <View class="flex-row items-center justify-between">
          <View class="gap-0.5">
            <Text class="text-sm font-semibold text-foreground">本地调用与消耗统计</Text>
            <Text class="text-xs text-muted-foreground">
              记录经过 Lila Code 调度的所有本地 Agent 轮次与 API 服务商 Token 消耗
            </Text>
          </View>
          <View class="flex-row items-center gap-1">
            {(
              [
                ["today", "今日"],
                ["days7", "近 7 天"],
                ["days30", "近 30 天"],
              ] as Array<[UsageRange, string]>
            ).map(([r, label]) => (
              <Button
                variant={usageRange() === r ? "secondary" : "ghost"}
                size="xs"
                onPress={() => void refreshUsage(r)}
              >
                {label}
              </Button>
            ))}
          </View>
        </View>

        <View class="flex-row gap-3">
          <View class="flex-1 gap-1 rounded-xl bg-surface p-3.5">
            <Text class="text-xs text-muted-foreground">调度轮次</Text>
            <Text class="text-xl font-semibold text-foreground">
              {usageSummary()?.total_turns ?? 0}
            </Text>
          </View>
          <View class="flex-1 gap-1 rounded-xl bg-surface p-3.5">
            <Text class="text-xs text-muted-foreground">输入 Token</Text>
            <Text class="text-xl font-semibold text-foreground">
              {formatTokens(usageSummary()?.total_input_tokens ?? 0)}
            </Text>
          </View>
          <View class="flex-1 gap-1 rounded-xl bg-surface p-3.5">
            <Text class="text-xs text-muted-foreground">输出 Token</Text>
            <Text class="text-xl font-semibold text-foreground">
              {formatTokens(usageSummary()?.total_output_tokens ?? 0)}
            </Text>
          </View>
          <View class="flex-1 gap-1 rounded-xl bg-surface p-3.5">
            <Text class="text-xs text-muted-foreground">平均响应</Text>
            <Text class="text-xl font-semibold text-foreground">
              {formatLatency(usageSummary()?.avg_latency_ms ?? 0)}
            </Text>
          </View>
        </View>

        <View class="overflow-hidden rounded-xl bg-surface">
          <If
            when={(usageSummary()?.by_model.length ?? 0) > 0}
            else={
              <View class="items-center px-4 py-8">
                <Text class="text-xs text-muted-foreground">
                  选定时间范围内暂无调度记录。在工作区发起对话后会自动汇总。
                </Text>
              </View>
            }
          >
            <Each
              of={usageSummary()?.by_model ?? []}
              key={(m) => `${m.source_label}:${m.model}`}
            >
              {(row, idx) => (
                <View>
                  <If when={idx() > 0}>
                    <Separator />
                  </If>
                  <View class="flex-row items-center justify-between px-4 py-2.5">
                    <View class="gap-0.5">
                      <Text class="text-sm font-medium text-foreground">{row().model}</Text>
                      <Text class="text-xs text-muted-foreground">{row().source_label}</Text>
                    </View>
                    <View class="flex-row items-center gap-4">
                      <Text class="text-xs text-muted-foreground">{row().turns} 轮</Text>
                      <Text class="text-xs text-foreground">
                        {formatTokens(row().input_tokens + row().output_tokens)} tok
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
