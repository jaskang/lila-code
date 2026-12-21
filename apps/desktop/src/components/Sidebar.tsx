import { Scroll, Text, View } from "nsh";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Icon,
} from "nsh-longbridge";
import {
  appMode,
  bootApp,
  commandPaletteOpen,
  coreConnected,
  dialog,
  newTopic,
  openChat,
  overview,
  pending,
  pickAndAddProject,
  projects,
  selectedProjectId,
  selectedTaskId,
  settingsTab,
  sidebarOpen,
  spaceId,
  spaces,
  syncSpace,
  tasks,
  activity,
  failures,
  relays,
  report,
  openSettings,
} from "../store";
import { archiveTopic } from "../chat";
import { settingsPages } from "../settings";

function Status(props: { id: string }) {
  const label = () =>
    pending().some((g) => g.task_id === props.id)
      ? "待确认"
      : relays()[props.id] || ["starting", "running"].includes(activity()[props.id])
        ? "运行中"
        : activity()[props.id] === "failed" || failures()[props.id]
          ? "失败"
          : "";
  return (
    <Text
      class={`text-xs ${label() === "失败" ? "text-destructive-foreground" : label() === "待确认" ? "text-warning-foreground" : "text-sidebar-primary"}`}
    >
      {label()}
    </Text>
  );
}

export function Sidebar() {
  return (
    <View class="h-full w-[234px] shrink-0">
      <View
        desktop={{ windowDrag: true }}
        class="h-14 flex-row items-center gap-1 pr-2"
        style={{ paddingLeft: 78 }}
      >
        <View class="flex-1 overflow-hidden">
          <If
            when={appMode() === "workspace"}
            else={
              <Button
                variant="ghost"
                size="sm"
                icon="chevron-left"
                class="justify-start"
                onPress={() => appMode.set("workspace")}
              >
                返回工作区
              </Button>
            }
          >
            <DropdownMenu
              placement="bottom"
              align="start"
              trigger={
                <Button
                  variant="ghost"
                  iconEnd="chevron-down"
                  class="w-full justify-start"
                  size="sm"
                >
                  {spaces().find((s) => s.id === spaceId())?.name ?? "选择空间"}
                </Button>
              }
            >
              <Each of={spaces()} key={(s) => s.id}>
                {(s) => (
                  <DropdownMenuItem
                    onSelect={() => {
                      if (s().id !== spaceId()) void syncSpace(s().id).catch(report);
                    }}
                  >
                    {s().name}
                  </DropdownMenuItem>
                )}
              </Each>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => dialog("space")}>＋ 新建空间</DropdownMenuItem>
            </DropdownMenu>
          </If>
        </View>
        <Button
          variant="ghost"
          size="xs"
          iconOnly
          icon="chevron-left"
          accessibilityLabel="收起侧栏"
          onPress={() => sidebarOpen.set(false)}
        />
      </View>
      <If
        when={appMode() === "settings"}
        else={
          <View class="flex-1 gap-1 px-3 pb-2">
            <Button
              variant={selectedProjectId() === overview()?.id ? "secondary" : "ghost"}
              icon="layout-dashboard"
              size="sm"
              class="justify-start"
              onPress={() => openChat(overview()?.chat_id ?? "")}
            >
              空间概览
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="search"
              class="justify-start"
              tooltip="搜索 (⌘K)"
              onPress={() => commandPaletteOpen.set(true)}
            >
              搜索
            </Button>
            <If when={pending().length > 0}>
              <Button
                variant="ghost"
                size="sm"
                icon="activity"
                class="justify-start"
                onPress={() => dialog("pending")}
              >
                {`待确认   ${pending().length}`}
              </Button>
            </If>
            <View class="mt-3 flex-row items-center justify-between px-2">
              <Text class="text-xs font-medium text-sidebar-foreground">项目</Text>
              <DropdownMenu
                align="end"
                trigger={
                  <Button
                    variant="ghost"
                    size="xs"
                    icon="plus"
                    iconOnly
                    accessibilityLabel="新建项目"
                    tooltip="新建项目"
                  />
                }
              >
                <DropdownMenuItem onSelect={() => void pickAndAddProject()}>
                  打开代码仓库…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => dialog("project")}>
                  创建无仓库项目
                </DropdownMenuItem>
              </DropdownMenu>
            </View>
            <Scroll class="flex-1">
              <Each of={projects().filter((p) => !p.overview)} key={(p) => p.id}>
                {(p) => (
                  <View class="mb-2">
                    <View
                      class={`h-8 flex-row items-center gap-1 rounded-full border pr-1 ${p().chat_id === selectedTaskId() ? "border-sidebar-border bg-sidebar-accent" : "border-transparent hover:bg-sidebar-accent"}`}
                    >
                      <View
                        class="h-full flex-1 flex-row items-center gap-2 pl-2"
                        role="button"
                        accessibilityLabel={`项目 ${p().name}`}
                        onPress={() => openChat(p().chat_id)}
                      >
                        <View
                          class={`h-6 w-6 items-center justify-center rounded-md ${p().managed ? "bg-warning/15" : ""}`}
                        >
                          <Icon
                            name={p().managed ? "archive" : "folder"}
                            class={p().managed ? "text-warning-foreground" : "text-sidebar-primary"}
                            size="xs"
                          />
                        </View>
                        <Text
                          class={`flex-1 truncate text-sm font-medium ${p().chat_id === selectedTaskId() ? "text-sidebar-accent-foreground" : "text-sidebar-foreground"}`}
                        >
                          {p().name}
                        </Text>
                        <Status id={p().chat_id} />
                      </View>
                      <DropdownMenu
                        align="start"
                        trigger={
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            icon="ellipsis"
                            accessibilityLabel="项目操作"
                          />
                        }
                      >
                        <DropdownMenuItem onSelect={() => newTopic(p().id)}>
                          新话题
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => dialog("removeProject", p().id)}>
                          移除项目…
                        </DropdownMenuItem>
                      </DropdownMenu>
                    </View>
                    <Each
                      of={tasks().filter(
                        (t) =>
                          t.project_id === p().id &&
                          t.id !== p().chat_id &&
                          t.status !== "archived",
                      )}
                      key={(t) => t.id}
                    >
                      {(t) => (
                        <View
                          class={`ml-5 h-8 flex-row items-center gap-1 rounded-full border px-1 ${t().id === selectedTaskId() ? "border-sidebar-border bg-sidebar-accent" : "border-transparent hover:bg-sidebar-accent"}`}
                        >
                          <View
                            class="h-full flex-1 flex-row items-center gap-1.5 pl-2"
                            role="button"
                            accessibilityLabel={`话题 ${t().title}`}
                            onPress={() => openChat(t().id)}
                          >
                            <Text
                              class={`flex-1 truncate text-xs ${t().id === selectedTaskId() ? "font-medium text-sidebar-accent-foreground" : "text-sidebar-foreground"}`}
                            >
                              {t().title}
                            </Text>
                            <Status id={t().id} />
                          </View>
                          <DropdownMenu
                            trigger={
                              <Button
                                variant="ghost"
                                size="xs"
                                iconOnly
                                icon="ellipsis"
                                accessibilityLabel="话题操作"
                              />
                            }
                          >
                            <DropdownMenuItem onSelect={() => dialog("rename", t().id)}>
                              重命名
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void archiveTopic(t().id)}>
                              归档
                            </DropdownMenuItem>
                          </DropdownMenu>
                        </View>
                      )}
                    </Each>
                  </View>
                )}
              </Each>
            </Scroll>
            <Button
              variant="ghost"
              size="sm"
              class="justify-start"
              icon="user"
              onPress={() => dialog("roles")}
            >
              空间角色
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="justify-start"
              icon="archive"
              onPress={() => dialog("archive")}
            >
              已归档
            </Button>
          </View>
        }
      >
        <View class="flex-1 gap-1 px-3">
          <Each of={settingsPages} key={(item) => item.id}>
            {(item) => (
              <Button
                variant={settingsTab() === item().id ? "secondary" : "ghost"}
                selected={settingsTab() === item().id}
                icon={item().icon}
                size="sm"
                class="justify-start"
                onPress={() => openSettings(item().id)}
              >
                {item().label}
              </Button>
            )}
          </Each>
        </View>
      </If>
      <View class="flex-row items-center justify-between px-3 pb-3 pt-1">
        <If when={appMode() === "workspace"}>
          <Button
            variant="ghost"
            size="sm"
            icon="settings"
            accessibilityLabel="应用设置"
            onPress={() => openSettings("models")}
          >
            设置
          </Button>
        </If>
        <If when={!coreConnected()}>
          <Button
            variant="ghost"
            size="xs"
            class="text-destructive-foreground"
            tooltip="本地服务离线"
            onPress={() => void bootApp()}
          >
            重新连接
          </Button>
        </If>
      </View>
    </View>
  );
}
