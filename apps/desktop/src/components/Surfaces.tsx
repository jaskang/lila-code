import { type JSX, token, View } from "nsh";

/**
 * Shared opaque content pane matching DESIGN.md geometry:
 * 10px radius (`rounded-lg`), 0.5px border, dual-layer shadow, unified `#FFFFFF`/`#242424` bg.
 */
export function Pane(props: { secondary?: boolean; children: JSX.Element }) {
  return (
    <View
      testID={props.secondary ? "side-pane" : "workspace"}
      class="flex-1 overflow-hidden rounded-lg bg-background"
      style={{
        boxShadow: [
          { x: 0, y: 0, blur: 0, spread: 0.5, color: token("pane-border") },
          { x: 0, y: 1, blur: 3, color: token("pane-shadow") },
          { x: 0, y: 4, blur: 12, color: token("pane-shadow-deep") },
        ],
      }}
    >
      {props.children}
    </View>
  );
}

/**
 * Crisp macOS elevated dialog shadow matching prototype `--raised`
 * (paired with `border border-dialog-border` on `DialogContent`).
 */
export function raisedDialogStyle() {
  return {
    boxShadow: [
      { x: 0, y: 4, blur: 14, color: token("dialog-shadow-near") },
      { x: 0, y: 12, blur: 32, color: token("dialog-shadow-far") },
    ],
  };
}
