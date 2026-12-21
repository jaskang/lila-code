import { computed, effect, Scroll, Text, View } from "nsh";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  Spinner,
  Textarea,
  type TextareaRef,
} from "nsh-longbridge";
import {
  activeProject,
  attachedSkill,
  dialog,
  draftKey,
  draftText,
  localAgentsLoading,
  modelFamilies,
  mentions,
  projects,
  roles,
  selectedAccessLevel,
  openSettings,
  skills,
  transferTo,
} from "../store";
import {
  activeWorker,
  addMention,
  busy,
  changeText,
  describe,
  failure,
  job,
  lead,
  mentionQuery,
  modelFor,
  moveFirst,
  removeMention,
  restoreFailed,
  sending,
  steer,
  stop,
  submit,
  targets,
} from "../chat";
import { Avatar } from "./Members";
import { ModelPickerPopover } from "./ModelPickerPopover";
import { QuotaPopover } from "./QuotaPopover";

const repoPrompts = [
  {
    title: "理解仓库",
    prompt: "请先调研当前仓库的目录结构、核心模块与数据流，并把结论整理成清晰的架构说明。",
  },
  {
    title: "审查改动",
    prompt: "请审查当前工作区的代码改动，按严重级别列出潜在 Bug、安全隐患与改进建议。",
  },
];
const planPrompts = [{ title: "整理计划", prompt: "帮我梳理项目目标，并制定下一步计划。" }];

export function Composer(props: { empty: boolean }) {
  const list = computed(() =>
    roles().filter(
      (r) =>
        r.name.toLowerCase().includes((mentionQuery() ?? "").toLowerCase()) &&
        !mentions().includes(r.id),
    ),
  );
  const api = computed(() => targets().some((r) => modelFor(r)?.runtime === "api-provider"));
  const dynamic = computed(() => targets().some((r) => !r.model));
  const missing = computed(() => targets().some((r) => !modelFor(r)));
  let ref: TextareaRef | undefined;
  const focus = () => ref?.focus();
  effect(() => {
    draftKey();
    mentions();
    if (ref) focus();
  });
  function enter() {
    if (mentionQuery() !== null && list().length) {
      addMention(list()[0].id);
      return;
    }
    if (!busy()) void submit();
  }
  return (
    <View class="mx-auto w-full max-w-[850px] gap-2 px-6 pb-4 pt-2">
      <If when={!!failure()}>
        <View class="flex-row items-center gap-2 rounded-lg bg-destructive/5 px-3 py-1">
          <Text class="flex-1 truncate text-xs text-destructive-foreground">{failure()}</Text>
          <Button variant="ghost" size="xs" onPress={restoreFailed}>
            重试前编辑
          </Button>
        </View>
      </If>
      <If when={busy()}>
        <View class="flex-row items-center gap-2 px-2">
          <Spinner size="xs" />
          <Text class="flex-1 truncate text-xs text-muted-foreground">
            {job()
              ? `${job().names[job().index]} 正在回复 · ${job().index + 1}/${job().names.length}`
              : "正在处理…"}
          </Text>
          <Button variant="secondary" size="xs" onPress={() => void stop()}>
            停止本轮
          </Button>
        </View>
      </If>
      <If when={api()}>
        <Text class="px-2 text-xs text-muted-foreground">
          直连 API 仅支持文本，无法访问本地文件。
        </Text>
      </If>
      <View
        testID="composer"
        class="gap-2 rounded-xl border border-input bg-input-background p-2 shadow-sm"
      >
        <If when={mentionQuery() !== null}>
          <Scroll class="max-h-[138px] border-b border-border">
            <Each of={list()} key={(r) => r.id}>
              {(r) => (
                <View
                  class="flex-row items-center gap-2 rounded-lg p-1.5 hover:bg-accent"
                  onPress={() => addMention(r().id)}
                >
                  <Avatar name={r().name} small />
                  <Text class="text-sm text-foreground">{r().name}</Text>
                  <Text class="flex-1 truncate text-xs text-muted-foreground">{describe(r())}</Text>
                </View>
              )}
            </Each>
            <Button variant="ghost" size="xs" icon="plus" onPress={() => dialog("role")}>
              创建角色
            </Button>
          </Scroll>
        </If>
        <If when={mentions().length > 0 || !!attachedSkill() || !!transferTo()}>
          <View class="flex-row flex-wrap items-center gap-1">
            <Each of={mentions()} key={(id) => id}>
              {(id, i) => {
                const name = () => roles().find((r) => r.id === id())?.name ?? "已移除";
                return (
                  <View class="flex-row items-center rounded-lg bg-secondary">
                    <Button
                      size="xs"
                      variant="ghost"
                      class="text-primary"
                      accessibilityLabel={`第 ${i() + 1} 位 · ${name()}`}
                      tooltip="移到第一位"
                      onPress={() => moveFirst(id())}
                    >
                      {i() + 1} · @{name()}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      iconOnly
                      icon="x"
                      accessibilityLabel={`取消点名 ${name()}`}
                      onPress={() => removeMention(id())}
                    />
                  </View>
                );
              }}
            </Each>
            <If when={!!transferTo()}>
              <Button size="xs" variant="secondary" iconEnd="x" onPress={() => transferTo.set("")}>
                转交 {roles().find((r) => r.id === transferTo())?.name}
              </Button>
            </If>
            <If when={!!attachedSkill()}>
              <Button
                size="xs"
                variant="secondary"
                iconEnd="x"
                onPress={() => attachedSkill.set(null)}
              >
                /{attachedSkill()}
              </Button>
            </If>
          </View>
        </If>
        <Textarea
          ref={(r) => {
            ref = r;
          }}
          autoFocus
          class="min-h-[48px] max-h-[128px]"
          accessibilityLabel="消息"
          variant="unstyled"
          size="sm"
          submitBehavior="submit"
          placeholder={
            busy()
              ? "下一条消息…"
              : activeProject()?.overview && projects().length > 1
                ? "询问项目进度…"
                : mentions().length
                  ? "输入消息…"
                  : `发给 ${lead()?.name ?? "Lila"}…`
          }
          value={draftText()}
          onChange={({ value }) => changeText(value)}
          onSubmit={enter}
        />
        <View class="flex-row flex-wrap items-center gap-1">
          <If
            when={!activeProject()?.overview}
            else={
              <If when={projects().length > 1}>
                <Button size="xs" variant="ghost" icon="file" onPress={() => dialog("quote")}>
                  引用原文
                </Button>
              </If>
            }
          >
            <Button
              size="xs"
              variant="ghost"
              tooltip="提及成员"
              accessibilityLabel="提及成员"
              onPress={() => {
                draftText.set(draftText() + (draftText() && !/\s$/.test(draftText()) ? " @" : "@"));
                focus();
              }}
            >
              @
            </Button>
            <If when={mentions().length === 1 && !transferTo() && roles().length > 1}>
              <DropdownMenu
                placement="top"
                trigger={
                  <Button size="xs" variant="ghost" iconEnd="chevron-down">
                    转交
                  </Button>
                }
              >
                <DropdownMenuLabel>仅本轮，回复后转交一次</DropdownMenuLabel>
                <Each of={roles().filter((r) => !mentions().includes(r.id))} key={(r) => r.id}>
                  {(r) => (
                    <DropdownMenuItem onSelect={() => transferTo.set(r().id)}>
                      {r().name}
                    </DropdownMenuItem>
                  )}
                </Each>
              </DropdownMenu>
            </If>
          </If>
          <If when={dynamic()}>
            <If
              when={modelFamilies().length > 0}
              else={
                <Button
                  variant="ghost"
                  size="xs"
                  loading={localAgentsLoading()}
                  icon="settings"
                  onPress={() => openSettings("models")}
                >
                  配置模型
                </Button>
              }
            >
              <ModelPickerPopover />
            </If>
          </If>
          <View class="flex-1" />
          <If when={skills().length > 0}>
            <DropdownMenu
              placement="top"
              trigger={
                <Button
                  variant="ghost"
                  size="xs"
                  icon="tag"
                  iconOnly
                  tooltip="选择技能"
                  accessibilityLabel="选择技能"
                />
              }
            >
              <DropdownMenuLabel>本轮附加技能</DropdownMenuLabel>
              <Each of={skills()} key={(s) => s.name}>
                {(s) => (
                  <DropdownMenuItem onSelect={() => attachedSkill.set(s().name)}>
                    /{s().name}
                  </DropdownMenuItem>
                )}
              </Each>
            </DropdownMenu>
          </If>
          <QuotaPopover />
          <Button
            size="xs"
            variant="ghost"
            iconEnd="chevrons-up-down"
            class="text-muted-foreground"
            tooltip="手动切换工作区权限"
            onPress={() =>
              selectedAccessLevel.set(
                selectedAccessLevel() === "read-only" ? "workspace" : "read-only",
              )
            }
          >
            {selectedAccessLevel() === "read-only" ? "只读" : "可写"}
          </Button>
          <If
            when={!busy()}
            else={
              <If
                when={
                  activeWorker()?.runtime === "codex" &&
                  activeWorker()?.status === "running" &&
                  !mentions().length &&
                  !attachedSkill()
                }
              >
                <Button size="xs" onPress={() => void steer()}>
                  插话
                </Button>
              </If>
            }
          >
            <Button
              iconOnly
              class="rounded-full"
              icon="arrow-right"
              size="sm"
              accessibilityLabel="发送"
              tooltip="发送（Enter）"
              disabled={!draftText().trim() || sending() || missing()}
              onPress={enter}
            />
          </If>
        </View>
      </View>
      <If when={props.empty && !activeProject()?.overview}>
        <View class="h-7 flex-row items-center justify-center gap-1">
          <If when={!draftText() && !mentions().length && !attachedSkill()}>
            <Each
              of={activeProject()?.managed ? planPrompts : repoPrompts}
              key={(item) => item.title}
            >
              {(item) => (
                <Button
                  variant="ghost"
                  size="sm"
                  class="text-muted-foreground"
                  onPress={() => {
                    draftText.set(item().prompt);
                    focus();
                  }}
                >
                  {item().title}
                </Button>
              )}
            </Each>
          </If>
        </View>
      </If>
    </View>
  );
}
