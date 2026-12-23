import { computed, Text, View } from "nsh";
import { Button, Popover, Progress, Separator } from "nsh-longbridge";
import { lead, modelFor } from "../chat";
import { openSettings, quota, quotaLoading, refreshQuota } from "../store";
import type { QuotaBucket } from "../types";

export function formatResetCountdown(iso?: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(0, Math.round((ts - Date.now()) / 60000));
  if (diffMin < 60) return `${diffMin} 分钟后重置`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours < 48) return `${hours} 小时 ${mins} 分钟后重置`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return `${days} 天 ${remH} 小时后重置`;
}

export function windowLabel(windowKey: string): string {
  if (windowKey === "5h") return "5 小时周期";
  if (windowKey === "weekly") return "每周周期";
  return windowKey;
}

export function QuotaMeterRow(props: { bucket: () => QuotaBucket }) {
  const pct = () => Math.round(props.bucket().remaining_fraction * 100);
  const toneClass = () =>
    pct() <= 5
      ? "text-destructive-foreground"
      : pct() < 20
        ? "text-warning-foreground"
        : "text-foreground";
  const barClass = () =>
    pct() <= 5 ? "bg-destructive" : pct() < 20 ? "bg-warning" : "bg-foreground/75";
  const resetText = () => formatResetCountdown(props.bucket().reset_time);

  return (
    <View class="gap-1.5">
      <View class="flex-row items-center justify-between">
        <Text class="text-xs text-muted-foreground">{windowLabel(props.bucket().window)}</Text>
        <View class="flex-row items-center gap-2">
          <If when={resetText().length > 0}>
            <Text class="text-xs text-muted-foreground">{resetText()}</Text>
          </If>
          <Text class={`text-xs font-medium ${toneClass()}`}>{pct()}%</Text>
        </View>
      </View>
      <Progress value={pct()} trackClass="h-1.5" indicatorClass={barClass()} />
    </View>
  );
}

/**
 * Sidebar footer subscription indicator matching prototype .quota-button:
 * Always bound to the Lead assistant's local subscription provider and displays
 * its minimum remaining percentage across windows (<20% amber).
 */
export function QuotaPopover() {
  const leadSummary = computed<{ provider: string; pct: number | null }>(() => {
    const q = quota();
    if (!q) return { provider: "额度", pct: null };
    const leadRuntime = modelFor(lead())?.runtime;

    const minPct = (groups: Array<{ buckets: QuotaBucket[] }>): number | null => {
      const vals = groups.flatMap((g) => g.buckets.map((b) => Math.round(b.remaining_fraction * 100)));
      return vals.length > 0 ? Math.min(...vals) : null;
    };

    if (leadRuntime === "codex" && q.codex.available) {
      const pct = minPct(q.codex.groups);
      if (pct !== null) return { provider: "Codex", pct };
    }
    if (leadRuntime === "agy" && q.agy.available) {
      const pct = minPct(q.agy.groups);
      if (pct !== null) return { provider: "Antigravity", pct };
    }
    if (q.codex.available) {
      const pct = minPct(q.codex.groups);
      if (pct !== null) return { provider: "Codex", pct };
    }
    if (q.agy.available) {
      const pct = minPct(q.agy.groups);
      if (pct !== null) return { provider: "Antigravity", pct };
    }
    return { provider: "额度", pct: null };
  });

  const lowQuota = () => {
    const p = leadSummary().pct;
    return p !== null && p < 20;
  };

  return (
    <Popover
      placement="top"
      align="start"
      trigger={
        <Button
          variant="ghost"
          size="sm"
          loading={quotaLoading()}
          accessibilityLabel="订阅额度"
          class="px-2 text-[13px] font-medium text-muted-foreground"
        >
          <View class="flex-row items-center gap-1.5">
            <View
              class={`h-2 w-2 rounded-full ${
                leadSummary().pct === null
                  ? "bg-muted-foreground/50"
                  : lowQuota()
                    ? "bg-warning"
                    : "bg-success"
              }`}
            />
            <Text class={lowQuota() ? "text-[13px] font-medium text-warning-foreground" : "text-[13px] font-medium text-muted-foreground"}>
              {leadSummary().pct !== null
                ? `${leadSummary().provider} ${leadSummary().pct}%`
                : leadSummary().provider}
            </Text>
          </View>
        </Button>
      }
    >
      <View class="w-[280px] gap-3.5 p-1">
        <View class="flex-row items-center justify-between">
          <Text class="text-xs font-semibold text-foreground">订阅额度</Text>
          <Button
            variant="ghost"
            size="xs"
            loading={quotaLoading()}
            class="text-muted-foreground"
            onPress={() => void refreshQuota(true)}
          >
            刷新
          </Button>
        </View>

        <View class="gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-foreground">Antigravity</Text>
            <If when={!quota()?.agy.available}>
              <Text class="text-xs text-muted-foreground">未就绪</Text>
            </If>
          </View>
          <If when={Boolean(quota()?.agy.available)}>
            <View class="gap-2.5">
              <Each of={quota()?.agy.groups[0]?.buckets ?? []} key={(b) => b.id}>
                {(b) => <QuotaMeterRow bucket={b} />}
              </Each>
            </View>
          </If>
        </View>

        <Separator />

        <View class="gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-foreground">Codex</Text>
            <Text class="text-xs text-muted-foreground">
              {quota()?.codex.plan_label ?? (quota()?.codex.available ? "" : "未就绪")}
            </Text>
          </View>
          <If when={Boolean(quota()?.codex.available)}>
            <View class="gap-2.5">
              <Each of={quota()?.codex.groups[0]?.buckets ?? []} key={(b) => b.id}>
                {(b) => <QuotaMeterRow bucket={b} />}
              </Each>
            </View>
          </If>
        </View>

        <Separator />

        <Button
          variant="ghost"
          size="xs"
          class="justify-between text-muted-foreground"
          iconEnd="arrow-right"
          onPress={() => openSettings("usage")}
        >
          查看用量与额度
        </Button>
      </View>
    </Popover>
  );
}
