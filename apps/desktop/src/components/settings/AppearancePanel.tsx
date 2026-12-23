import { Text, View } from "nsh";
import { Button, Select, Separator } from "nsh-longbridge";
import { CORE_BASE_URL } from "../../api";
import {
  applyThemeChoice,
  bootApp,
  copyToClipboard,
  coreConnected,
  defaultNewTaskAccess,
  latestSeq,
  runtimePaths,
  setDefaultNewTaskAccess,
  themeChoice,
} from "../../store";

const modes = [
  ["system", "跟随系统"],
  ["light", "浅色"],
  ["dark", "深色"],
] as const;

const shortcuts = [
  ["命令面板 / 全局搜索", "⌘K"],
  ["查找当前对话", "⌘F"],
  ["运行中立即补充", "⌘↵"],
  ["展开 / 收起侧栏", "⌘B"],
  ["打开 / 关闭审阅", "⌘I"],
  ["打开设置", "⌘,"],
  ["关闭浮层 / 收起长草稿", "Esc"],
] as const;

export function AppearancePanel() {
  const dataDir = () => runtimePaths()?.data_dir ?? "";
  return (
    <View class="gap-6">
      <View class="rounded-xl border border-border bg-background px-[15px]">
        <View class="min-h-[54px] flex-row items-center justify-between py-3">
          <Text class="text-[13.5px] font-medium text-foreground">外观主题</Text>
          <View class="flex-row gap-0.5 rounded-[9px] bg-soft p-[3px]">
            {modes.map(([mode, label]) => {
              const active = () => themeChoice() === mode;
              return (
                <View
                  role="button"
                  accessibilityLabel={label}
                  class={`h-6 items-center justify-center rounded-[6px] px-2.5 ${
                    active() ? "border border-border bg-background" : "hover:bg-accent"
                  }`}
                  onPress={() => applyThemeChoice(mode)}
                >
                  <Text
                    class={`text-[12px] ${
                      active() ? "font-medium text-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {label}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>

        <Separator />

        <View class="min-h-[54px] flex-row items-center justify-between gap-3 py-3">
          <View class="gap-0.5">
            <Text class="text-[13.5px] font-medium text-foreground">新对话默认权限上限</Text>
            <Text class="text-[12px] text-muted-foreground">实际执行权限与角色权限上限取较严者</Text>
          </View>
          <Select
            size="sm"
            triggerClass="min-w-[132px]"
            value={defaultNewTaskAccess()}
            items={[
              { value: "read-only", title: "只读" },
              { value: "workspace", title: "工作区可写" },
              { value: "full", title: "完全权限" },
            ]}
            onChange={({ value }) => {
              if (value === "read-only" || value === "workspace" || value === "full") {
                setDefaultNewTaskAccess(value);
              }
            }}
          />
        </View>

        <Separator />

        <View class="min-h-[52px] flex-row items-center justify-between gap-3 py-3">
          <Text class="text-[13.5px] font-medium text-foreground">本地 Core 服务</Text>
          <If
            when={coreConnected()}
            else={
              <Button variant="outline" size="sm" onPress={() => void bootApp()}>
                重新连接
              </Button>
            }
          >
            <Text class="font-mono text-xs text-success-foreground">
              {`在线 · ${CORE_BASE_URL} · #${latestSeq()}`}
            </Text>
          </If>
        </View>

        <If when={!!dataDir()}>
          <Separator />
          <View class="min-h-[52px] flex-row items-center gap-3 py-3">
            <Text class="text-[13.5px] font-medium text-foreground">数据与日志目录</Text>
            <Text class="flex-1 truncate text-right font-mono text-xs text-muted-foreground">
              {dataDir()}
            </Text>
            <Button
              variant="ghost"
              size="sm"
              icon="copy"
              iconOnly
              iconClass="text-muted-foreground"
              accessibilityLabel="复制数据目录"
              onPress={() => void copyToClipboard(dataDir(), "已复制数据目录")}
            />
          </View>
        </If>
      </View>

      {/* Keyboard Shortcuts Reference */}
      <View class="gap-2">
        <Text class="text-[13.5px] font-semibold text-foreground">快捷键速查</Text>
        <View class="rounded-xl border border-border bg-background px-[15px] py-1">
          {shortcuts.map(([label, keys], idx) => (
            <View>
              {idx > 0 ? <Separator /> : null}
              <View class="flex-row items-center justify-between py-2.5">
                <Text class="text-[13px] text-foreground">{label}</Text>
                <Text class="rounded bg-soft px-2 py-0.5 font-mono text-[11.5px] text-muted-foreground">
                  {keys}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}
