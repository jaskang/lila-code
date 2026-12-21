import { Text, View } from "nsh";
import { Button, Separator } from "nsh-longbridge";
import { CORE_BASE_URL } from "../../api";
import {
  applyThemeChoice,
  bootApp,
  copyToClipboard,
  coreConnected,
  latestSeq,
  runtimePaths,
  themeChoice,
  type ThemeChoice,
} from "../../store";

export function AppearancePanel() {
  const dataDir = () => runtimePaths()?.data_dir ?? "";

  return (
    <View class="gap-8">
      {/* Appearance */}
      <View class="gap-2.5">
        <Text class="text-xs font-medium text-muted-foreground">外观</Text>

        <View class="rounded-lg border border-border">
          <View class="flex-row items-center justify-between px-4 py-3">
            <View class="gap-0.5">
              <Text class="text-sm font-medium text-foreground">主题模式</Text>
              <Text class="text-xs text-muted-foreground">偏好会自动保存并在下次启动生效</Text>
            </View>
            <View class="flex-row items-center gap-0.5 rounded-md bg-surface p-0.5">
              {(
                [
                  ["system", "自动"],
                  ["light", "浅色"],
                  ["dark", "深色"],
                ] as Array<[ThemeChoice, string]>
              ).map(([mode, label]) => (
                <Button
                  variant={themeChoice() === mode ? "secondary" : "ghost"}
                  size="xs"
                  class={
                    themeChoice() === mode
                      ? "font-medium text-foreground"
                      : "text-muted-foreground"
                  }
                  onPress={() => applyThemeChoice(mode)}
                >
                  {label}
                </Button>
              ))}
            </View>
          </View>
        </View>
      </View>

      {/* Local Core Service */}
      <View class="gap-2.5">
        <Text class="text-xs font-medium text-muted-foreground">本地宿主服务与安全</Text>

        <View class="rounded-lg border border-border">
          <View class="flex-row items-center justify-between px-4 py-3">
            <View class="gap-0.5">
              <View class="flex-row items-center gap-2">
                <View
                  class={`h-1.5 w-1.5 rounded-full ${
                    coreConnected() ? "bg-success" : "bg-destructive"
                  }`}
                />
                <Text class="text-sm font-medium text-foreground">
                  lila-core {coreConnected() ? "在线运行中" : "离线"}
                </Text>
              </View>
              <Text class="pl-3.5 font-mono text-xs text-muted-foreground">
                {CORE_BASE_URL} · 事件序列 #{latestSeq()}
              </Text>
            </View>
            <Button
              variant="secondary"
              size="xs"
              onPress={() => void bootApp()}
            >
              重新连接
            </Button>
          </View>

          <Separator />

          <View class="flex-row items-center justify-between gap-3 px-4 py-3">
            <View class="flex-1 gap-0.5">
              <Text class="text-sm font-medium text-foreground">数据与日志目录</Text>
              <Text class="font-mono text-xs text-muted-foreground">
                {dataDir() || "—"}
              </Text>
            </View>
            <If when={dataDir().length > 0}>
              <Button
                variant="ghost"
                size="xs"
                icon="copy"
                class="text-muted-foreground"
                onPress={() => void copyToClipboard(dataDir(), "已复制数据目录路径")}
              >
                复制
              </Button>
            </If>
          </View>

          <Separator />

          <View class="flex-row items-center justify-between px-4 py-3">
            <View class="gap-0.5">
              <Text class="text-sm font-medium text-foreground">本地鉴权保护</Text>
              <Text class="text-xs text-muted-foreground">
                已启用本机随机 256-bit 密钥（auth.token）与回环 CORS 白名单
              </Text>
            </View>
            <Text class="text-xs font-medium text-success">已保护</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
