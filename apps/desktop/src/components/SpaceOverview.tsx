import { Text, View } from "nsh";
import { Button } from "nsh-longbridge";
import { dialog, draftText, openChat, pickAndAddProject, projects, tasks } from "../store";

export function SpaceOverview() {
  const list = () => projects().filter((project) => !project.overview);
  return (
    <View class="mx-auto w-full max-w-[540px] gap-2">
      <If
        when={list().length > 0}
        else={
          <View class="flex-row flex-wrap justify-center gap-2">
            <Button icon="folder" onPress={() => void pickAndAddProject()}>
              打开代码仓库…
            </Button>
            <Button variant="outline" onPress={() => dialog("project")}>
              创建无仓库项目
            </Button>
          </View>
        }
      >
        <Each of={list()} key={(p) => p.id}>
          {(p) => {
            const status = () => tasks().find((t) => t.id === p().chat_id)?.whiteboard.status_note;
            return (
              <View
                role="button"
                accessibilityLabel={p().name}
                class="gap-1 rounded-lg px-3 py-2 hover:bg-accent"
                onPress={() => openChat(p().chat_id)}
              >
                <Text class="text-sm font-medium text-foreground">{p().name}</Text>
                <If when={!!status()}>
                  <Text class="truncate text-xs text-muted-foreground">{status()}</Text>
                </If>
              </View>
            );
          }}
        </Each>
        <Button
          variant="outline"
          size="sm"
          class="self-start"
          onPress={() =>
            draftText.set(
              [draftText(), "汇总所有项目的进度、最近决议和需要我确认的事项。"]
                .filter(Boolean)
                .join("\n"),
            )
          }
        >
          汇总项目进度
        </Button>
      </If>
    </View>
  );
}
