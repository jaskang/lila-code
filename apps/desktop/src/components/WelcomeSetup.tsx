import { LilaHost } from "lila-code-native";
import { Scroll, Text, View } from "nsh";
import { Button, Icon, Separator, Spinner } from "nsh-longbridge";
import { BrandMark } from "./BrandMark";
import {
  addDefaultRepoProject,
  appMode,
  bootApp,
  coreBootNote,
  coreConnected,
  localAgents,
  localAgentsLoading,
  pickAndAddProject,
  providers,
  refreshLocalAgents,
  settingsTab,
} from "../store";

export function WelcomeSetup() {
  const defaultPath = LilaHost.defaultRepoPath();
  const shortDefaultPath =
    defaultPath.length > 42 ? `…${defaultPath.slice(-39)}` : defaultPath;

  return (
    <Scroll class="flex-1" contentClass="grow justify-center">
      <View class="mx-auto w-full max-w-[560px] gap-8 px-8 py-14">
        {/* Offline recovery banner (only visible when Core is unreachable) */}
        <If when={!coreConnected()}>
          <View class="flex-row items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
            <View class="flex-1 flex-row items-center gap-2.5">
              <View class="h-2 w-2 shrink-0 rounded-full bg-destructive" />
              <View class="flex-1 gap-0.5">
                <Text class="text-xs font-medium text-foreground">本地 Core 服务未连接</Text>
                <Text class="text-xs text-muted-foreground">{coreBootNote()}</Text>
              </View>
            </View>
            <Button variant="secondary" size="xs" onPress={() => void bootApp()}>
              重新连接
            </Button>
          </View>
        </If>

        {/* Hero: Brand Mark + Clear Purpose + Frictionless 2-Option Start */}
        <View class="gap-5">
          <View class="gap-3">
            <BrandMark size="lg" />
            <View class="gap-1.5">
              <Text class="text-2xl font-semibold text-foreground">欢迎使用 Lila Code</Text>
              <Text class="text-sm leading-relaxed text-muted-foreground">
                在一个工作台里调度本机 Coding Agents 与 API 模型，共享版本化方案文档、代码 Diff 与人工审批。
              </Text>
            </View>
          </View>

          <View class="flex-row items-center gap-2.5">
            <Button
              variant="default"
              size="md"
              icon="folder"
              onPress={() => void pickAndAddProject()}
            >
              打开代码仓库…
            </Button>
            <Button
              variant="secondary"
              size="md"
              onPress={() => void addDefaultRepoProject()}
            >
              使用当前目录
            </Button>
          </View>

          <If when={Boolean(defaultPath) && defaultPath !== "."}>
            <Text class="font-mono text-xs text-muted-foreground/75">
              当前目录：{shortDefaultPath}
            </Text>
          </If>
        </View>

        {/* Unified Hairline Readiness Card */}
        <View class="gap-2.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-muted-foreground">运行环境就绪状态</Text>
            <Button
              variant="ghost"
              size="xs"
              loading={localAgentsLoading()}
              class="text-muted-foreground"
              onPress={() => void refreshLocalAgents(true)}
            >
              重新检测
            </Button>
          </View>

          <View class="rounded-xl border border-border bg-card">
            <If
              when={localAgents().length > 0}
              else={
                <View class="flex-row items-center gap-2.5 px-4 py-3.5">
                  <If when={localAgentsLoading()}>
                    <Spinner size="xs" />
                  </If>
                  <Text class="text-xs text-muted-foreground">
                    {localAgentsLoading()
                      ? "正在检测本机 agy 与 codex 环境…"
                      : "暂未获取到本机 Agent 状态"}
                  </Text>
                </View>
              }
            >
              <Each of={localAgents()} key={(a) => a.runtime}>
                {(agent, idx) => (
                  <View>
                    <If when={idx() > 0}>
                      <Separator />
                    </If>
                    <View class="flex-row items-center justify-between gap-3 px-4 py-3">
                      <View class="flex-1 gap-0.5">
                        <View class="flex-row items-center gap-2">
                          <View
                            class={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              agent().available
                                ? "bg-success"
                                : agent().installed
                                  ? "bg-warning"
                                  : "bg-muted-foreground/40"
                            }`}
                          />
                          <Text class="text-sm font-medium text-foreground">
                            {agent().display_name}
                          </Text>
                          <If when={Boolean(agent().version)}>
                            <Text class="text-xs text-muted-foreground/80">
                              {agent().version ?? ""}
                            </Text>
                          </If>
                        </View>
                        <If when={!agent().available}>
                          <Text class="pl-3.5 text-xs text-muted-foreground">
                            {agent().install_hint}
                          </Text>
                        </If>
                      </View>
                      <Text
                        class={`shrink-0 text-xs ${
                          agent().available ? "text-success" : "text-muted-foreground"
                        }`}
                      >
                        {agent().available
                          ? `已就绪 · ${agent().models.length} 模型`
                          : agent().installed
                            ? "待登录"
                            : "未安装"}
                      </Text>
                    </View>
                  </View>
                )}
              </Each>
            </If>

            <Separator />

            <View class="flex-row items-center justify-between px-4 py-3">
              <View class="flex-row items-center gap-2">
                <Icon name="settings" size="xs" class="text-muted-foreground" />
                <Text class="text-xs text-muted-foreground">
                  API 模型服务商 · {providers().length} 个已配置
                </Text>
              </View>
              <Button
                variant="ghost"
                size="xs"
                iconEnd="arrow-right"
                class="text-muted-foreground"
                onPress={() => {
                  settingsTab.set("models");
                  appMode.set("settings");
                }}
              >
                去配置
              </Button>
            </View>
          </View>
        </View>
      </View>
    </Scroll>
  );
}
