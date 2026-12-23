import { computed, Text, View } from "nsh";
import { Button, Separator } from "nsh-longbridge";
import { archiveTopic } from "../../chat";
import {
  dialog,
  openProjectPathInIde,
  pickAndAddProject,
  projects,
  tasks,
} from "../../store";

export function ProjectsArchivePanel() {
  const archivedTasks = computed(() => tasks().filter((t) => t.status === "archived"));

  return (
    <View class="gap-6">
      {/* Associated Projects */}
      <View class="gap-2">
        <View class="flex-row items-center justify-between">
          <Text class="text-[13.5px] font-semibold text-foreground">已关联项目</Text>
          <View class="flex-row items-center gap-2">
            <Button size="sm" variant="outline" icon="folder" onPress={() => void pickAndAddProject()}>
              打开目录…
            </Button>
            <Button size="sm" variant="outline" icon="plus" onPress={() => dialog("project")}>
              新建空白项目
            </Button>
          </View>
        </View>

        <View class="overflow-hidden rounded-xl border border-border bg-background">
          <If
            when={projects().length > 0}
            else={
              <View class="px-[15px] py-6">
                <Text class="text-xs text-muted-foreground">尚未关联任何本地项目</Text>
              </View>
            }
          >
            <Each of={projects()} key={(p) => p.id}>
              {(p, idx) => (
                <View>
                  <If when={idx() > 0}>
                    <Separator />
                  </If>
                  <View class="min-h-[54px] flex-row items-center justify-between gap-3 px-[15px] py-3">
                    <View class="flex-1 gap-0.5 overflow-hidden">
                      <View class="flex-row items-center gap-2">
                        <Text class="text-[13.5px] font-medium text-foreground">{p().name}</Text>
                        <If when={Boolean(p().is_git_repo && p().branch)}>
                          <Text class="rounded bg-soft px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                            {p().branch}
                          </Text>
                        </If>
                      </View>
                      <Text class="truncate font-mono text-[12px] text-muted-foreground">
                        {p().root_path}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        onPress={() => openProjectPathInIde(p().root_path)}
                      >
                        IDE
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        labelClass="text-muted-foreground"
                        class="hover:bg-destructive/10"
                        onPress={() => dialog("removeProject", p().id)}
                      >
                        移除
                      </Button>
                    </View>
                  </View>
                </View>
              )}
            </Each>
          </If>
        </View>
      </View>

      {/* Archived Tasks */}
      <View class="gap-2">
        <Text class="text-[13.5px] font-semibold text-foreground">
          已归档任务（{archivedTasks().length}）
        </Text>
        <View class="overflow-hidden rounded-xl border border-border bg-background">
          <If
            when={archivedTasks().length > 0}
            else={
              <View class="px-[15px] py-6">
                <Text class="text-xs text-muted-foreground">还没有已归档的专项任务</Text>
              </View>
            }
          >
            <Each of={archivedTasks()} key={(t) => t.id}>
              {(t, idx) => {
                const projName = () =>
                  projects().find((p) => p.id === t().project_id)?.name ?? "";
                return (
                  <View>
                    <If when={idx() > 0}>
                      <Separator />
                    </If>
                    <View class="min-h-[52px] flex-row items-center justify-between gap-3 px-[15px] py-2.5">
                      <View class="flex-1 gap-0.5 overflow-hidden">
                        <Text class="truncate text-[13.5px] text-foreground">{t().title}</Text>
                        <If when={!!projName()}>
                          <Text class="text-[12px] text-muted-foreground">{projName()}</Text>
                        </If>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onPress={() => void archiveTopic(t().id, true)}
                        >
                          恢复并打开
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          labelClass="text-muted-foreground"
                          class="hover:bg-destructive/10"
                          onPress={() => dialog("removeTopic", t().id)}
                        >
                          永久删除
                        </Button>
                      </View>
                    </View>
                  </View>
                );
              }}
            </Each>
          </If>
        </View>
      </View>
    </View>
  );
}
