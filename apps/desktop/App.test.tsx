import { expect, open, test } from "nsh/test";

test("opens unified 6-tab settings without bare API providers and guards unsaved edits", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);

  await app.press("应用设置");
  expect(app.shows("全局默认模型")).toBe(true);
  expect(app.shows("本地 Agent 订阅")).toBe(true);
  // Redline: zero bare API providers
  expect(app.shows("添加服务商")).toBe(false);

  await app.press("id:settings-view >> 角色");
  expect(app.shows("新建角色")).toBe(true);
  await app.press("新建角色");
  await app.type("角色名称", "架构师");
  // Leaving dirty sub-form triggers shared unsaved confirmation
  await app.press("返回角色列表");
  expect(app.shows("放弃未保存的更改？")).toBe(true);
  await app.press("放弃更改");

  await app.press("项目与归档");
  expect(app.shows("已关联项目")).toBe(true);
  await app.press("用量与额度");
  expect(app.shows("订阅额度")).toBe(true);
  await app.press("技能与编排");
  expect(app.texts().some((t) => t.includes("内置编排总线"))).toBe(true);
  await app.press("外观与通用");
  expect(app.shows("快捷键速查")).toBe(true);

  await app.press("关闭设置");
  expect(app.shows("消息")).toBe(true);
});

test("flat sidebar has no space switcher, no overview, and no manual new blank topic", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);

  expect(app.shows("空间概览")).toBe(false);
  expect(app.shows("工作空间")).toBe(false);
  expect(app.shows("新话题")).toBe(false);

  // Pending attention entry jumps directly to pending gate
  expect(app.shows("待处理")).toBe(true);
  await app.press("项目 示例项目");
  expect(app.shows("理解仓库")).toBe(true);
});

test("subtask breadcrumb returns to main chat and shows turn rail + unified approval card", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);

  await app.press("任务 审批卡片精修");
  await app.waitFor("检查审批卡片结构");

  // Breadcrumb back to project main chat
  expect(app.shows("返回主群聊 示例项目")).toBe(true);
  // Turn rail appears for 2+ user turns
  expect(app.layout("turn-rail")).not.toBe(null);
  // Unified human review buttons
  expect(app.shows("拒绝")).toBe(true);
  expect(app.shows("要求修改")).toBe(true);
  expect(app.shows("批准并继续")).toBe(true);

  // Clicking 要求修改 without comment reveals comment input and switches label
  await app.press("要求修改");
  expect(app.shows("提交修改建议")).toBe(true);

  // Breadcrumb returns to main chat
  await app.press("返回主群聊 示例项目");
  expect(app.shows("理解仓库")).toBe(true);
});

test("review drawer shows 3 groups with list-to-detail read-only artifacts and version-pinned approval", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1280, 820);

  await app.press("任务 审批卡片精修");
  await app.waitFor("检查审批卡片结构");

  await app.press("审阅");
  expect(app.texts().some((t) => t.startsWith("待处理"))).toBe(true);
  expect(app.shows("代码改动")).toBe(true);
  expect(app.texts().some((t) => t.startsWith("方案与文档"))).toBe(true);

  // Drill down into spec.md inside the review drawer (latest v2 while gate is pinned to v1)
  await app.press("id:side-pane >> 查看文档 spec.md");
  await app.waitFor("切回送审版");
  expect(app.shows("切回送审版")).toBe(true);
  // Strictly read-only: no inline edit button
  expect(app.shows("保存修订")).toBe(false);

  // Back button returns cleanly to the 3-group review list
  await app.press("返回审阅列表");
  expect(app.shows("代码改动")).toBe(true);
});

test("single-responder composer switches role cleanly and preserves drafts per task", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);

  await app.press("角色");
  await app.press("切换响应者 工程师");
  expect(app.texts().some((t) => t.includes("工程师"))).toBe(true);

  await app.press("理解仓库");
  await app.press("任务 审批卡片精修");
  await app.waitFor("检查审批卡片结构");

  await app.press("项目 示例项目");
  expect(app.value("消息")).toContain("核心模块");
});

test("only root shell is translucent and both panes share unified opaque background & 6px gutter", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);
  await app.press("审阅");

  for (const [scheme, tint, background, input] of [
    ["light", "#eeeeee33", "#ffffffff", "#ffffffff"],
    ["dark", "#18181873", "#242424ff", "#2c2c2cff"],
  ] as const) {
    await app.setColorScheme(scheme);
    expect(app.viewStyle("shell")?.backgroundColor).toBe(tint);
    const main = app.viewStyle("workspace");
    const side = app.viewStyle("side-pane");
    expect(main?.backgroundColor).toBe(background);
    expect(side?.backgroundColor).toBe(background);
    expect(main?.cornerRadii?.[0]).toBe(10);
    expect(main?.boxShadow?.[0].spread).toBe(0.5);
    expect(app.viewStyle("composer")?.backgroundColor).toBe(input);
  }

  const mainRect = app.layout("workspace")!;
  const sideRect = app.layout("side-pane")!;
  expect(mainRect.y).toBe(6);
  expect(sideRect.y).toBe(mainRect.y);
  expect(sideRect.height).toBe(mainRect.height);
  expect(sideRect.x - mainRect.x - mainRect.width).toBe(6);

  // Narrow window collapses side pane into overlay
  await app.setViewport(920, 620);
  expect(app.shows("关闭审阅")).toBe(true);
});

test("command palette has no manual new topic and opens find bar cleanly", async () => {
  const app = await open("./fixtures/Workspace.tsx");
  await app.setViewport(1220, 780);

  await app.press("搜索");
  await app.waitFor("快捷操作");
  expect(app.shows("新话题")).toBe(false);
  await app.press("查找当前对话");
  expect(app.shows("查找对话内容")).toBe(true);
});
