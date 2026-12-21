import { computed, Scroll, signal, Text, View } from "nsh";
import { Icon, Popover, Separator, Slider, Switch, type SliderMark } from "nsh-longbridge";
import {
  effectiveEffort,
  effectiveFastMode,
  formatEffortBadge,
  formatEffortDescription,
  formatEffortShort,
  modelFamilies,
  selectedModelFamily,
  selectModelByKey,
  setFastMode,
  setReasoningEffort,
} from "../store";
import type { ModelFamily, RuntimeKind } from "../types";

function familySubtitle(fam: ModelFamily): string {
  if (fam.description && fam.description.trim().length > 0) {
    return fam.description.trim();
  }
  if (fam.efforts.length > 1) {
    return fam.efforts.map((e) => formatEffortBadge(e)).join(" · ");
  }
  return fam.runtime === "api-provider" ? "自定义 API 模型" : "默认标准模式";
}

export function ModelPickerPopover() {
  const open = signal(false);
  const activeTab = signal<RuntimeKind>("agy");

  const agyFamilies = computed(() => modelFamilies().filter((f) => f.runtime === "agy"));
  const codexFamilies = computed(() => modelFamilies().filter((f) => f.runtime === "codex"));
  const apiFamilies = computed(() => modelFamilies().filter((f) => f.runtime === "api-provider"));

  const availableTabs = computed<Array<{ id: RuntimeKind; label: string }>>(() => {
    const tabs: Array<{ id: RuntimeKind; label: string }> = [];
    if (agyFamilies().length > 0) tabs.push({ id: "agy", label: "Antigravity" });
    if (codexFamilies().length > 0) tabs.push({ id: "codex", label: "Codex" });
    if (apiFamilies().length > 0) tabs.push({ id: "api-provider", label: "API" });
    return tabs;
  });

  const resolvedTab = computed<RuntimeKind>(() => {
    const tabs = availableTabs();
    const cur = activeTab();
    if (tabs.some((t) => t.id === cur)) return cur;
    return selectedModelFamily()?.runtime ?? tabs[0]?.id ?? "agy";
  });

  const visibleFamilies = computed(() => {
    const tab = resolvedTab();
    return modelFamilies().filter((f) => f.runtime === tab);
  });

  const currentEfforts = computed(() => selectedModelFamily()?.efforts ?? []);

  const currentEffortIndex = computed(() => {
    const list = currentEfforts();
    if (list.length === 0) return 0;
    const eff = effectiveEffort();
    const idx = eff ? list.indexOf(eff) : -1;
    return idx >= 0 ? idx : 0;
  });

  const effortMarks = computed<SliderMark[]>(() =>
    currentEfforts().map((e, idx) => ({
      value: idx,
      label: formatEffortShort(e),
    })),
  );

  const hasEffortSlider = computed(() => currentEfforts().length > 1);
  const hasFastToggle = computed(() => Boolean(selectedModelFamily()?.supportsFast));
  const hasControlDeck = computed(() => hasEffortSlider() || hasFastToggle());

  const handleOpenChange = (next: boolean) => {
    open.set(next);
    if (next) {
      const fam = selectedModelFamily();
      if (fam) activeTab.set(fam.runtime);
    }
  };

  return (
    <Popover
      open={open()}
      onOpenChange={({ open: next }) => handleOpenChange(next)}
      placement="top"
      align="start"
      class="w-[348px] overflow-hidden p-0"
      trigger={
        <View
          role="button"
          accessibilityLabel="选择模型与推理强度"
          class="flex-row items-center gap-1.5 rounded-lg border border-border/70 bg-surface/70 px-2.5 py-1 hover:bg-surface"
        >
          <Text class="max-w-[164px] truncate text-xs font-medium text-foreground">
            {selectedModelFamily()?.displayName ?? "选择模型"}
          </Text>
          <If when={Boolean(effectiveEffort())}>
            <Text class="text-xs text-muted-foreground/45">·</Text>
            <Text class="text-xs font-medium text-muted-foreground">
              {formatEffortBadge(effectiveEffort() ?? "")}
            </Text>
          </If>
          <If when={effectiveFastMode()}>
            <View class="rounded bg-primary/15 px-1.5 py-0.5">
              <Text class="text-[10px] font-semibold text-primary">Fast</Text>
            </View>
          </If>
          <Icon name="chevron-down" size="xs" class="text-muted-foreground/70" />
        </View>
      }
    >
      <View class="w-[348px]">
        {/* Top Segmented Runtime Switcher */}
        <If when={availableTabs().length > 1}>
          <View class="border-b border-border/60 px-3 pb-2.5 pt-3">
            <View class="flex-row items-center gap-1 rounded-lg bg-surface p-0.5">
              <Each of={availableTabs()} key={(t) => t.id}>
                {(tab) => {
                  const isActive = () => resolvedTab() === tab().id;
                  return (
                    <View
                      role="tab"
                      class={`flex-1 items-center justify-center rounded-md px-2.5 py-1 ${
                        isActive()
                          ? "border border-border/60 bg-card"
                          : "hover:bg-card/50"
                      }`}
                      onPress={() => activeTab.set(tab().id)}
                    >
                      <Text
                        class={`text-xs ${
                          isActive()
                            ? "font-medium text-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {tab().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        {/* Scrollable Left-Aligned Model Family List */}
        <If
          when={modelFamilies().length > 0}
          else={
            <View class="items-center justify-center px-4 py-8">
              <Text class="text-xs text-muted-foreground">
                暂无可用模型，请先登录 agy / codex 或配置 API 服务商
              </Text>
            </View>
          }
        >
          <Scroll class="max-h-[236px] px-2 py-2">
            <View class="gap-0.5">
              <Each of={visibleFamilies()} key={(f) => f.key}>
                {(fam) => {
                  const isSelected = () => selectedModelFamily()?.key === fam().key;
                  return (
                    <View
                      role="option"
                      class={`flex-row items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 ${
                        isSelected() ? "bg-primary/10" : "hover:bg-surface"
                      }`}
                      onPress={() => selectModelByKey(fam().key)}
                    >
                      <View class="flex-1 gap-0.5 overflow-hidden">
                        <View class="flex-row items-center gap-1.5">
                          <Text
                            class={`truncate text-xs ${
                              isSelected()
                                ? "font-semibold text-foreground"
                                : "font-medium text-foreground/90"
                            }`}
                          >
                            {fam().displayName}
                          </Text>
                          <If when={fam().supportsFast}>
                            <View class="rounded bg-surface px-1.5 py-0.5">
                              <Text class="text-[10px] font-medium text-muted-foreground/80">
                                Fast
                              </Text>
                            </View>
                          </If>
                        </View>
                        <Text class="truncate text-[11px] text-muted-foreground/75">
                          {familySubtitle(fam())}
                        </Text>
                      </View>
                      <If when={isSelected()}>
                        <Icon name="check" size="xs" class="shrink-0 text-primary" />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </If>

        {/* Pinned Control Deck: Reasoning Effort Slider + GPT Fast Switch */}
        <If when={hasControlDeck()}>
          <View class="gap-3.5 border-t border-border/70 bg-surface/40 px-3.5 pb-3.5 pt-3">
            <If when={hasEffortSlider()}>
              <View class="gap-2">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs font-medium text-foreground">推理强度</Text>
                  <View class="rounded-md bg-primary/10 px-2 py-0.5">
                    <Text class="text-[11px] font-medium text-primary">
                      {formatEffortDescription(effectiveEffort() ?? "")}
                    </Text>
                  </View>
                </View>
                <View class="px-1 pt-0.5">
                  <Slider
                    min={0}
                    max={Math.max(1, currentEfforts().length - 1)}
                    step={1}
                    value={Math.min(
                      currentEffortIndex(),
                      Math.max(1, currentEfforts().length - 1),
                    )}
                    marks={effortMarks()}
                    trackClass="h-1.5"
                    rangeClass="bg-primary"
                    thumbClass="border-primary"
                    accessibilityLabel="推理强度"
                    onChange={({ value }) => {
                      const raw = Array.isArray(value) ? value[0] : value;
                      const list = currentEfforts();
                      const clamped = Math.max(0, Math.min(list.length - 1, Math.round(raw)));
                      const next = list[clamped];
                      if (next) setReasoningEffort(next);
                    }}
                  />
                </View>
              </View>
            </If>

            <If when={hasEffortSlider() && hasFastToggle()}>
              <Separator />
            </If>

            <If when={hasFastToggle()}>
              <View class="flex-row items-center justify-between gap-3">
                <View class="flex-1 gap-0.5">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-xs font-medium text-foreground">Fast 模式</Text>
                    <View class="rounded bg-primary/12 px-1.5 py-0.5">
                      <Text class="font-mono text-[10px] font-semibold text-primary">2x</Text>
                    </View>
                  </View>
                  <Text class="text-[11px] text-muted-foreground/80">
                    优先加速通道，响应提速约 2 倍
                  </Text>
                </View>
                <Switch
                  size="sm"
                  checked={effectiveFastMode()}
                  accessibilityLabel="Fast 模式"
                  onChange={({ checked }) => setFastMode(checked)}
                />
              </View>
            </If>
          </View>
        </If>
      </View>
    </Popover>
  );
}
