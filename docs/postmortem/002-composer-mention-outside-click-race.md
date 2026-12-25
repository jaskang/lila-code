# 002: 点击输入框聚焦导致 `@` 弹窗闪现与外部关闭冲突

## 现象
1. `@` 弹窗放在输入区 `VStack` 中时，弹出瞬间会把输入框撑高 ~160pt，连带把上方对话区顶上去。
2. 改成 `.overlay` 后，外部点击监听器只覆盖弹窗自身矩形，点击 `TextField` 聚焦时与 `draftText` 回调撞车，导致弹窗闪一下消失。

## 修复与防线
- [RichComposerView.swift](../../apps/macos/Sources/LilaCode/Views/RichComposerView.swift)：
  - `@` 弹窗通过 `.overlay(alignment: .topLeading)` + `.fixedSize().padding(.bottom, 8).frame(height: 0, alignment: .bottom)` 悬浮在输入框正上方，布局高度贡献严格为 `0pt`。
  - 焦点动画严格收敛到输入框 `.background` 描边/光晕自身，不包外层容器；键盘触发的 `@` 弹窗不加缩放过渡。
  - `OutsideClickMonitor` 使用 `MentionHitRegions` 将安全区设为「输入框卡片 ∪ `@` 弹窗」并集，点输入框或 `@` 按钮不误关，点外部任意区域立刻关闭且不吞点击事件。
  - `onChange(of: store.draftText)` 仅在 `oldValue != newValue` 时触发。
