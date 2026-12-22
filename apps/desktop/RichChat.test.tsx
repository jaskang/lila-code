import { expect, open, test } from "nsh/test";

async function chat() {
  const app = await open("./fixtures/RichChat.tsx");
  await app.setViewport(820, 676);
  return app;
}

test("RichEditor inserts role and skill in a Chinese sentence and sends to TextView", async () => {
  const app = await chat();
  await app.type("消息", "请复核。");
  for (let i = 0; i < 3; i++) await app.keyboard.press("left");
  await app.press("点名");
  expect(app.shows("点名项目成员")).toBe(true);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("请@工程师复核。");
  await app.press("技能");
  await app.type("消息", "cr");
  expect(app.shows("/cross-model-review")).toBe(true);
  expect(app.shows("/desktop-ui-polish")).toBe(false);
  await app.keyboard.press("tab");
  const line = "请@工程师/cross-model-review复核。";
  expect(app.texts()).toContain(line);
  expect(app.shows("sent-0")).toBe(false);
  await app.keyboard.press("enter");
  expect(app.layout("sent-0")?.clipped).toBe(false);
  expect(app.texts()).toContain(line);
  await app.type("消息", "继续");
  expect(app.texts()).toContain("继续");
  expect(app.texts()).toContain(line);
});

test("RichEditor filters, deletes an atom, cancels suggestions and inserts line breaks", async () => {
  const app = await chat();
  await app.type("消息", "先问@审");
  expect(app.shows("选择 审查员")).toBe(true);
  await app.press("选择 审查员");
  expect(app.texts()).toContain("先问@审查员");
  await app.keyboard.press("backspace");
  expect(app.texts()).toContain("先问");
  await app.type("消息", "/");
  await app.keyboard.press("escape");
  expect(app.shows("选择编排技能")).toBe(false);
  expect(app.texts()).toContain("先问/");
  await app.keyboard.press("backspace");
  await app.keyboard.press("shift+enter");
  await app.type("消息", "再改");
  await app.press("发送");
  expect(app.texts()).toContain("先问\n再改");
});

test("RichEditor handles marked input, bounded paste and a narrow dark layout", async () => {
  const app = await chat();
  await app.setColorScheme("dark");
  await app.setViewport(480, 680);
  const height = app.layout("composer")!.height;
  await app.compose("消息", "gong");
  await app.compose("消息", "");
  await app.type("消息", "工程");
  expect(app.texts()).toContain("工程");
  expect(app.shows("sent-0")).toBe(false);
  await app.paste("消息", { text: "请查看以下日志及复现步骤。\n".repeat(12) });
  await app.waitUntil(() => app.layout("composer")!.height > height);
  expect(app.layout("composer")!.height).toBeLessThanOrEqual(height + 84);
  expect(app.layout("发送")?.clipped).toBe(false);
});

test("TextView renders a Markdown table, inline reference and typed code block", async () => {
  const app = await chat();
  expect(app.texts()).toContain("已输入文字");
  expect(app.texts()).toContain("停止和插话");
  expect(app.texts()).toContain("请 @审查员 复核 Composer.tsx:88 的状态判断。");
  expect(app.texts()).toContain("typescript · apps/desktop/src/components/Composer.tsx");
  expect(app.shows("复制代码")).toBe(true);
  expect(app.texts().some((line) => line.includes("const showStop = running;"))).toBe(true);
});
