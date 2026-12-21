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
} from "../../store";

const modes = [
  ["system", "自动"],
  ["light", "浅色"],
  ["dark", "深色"],
] as const;

export function AppearancePanel() {
  const dataDir = () => runtimePaths()?.data_dir ?? "";
  return (
    <View>
      <View class="flex-row items-center justify-between py-4">
        <Text class="text-sm text-foreground">主题</Text>
        <View class="flex-row gap-0.5 rounded-lg bg-muted p-0.5">
          {modes.map(([mode, label]) => (
            <Button
              variant={themeChoice() === mode ? "outline" : "ghost"}
              selected={themeChoice() === mode}
              size="xs"
              onPress={() => applyThemeChoice(mode)}
            >
              {label}
            </Button>
          ))}
        </View>
      </View>
      <Separator />
      <View class="flex-row items-center justify-between gap-3 py-4">
        <Text class="text-sm text-foreground">本地服务</Text>
        <If
          when={coreConnected()}
          else={
            <Button variant="outline" size="sm" onPress={() => void bootApp()}>
              重新连接
            </Button>
          }
        >
          <Text
            class="text-sm text-muted-foreground"
            tooltip={`${CORE_BASE_URL} · #${latestSeq()}`}
          >
            已连接
          </Text>
        </If>
      </View>
      <If when={!!dataDir()}>
        <Separator />
        <View class="flex-row items-center gap-3 py-4">
          <Text class="text-sm text-foreground">数据与日志</Text>
          <Text class="flex-1 truncate text-right font-mono text-xs text-muted-foreground">
            {dataDir()}
          </Text>
          <Button
            variant="ghost"
            size="xs"
            icon="copy"
            iconOnly
            accessibilityLabel="复制数据目录"
            tooltip="复制数据目录"
            onPress={() => void copyToClipboard(dataDir(), "已复制数据目录")}
          />
        </View>
      </If>
    </View>
  );
}
