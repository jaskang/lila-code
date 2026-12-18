import { Text, View } from "nsh";
import { Badge, Button, Separator } from "nsh-longbridge";
import { CORE_BASE_URL } from "../../api";
import {
  applyThemeChoice,
  bootApp,
  coreBootNote,
  coreConnected,
  latestSeq,
  runtimePaths,
  themeChoice,
  type ThemeChoice,
} from "../../store";

export function AppearancePanel() {
  return (
    <View class="gap-7">
      <View class="gap-3">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">外观与主题</Text>
          <Text class="text-xs text-muted-foreground">
            基于 Rex Merino 实色设计体系与 Lila 语义色，支持即时切换深浅外观
          </Text>
        </View>

        <View class="flex-row items-center justify-between rounded-xl bg-surface px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium text-foreground">界面外观</Text>
            <Text class="text-xs text-muted-foreground">
              当前主题：Merino（深色 `#0d1117` / 浅色 `#ffffff`）
            </Text>
          </View>
          <View class="flex-row items-center gap-1">
            {(
              [
                ["system", "跟随系统"],
                ["light", "浅色"],
                ["dark", "深色"],
              ] as Array<[ThemeChoice, string]>
            ).map(([mode, label]) => (
              <Button
                variant={themeChoice() === mode ? "default" : "outline"}
                size="xs"
                onPress={() => applyThemeChoice(mode)}
              >
                {label}
              </Button>
            ))}
          </View>
        </View>
      </View>

      <View class="gap-3">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">本地宿主服务（lila-core）</Text>
          <Text class="text-xs text-muted-foreground">
            桌面端自动托管本地 Core 进程并通过标准 HTTP + WebSocket 协议通信
          </Text>
        </View>

        <View class="overflow-hidden rounded-xl bg-surface">
          <View class="flex-row items-center justify-between px-4 py-3">
            <View class="gap-0.5">
              <Text class="text-sm font-medium text-foreground">运行状态</Text>
              <Text class="text-xs text-muted-foreground">
                {CORE_BASE_URL} · {coreBootNote()} · 事件序号 #{latestSeq()}
              </Text>
            </View>
            <View class="flex-row items-center gap-2">
              <Badge variant={coreConnected() ? "secondary" : "destructive"}>
                {coreConnected() ? "在线" : "离线"}
              </Badge>
              <Button variant="outline" size="xs" onPress={() => void bootApp()}>
                重连
              </Button>
            </View>
          </View>
          <Separator />
          <View class="flex-row items-center justify-between px-4 py-3">
            <View class="gap-0.5">
              <Text class="text-sm font-medium text-foreground">本地数据目录</Text>
              <Text class="font-mono text-xs text-muted-foreground">
                {runtimePaths()?.data_dir ?? "—"}
              </Text>
            </View>
          </View>
        </View>
      </View>

      <View class="gap-3">
        <View class="flex-row items-center justify-between rounded-xl bg-surface px-4 py-3">
          <View class="gap-0.5">
            <View class="flex-row items-center gap-2">
              <Text class="text-sm font-medium text-foreground">手机端远程控制与审批</Text>
              <Badge variant="outline">二期规划</Badge>
            </View>
            <Text class="text-xs text-muted-foreground">
              底层已具备 `seq` 增量事件同步、Bearer 鉴权与幂等 Human Gate，二期将开放扫码配对与 NSH iOS/Android 客户端接入。
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
