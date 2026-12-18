import { expect, open, test } from "nsh/test";

test("opens Lila Code shell and navigates settings tabs", async () => {
  const app = await open("./App.tsx");

  // Open Settings from the sidebar icon button
  await app.press("应用设置");
  expect(app.texts()).toContain("模型与本地 Agent");

  // Switch to Usage & Quota tab in Settings sidebar
  await app.press("用量与额度");
  expect(app.texts()).toContain("用量与额度");

  // Switch to Appearance tab
  await app.press("外观与通用");
  expect(app.texts()).toContain("外观与通用");
});
