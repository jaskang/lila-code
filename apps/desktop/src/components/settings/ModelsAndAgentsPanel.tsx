import { signal, Text, View } from "nsh";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  Separator,
} from "nsh-longbridge";
import {
  addModelProvider,
  localAgents,
  localAgentsLoading,
  profiles,
  providers,
  providerTestResults,
  refreshLocalAgents,
  removeModelProvider,
  runtimePaths,
  saveRuntimePaths,
  testModelProvider,
} from "../../store";
import type { ProviderKind } from "../../types";

const PROVIDER_KIND_OPTIONS: Array<{
  value: ProviderKind;
  label: string;
  defaultUrl: string;
  defaultModel: string;
}> = [
  {
    value: "open-ai",
    label: "OpenAI",
    defaultUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
  },
  {
    value: "gemini",
    label: "Google Gemini",
    defaultUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
  },
  {
    value: "anthropic",
    label: "Anthropic",
    defaultUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5",
  },
  {
    value: "deep-seek",
    label: "DeepSeek",
    defaultUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
  },
  { value: "open-ai-compatible", label: "OpenAI 兼容网关", defaultUrl: "", defaultModel: "" },
];

export function ModelsAndAgentsPanel() {
  const addDialogOpen = signal(false);
  const provName = signal("");
  const provKind = signal<ProviderKind>("open-ai");
  const provBaseUrl = signal("https://api.openai.com/v1");
  const provApiKey = signal("");
  const provModel = signal("gpt-4.1");
  const savingProvider = signal(false);
  const testingId = signal<string | null>(null);

  const editPathsOpen = signal(false);
  const agyPathDraft = signal("");
  const codexPathDraft = signal("");

  const handleKindChange = (value: string) => {
    const found = PROVIDER_KIND_OPTIONS.find((o) => o.value === value);
    if (!found) return;
    provKind.set(found.value);
    provBaseUrl.set(found.defaultUrl);
    provModel.set(found.defaultModel);
    if (!provName().trim()) {
      provName.set(found.label);
    }
  };

  const handleSaveProvider = async () => {
    if (!provName().trim() || !provApiKey().trim() || !provModel().trim()) return;
    savingProvider.set(true);
    const ok = await addModelProvider({
      name: provName().trim(),
      kind: provKind(),
      base_url: provBaseUrl().trim() || undefined,
      api_key: provApiKey().trim(),
      default_model: provModel().trim(),
    });
    savingProvider.set(false);
    if (ok) {
      provName.set("");
      provApiKey.set("");
      addDialogOpen.set(false);
    }
  };

  return (
    <View class="gap-7">
      {/* Section 1: Local Coding Agents (`agy` & `codex`) */}
      <View class="gap-3">
        <View class="flex-row items-center justify-between">
          <View class="gap-0.5">
            <Text class="text-sm font-semibold text-foreground">本机 Coding Agents</Text>
            <Text class="text-xs text-muted-foreground">
              直接通过原生协议驱动本机 CLI，完整保留各自工具、沙盒、Skills 与套餐额度
            </Text>
          </View>
          <View class="flex-row items-center gap-1.5">
            <Button
              variant="outline"
              size="xs"
              onPress={() => {
                agyPathDraft.set(runtimePaths()?.agy_bin ?? "agy");
                codexPathDraft.set(runtimePaths()?.codex_bin ?? "codex");
                editPathsOpen.set(true);
              }}
            >
              配置路径
            </Button>
            <Button
              variant="outline"
              size="xs"
              loading={localAgentsLoading()}
              onPress={() => void refreshLocalAgents(true)}
            >
              重新检测
            </Button>
          </View>
        </View>

        <View class="overflow-hidden rounded-xl bg-surface">
          <Each of={localAgents()} key={(a) => a.runtime}>
            {(agent, idx) => (
              <View>
                <If when={idx() > 0}>
                  <Separator />
                </If>
                <View class="flex-row items-center justify-between px-4 py-3">
                  <View class="flex-1 gap-1">
                    <View class="flex-row items-center gap-2">
                      <View
                        class={`h-2 w-2 rounded-full ${
                          agent().available ? "bg-success" : "bg-muted-foreground"
                        }`}
                      />
                      <Text class="text-sm font-medium text-foreground">
                        {agent().display_name}
                      </Text>
                      <If when={Boolean(agent().version)}>
                        <Badge variant="outline">{agent().version ?? ""}</Badge>
                      </If>
                      <If when={Boolean(agent().plan_label)}>
                        <Badge variant="secondary">{agent().plan_label ?? ""}</Badge>
                      </If>
                    </View>
                    <Text class="text-xs text-muted-foreground">
                      {agent().available
                        ? `路径：${agent().binary_path} · 已发现 ${agent().models.length} 个模型`
                        : agent().error ?? agent().install_hint}
                    </Text>
                  </View>
                  <Badge variant={agent().available ? "secondary" : "outline"}>
                    {agent().available ? "已就绪" : agent().installed ? "待登录" : "未安装"}
                  </Badge>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>

      {/* Section 2: Model Providers (API Keys / Compatible Gateways) */}
      <View class="gap-3">
        <View class="flex-row items-center justify-between">
          <View class="gap-0.5">
            <Text class="text-sm font-semibold text-foreground">模型服务商（API 直连）</Text>
            <Text class="text-xs text-muted-foreground">
              配置后可直接在主对话角色选择器中选用，也可用于轻量任务与摘要
            </Text>
          </View>
          <Button
            variant="default"
            size="xs"
            icon="plus"
            onPress={() => addDialogOpen.set(true)}
          >
            新增服务商
          </Button>
        </View>

        <View class="overflow-hidden rounded-xl bg-surface">
          <If
            when={providers().length > 0}
            else={
              <View class="items-center gap-2 px-4 py-7">
                <Text class="text-sm font-medium text-foreground">暂未配置 API 模型服务商</Text>
                <Text class="text-xs text-muted-foreground">
                  你可以直接使用本机 AGY / Codex，或添加 OpenAI / Gemini / DeepSeek / 兼容网关随时直连对话。
                </Text>
              </View>
            }
          >
            <Each of={providers()} key={(p) => p.id}>
              {(prov, idx) => {
                const testRes = () => providerTestResults()[prov().id];
                return (
                  <View>
                    <If when={idx() > 0}>
                      <Separator />
                    </If>
                    <View class="flex-row items-center justify-between gap-3 px-4 py-3">
                      <View class="flex-1 gap-0.5">
                        <View class="flex-row items-center gap-2">
                          <View class="h-2 w-2 rounded-full bg-success" />
                          <Text class="text-sm font-medium text-foreground">{prov().name}</Text>
                          <Badge variant="outline">{prov().default_model}</Badge>
                        </View>
                        <Text class="text-xs text-muted-foreground">{prov().base_url}</Text>
                        <If when={Boolean(testRes())}>
                          <Text
                            class={`text-xs ${
                              testRes()?.ok ? "text-success" : "text-destructive"
                            }`}
                          >
                            {testRes()?.message ?? ""}
                          </Text>
                        </If>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="xs"
                          loading={testingId() === prov().id}
                          onPress={async () => {
                            testingId.set(prov().id);
                            await testModelProvider(prov().id);
                            testingId.set(null);
                          }}
                        >
                          测试连接
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          icon="trash-2"
                          accessibilityLabel="删除服务商"
                          onPress={() => void removeModelProvider(prov().id)}
                        />
                      </View>
                    </View>
                  </View>
                );
              }}
            </Each>
          </If>
        </View>
      </View>

      {/* Section 3: Agent Roles / Profiles */}
      <View class="gap-3">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">
            角色与默认绑定（Agent Profiles）
          </Text>
          <Text class="text-xs text-muted-foreground">
            供主对话切换与 `.agents/skills/` 跨模型编排调用（如 `lila_invoke_agent`）
          </Text>
        </View>

        <View class="overflow-hidden rounded-xl bg-surface">
          <Each of={profiles()} key={(p) => p.id}>
            {(prof, idx) => (
              <View>
                <If when={idx() > 0}>
                  <Separator />
                </If>
                <View class="flex-row items-center justify-between px-4 py-2.5">
                  <View class="flex-1 gap-0.5">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-sm font-medium text-foreground">
                        {prof().display_name}
                      </Text>
                      <Badge variant="outline">
                        {prof().runtime === "agy"
                          ? "Antigravity"
                          : prof().runtime === "codex"
                            ? "Codex"
                            : "API 服务商"}
                      </Badge>
                      <Badge variant="secondary">
                        {prof().default_access === "read-only"
                          ? "只读"
                          : prof().default_access === "workspace"
                            ? "工作区"
                            : "完全权限"}
                      </Badge>
                    </View>
                    <Text class="text-xs text-muted-foreground">
                      {prof().model} · {prof().description}
                    </Text>
                  </View>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>

      {/* Add Provider Dialog */}
      <Dialog open={addDialogOpen()} onOpenChange={({ open }) => addDialogOpen.set(open)}>
        <DialogContent class="w-[460px]">
          <DialogHeader>
            <DialogTitle>新增模型服务商</DialogTitle>
            <DialogDescription>
              保存后将自动生成对应的直连对话角色，可在主界面输入框直接切换。
            </DialogDescription>
          </DialogHeader>

          <View class="gap-3 py-2">
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">服务商类型</Text>
              <Select
                value={provKind()}
                items={PROVIDER_KIND_OPTIONS.map((o) => ({ value: o.value, title: o.label }))}
                onChange={({ value }) => {
                  if (value) handleKindChange(value);
                }}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">显示名称</Text>
              <Input
                placeholder="例如：DeepSeek / 公司网关"
                value={provName()}
                onChange={({ value }) => provName.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">API Base URL</Text>
              <Input
                placeholder="https://api.openai.com/v1"
                value={provBaseUrl()}
                onChange={({ value }) => provBaseUrl.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">API Key</Text>
              <Input
                masked
                placeholder="sk-..."
                value={provApiKey()}
                onChange={({ value }) => provApiKey.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">默认模型 ID</Text>
              <Input
                placeholder="例如：gpt-4.1 / deepseek-chat"
                value={provModel()}
                onChange={({ value }) => provModel.set(value)}
              />
            </View>
          </View>

          <DialogFooter>
            <Button variant="outline" onPress={() => addDialogOpen.set(false)}>
              取消
            </Button>
            <Button
              variant="default"
              loading={savingProvider()}
              onPress={() => void handleSaveProvider()}
            >
              保存服务商
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Runtime Binary Paths Dialog */}
      <Dialog open={editPathsOpen()} onOpenChange={({ open }) => editPathsOpen.set(open)}>
        <DialogContent class="w-[440px]">
          <DialogHeader>
            <DialogTitle>本机 CLI 路径设置</DialogTitle>
            <DialogDescription>
              如果 `agy` 或 `codex` 不在默认 PATH 中，可填写完整可执行路径。
            </DialogDescription>
          </DialogHeader>
          <View class="gap-3 py-2">
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">Antigravity CLI (`agy`)</Text>
              <Input
                value={agyPathDraft()}
                onChange={({ value }) => agyPathDraft.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">Codex CLI (`codex`)</Text>
              <Input
                value={codexPathDraft()}
                onChange={({ value }) => codexPathDraft.set(value)}
              />
            </View>
          </View>
          <DialogFooter>
            <Button variant="outline" onPress={() => editPathsOpen.set(false)}>
              取消
            </Button>
            <Button
              variant="default"
              onPress={async () => {
                await saveRuntimePaths(agyPathDraft().trim(), codexPathDraft().trim());
                editPathsOpen.set(false);
              }}
            >
              保存并重测
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </View>
  );
}
