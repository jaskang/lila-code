import { expect, open, test } from "nsh/test";

test("opens Lila Code shell and navigates settings tabs", async () => {
  const app = await open("./fixtures/Workspace.tsx");

  await app.press("应用设置");
  expect(app.shows("添加服务商")).toBe(true);
  await app.press("用量与额度");
  expect(app.shows("订阅额度")).toBe(true);
  await app.press("技能与 MCP");
  expect(app.shows("技能")).toBe(true);
  await app.press("外观与通用");
  expect(app.shows("深色")).toBe(true);
  await app.press("收起侧栏");
  await app.press("返回工作区");
  expect(app.shows("消息")).toBe(true);
});

test("empty chats start centered, then make room for history", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);
  const top = app.layout("composer")!.y;
  expect(top).toBeGreaterThan(250);
  expect(top).toBeLessThan(400);
  await app.press("理解仓库");
  expect(app.value("消息")).toContain("核心模块");
  expect(app.shows("审查改动")).toBe(false);
  expect(app.layout("composer")!.y).toBe(top);
  await app.press("话题 原有话题");
  await app.waitFor("检查项目结构");
  expect(app.layout("composer")!.y).toBeGreaterThan(550);
  expect(app.shows("理解仓库")).toBe(false);
  await app.press("新话题");
  expect(app.shows("理解仓库")).toBe(true);
  expect(app.value("消息")).toBe("");
});

test("an empty space offers project creation and model setup", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(920, 620);
  await app.press("工作空间");
  await app.press("个人生活");
  await app.waitFor("打开代码仓库…");
  expect(app.shows("创建无仓库项目")).toBe(true);
  expect(app.shows("提及成员")).toBe(false);
  await app.press("配置模型");
  expect(app.shows("添加服务商")).toBe(true);
  await app.press("返回工作区");
  await app.press("创建无仓库项目");
  expect(app.shows("名称")).toBe(true);
  await app.press("取消");
});

test("space and project drafts stay separate", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.press("空间概览");
  await app.press("汇总项目进度");
  expect(app.value("消息")).toContain("决议");
  await app.press("项目 示例项目");
  expect(app.value("消息")).toBe("");
  await app.press("空间概览");
  expect(app.value("消息")).toContain("决议");
});

test("the sidebar separates opening a repository from naming a project", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.press("新建项目");
  expect(app.shows("打开代码仓库…")).toBe(true);
  await app.press("创建无仓库项目");
  await app.waitFor("名称");
  expect(app.shows("打开代码仓库…")).toBe(false);
  await app.press("取消");
  expect(app.shows("消息")).toBe(true);
});

test("opens members on demand, mentions in order and preserves topic drafts", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1320, 840);
  expect(app.texts()).toContain("理解仓库");
  await app.press("理解仓库");
  await app.press("群成员");
  await app.press("提及 工程师");
  await app.press("提及 审查员");
  await app.press("关闭成员");
  expect(app.shows("第 1 位 · 工程师")).toBe(true);
  expect(app.shows("第 2 位 · 审查员")).toBe(true);
  await app.press("话题 原有话题");
  expect(app.value("消息")).toBe("");
  expect(app.shows("第 1 位 · 工程师")).toBe(false);
  await app.press("项目 示例项目");
  expect(app.shows("第 1 位 · 工程师")).toBe(true);
  expect(app.shows("第 2 位 · 审查员")).toBe(true);
  await app.press("审阅");
  expect(app.texts()).toContain("代码改动");
});

test("narrow windows keep the draft and the selected permission per chat", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(920, 620);
  await app.press("可写");
  await app.press("理解仓库");
  expect(app.texts()).toContain("只读");
  await app.press("群成员");
  await app.press("提及 工程师");
  expect(app.texts()).toContain("工程师");
  await app.press("话题 原有话题");
  await app.press("只读");
  await app.press("项目 示例项目");
  expect(app.texts()).toContain("只读");
  await app.press("审阅");
  expect(app.texts()).toContain("项目概况");
  await app.press("关闭审阅");
  expect(app.texts()).toContain("只读");
});

test("recognizes Chinese punctuation and leaves email addresses intact", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1320, 840);
  await app.type("消息", "@工程师：请检查 @审查员 发送至 a@example.com");
  expect(app.shows("第 1 位 · 工程师")).toBe(true);
  expect(app.shows("第 2 位 · 审查员")).toBe(true);
  expect(app.value("消息")).toContain("a@example.com");
  expect(app.texts()).not.toContain("创建角色");
});

test("opens the space role editor and preserves the active conversation", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1320, 840);
  await app.press("空间角色");
  await app.press("创建角色");
  expect(app.texts()).toContain("预设提示词");
  await app.press("取消");
  expect(app.texts()).toContain("示例项目");
});

test("only the window is translucent in light and dark appearances", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);
  await app.press("群成员");
  for (const [scheme, tint, background, secondary, input] of [
    ["light", "#eeeeee33", "#ffffffff", "#fafafaff", "#ffffffff"],
    ["dark", "#18181873", "#242424ff", "#202020ff", "#2c2c2cff"],
  ] as const) {
    await app.setColorScheme(scheme);
    expect(app.viewStyle("shell")?.backgroundColor).toBe(tint);
    const pane = app.viewStyle("workspace");
    expect(pane?.backgroundColor).toBe(background);
    expect(pane?.cornerRadii?.[0]).toBe(10);
    expect(pane?.boxShadow?.[0].spread).toBe(0.5);
    expect(pane?.boxShadow?.[1].blur).toBe(10);
    expect(app.viewStyle("side-pane")?.backgroundColor).toBe(secondary);
    const composer = app.viewStyle("composer");
    expect(composer?.backgroundColor).toBe(input);
    expect(composer?.cornerRadii?.[0]).toBe(14);
    expect(composer?.boxShadow?.some((layer) => layer.inset)).toBe(false);
    expect(app.viewStyle("应用设置")?.cornerRadii?.[0]).toBe(10);
  }
});

test("members and review share one gutter and collapse into a single pane", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);
  for (const action of ["群成员", "审阅"]) {
    await app.press(action);
    const main = app.layout("workspace")!;
    const side = app.layout("side-pane")!;
    expect(main.y).toBe(8);
    expect(side.y).toBe(main.y);
    expect(side.height).toBe(main.height);
    expect(side.x - main.x - main.width).toBe(8);
    expect(side.x + side.width).toBe(1212);
  }
  await app.setViewport(920, 620);
  expect(app.shows("关闭审阅")).toBe(true);
  expect(app.layout("side-pane")).toBe(null);
  await app.press("关闭审阅");
  await app.press("收起侧栏");
  expect(app.layout("workspace")?.x).toBe(8);
  expect(app.layout("workspace")?.width).toBe(904);
});

test("closing the command palette keeps the current draft and recipients", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(920, 620);
  await app.type("消息", "@工程师：请检查");
  await app.press("搜索");
  await app.waitFor("快捷操作");
  await app.keyboard.press("escape");
  await app.waitFor("快捷操作", { state: "gone" });
  expect(app.value("消息")).toContain("请检查");
  expect(app.shows("第 1 位 · 工程师")).toBe(true);
});
