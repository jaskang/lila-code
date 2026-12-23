import { Scroll, Text, token, View } from "nsh";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Icon,
} from "nsh-longbridge";
import { archiveTopic } from "../chat";
import {
  activity,
  attentionCount,
  commandPaletteOpen,
  dialog,
  failures,
  openChat,
  openProjectPathInIde,
  openSettings,
  pending,
  pickAndAddProject,
  projects,
  relays,
  selectedTaskId,
  sidebarOpen,
  tasks,
} from "../store";
import { QuotaPopover } from "./QuotaPopover";

const selectedCardStyle = () => ({
  boxShadow: [
    { x: 0, y: 0, blur: 0, spread: 0.5, color: token("border") },
    { x: 0, y: 1, blur: 3, color: "#0000000c" },
  ],
});

function StatusDot(props: { taskId: string }) {
  const pendingCnt = () => pending().filter((g) => g.task_id === props.taskId).length;
  const isRunning = () =>
    Boolean(relays()[props.taskId]) || ["starting", "running"].includes(activity()[props.taskId]);
  const isFailed = () =>
    activity()[props.taskId] === "failed" || Boolean(failures()[props.taskId]);

  return (
    <View class="flex-row items-center gap-1">
      <If when={pendingCnt() > 0}>
        <View class="h-[17px] min-w-[17px] items-center justify-center rounded-full bg-warning px-1.5">
          <Text class="text-[11px] font-semibold text-white">{pendingCnt()}</Text>
        </View>
      </If>
      <If when={pendingCnt() === 0 && isRunning()}>
        <View class="h-[7px] w-[7px] rounded-full bg-info" />
      </If>
      <If when={pendingCnt() === 0 && !isRunning() && isFailed()}>
        <View class="h-[7px] w-[7px] rounded-full bg-destructive" />
      </If>
    </View>
  );
}

export function Sidebar() {
  const activeSubtasksOf = (projectId: string, chatId: string) =>
    tasks().filter(
      (t) => t.project_id === projectId && t.id !== chatId && t.status !== "archived",
    );

  return (
    <View class="h-full w-[238px] shrink-0 px-2.5 pb-2.5">
      {/* Top window row: traffic-light clearance + collapse button (centerline 29px) */}
      <View
        desktop={{ windowDrag: true }}
        class="h-[52px] flex-row items-center justify-end pt-1.5"
        style={{ paddingLeft: 66 }}
      >
        <Button
          variant="ghost"
          size="xs"
          iconOnly
          icon="chevron-left"
          accessibilityLabel="收起侧栏"
          class="text-sidebar-foreground/80"
          onPress={() => sidebarOpen.set(false)}
        />
      </View>

      <View class="flex-1 gap-0.5">
        {/* Pending approvals / failed tasks attention entry with right amber pill */}
        <If when={attentionCount() > 0}>
          <View
            role="button"
            accessibilityLabel="待处理"
            class="h-8 flex-row items-center gap-2 rounded-lg px-2.5 hover:bg-accent"
            onPress={() => dialog("pending")}
          >
            <View class="h-2 w-2 rounded-full bg-warning" />
            <Text class="flex-1 text-[13.5px] font-medium text-sidebar-foreground">待处理</Text>
            <View class="h-[17px] min-w-[17px] items-center justify-center rounded-full bg-warning px-1.5">
              <Text class="text-[11px] font-semibold text-white">{attentionCount()}</Text>
            </View>
          </View>
        </If>

        {/* Global search with right-aligned ⌘K */}
        <View
          role="button"
          accessibilityLabel="搜索"
          class="h-8 flex-row items-center gap-2 rounded-lg px-2.5 hover:bg-accent"
          onPress={() => commandPaletteOpen.set(true)}
        >
          <Icon name="search" size="xs" class="text-sidebar-foreground/75" />
          <Text class="flex-1 text-[13.5px] text-sidebar-foreground">搜索</Text>
          <Text class="text-[11.5px] text-muted-foreground">⌘K</Text>
        </View>

        {/* Projects section header */}
        <View class="mb-1 mt-3.5 flex-row items-center justify-between pl-2.5 pr-0.5">
          <Text class="text-xs font-medium text-sidebar-foreground/75">项目</Text>
          <DropdownMenu
            align="end"
            trigger={
              <Button
                variant="ghost"
                size="xs"
                icon="plus"
                iconOnly
                accessibilityLabel="新建项目"
                class="text-sidebar-foreground/75"
              />
            }
          >
            <DropdownMenuItem onSelect={() => void pickAndAddProject()}>
              打开本地目录…
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => dialog("project")}>新建空白项目…</DropdownMenuItem>
          </DropdownMenu>
        </View>

        {/* Flat projects (main chat) + active subtasks tree */}
        <Scroll class="flex-1">
          <View class="gap-1 py-0.5">
            <Each of={projects()} key={(p) => p.id}>
              {(p) => {
                const isSelected = () => p().chat_id === selectedTaskId();
                const subtasks = () => activeSubtasksOf(p().id, p().chat_id);
                const badgeChar = () => Array.from(p().name.trim())[0]?.toUpperCase() ?? "P";
                return (
                  <View class="mb-1">
                    {/* Project main chat row */}
                    <View
                      class={`h-8 flex-row items-center gap-1 rounded-lg pr-1 ${
                        isSelected() ? "bg-sidebar-accent" : "hover:bg-accent"
                      }`}
                      style={isSelected() ? selectedCardStyle() : undefined}
                    >
                      <View
                        class="h-full flex-1 flex-row items-center gap-2 pl-2"
                        role="button"
                        accessibilityLabel={`项目 ${p().name}`}
                        onPress={() => openChat(p().chat_id)}
                      >
                        <View
                          class={`h-[18px] w-[18px] items-center justify-center rounded-[5px] ${
                            isSelected()
                              ? "bg-primary"
                              : "border border-border bg-foreground/8"
                          }`}
                        >
                          <Text
                            class={`text-[10.5px] font-semibold ${
                              isSelected() ? "text-primary-foreground" : "text-foreground"
                            }`}
                          >
                            {badgeChar()}
                          </Text>
                        </View>
                        <Text
                          class={`flex-1 truncate text-[13.5px] font-medium ${
                            isSelected() ? "text-foreground" : "text-sidebar-foreground"
                          }`}
                        >
                          {p().name}
                        </Text>
                        <StatusDot taskId={p().chat_id} />
                      </View>
                      <DropdownMenu
                        align="start"
                        trigger={
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            icon="ellipsis"
                            accessibilityLabel={`项目操作 ${p().name}`}
                            iconClass="text-muted-foreground/55"
                          />
                        }
                      >
                        <DropdownMenuItem onSelect={() => dialog("renameProject", p().id)}>
                          重命名
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openProjectPathInIde(p().root_path)}>
                          在 IDE 中打开
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => dialog("removeProject", p().id)}>
                          移除项目…
                        </DropdownMenuItem>
                      </DropdownMenu>
                    </View>

                    {/* Active subtasks attached under project with hairline tree connector */}
                    <If when={subtasks().length > 0}>
                      <View class="ml-[17px] mt-0.5 gap-0.5 border-l border-sidebar-border pl-2.5">
                        <Each of={subtasks()} key={(t) => t.id}>
                          {(t) => {
                            const subSelected = () => t().id === selectedTaskId();
                            return (
                              <View
                                class={`h-[28px] flex-row items-center gap-1 rounded-lg pr-1 ${
                                  subSelected() ? "bg-sidebar-accent" : "hover:bg-accent"
                                }`}
                                style={subSelected() ? selectedCardStyle() : undefined}
                              >
                                <View
                                  class="h-full flex-1 flex-row items-center gap-1.5 pl-1.5"
                                  role="button"
                                  accessibilityLabel={`任务 ${t().title}`}
                                  onPress={() => openChat(t().id)}
                                >
                                  <View
                                    class={`h-2.5 w-2.5 rounded-full border-[1.5px] ${
                                      subSelected()
                                        ? "border-foreground"
                                        : "border-sidebar-foreground/50"
                                    }`}
                                  />
                                  <Text
                                    class={`flex-1 truncate text-[13px] ${
                                      subSelected()
                                        ? "font-medium text-foreground"
                                        : "text-sidebar-foreground/85"
                                    }`}
                                  >
                                    {t().title}
                                  </Text>
                                  <StatusDot taskId={t().id} />
                                </View>
                                <DropdownMenu
                                  trigger={
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      iconOnly
                                      icon="ellipsis"
                                      accessibilityLabel={`任务操作 ${t().title}`}
                                      iconClass="text-muted-foreground/55"
                                    />
                                  }
                                >
                                  <DropdownMenuItem onSelect={() => dialog("renameTask", t().id)}>
                                    重命名
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onSelect={() => void archiveTopic(t().id)}>
                                    归档
                                  </DropdownMenuItem>
                                </DropdownMenu>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      </View>

      {/* Sidebar footer with top hairline border matching prototype .nav-end */}
      <View class="mt-1.5 flex-row items-center justify-between border-t border-sidebar-border pt-2">
        <QuotaPopover />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="settings"
          accessibilityLabel="应用设置"
          class="text-sidebar-foreground/85"
          onPress={() => openSettings("models")}
        />
      </View>
    </View>
  );
}
