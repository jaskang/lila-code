import { signal, Text, View } from "nsh";
import {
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
  editModelProvider,
  localAgents,
  localAgentsLoading,
  modelFamilies,
  providers,
  providerTestResults,
  refreshLocalAgents,
  removeModelProvider,
  runtimePaths,
  saveRuntimePaths,
  testModelProvider,
} from "../../store";
import type { ModelProviderView, ProviderKind } from "../../types";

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
  const provFormError = signal("");
  const savingProvider = signal(false);
  const testingId = signal<string | null>(null);

  const editPathsOpen = signal(false);
  const agyPathDraft = signal("");
  const codexPathDraft = signal("");

  const editingProvider = signal<ModelProviderView | null>(null);
  const editProvName = signal("");
  const editProvUrl = signal("");
  const editProvModel = signal("");
  const editProvKey = signal("");

  const openProviderEditor = (p: ModelProviderView) => {
    editingProvider.set(p);
    editProvName.set(p.name);
    editProvUrl.set(p.base_url);
    editProvModel.set(p.default_model);
    editProvKey.set("");
  };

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
    if (!provName().trim()) {
      provFormError.set("请填写服务商名称");
      return;
    }
    if (!provApiKey().trim()) {
      provFormError.set("请填写 API Key");
      return;
    }
    if (!provModel().trim()) {
      provFormError.set("请填写默认模型 ID");
      return;
    }
    provFormError.set("");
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
      provFormError.set("");
      addDialogOpen.set(false);
    }
  };

  return (
    <View class="gap-8">
      {/* Section 1: Local Coding Agents + Their Real Discovered Models */}
      <View class="gap-2.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-xs font-medium text-muted-foreground">本机 Coding Agents</Text>
          <View class="flex-row items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              loading={localAgentsLoading()}
              class="text-muted-foreground"
              onPress={() => void refreshLocalAgents(true)}
            >
              重新检测
            </Button>
            <Button
              variant="ghost"
              size="xs"
              class="text-muted-foreground"
              onPress={() => {
                agyPathDraft.set(runtimePaths()?.agy_bin ?? "agy");
                codexPathDraft.set(runtimePaths()?.codex_bin ?? "codex");
                editPathsOpen.set(true);
              }}
            >
              CLI 路径
            </Button>
          </View>
        </View>

        <View class="rounded-lg border border-border">
          <Each of={localAgents()} key={(a) => a.runtime}>
            {(agent, idx) => (
              <View>
                <If when={idx() > 0}>
                  <Separator />
                </If>
                <View class="gap-2 px-4 py-3">
                  <View class="flex-row items-center justify-between">
                    <View class="flex-1 gap-0.5">
                      <View class="flex-row items-center gap-2">
                        <View
                          class={`h-1.5 w-1.5 rounded-full ${
                            agent().available ? "bg-success" : "bg-muted-foreground/40"
                          }`}
                        />
                        <Text class="text-sm font-medium text-foreground">
                          {agent().display_name}
                        </Text>
                        <If when={Boolean(agent().version)}>
                          <Text class="text-xs text-muted-foreground">
                            {agent().version ?? ""}
                          </Text>
                        </If>
                      </View>
                      <If when={!agent().available}>
                        <Text class="pl-3.5 text-xs text-muted-foreground">
                          {agent().error ?? agent().install_hint}
                        </Text>
                      </If>
                    </View>
                    <Text class="text-xs text-muted-foreground">
                      {agent().available
                        ? `${modelFamilies().filter((f) => f.runtime === agent().runtime).length} 个可用模型`
                        : agent().installed
                          ? "待登录"
                          : "未安装"}
                    </Text>
                  </View>

                  <If when={agent().available && agent().models.length > 0}>
                    <View class="flex-row flex-wrap gap-1.5 pl-3.5">
                      <Each
                        of={modelFamilies().filter((f) => f.runtime === agent().runtime)}
                        key={(f) => f.key}
                      >
                        {(fam) => (
                          <View class="flex-row items-center gap-1 rounded-md bg-surface px-2 py-0.5">
                            <Text class="font-mono text-xs text-muted-foreground">
                              {fam().displayName}
                            </Text>
                            <If when={fam().supportsFast}>
                              <Text class="text-[10px] font-semibold text-primary">Fast</Text>
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>

      {/* Section 2: Model Providers (Optional API Direct) */}
      <View class="gap-2.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-xs font-medium text-muted-foreground">API 模型服务商（可选）</Text>
          <Button
            variant="ghost"
            size="xs"
            icon="plus"
            class="text-foreground"
            onPress={() => addDialogOpen.set(true)}
          >
            新增
          </Button>
        </View>

        <View class="rounded-lg border border-border">
          <If
            when={providers().length > 0}
            else={
              <View class="px-4 py-6">
                <Text class="text-xs text-muted-foreground">
                  暂未配置 API 服务商。如需直连 OpenAI / DeepSeek / Anthropic 等 API 模型，可在此添加。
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
                          <Text class="text-sm font-medium text-foreground">{prov().name}</Text>
                          <Text class="font-mono text-xs text-muted-foreground">
                            {prov().default_model}
                          </Text>
                        </View>
                        <Text class="text-xs text-muted-foreground/80">{prov().base_url}</Text>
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
                      <View class="flex-row items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          loading={testingId() === prov().id}
                          class="text-muted-foreground"
                          onPress={async () => {
                            testingId.set(prov().id);
                            await testModelProvider(prov().id);
                            testingId.set(null);
                          }}
                        >
                          测试
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          class="text-muted-foreground"
                          onPress={() => openProviderEditor(prov())}
                        >
                          编辑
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

      {/* Add Provider Dialog */}
      <Dialog open={addDialogOpen()} onOpenChange={({ open }) => addDialogOpen.set(open)}>
        <DialogContent class="w-[440px]">
          <DialogHeader>
            <DialogTitle>新增模型服务商</DialogTitle>
            <DialogDescription>保存后可直接在对话区域的模型选择器中使用。</DialogDescription>
          </DialogHeader>

          <View class="gap-3 py-2">
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">类型</Text>
              <Select
                value={provKind()}
                items={PROVIDER_KIND_OPTIONS.map((o) => ({ value: o.value, title: o.label }))}
                onChange={({ value }) => {
                  if (value) handleKindChange(value);
                }}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">名称</Text>
              <Input
                placeholder="例如：DeepSeek"
                value={provName()}
                onChange={({ value }) => provName.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">Base URL</Text>
              <Input
                placeholder="https://api.openai.com/v1"
                value={provBaseUrl()}
                onChange={({ value }) => provBaseUrl.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">API Key</Text>
              <Input
                masked
                placeholder="sk-..."
                value={provApiKey()}
                onChange={({ value }) => provApiKey.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">默认模型</Text>
              <Input
                placeholder="例如：gpt-4.1 / deepseek-chat"
                value={provModel()}
                onChange={({ value }) => provModel.set(value)}
              />
            </View>
            <If when={provFormError().length > 0}>
              <Text class="text-xs text-destructive">{provFormError()}</Text>
            </If>
          </View>

          <DialogFooter>
            <Button variant="ghost" onPress={() => addDialogOpen.set(false)}>
              取消
            </Button>
            <Button
              variant="default"
              loading={savingProvider()}
              onPress={() => void handleSaveProvider()}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Provider Dialog */}
      <Dialog
        open={Boolean(editingProvider())}
        onOpenChange={({ open }) => {
          if (!open) editingProvider.set(null);
        }}
      >
        <DialogContent class="w-[440px]">
          <DialogHeader>
            <DialogTitle>编辑模型服务商</DialogTitle>
            <DialogDescription>留空 API Key 将保持原密钥不变。</DialogDescription>
          </DialogHeader>
          <View class="gap-3 py-2">
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">名称</Text>
              <Input value={editProvName()} onChange={({ value }) => editProvName.set(value)} />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">Base URL</Text>
              <Input value={editProvUrl()} onChange={({ value }) => editProvUrl.set(value)} />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">默认模型</Text>
              <Input value={editProvModel()} onChange={({ value }) => editProvModel.set(value)} />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">新 API Key（可选）</Text>
              <Input
                masked
                placeholder="留空保持不变"
                value={editProvKey()}
                onChange={({ value }) => editProvKey.set(value)}
              />
            </View>
          </View>
          <DialogFooter>
            <Button variant="ghost" onPress={() => editingProvider.set(null)}>
              取消
            </Button>
            <Button
              variant="default"
              onPress={async () => {
                const target = editingProvider();
                if (!target) return;
                const ok = await editModelProvider(target.id, {
                  name: editProvName().trim() || undefined,
                  base_url: editProvUrl().trim() || undefined,
                  default_model: editProvModel().trim() || undefined,
                  api_key: editProvKey().trim() || undefined,
                });
                if (ok) editingProvider.set(null);
              }}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Runtime Binary Paths Dialog */}
      <Dialog open={editPathsOpen()} onOpenChange={({ open }) => editPathsOpen.set(open)}>
        <DialogContent class="w-[420px]">
          <DialogHeader>
            <DialogTitle>CLI 路径</DialogTitle>
            <DialogDescription>自定义本机可执行文件路径。</DialogDescription>
          </DialogHeader>
          <View class="gap-3 py-2">
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">agy</Text>
              <Input
                value={agyPathDraft()}
                onChange={({ value }) => agyPathDraft.set(value)}
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">codex</Text>
              <Input
                value={codexPathDraft()}
                onChange={({ value }) => codexPathDraft.set(value)}
              />
            </View>
          </View>
          <DialogFooter>
            <Button variant="ghost" onPress={() => editPathsOpen.set(false)}>
              取消
            </Button>
            <Button
              variant="default"
              onPress={async () => {
                await saveRuntimePaths(agyPathDraft().trim(), codexPathDraft().trim());
                editPathsOpen.set(false);
              }}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </View>
  );
}
