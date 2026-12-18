import { computed, Text, View } from "nsh";
import { Badge, Button, Popover, Progress, Separator } from "nsh-longbridge";
import {
  appMode,
  profiles,
  quota,
  quotaLoading,
  refreshQuota,
  selectedComposerProfileId,
  settingsTab,
} from "../store";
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
      ? "text-destructive"
      : pct() <= 20
        ? "text-warning"
        : "text-foreground";
  const barClass = () =>
    pct() <= 5 ? "bg-destructive" : pct() <= 20 ? "bg-warning" : "bg-primary";
  const resetText = () => formatResetCountdown(props.bucket().reset_time);

  return (
    <View class="gap-1.5">
      <View class="flex-row items-center justify-between">
        <Text class="text-xs text-muted-foreground">
          {windowLabel(props.bucket().window)}
        </Text>
        <Text class={`text-xs font-medium ${toneClass()}`}>剩余 {pct()}%</Text>
      </View>
      <Progress value={pct()} trackClass="h-1.5" indicatorClass={barClass()} />
      <If when={resetText().length > 0}>
        <Text class="text-xs text-muted-foreground/75">{resetText()}</Text>
      </If>
    </View>
  );
}

export function QuotaPopover() {
  const summaryLabel = computed(() => {
    const q = quota();
    if (!q) return "额度";
    const activeProfile = profiles().find((p) => p.id === selectedComposerProfileId());
    if (activeProfile?.runtime === "codex" && q.codex.available) {
      const b = q.codex.groups[0]?.buckets[0];
      if (b) return `Codex ${Math.round(b.remaining_fraction * 100)}%`;
    }
    if (q.agy.available) {
      const b5h =
        q.agy.groups[0]?.buckets.find((b) => b.window === "5h") ??
        q.agy.groups[0]?.buckets[0];
      if (b5h) return `AGY ${Math.round(b5h.remaining_fraction * 100)}%`;
    }
    if (q.codex.available) {
      const b = q.codex.groups[0]?.buckets[0];
      if (b) return `Codex ${Math.round(b.remaining_fraction * 100)}%`;
    }
    return "额度";
  });

  return (
    <Popover
      placement="top"
      align="start"
      trigger={
        <Button
          variant="ghost"
          size="xs"
          icon="activity"
          loading={quotaLoading()}
          class="text-muted-foreground"
        >
          {summaryLabel()}
        </Button>
      }
    >
      <View class="w-72 gap-3 p-1">
        <View class="flex-row items-center justify-between">
          <Text class="text-xs font-semibold text-foreground">套餐与共享额度</Text>
          <Button
            variant="ghost"
            size="xs"
            icon="loader-circle"
            loading={quotaLoading()}
            onPress={() => void refreshQuota(true)}
          >
            刷新
          </Button>
        </View>

        <View class="gap-2 rounded-lg bg-surface p-2.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-foreground">Antigravity (agy)</Text>
            <Badge variant={quota()?.agy.available ? "secondary" : "outline"}>
              {quota()?.agy.available ? "已连接" : "未就绪"}
            </Badge>
          </View>
          <If when={Boolean(quota()?.agy.available)}>
            <View class="gap-2">
              <Each of={quota()?.agy.groups[0]?.buckets ?? []} key={(b) => b.id}>
                {(b) => <QuotaMeterRow bucket={b} />}
              </Each>
            </View>
          </If>
        </View>

        <View class="gap-2 rounded-lg bg-surface p-2.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-foreground">Codex CLI</Text>
            <Badge variant={quota()?.codex.available ? "secondary" : "outline"}>
              {quota()?.codex.plan_label ?? (quota()?.codex.available ? "已连接" : "未就绪")}
            </Badge>
          </View>
          <If when={Boolean(quota()?.codex.available)}>
            <View class="gap-2">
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
          iconEnd="arrow-right"
          onPress={() => {
            settingsTab.set("usage");
            appMode.set("settings");
          }}
        >
          查看完整用量与统计
        </Button>
      </View>
    </Popover>
  );
}
