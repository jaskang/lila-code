import { Scroll, signal, Text, View } from "nsh";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuItem,
  Separator,
} from "nsh-longbridge";
import {
  appMode,
  attachedSkill,
  cloneAndOpenSkill,
  mcpTools,
  openProjectPathInIde,
  readSkillPreview,
  selectedProjectId,
  skills,
} from "../../store";
import type { SkillContentResponse } from "../../types";
import { MarkdownView } from "../MarkdownView";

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
    <View class="gap-8">
      {/* Skills List — Preview, Clone to Customize in IDE, or 1-Click Attach */}
      <View class="gap-2.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-xs font-medium text-muted-foreground">
            可用编排技能（{skills().length}）
          </Text>
          <Text class="text-xs text-muted-foreground/75">
            支持预览原文、复制到全局/仓库自定义或一键挂载
          </Text>
        </View>

        <View class="rounded-lg border border-border">
          <If
            when={skills().length > 0}
            else={
              <View class="px-4 py-6">
                <Text class="text-xs text-muted-foreground">
                  未发现可用技能。可在仓库 `.agents/skills/` 或 `~/.agents/skills/` 下添加 `SKILL.md`。
                </Text>
              </View>
            }
          >
            <Each of={skills()} key={(s) => s.name}>
              {(sk, idx) => (
                <View>
                  <If when={idx() > 0}>
                    <Separator />
                  </If>
                  <View class="flex-row items-start justify-between gap-4 px-4 py-3">
                    <View class="flex-1 gap-1">
                      <View class="flex-row items-center gap-2">
                        <Text class="font-mono text-xs font-medium text-foreground">
                          /{sk().name}
                        </Text>
                        <Text class="rounded bg-surface px-1.5 py-0.5 text-xs text-muted-foreground">
                          {sk().scope === "repository"
                            ? "仓库"
                            : sk().scope === "user_global"
                              ? "全局"
                              : "内置"}
                        </Text>
                      </View>
                      <Text class="text-xs leading-relaxed text-muted-foreground">
                        {sk().description}
                      </Text>
                    </View>
                    <View class="shrink-0 flex-row items-center gap-1">
                      <Button
                        variant="ghost"
                        size="xs"
                        loading={loadingSkill() === sk().name}
                        class="text-muted-foreground"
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
                            size="xs"
                            class="text-muted-foreground"
                          >
                            自定义
                          </Button>
                        }
                      >
                        <If when={sk().scope !== "built_in"}>
                          <DropdownMenuItem
                            onSelect={() => openProjectPathInIde(sk().path)}
                          >
                            在 IDE 中直接编辑
                          </DropdownMenuItem>
                        </If>
                        <DropdownMenuItem
                          onSelect={() => void cloneAndOpenSkill(sk().name, "user_global")}
                        >
                          复制到全局（~/.agents/skills）并编辑
                        </DropdownMenuItem>
                        <If when={Boolean(selectedProjectId())}>
                          <DropdownMenuItem
                            onSelect={() => void cloneAndOpenSkill(sk().name, "repository")}
                          >
                            复制到当前仓库并编辑
                          </DropdownMenuItem>
                        </If>
                      </DropdownMenu>
                      <Button
                        variant="secondary"
                        size="xs"
                        onPress={() => {
                          attachedSkill.set(sk().name);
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

      {/* Low-Level MCP Bus — Collapsed by Default to Preserve Calm */}
      <View class="gap-2.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-xs font-medium text-muted-foreground">
            Lila MCP 工具总线（{mcpTools().length}）
          </Text>
          <Button
            variant="ghost"
            size="xs"
            class="text-muted-foreground"
            onPress={() => showMcpList.set(!showMcpList())}
          >
            {showMcpList() ? "收起" : "查看工具列表"}
          </Button>
        </View>

        <If when={showMcpList()}>
          <View class="rounded-lg border border-border">
            <Each of={mcpTools()} key={(t) => t.name}>
              {(tool, idx) => (
                <View>
                  <If when={idx() > 0}>
                    <Separator />
                  </If>
                  <View class="gap-0.5 px-4 py-2.5">
                    <Text class="font-mono text-xs font-medium text-foreground">
                      {tool().name}
                    </Text>
                    <Text class="text-xs leading-relaxed text-muted-foreground">
                      {tool().description}
                    </Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

      {/* Skill Markdown Preview Dialog */}
      <Dialog
        open={Boolean(previewing())}
        onOpenChange={({ open }) => {
          if (!open) previewing.set(null);
        }}
      >
        <DialogContent class="w-[620px]">
          <DialogHeader>
            <DialogTitle>/{previewing()?.skill.name ?? ""}</DialogTitle>
            <DialogDescription>{previewing()?.skill.path ?? ""}</DialogDescription>
          </DialogHeader>
          <Scroll class="max-h-[420px] py-2">
            <MarkdownView content={previewing()?.content ?? ""} compact />
          </Scroll>
          <DialogFooter>
            <Button
              variant="ghost"
              onPress={() => {
                const cur = previewing();
                if (cur) {
                  void cloneAndOpenSkill(cur.skill.name, "user_global");
                  previewing.set(null);
                }
              }}
            >
              复制到全局并编辑
            </Button>
            <Button
              variant="default"
              onPress={() => {
                const cur = previewing();
                if (cur) {
                  attachedSkill.set(cur.skill.name);
                  previewing.set(null);
                  appMode.set("workspace");
                }
              }}
            >
              挂载并使用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </View>
  );
}
