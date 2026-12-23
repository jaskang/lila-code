import { signal, Text, View } from "nsh";
import { Button, Input, Separator } from "nsh-longbridge";
import {
  guardSettingsLeave,
  localAgents,
  localAgentsLoading,
  modelFamilies,
  refreshLocalAgents,
  runtimePaths,
  saveRuntimePaths,
  settingsDirty,
} from "../../store";
import { ModelPickerPopover } from "../ModelPickerPopover";

/**
 * Local models & CLI agents only (Codex / Antigravity).
 * Bare API providers are intentionally omitted per DESIGN.md.
 */
export function ModelsAndAgentsPanel() {
  const editingPaths = signal(false);
  const agyPathDraft = signal("");
  const codexPathDraft = signal("");
  const saving = signal(false);

  const openPathEditor = () => {
    agyPathDraft.set(runtimePaths()?.agy_bin ?? "agy");
    codexPathDraft.set(runtimePaths()?.codex_bin ?? "codex");
    settingsDirty.set(false);
    editingPaths.set(true);
  };

  const leavePathEditor = () => {
    guardSettingsLeave(() => {
      editingPaths.set(false);
    });
  };

  const commitPaths = async () => {
    saving.set(true);
    try {
      await saveRuntimePaths(agyPathDraft().trim(), codexPathDraft().trim());
      settingsDirty.set(false);
      editingPaths.set(false);
    } finally {
      saving.set(false);
    }
  };

  return (
    <If
      when={!editingPaths()}
      else={
        /* In-window pushed sub-page for CLI binary paths */
        <View class="gap-4">
          <View class="flex-row items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              icon="chevron-left"
              labelClass="text-muted-foreground"
              iconClass="text-muted-foreground"
              onPress={leavePathEditor}
            >
              返回
            </Button>
            <Text class="text-sm font-medium text-foreground">本地 CLI 路径</Text>
          </View>
          <View class="gap-3 rounded-xl border border-border bg-background p-4">
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">Antigravity (agy)</Text>
              <Input
                accessibilityLabel="agy 路径"
                value={agyPathDraft()}
                onChange={({ value }) => {
                  agyPathDraft.set(value);
                  settingsDirty.set(true);
                }}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">Codex (codex)</Text>
              <Input
                accessibilityLabel="codex 路径"
                value={codexPathDraft()}
                onChange={({ value }) => {
                  codexPathDraft.set(value);
                  settingsDirty.set(true);
                }}
              />
            </View>
            <View class="flex-row justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onPress={leavePathEditor}>
                取消
              </Button>
              <Button size="sm" loading={saving()} onPress={() => void commitPaths()}>
                保存并重新检测
              </Button>
            </View>
          </View>
        </View>
      }
    >
      <View class="gap-6">
        {/* Global Default Model */}
        <View class="gap-2">
          <Text class="text-[13.5px] font-semibold text-foreground">全局默认模型</Text>
          <View class="min-h-[54px] flex-row items-center justify-between gap-4 rounded-xl border border-border bg-background px-[15px] py-3">
            <View class="flex-1 gap-0.5">
              <Text class="text-[13.5px] font-medium text-foreground">默认模型与推理强度</Text>
              <Text class="text-[12px] text-muted-foreground">
                未单独绑定模型的角色将自动跟随此全局默认配置
              </Text>
            </View>
            <If
              when={modelFamilies().length > 0}
              else={<Text class="text-xs text-warning-foreground">未检测到可用本地模型</Text>}
            >
              <ModelPickerPopover />
            </If>
          </View>
        </View>

        {/* Local Coding Agents Detection */}
        <View class="gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-[13.5px] font-semibold text-foreground">本地 Agent 订阅</Text>
            <View class="flex-row items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                loading={localAgentsLoading()}
                onPress={() => void refreshLocalAgents(true)}
              >
                重新检测
              </Button>
              <Button
                variant="outline"
                size="sm"
                onPress={openPathEditor}
              >
                CLI 路径
              </Button>
            </View>
          </View>

          <If
            when={localAgents().length > 0}
            else={
              <View class="rounded-xl border border-border bg-background px-[15px] py-6">
                <Text class="text-xs text-muted-foreground">
                  正在检测本机安装的 Codex 与 Antigravity CLI…
                </Text>
              </View>
            }
          >
            <View class="rounded-xl border border-border bg-background">
              <Each of={localAgents()} key={(a) => a.runtime}>
                {(agent, idx) => (
                  <View>
                    <If when={idx() > 0}>
                      <Separator />
                    </If>
                    <View class="min-h-[54px] gap-1.5 px-[15px] py-3">
                      <View class="flex-row items-center justify-between">
                        <View class="flex-1 gap-0.5">
                          <View class="flex-row items-center gap-2">
                            <View
                              class={`h-2 w-2 rounded-full ${
                                agent().available ? "bg-success" : "bg-muted-foreground/40"
                              }`}
                            />
                            <Text class="text-[13.5px] font-medium text-foreground">
                              {agent().display_name}
                            </Text>
                            <If when={!!agent().version}>
                              <Text class="rounded bg-soft px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                                {agent().version}
                              </Text>
                            </If>
                          </View>
                          <Text class="pl-4 font-mono text-[12px] text-muted-foreground">
                            {agent().binary_path}
                          </Text>
                          <If when={!agent().available}>
                            <Text class="pl-4 text-[12px] text-warning-foreground">
                              {agent().error ?? agent().install_hint}
                            </Text>
                          </If>
                        </View>
                        <Text
                          class={`text-[12px] font-medium ${
                            agent().available ? "text-success-foreground" : "text-muted-foreground"
                          }`}
                        >
                          {agent().available
                            ? "已就绪"
                            : agent().installed
                              ? "待登录"
                              : "未安装"}
                        </Text>
                      </View>

                      <If when={agent().available && agent().models.length > 0}>
                        <Text class="pl-4 text-[12px] text-muted-foreground">
                          {modelFamilies()
                            .filter((f) => f.runtime === agent().runtime)
                            .map((f) => f.displayName)
                            .join(" · ")}
                        </Text>
                      </If>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}
