import { Scroll, Text, View } from "nsh";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "nsh-longbridge";
import {
  addDefaultRepoProject,
  appMode,
  localAgents,
  localAgentsLoading,
  pickAndAddProject,
  providers,
  refreshLocalAgents,
  settingsTab,
} from "../store";

export function WelcomeSetup() {
  return (
    <Scroll class="flex-1">
      <View class="mx-auto w-full max-w-[680px] gap-6 px-8 py-14">
        <View class="gap-2">
          <Text class="text-2xl font-semibold text-foreground">欢迎使用 Lila Code</Text>
          <Text class="text-sm text-muted-foreground">
            在一个干净的工作台里编排本机 Antigravity (Neon)、Codex (Astra) 与自定义模型服务商，共享版本化工件与上下文，告别来回切换与复制粘贴。
          </Text>
        </View>

        <Card>
          <CardHeader>
            <View class="flex-row items-center justify-between">
              <View class="gap-0.5">
                <CardTitle>1. 本机 Agent 就绪状态</CardTitle>
                <CardDescription>
                  完整保留本机 CLI 自带的工具、沙盒、Skills 与登录态
                </CardDescription>
              </View>
              <Button
                variant="ghost"
                size="xs"
                loading={localAgentsLoading()}
                onPress={() => void refreshLocalAgents(true)}
              >
                重新检测
              </Button>
            </View>
          </CardHeader>
          <CardContent class="gap-2">
            <Each of={localAgents()} key={(a) => a.runtime}>
              {(agent) => (
                <View class="flex-row items-center justify-between rounded-lg bg-surface px-3.5 py-2.5">
                  <View class="gap-0.5">
                    <View class="flex-row items-center gap-2">
                      <View
                        class={`h-2 w-2 rounded-full ${
                          agent().available ? "bg-success" : "bg-muted-foreground"
                        }`}
                      />
                      <Text class="text-sm font-medium text-foreground">
                        {agent().display_name}
                      </Text>
                      <If when={Boolean(agent().version)}>
                        <Text class="text-xs text-muted-foreground">
                          {agent().version ?? ""}
                        </Text>
                      </If>
                    </View>
                    <Text class="text-xs text-muted-foreground">
                      {agent().available
                        ? `已检测到 ${agent().models.length} 个可用模型`
                        : agent().error ?? agent().install_hint}
                    </Text>
                  </View>
                  <Badge variant={agent().available ? "secondary" : "outline"}>
                    {agent().available ? "已就绪" : agent().installed ? "待登录" : "未安装"}
                  </Badge>
                </View>
              )}
            </Each>

            <View class="flex-row items-center justify-between pt-2">
              <Text class="text-xs text-muted-foreground">
                已配置模型服务商：{providers().length} 个（支持在对话中直接选用 API 模型）
              </Text>
              <Button
                variant="link"
                size="xs"
                onPress={() => {
                  settingsTab.set("models");
                  appMode.set("settings");
                }}
              >
                管理服务商与角色 →
              </Button>
            </View>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>2. 关联一个代码仓库开始协作</CardTitle>
            <CardDescription>
              将自动读取仓库中的 `.agents/skills/`，并为任务提供 Git Diff 与共享工件区
            </CardDescription>
          </CardHeader>
          <CardContent class="flex-row gap-3">
            <Button
              variant="default"
              size="md"
              icon="folder"
              onPress={() => void pickAndAddProject()}
            >
              选择代码仓库文件夹…
            </Button>
            <Button variant="outline" size="md" onPress={() => void addDefaultRepoProject()}>
              关联当前工作目录
            </Button>
          </CardContent>
        </Card>
      </View>
    </Scroll>
  );
}
