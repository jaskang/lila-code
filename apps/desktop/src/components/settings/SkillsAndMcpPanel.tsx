import { Text, View } from "nsh";
import { Badge, Separator } from "nsh-longbridge";
import { mcpTools, skills } from "../../store";

export function SkillsAndMcpPanel() {
  return (
    <View class="gap-7">
      <View class="gap-3">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">
            已发现的编排技能（.agents/skills/）
          </Text>
          <Text class="text-xs text-muted-foreground">
            自动合并仓库级 `.agents/skills/`、用户全局 `~/.agents/skills/` 与官方内置模板，与 `agy` 和 `codex` 原生互通
          </Text>
        </View>

        <View class="overflow-hidden rounded-xl bg-surface">
          <If
            when={skills().length > 0}
            else={
              <View class="px-4 py-6">
                <Text class="text-xs text-muted-foreground">未发现可用技能</Text>
              </View>
            }
          >
            <Each of={skills()} key={(s) => s.name}>
              {(sk, idx) => (
                <View>
                  <If when={idx() > 0}>
                    <Separator />
                  </If>
                  <View class="gap-1 px-4 py-3">
                    <View class="flex-row items-center justify-between">
                      <Text class="text-sm font-medium text-foreground">/{sk().name}</Text>
                      <Badge variant="outline">
                        {sk().scope === "repository"
                          ? "仓库级"
                          : sk().scope === "user_global"
                            ? "用户全局"
                            : "内置模板"}
                      </Badge>
                    </View>
                    <Text class="text-xs text-muted-foreground">{sk().description}</Text>
                    <Text class="font-mono text-xs text-muted-foreground/75">{sk().path}</Text>
                  </View>
                </View>
              )}
            </Each>
          </If>
        </View>
      </View>

      <View class="gap-3">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">
            Lila Orchestrator MCP 工具总线（{mcpTools().length} 个工具）
          </Text>
          <Text class="text-xs text-muted-foreground">
            每个 Worker 启动时自动动态挂载，赋予本机 `agy` 与 `codex` 跨 Agent 委派、共享工件与人机拍板能力
          </Text>
        </View>

        <View class="overflow-hidden rounded-xl bg-surface">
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
                  <Text class="text-xs text-muted-foreground">{tool().description}</Text>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
