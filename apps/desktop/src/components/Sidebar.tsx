import { computed, Scroll, signal, Text, View } from "nsh";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Icon,
  Input,
  type IconName,
} from "nsh-longbridge";
import {
  appMode,
  bootApp,
  commandPaletteOpen,
  coreConnected,
  createNewTask,
  gates,
  loadTaskDetails,
  openProjectPathInIde,
  pickAndAddProject,
  projects,
  removeProject,
  removeTask,
  renameTask,
  selectedProjectId,
  selectedTaskId,
  settingsTab,
  sidebarOpen,
  tasks,
  workers,
  type SettingsTab,
} from "../store";

const SETTINGS_NAV: Array<{ id: SettingsTab; label: string; icon: IconName }> = [
  { id: "models", label: "模型与本地 Agent", icon: "user" },
  { id: "usage", label: "用量与额度", icon: "activity" },
  { id: "skills", label: "技能与 MCP", icon: "tag" },
  { id: "appearance", label: "外观与通用", icon: "settings" },
];

export function Sidebar() {
  const creatingTask = signal(false);
  const createForProjectId = signal<string | null>(null);
  const newTaskTitle = signal("");
  const searchQuery = signal("");

  const renamingTaskId = signal<string | null>(null);
  const renameDraft = signal("");

  const filteredTasks = computed(() => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return tasks();
    return tasks().filter((t) => t.title.toLowerCase().includes(q));
  });

  const openCreateTask = (projectId?: string) => {
    createForProjectId.set(projectId ?? null);
    newTaskTitle.set("");
    creatingTask.set(true);
  };

  const submitNewTask = async () => {
    const title = newTaskTitle().trim();
    const targetPid = createForProjectId() ?? undefined;
    newTaskTitle.set("");
    creatingTask.set(false);
    createForProjectId.set(null);
    await createNewTask(title || "新协作任务", targetPid);
  };

  const commitRename = async () => {
    const tid = renamingTaskId();
    const draft = renameDraft().trim();
    renamingTaskId.set(null);
    renameDraft.set("");
    if (tid && draft) {
      await renameTask(tid, draft);
    }
  };

  return (
    <View class="h-full w-[240px] shrink-0 bg-sidebar">
      {/* Top titlebar strip aligned with macOS traffic lights */}
      <View
        desktop={{ windowDrag: true }}
        class="h-10 flex-row items-center justify-between pr-2.5"
        style={{ paddingLeft: 76 }}
      >
        <Button
          variant="ghost"
          size="xs"
          iconOnly
          icon="chevron-left"
          accessibilityLabel="收起侧栏"
          tooltip="收起侧栏"
          onPress={() => sidebarOpen.set(false)}
        />

        <If when={appMode() === "workspace"}>
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            icon="folder"
            accessibilityLabel="添加代码仓库"
            tooltip="添加代码仓库"
            onPress={() => void pickAndAddProject()}
          />
        </If>
      </View>

      {/* Main Navigation Area */}
      <If
        when={appMode() === "settings"}
        else={
          <View class="flex-1 gap-2">
            {/* Clear, Effortless Primary CTA: New Task + ⌘K Command Palette Trigger */}
            <View class="flex-row items-center gap-1.5 px-2.5">
              <View class="flex-1">
                <Button
                  variant={creatingTask() ? "default" : "secondary"}
                  size="sm"
                  icon="plus"
                  class="w-full justify-start font-medium"
                  onPress={() => {
                    if (creatingTask()) {
                      creatingTask.set(false);
                    } else {
                      openCreateTask();
                    }
                  }}
                >
                  新建任务
                </Button>
              </View>
              <Button
                variant="secondary"
                size="sm"
                iconOnly
                icon="search"
                accessibilityLabel="打开命令面板"
                tooltip="命令面板 (⌘K)"
                onPress={() => commandPaletteOpen.set(true)}
              />
            </View>

            {/* Inline Quick-Create Input */}
            <If when={creatingTask()}>
              <View class="mx-2.5 flex-row items-center gap-1 rounded-lg border border-ring/60 bg-background px-2.5 py-0.5">
                <View class="flex-1">
                  <Input
                    variant="unstyled"
                    size="xs"
                    autoFocus
                    placeholder="输入任务标题，回车创建…"
                    value={newTaskTitle()}
                    onChange={({ value }) => newTaskTitle.set(value)}
                    onSubmit={() => void submitNewTask()}
                  />
                </View>
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  icon="check"
                  accessibilityLabel="确认创建任务"
                  onPress={() => void submitNewTask()}
                />
              </View>
            </If>

            {/* Auto-shown Compact Filter when user has >= 5 tasks */}
            <If when={tasks().length >= 5}>
              <View class="mx-2.5 flex-row items-center gap-1.5 rounded-lg border border-sidebar-border bg-background/60 px-2.5 py-0.5">
                <Icon name="search" size="xs" class="text-muted-foreground/70" />
                <View class="flex-1">
                  <Input
                    variant="unstyled"
                    size="xs"
                    placeholder="筛选任务…"
                    value={searchQuery()}
                    onChange={({ value }) => searchQuery.set(value)}
                  />
                </View>
                <If when={searchQuery().length > 0}>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    icon="x"
                    accessibilityLabel="清空筛选"
                    onPress={() => searchQuery.set("")}
                  />
                </If>
              </View>
            </If>

            <Scroll class="flex-1 px-2">
              <View class="gap-4 pb-4 pt-1">
                <If when={projects().length === 0}>
                  <View class="gap-2 rounded-lg border border-dashed border-sidebar-border px-3 py-4">
                    <Text class="text-xs text-muted-foreground">尚未关联代码仓库</Text>
                    <Button
                      variant="ghost"
                      size="xs"
                      icon="folder"
                      class="justify-start px-0 text-foreground"
                      onPress={() => void pickAndAddProject()}
                    >
                      选择本地目录…
                    </Button>
                  </View>
                </If>

                <Each of={projects()} key={(p) => p.id}>
                  {(proj) => {
                    const projectTasks = () =>
                      filteredTasks().filter((t) => t.project_id === proj().id);
                    return (
                      <View class="gap-0.5">
                        {/* Project Group Header */}
                        <View class="flex-row items-center justify-between px-2 py-1">
                          <View class="flex-1 flex-row items-center gap-1.5 overflow-hidden">
                            <Icon name="folder" size="xs" class="text-muted-foreground/70" />
                            <Text class="truncate text-xs font-medium text-muted-foreground">
                              {proj().name}
                            </Text>
                          </View>
                          <View class="flex-row items-center gap-0.5">
                            <Button
                              variant="ghost"
                              size="xs"
                              iconOnly
                              icon="plus"
                              accessibilityLabel={`在 ${proj().name} 新建任务`}
                              tooltip="在此仓库新建任务"
                              onPress={() => openCreateTask(proj().id)}
                            />
                            <DropdownMenu
                              placement="bottom"
                              align="end"
                              size="sm"
                              trigger={
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  iconOnly
                                  icon="ellipsis"
                                  accessibilityLabel="仓库操作"
                                />
                              }
                            >
                              <DropdownMenuItem onSelect={() => openCreateTask(proj().id)}>
                                新建任务
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() => openProjectPathInIde(proj().root_path)}
                              >
                                在 IDE 中打开
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onSelect={() => void removeProject(proj().id)}>
                                移除仓库
                              </DropdownMenuItem>
                            </DropdownMenu>
                          </View>
                        </View>

                        <If when={projectTasks().length === 0}>
                          <Text class="px-2.5 py-1 text-xs text-muted-foreground/60">
                            {searchQuery().trim() ? "无匹配任务" : "暂无任务"}
                          </Text>
                        </If>

                        <Each of={projectTasks()} key={(t) => t.id}>
                          {(task) => {
                            const isSelected = () => selectedTaskId() === task().id;
                            const isRenaming = () => renamingTaskId() === task().id;
                            const hasPendingGate = () =>
                              gates().some(
                                (g) => g.task_id === task().id && g.status === "pending",
                              );
                            const isTaskRunning = () =>
                              isSelected() && workers().some((w) => w.status === "running");

                            return (
                              <If
                                when={isRenaming()}
                                else={
                                  <View
                                    class={`h-8 flex-row items-center justify-between gap-1 rounded-lg px-2.5 ${
                                      isSelected()
                                        ? "bg-sidebar-accent"
                                        : "hover:bg-sidebar-accent/60"
                                    }`}
                                    onPress={() => {
                                      selectedProjectId.set(proj().id);
                                      selectedTaskId.set(task().id);
                                      appMode.set("workspace");
                                      void loadTaskDetails(task().id);
                                    }}
                                  >
                                    <View class="flex-1 flex-row items-center gap-2 overflow-hidden">
                                      <If when={hasPendingGate()}>
                                        <View class="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                                      </If>
                                      <If when={!hasPendingGate() && isTaskRunning()}>
                                        <View class="h-1.5 w-1.5 shrink-0 rounded-full bg-info" />
                                      </If>
                                      <Text
                                        class={`flex-1 truncate text-xs ${
                                          isSelected()
                                            ? "font-medium text-foreground"
                                            : "text-muted-foreground"
                                        }`}
                                      >
                                        {task().title}
                                      </Text>
                                    </View>

                                    <If when={isSelected()}>
                                      <DropdownMenu
                                        placement="bottom"
                                        align="end"
                                        size="sm"
                                        trigger={
                                          <Button
                                            variant="ghost"
                                            size="xs"
                                            iconOnly
                                            icon="ellipsis"
                                            accessibilityLabel="任务操作"
                                          />
                                        }
                                      >
                                        <DropdownMenuItem
                                          onSelect={() => {
                                            renameDraft.set(task().title);
                                            renamingTaskId.set(task().id);
                                          }}
                                        >
                                          重命名任务
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          onSelect={() => void removeTask(task().id)}
                                        >
                                          删除任务
                                        </DropdownMenuItem>
                                      </DropdownMenu>
                                    </If>
                                  </View>
                                }
                              >
                                <View class="flex-row items-center gap-1 rounded-lg border border-ring/60 bg-background px-2 py-0.5">
                                  <View class="flex-1">
                                    <Input
                                      variant="unstyled"
                                      size="xs"
                                      autoFocus
                                      value={renameDraft()}
                                      onChange={({ value }) => renameDraft.set(value)}
                                      onSubmit={() => void commitRename()}
                                    />
                                  </View>
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    iconOnly
                                    icon="check"
                                    accessibilityLabel="保存名称"
                                    onPress={() => void commitRename()}
                                  />
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    iconOnly
                                    icon="x"
                                    accessibilityLabel="取消重命名"
                                    onPress={() => renamingTaskId.set(null)}
                                  />
                                </View>
                              </If>
                            );
                          }}
                        </Each>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          </View>
        }
      >
        <View class="flex-1 gap-3 px-2 pt-1">
          <Button
            variant="ghost"
            size="xs"
            icon="chevron-left"
            class="justify-start text-muted-foreground"
            onPress={() => appMode.set("workspace")}
          >
            返回工作区
          </Button>
          <View class="gap-0.5">
            <Each of={SETTINGS_NAV} key={(item) => item.id}>
              {(item) => {
                const active = () => settingsTab() === item().id;
                return (
                  <View
                    class={`h-8 flex-row items-center gap-2 rounded-lg px-2.5 ${
                      active() ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60"
                    }`}
                    onPress={() => settingsTab.set(item().id)}
                  >
                    <Icon
                      name={item().icon}
                      size="xs"
                      class={active() ? "text-foreground" : "text-muted-foreground"}
                    />
                    <Text
                      class={`text-xs ${
                        active()
                          ? "font-medium text-foreground"
                          : "text-muted-foreground"
                      }`}
                    >
                      {item().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>

      {/* Quiet Footer: Settings + Quick Usage + Clickable Offline Recovery */}
      <View class="h-11 flex-row items-center justify-between border-t border-sidebar-border/60 px-2">
        <View class="flex-row items-center gap-0.5">
          <Button
            variant={appMode() === "settings" && settingsTab() !== "usage" ? "secondary" : "ghost"}
            size="xs"
            icon="settings"
            accessibilityLabel="应用设置"
            class="text-muted-foreground"
            onPress={() => {
              if (appMode() === "settings") {
                appMode.set("workspace");
              } else {
                settingsTab.set("models");
                appMode.set("settings");
              }
            }}
          >
            设置
          </Button>
          <Button
            variant={appMode() === "settings" && settingsTab() === "usage" ? "secondary" : "ghost"}
            size="xs"
            iconOnly
            icon="activity"
            accessibilityLabel="用量与额度"
            tooltip="用量与额度"
            class="text-muted-foreground"
            onPress={() => {
              settingsTab.set("usage");
              appMode.set("settings");
            }}
          />
        </View>

        <If when={!coreConnected()}>
          <Button
            variant="ghost"
            size="xs"
            class="text-destructive"
            tooltip="点击重新连接本地 Core"
            onPress={() => void bootApp()}
          >
            ● 离线 · 重连
          </Button>
        </If>
      </View>
    </View>
  );
}
