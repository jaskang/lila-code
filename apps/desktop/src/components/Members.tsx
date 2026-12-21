import { Scroll, Text, View } from "nsh";
import { Button, DropdownMenu, DropdownMenuItem } from "nsh-longbridge";
import { dialog, rightPaneOpen, roles } from "../store";
import { members, describe, membership, addMention } from "../chat";

const shades = [
  "bg-primary",
  "bg-avatar-teal",
  "bg-avatar-orange",
  "bg-info",
  "bg-warning",
  "bg-avatar-rose",
];
export function Avatar(props: { name: string; small?: boolean }) {
  const color = () =>
    shades[
      Math.max(
        0,
        roles().findIndex((r) => r.name === props.name),
      ) % shades.length
    ];
  return (
    <View
      class={`shrink-0 items-center justify-center rounded-lg ${color()}/15`}
      style={{ width: props.small ? 22 : 34, height: props.small ? 22 : 34 }}
    >
      <View class="flex-row justify-between" style={{ width: props.small ? 10 : 15 }}>
        <View class={color()} style={{ width: 2, height: 3 }} />
        <View class={color()} style={{ width: 2, height: 3 }} />
      </View>
      <View
        class={`flex-row items-center justify-center rounded ${color()}`}
        style={{ width: props.small ? 15 : 21, height: props.small ? 11 : 15 }}
      >
        <View
          class="flex-row items-center justify-center gap-1 rounded-sm bg-white"
          style={{ width: props.small ? 11 : 15, height: props.small ? 6 : 8 }}
        >
          <View class="h-1 w-0.5 bg-black" />
          <View class="h-1 w-0.5 bg-black" />
        </View>
      </View>
    </View>
  );
}

function Group(props: { joined: boolean; narrow: boolean }) {
  const list = () => (props.joined ? members() : roles().filter((r) => !members().includes(r)));
  function mention(id: string) {
    addMention(id);
    if (props.narrow) rightPaneOpen.set(false);
  }
  return (
    <If when={list().length > 0}>
      <View class="gap-1 pb-2 pt-1">
        <If when={!props.joined}>
          <Text class="mb-1 px-2 text-xs font-medium text-muted-foreground">其他角色</Text>
        </If>
        <Each of={list()} key={(r) => r.id}>
          {(r) => (
            <View class="flex-row items-center rounded-lg px-1 hover:bg-accent">
              <View
                class="flex-1 flex-row items-center gap-2.5 py-3 pl-1"
                role="button"
                accessibilityLabel={`提及 ${r().name}`}
                tooltip={props.joined ? `@${r().name}` : "发送后加入群聊"}
                onPress={() => mention(r().id)}
              >
                <Avatar name={r().name} />
                <View class="flex-1 gap-1">
                  <Text class="truncate text-sm font-medium text-foreground">{r().name}</Text>
                  <Text class="truncate text-xs text-muted-foreground">{describe(r())}</Text>
                </View>
              </View>
              <If when={!props.joined}>
                <Button
                  variant="ghost"
                  size="xs"
                  accessibilityLabel={`加入群聊 ${r().name}`}
                  tooltip="加入群聊"
                  iconOnly
                  icon="plus"
                  onPress={() => void membership(r().id, true)}
                />
              </If>
              <DropdownMenu
                trigger={
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    icon="ellipsis"
                    accessibilityLabel={`成员操作 ${r().name}`}
                  />
                }
              >
                <DropdownMenuItem onSelect={() => dialog("role", r().id)}>
                  编辑角色
                </DropdownMenuItem>
                <If when={!r().lead && props.joined}>
                  <DropdownMenuItem onSelect={() => void membership(r().id, false)}>
                    移出群聊
                  </DropdownMenuItem>
                </If>
              </DropdownMenu>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}
export function Members(props: { narrow: boolean }) {
  return (
    <View class="flex-1 px-3">
      <View desktop={{ windowDrag: true }} class="h-11 flex-row items-center gap-2 px-1">
        <Text class="flex-1 text-sm font-semibold text-foreground">群成员</Text>
        <Button
          variant="ghost"
          iconOnly
          icon="plus"
          size="xs"
          accessibilityLabel="创建角色"
          tooltip="创建角色"
          onPress={() => dialog("role")}
        />
        <Button
          variant="ghost"
          iconOnly
          icon="x"
          size="xs"
          accessibilityLabel="关闭成员"
          onPress={() => rightPaneOpen.set(false)}
        />
      </View>
      <Scroll class="flex-1">
        <Group joined={true} narrow={props.narrow} />
        <Group joined={false} narrow={props.narrow} />
      </Scroll>
    </View>
  );
}
