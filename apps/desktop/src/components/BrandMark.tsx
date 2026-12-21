import { View } from "nsh";

/** Crisp geometric Lila Code visual anchor rendered with native views (zero asset latency). */
export function BrandMark(props: { size?: "sm" | "md" | "lg" }) {
  const size = () => props.size ?? "md";
  const boxClass = () =>
    size() === "lg"
      ? "h-11 w-11 rounded-2xl"
      : size() === "sm"
        ? "h-6 w-6 rounded-md"
        : "h-9 w-9 rounded-xl";

  return (
    <View
      class={`${boxClass()} items-center justify-center border border-primary/25 bg-primary/12`}
    >
      <View class="gap-0.5">
        <View class="flex-row items-center gap-0.5">
          <View class="h-2.5 w-1 rounded-full bg-primary" />
          <View class="h-1.5 w-1.5 rounded-full bg-primary/70" />
        </View>
        <View class="h-1 w-3.5 rounded-full bg-primary" />
      </View>
    </View>
  );
}
