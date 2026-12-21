import { expect, open, test } from "nsh/test";

test("opens Lila Code shell and navigates settings tabs", async () => {
  const app = await open("./App.tsx");

  // Open Settings from the sidebar button
  await app.press("应用设置");
  expect(app.texts()).toContain("模型与本地 Agent");

  // Switch to Usage & Quota tab in Settings sidebar
  await app.press("用量与额度");
  expect(app.texts()).toContain("用量与额度");

  // Switch to Skills & MCP tab
  await app.press("技能与 MCP");
  expect(app.texts()).toContain("技能与 MCP");

  // Switch to Appearance tab
  await app.press("外观与通用");
  expect(app.texts()).toContain("外观与通用");

  // Return cleanly to Workspace
  await app.press("返回工作区");
});
