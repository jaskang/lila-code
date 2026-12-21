import { type JSX, token, View } from "nsh";

export function Pane(props: { secondary?: boolean; children: JSX.Element }) {
  return (
    <View
      testID={props.secondary ? "side-pane" : "workspace"}
      class={`flex-1 overflow-hidden rounded-lg ${props.secondary ? "bg-panel" : "bg-background"}`}
      style={{
        boxShadow: [
          { x: 0, y: 0, blur: 0, spread: 0.5, color: token("pane-border") },
          { x: 0, y: 2, blur: 10, color: token("pane-shadow") },
        ],
      }}
    >
      {props.children}
    </View>
  );
}
