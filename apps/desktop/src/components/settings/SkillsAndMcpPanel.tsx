import { Scroll, signal, Text, View } from "nsh";
import { TextView } from "nsh/base";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  Separator,
} from "nsh-longbridge";
import { setSkillChoice } from "../../chat";
import {
  appMode,
  cloneAndOpenSkill,
  mcpTools,
  openProjectPathInIde,
  readSkillPreview,
  selectedProjectId,
  skills,
} from "../../store";
import type { SkillContentResponse } from "../../types";

export function SkillsAndMcpPanel() {
  const showMcpList = signal(false);
  const previewing = signal<SkillContentResponse | null>(null);
  const loadingSkill = signal<string | null>(null);

  const openPreview = async (name: string) => {
    loadingSkill.set(name);
    const res = await readSkillPreview(name);
    loadingSkill.set(null);
    if (res) previewing.set(res);
  };

  return (
    <If
      when={!previewing()}
      else={
        /* In-window pushed read-only SKILL.md preview (no nested modal dialog) */
        <View class="gap-4">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                icon="chevron-left"
                labelClass="text-muted-foreground"
                iconClass="text-muted-foreground"
                onPress={() => previewing.set(null)}
              >
                返回技能列表
              </Button>
              <Text class="font-mono text-sm font-medium text-foreground">
                /{previewing()?.skill.name}
              </Text>
            </View>
            <View class="flex-row items-center gap-1.5">
              <If when={previewing()?.skill.scope !== "built_in"}>
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => openProjectPathInIde(previewing()!.skill.path)}
                >
                  在 IDE 中打开
                </Button>
              </If>
              <Button
                size="sm"
                onPress={() => {
                  const cur = previewing();
                  if (cur) {
                    setSkillChoice(cur.skill.name, true);
                    previewing.set(null);
                    appMode.set("workspace");
                  }
                }}
              >
                使用此技能
              </Button>
            </View>
          </View>
          <Text class="font-mono text-xs text-muted-foreground">{previewing()?.skill.path}</Text>
          <Scroll class="max-h-[420px] rounded-xl border border-border bg-background p-4">
            <TextView
              markdown={previewing()?.content ?? ""}
              selectable
              classes={{ paragraph: "text-xs leading-relaxed text-foreground" }}
            />
          </Scroll>
        </View>
      }
    >
      <View class="gap-6">
        {/* Skills List */}
        <View class="gap-2">
          <Text class="text-[13.5px] font-semibold text-foreground">技能（只读浏览）</Text>
          <View class="overflow-hidden rounded-xl border border-border bg-background">
            <If
              when={skills().length > 0}
              else={
                <View class="px-[15px] py-6">
                  <Text class="text-xs text-muted-foreground">暂无技能</Text>
                </View>
              }
            >
              <Each of={skills()} key={(s) => s.name}>
                {(sk, idx) => (
                  <View>
                    <If when={idx() > 0}>
                      <Separator />
                    </If>
                    <View class="min-h-[54px] flex-row items-start justify-between gap-4 px-[15px] py-3">
                      <View class="flex-1 gap-1">
                        <View class="flex-row items-center gap-2">
                          <Text class="font-mono text-[13px] font-medium text-foreground">
                            /{sk().name}
                          </Text>
                          <Text class="rounded bg-soft px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {sk().scope === "repository"
                              ? "仓库"
                              : sk().scope === "user_global"
                                ? "全局"
                                : "内置"}
                          </Text>
                        </View>
                        <Text class="text-[12px] leading-relaxed text-muted-foreground">
                          {sk().description}
                        </Text>
                      </View>
                      <View class="shrink-0 flex-row items-center gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={loadingSkill() === sk().name}
                          labelClass="text-muted-foreground"
                          onPress={() => void openPreview(sk().name)}
                        >
                          预览
                        </Button>
                        <DropdownMenu
                          placement="bottom"
                          align="end"
                          size="sm"
                          trigger={
                            <Button
                              variant="ghost"
                              size="sm"
                              labelClass="text-muted-foreground"
                            >
                              在 IDE 打开
                            </Button>
                          }
                        >
                          <If when={sk().scope !== "built_in"}>
                            <DropdownMenuItem onSelect={() => openProjectPathInIde(sk().path)}>
                              在 IDE 中打开源文件
                            </DropdownMenuItem>
                          </If>
                          <DropdownMenuItem
                            onSelect={() => void cloneAndOpenSkill(sk().name, "user_global")}
                          >
                            复制到全局（~/.agents/skills）并打开
                          </DropdownMenuItem>
                          <If when={Boolean(selectedProjectId())}>
                            <DropdownMenuItem
                              onSelect={() => void cloneAndOpenSkill(sk().name, "repository")}
                            >
                              复制到当前仓库并打开
                            </DropdownMenuItem>
                          </If>
                        </DropdownMenu>
                        <Button
                          variant="outline"
                          size="sm"
                          onPress={() => {
                            setSkillChoice(sk().name, true);
                            appMode.set("workspace");
                          }}
                        >
                          使用
                        </Button>
                      </View>
                    </View>
                  </View>
                )}
              </Each>
            </If>
          </View>
        </View>

        {/* Built-in MCP Orchestration Bus */}
        <View class="gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-[13.5px] font-semibold text-foreground">
              内置编排总线（{mcpTools().length} 个 MCP 工具）
            </Text>
            <Button
              variant="outline"
              size="sm"
              onPress={() => showMcpList.set(!showMcpList())}
            >
              {showMcpList() ? "收起" : "展开"}
            </Button>
          </View>

          <If when={showMcpList()}>
            <View class="overflow-hidden rounded-xl border border-border bg-background">
              <Each of={mcpTools()} key={(t) => t.name}>
                {(tool, idx) => (
                  <View>
                    <If when={idx() > 0}>
                      <Separator />
                    </If>
                    <View class="gap-0.5 px-[15px] py-2.5">
                      <Text class="font-mono text-xs font-medium text-foreground">
                        {tool().name}
                      </Text>
                      <Text class="text-[12px] leading-relaxed text-muted-foreground">
                        {tool().description}
                      </Text>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}
