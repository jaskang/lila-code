import { signal, View, Text } from "nsh";
import { Button, Input } from "nsh-longbridge";
import { workers, report } from "../store";
import { api } from "../api";

// A direct interjection targets only this running Codex turn. It never changes
// the group's recipients, model choice, access level or draft.
export function ChildControls(props: { id: string }) {
  const worker = () => workers().find((w) => w.id === props.id);
  const text = signal("");
  const send = async () => {
    try {
      await api.sendPrompt(props.id, text(), true);
      text.set("");
    } catch (e) {
      report(e);
    }
  };
  return (
    <If when={worker()?.status === "running"}>
      <View class="flex-row items-center gap-2 p-4">
        <Text class="text-xs text-muted-foreground">{worker()?.title}</Text>
        <If when={worker()?.runtime === "codex"}>
          <View class="flex-1">
            <Input
              size="sm"
              placeholder="只补充给这个协作成员…"
              value={text()}
              onChange={({ value }) => text.set(value)}
            />
          </View>
          <Button size="sm" disabled={!text().trim()} onPress={() => void send()}>
            插话
          </Button>
        </If>
        <Button
          size="sm"
          variant="outline"
          onPress={() => void api.interruptWorker(props.id).catch(report)}
        >
          停止
        </Button>
      </View>
    </If>
  );
}
