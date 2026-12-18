import { colorScheme, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh-longbridge";
import {
  appMode,
  applyThemeChoice,
  coreConnected,
  createNewTask,
  gates,
  loadTaskDetails,
  pickAndAddProject,
  projects,
  selectedProjectId,
  selectedTaskId,
  settingsTab,
  showThoughts,
  sidebarOpen,
  tasks,
  type SettingsTab,
} from "../store";

const SETTINGS_NAV: Array<{
  id: SettingsTab;
  label: string;
}> = [
  { id: "models", label: "模型与本地 Agent" },
  { id: "usage", label: "用量与额度" },
  { id: "skills", label: "技能与 MCP" },
  { id: "appearance", label: "外观与通用" },
];

export function Sidebar() {
  const creatingTask = signal(false);
  const newTaskTitle = signal("");

  const submitNewTask = async () => {
    const title = newTaskTitle().trim();
    newTaskTitle.set("");
    creatingTask.set(false);
    await createNewTask(title || "新协作任务");
  };

  return (
    <View class="h-full w-60 shrink-0 bg-sidebar">
      {/* Top row aligned with macOS traffic lights ({ x: 14, y: 14 }) */}
      <View
        desktop={{ windowDrag: true }}
        class="h-10 flex-row items-center justify-between pr-2.5"
        style={{ paddingLeft: 78 }}
      >
        <Button
          variant="ghost"
          size="xs"
          iconOnly
          icon="chevron-left"
          accessibilityLabel="收起侧栏"
          onPress={() => sidebarOpen.set(false)}
        />

        <If when={appMode() === "workspace"}>
          <View class="flex-row items-center gap-0.5">
            <Button
              variant={showThoughts() ? "secondary" : "ghost"}
              size="xs"
              iconOnly
              icon={showThoughts() ? "eye" : "eye-off"}
              accessibilityLabel="切换思考过程显示"
              onPress={() => showThoughts.set(!showThoughts())}
            />
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              icon="folder"
              accessibilityLabel="添加代码仓库"
              onPress={() => void pickAndAddProject()}
            />
            <Button
              variant={creatingTask() ? "secondary" : "ghost"}
              size="xs"
              iconOnly
              icon="plus"
              accessibilityLabel="新建任务"
              onPress={() => creatingTask.set(!creatingTask())}
            />
          </View>
        </If>
      </View>

      {/* Main Sidebar Body: Workspace Tasks OR Settings Navigation */}
      <If
        when={appMode() === "settings"}
        else={
          <View class="flex-1">
            <If when={creatingTask()}>
              <View class="mx-2.5 mb-2 flex-row items-center gap-1 rounded-full border border-sidebar-border bg-card px-2.5 py-0.5">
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

            <Scroll class="flex-1 px-2.5 pt-1">
              <View class="gap-3.5 pb-4">
                <If when={projects().length === 0}>
                  <View class="gap-2 px-2 py-4">
                    <Text class="text-xs text-muted-foreground">尚未关联代码仓库</Text>
                    <Button
                      variant="outline"
                      size="xs"
                      icon="folder"
                      onPress={() => void pickAndAddProject()}
                    >
                      选择仓库目录…
                    </Button>
                  </View>
                </If>

                <Each of={projects()} key={(p) => p.id}>
                  {(proj) => (
                    <View class="gap-1">
                      <View class="flex-row items-center justify-between px-2 py-0.5">
                        <Text class="text-xs font-medium text-muted-foreground">
                          {proj().name}
                        </Text>
                      </View>
                      <Each
                        of={tasks().filter((t) => t.project_id === proj().id)}
                        key={(t) => t.id}
                      >
                        {(task) => {
                          const isSelected = () => selectedTaskId() === task().id;
                          const hasPendingGate = () =>
                            gates().some(
                              (g) => g.task_id === task().id && g.status === "pending",
                            );
                          return (
                            <View
                              class={`h-[34px] flex-row items-center justify-between rounded-full px-2.5 ${
                                isSelected()
                                  ? "border border-sidebar-border bg-card"
                                  : "hover:bg-sidebar-accent"
                              }`}
                              onPress={() => {
                                selectedProjectId.set(proj().id);
                                selectedTaskId.set(task().id);
                                appMode.set("workspace");
                                void loadTaskDetails(task().id);
                              }}
                            >
                              <View class="flex-1 flex-row items-center gap-2 overflow-hidden">
                                <View class="h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] bg-primary">
                                  <Text class="text-xs font-semibold text-primary-foreground">
                                    ›
                                  </Text>
                                </View>
                                <Text
                                  class={`truncate text-xs ${
                                    isSelected()
                                      ? "font-medium text-foreground"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {task().title}
                                </Text>
                              </View>
                              <If when={hasPendingGate()}>
                                <View class="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        }
      >
        <View class="flex-1 gap-2 px-2.5 pt-1">
          <Button
            variant="ghost"
            size="sm"
            icon="chevron-left"
            class="justify-start text-muted-foreground"
            onPress={() => appMode.set("workspace")}
          >
            返回工作区
          </Button>
          <View class="gap-1 pt-1">
            <Each of={SETTINGS_NAV} key={(item) => item.id}>
              {(item) => {
                const active = () => settingsTab() === item().id;
                return (
                  <View
                    class={`h-[34px] flex-row items-center gap-2 rounded-full px-3 ${
                      active()
                        ? "border border-sidebar-border bg-card"
                        : "hover:bg-sidebar-accent"
                    }`}
                    onPress={() => settingsTab.set(item().id)}
                  >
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

      {/* Rex-style ultra-minimal bottom icon bar */}
      <View class="h-10 flex-row items-center justify-between px-2.5">
        <View class="flex-row items-center gap-1">
          <Button
            variant={appMode() === "settings" ? "secondary" : "ghost"}
            size="xs"
            iconOnly
            icon="settings"
            accessibilityLabel="应用设置"
            onPress={() => {
              if (appMode() === "settings") {
                appMode.set("workspace");
              } else {
                settingsTab.set("models");
                appMode.set("settings");
              }
            }}
          />
          <Button
            variant={
              appMode() === "settings" && settingsTab() === "usage" ? "secondary" : "ghost"
            }
            size="xs"
            iconOnly
            icon="activity"
            accessibilityLabel="用量与额度"
            onPress={() => {
              settingsTab.set("usage");
              appMode.set("settings");
            }}
          />
          <View
            class={`ml-1 h-1.5 w-1.5 rounded-full ${
              coreConnected() ? "bg-success" : "bg-destructive"
            }`}
          />
        </View>

        <Button
          variant="ghost"
          size="xs"
          onPress={() => applyThemeChoice(colorScheme() === "dark" ? "light" : "dark")}
        >
          {colorScheme() === "dark" ? "浅色" : "深色"}
        </Button>
      </View>
    </View>
  );
}
