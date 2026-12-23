import { computed, signal, Text, View } from "nsh";
import { Button, Input, Select, Separator, Switch, Textarea } from "nsh-longbridge";
import { api } from "../../api";
import { accessLabel, describeRoleModel } from "../../chat";
import {
  guardSettingsLeave,
  modelFamilies,
  report,
  roles,
  settingsDirty,
  syncWorkspace,
} from "../../store";
import type { AccessLevel, ChatModel, ChatRole } from "../../types";
import { Avatar } from "../Members";

const ROLE_PRESETS = [
  ["产品经理", "从用户目标出发，明确操作流程、边界情况和验收条件。", "read-only" as AccessLevel],
  ["工程师", "阅读项目约定，说明实现思路，完成改动并运行相关测试。", "workspace" as AccessLevel],
  ["审查员", "按严重程度列出问题，标注文件和行号，并给出验证方法。", "read-only" as AccessLevel],
] as const;

export function RolesSettingsPanel() {
  const editing = signal<ChatRole | "new" | null>(null);
  const name = signal("");
  const prompt = signal("");
  const modelKey = signal("default");
  const effort = signal("");
  const maxAccess = signal<AccessLevel>("workspace");
  const isLead = signal(false);
  const saving = signal(false);
  const error = signal("");

  const family = computed(() => modelFamilies().find((f) => f.key === modelKey()));

  const openEditor = (role: ChatRole | "new") => {
    error.set("");
    if (role === "new") {
      name.set("");
      prompt.set("");
      modelKey.set("default");
      effort.set("");
      maxAccess.set("workspace");
      isLead.set(false);
    } else {
      name.set(role.name);
      prompt.set(role.prompt);
      const preset = role.model;
      const matched = preset
        ? modelFamilies().find(
            (f) =>
              f.runtime === preset.runtime &&
              (f.baseModelId === preset.model ||
                Object.values(f.effortToModelId).includes(preset.model)),
          )
        : null;
      modelKey.set(matched ? matched.key : "default");
      effort.set(preset?.effort ?? matched?.defaultEffort ?? "");
      maxAccess.set(role.max_access ?? "workspace");
      isLead.set(role.lead);
    }
    settingsDirty.set(false);
    editing.set(role);
  };

  const leaveEditor = () => {
    guardSettingsLeave(() => {
      editing.set(null);
    });
  };

  const save = async () => {
    if (saving()) return;
    if (!name().trim()) {
      error.set("请填写角色名称");
      return;
    }
    if (!prompt().trim()) {
      error.set("请填写角色职责提示词");
      return;
    }
    saving.set(true);
    error.set("");
    try {
      const f = family();
      const lvl = f?.efforts.includes(effort()) ? effort() : (f?.defaultEffort ?? null);
      const model: ChatModel | null = f
        ? {
            model: f.effortToModelId[lvl ?? ""] ?? f.baseModelId,
            runtime: f.runtime,
            effort: lvl,
            provider_id: null,
            service_tier: null,
          }
        : null;
      const cur = editing();
      await api.saveRole({
        id: cur && cur !== "new" ? cur.id : "",
        name: name().trim(),
        prompt: prompt().trim(),
        model,
        lead: isLead(),
        revision: cur && cur !== "new" ? cur.revision : 0,
        max_access: maxAccess(),
      });
      await syncWorkspace();
      settingsDirty.set(false);
      editing.set(null);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      saving.set(false);
    }
  };

  const remove = async (role: ChatRole) => {
    try {
      await api.deleteRole(role.id);
      await syncWorkspace();
      settingsDirty.set(false);
      editing.set(null);
    } catch (e) {
      report(e);
    }
  };

  return (
    <If
      when={editing() === null}
      else={
        /* In-window pushed role edit form */
        <View class="gap-3.5 pb-2">
          <View class="flex-row items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              icon="chevron-left"
              labelClass="text-muted-foreground"
              iconClass="text-muted-foreground"
              onPress={leaveEditor}
            >
              返回角色列表
            </Button>
            <Text class="text-[13.5px] font-semibold text-foreground">
              {editing() === "new" ? "新建角色" : `编辑角色 · ${(editing() as ChatRole).name}`}
            </Text>
          </View>

          <View class="gap-3 rounded-xl border border-border bg-background p-4">
            <If when={editing() === "new"}>
              <View class="flex-row flex-wrap items-center gap-1.5">
                {ROLE_PRESETS.map(([n, p, acc]) => (
                  <View
                    role="button"
                    accessibilityLabel={n}
                    class="rounded-md border border-border bg-soft px-2.5 py-1 hover:bg-accent"
                    onPress={() => {
                      name.set(n);
                      prompt.set(p);
                      maxAccess.set(acc);
                      settingsDirty.set(true);
                    }}
                  >
                    <Text class="text-[12px] font-medium text-foreground">{n}</Text>
                  </View>
                ))}
              </View>
            </If>

            <View class="gap-1.5">
              <Text class="text-[12.5px] font-medium text-foreground">名称</Text>
              <Input
                size="sm"
                accessibilityLabel="角色名称"
                placeholder="例如：工程师"
                value={name()}
                onChange={({ value }) => {
                  name.set(value);
                  settingsDirty.set(true);
                }}
              />
            </View>

            <View class="flex-row gap-3">
              <View class="flex-1 gap-1.5">
                <Text class="text-[12.5px] font-medium text-foreground">模型</Text>
                <Select
                  size="sm"
                  class="w-full"
                  triggerClass="w-full"
                  value={modelKey()}
                  items={[
                    { value: "default", title: "跟随全局默认模型" },
                    ...modelFamilies().map((f) => ({
                      value: f.key,
                      title: `${f.groupLabel} · ${f.displayName}`,
                    })),
                  ]}
                  onChange={({ value }) => {
                    modelKey.set(value ?? "default");
                    effort.set(family()?.defaultEffort ?? "");
                    settingsDirty.set(true);
                  }}
                />
              </View>

              <View class="flex-1 gap-1.5">
                <Text class="text-[12.5px] font-medium text-foreground">权限上限</Text>
                <Select
                  size="sm"
                  class="w-full"
                  triggerClass="w-full"
                  value={maxAccess()}
                  items={[
                    { value: "read-only", title: "只读（适合审查与调研）" },
                    { value: "workspace", title: "工作区可写（默认）" },
                    { value: "full", title: "完全权限" },
                  ]}
                  onChange={({ value }) => {
                    if (value === "read-only" || value === "workspace" || value === "full") {
                      maxAccess.set(value);
                      settingsDirty.set(true);
                    }
                  }}
                />
              </View>
            </View>

            <If when={(family()?.efforts.length ?? 0) > 0}>
              <View class="gap-1.5">
                <Text class="text-[12.5px] font-medium text-foreground">推理强度</Text>
                <Select
                  size="sm"
                  class="w-full"
                  triggerClass="w-full"
                  value={effort()}
                  items={(family()?.efforts ?? []).map((e) => ({ value: e, title: e }))}
                  onChange={({ value }) => {
                    effort.set(value ?? "");
                    settingsDirty.set(true);
                  }}
                />
              </View>
            </If>

            <View class="flex-row items-center justify-between py-0.5">
              <View class="gap-0.5">
                <Text class="text-[13px] font-medium text-foreground">设为默认主协调角色</Text>
                <Text class="text-[12px] text-muted-foreground">
                  每轮未指定其他成员时由主协调角色响应
                </Text>
              </View>
              <Switch
                size="sm"
                checked={isLead()}
                disabled={editing() !== "new" && (editing() as ChatRole).lead}
                accessibilityLabel="设为默认主协调角色"
                onChange={({ checked }) => {
                  isLead.set(checked);
                  settingsDirty.set(true);
                }}
              />
            </View>

            <View class="gap-1.5">
              <Text class="text-[12.5px] font-medium text-foreground">职责与提示词</Text>
              <Textarea
                class="min-h-[84px] max-h-[140px]"
                accessibilityLabel="职责与提示词"
                value={prompt()}
                onChange={({ value }) => {
                  prompt.set(value);
                  settingsDirty.set(true);
                }}
              />
            </View>

            <If when={!!error()}>
              <Text class="text-xs text-destructive-foreground">{error()}</Text>
            </If>
          </View>

          <View class="flex-row items-center justify-between">
            <If
              when={editing() !== "new" && !(editing() as ChatRole).lead}
              else={<View />}
            >
              <Button
                size="sm"
                variant="ghost"
                labelClass="text-destructive-foreground"
                onPress={() => void remove(editing() as ChatRole)}
              >
                删除角色
              </Button>
            </If>
            <View class="flex-row items-center gap-2">
              <Button size="sm" variant="outline" onPress={leaveEditor}>
                取消
              </Button>
              <Button size="sm" loading={saving()} onPress={() => void save()}>
                保存角色
              </Button>
            </View>
          </View>
        </View>
      }
    >
      <View class="gap-2.5">
        <View class="flex-row items-center justify-between">
          <View class="gap-0.5">
            <Text class="text-[13.5px] font-semibold text-foreground">全局角色</Text>
            <Text class="text-[12px] text-muted-foreground">所有项目共用，可在对话中随时指定响应</Text>
          </View>
          <Button size="sm" variant="outline" icon="plus" onPress={() => openEditor("new")}>
            新建角色
          </Button>
        </View>

        <View class="overflow-hidden rounded-xl border border-border bg-background">
          <Each of={roles()} key={(r) => r.id}>
            {(r, idx) => (
              <View>
                <If when={idx() > 0}>
                  <Separator />
                </If>
                <View
                  role="button"
                  accessibilityLabel={`编辑角色 ${r().name}`}
                  class="min-h-[54px] flex-row items-center gap-3 px-[15px] py-3 hover:bg-soft/60"
                  onPress={() => openEditor(r())}
                >
                  <Avatar name={r().name} size="md" />
                  <View class="flex-1 gap-0.5 overflow-hidden">
                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-[13.5px] font-medium text-foreground">{r().name}</Text>
                      <If when={r().lead}>
                        <Text class="rounded bg-soft px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                          主协调
                        </Text>
                      </If>
                      <Text class="rounded bg-soft px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {accessLabel(r().max_access)}
                      </Text>
                    </View>
                    <Text class="truncate text-[12px] text-muted-foreground">
                      {`${describeRoleModel(r())} · ${r().prompt}`}
                    </Text>
                  </View>
                  <Text class="text-[12px] text-muted-foreground">编辑</Text>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>
    </If>
  );
}
