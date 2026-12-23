import { Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh-longbridge";
import { accessLabel, activeResponder, describeRoleModel, selectResponder } from "../chat";
import { openSettings, rightPaneOpen, roles } from "../store";

const palette = [
  { bg: "bg-avatar-slate-bg", ink: "bg-avatar-slate" },
  { bg: "bg-avatar-teal-bg", ink: "bg-avatar-teal" },
  { bg: "bg-avatar-orange-bg", ink: "bg-avatar-orange" },
  { bg: "bg-avatar-rose-bg", ink: "bg-avatar-rose" },
];

/**
 * Circular pastel robot avatar matching prototype `.bot` in both light and dark modes.
 */
export function Avatar(props: { name: string; size?: "xs" | "sm" | "md" }) {
  const tone = () => {
    const idx = roles().findIndex((r) => r.name === props.name);
    return palette[Math.max(0, idx) % palette.length];
  };
  const sz = () => (props.size === "xs" ? 18 : props.size === "sm" ? 22 : 28);
  const headW = () => (props.size === "xs" ? 11 : props.size === "sm" ? 13 : 17);
  const headH = () => (props.size === "xs" ? 8 : props.size === "sm" ? 9 : 12);
  const visorW = () => (props.size === "xs" ? 8 : props.size === "sm" ? 9 : 12);
  const visorH = () => (props.size === "xs" ? 4 : props.size === "sm" ? 5 : 6);

  return (
    <View
      class={`shrink-0 items-center justify-center rounded-full ${tone().bg}`}
      style={{ width: sz(), height: sz() }}
    >
      {/* Antennae */}
      <View
        class="flex-row justify-between"
        style={{ width: Math.round(headW() * 0.56), marginBottom: 0.5 }}
      >
        <View class={`rounded-full ${tone().ink}`} style={{ width: 1.5, height: 2.5 }} />
        <View class={`rounded-full ${tone().ink}`} style={{ width: 1.5, height: 2.5 }} />
      </View>
      {/* Robot head + visor + eyes */}
      <View
        class={`items-center justify-center rounded-[4px] ${tone().ink}`}
        style={{ width: headW(), height: headH() }}
      >
        <View
          class="flex-row items-center justify-center gap-[2px] rounded-[2px] bg-avatar-visor"
          style={{ width: visorW(), height: visorH() }}
        >
          <View class={`rounded-full ${tone().ink}`} style={{ width: 1.5, height: 3 }} />
          <View class={`rounded-full ${tone().ink}`} style={{ width: 1.5, height: 3 }} />
        </View>
      </View>
    </View>
  );
}

export function Members(props: { narrow: boolean }) {
  const expandedId = signal<string | null>(null);

  return (
    <View class="flex-1 overflow-hidden">
      {/* Drawer Header aligned to 29px centerline */}
      <View
        desktop={{ windowDrag: true }}
        class="h-[46px] flex-row items-center justify-between border-b border-border px-3.5"
      >
        <Text class="text-sm font-semibold text-foreground">角色</Text>
        <View class="flex-row items-center gap-0.5">
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            icon="plus"
            accessibilityLabel="管理角色"
            onPress={() => openSettings("roles")}
          />
          <Button
            variant="ghost"
            iconOnly
            icon="x"
            size="xs"
            accessibilityLabel="关闭角色"
            onPress={() => rightPaneOpen.set(false)}
          />
        </View>
      </View>

      <Scroll class="flex-1 px-3.5 py-3">
        <View class="gap-2">
          <Text class="text-xs leading-relaxed text-muted-foreground">
            所有项目共用。输入 @ 可切换本轮响应者；实际执行权限取角色上限与输入区权限的较严者。
          </Text>

          <Each of={roles()} key={(r) => r.id}>
            {(r) => {
              const isCurrent = () => activeResponder()?.id === r().id;
              const isOpen = () => expandedId() === r().id;
              return (
                <View
                  class={`rounded-xl border ${
                    isCurrent() ? "border-border bg-panel" : "border-border/70 bg-background"
                  }`}
                >
                  <View class="flex-row items-center gap-2 p-2.5">
                    <View
                      role="button"
                      accessibilityLabel={`查看角色 ${r().name}`}
                      class="flex-1 flex-row items-center gap-2.5 overflow-hidden"
                      onPress={() => expandedId.set(isOpen() ? null : r().id)}
                    >
                      <Avatar name={r().name} />
                      <View class="flex-1 gap-0.5 overflow-hidden">
                        <View class="flex-row items-center gap-1.5">
                          <Text class="truncate text-[13.5px] font-semibold text-foreground">
                            {r().name}
                          </Text>
                          <If when={r().lead}>
                            <Text class="rounded bg-soft px-1.5 py-0.5 text-[11px] text-muted-foreground">
                              默认
                            </Text>
                          </If>
                          <Text class="rounded bg-soft px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {accessLabel(r().max_access)}
                          </Text>
                        </View>
                        <Text class="truncate text-xs text-muted-foreground">
                          {describeRoleModel(r())}
                        </Text>
                      </View>
                    </View>
                    <Button
                      size="xs"
                      variant={isCurrent() ? "secondary" : "ghost"}
                      accessibilityLabel={`切换响应者 ${r().name}`}
                      onPress={() => {
                        selectResponder(r().id, true);
                        if (props.narrow) rightPaneOpen.set(false);
                      }}
                    >
                      {isCurrent() ? "已选" : "@"}
                    </Button>
                  </View>

                  <If when={isOpen()}>
                    <View class="gap-2 border-t border-border px-3 py-2.5">
                      <Text class="text-xs leading-relaxed text-muted-foreground">
                        {r().prompt || "暂无职责描述"}
                      </Text>
                      <View class="flex-row">
                        <Button
                          size="xs"
                          variant="outline"
                          onPress={() => openSettings("roles")}
                        >
                          编辑角色
                        </Button>
                      </View>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
