import { Image, signal, Text, View } from "nsh";
import { Button, Dialog, DialogContent, Icon } from "nsh-longbridge";
import { attachmentUrl } from "../api";
import { copyToClipboard, lightboxState } from "../store";
import type { AttachmentRef, DraftAttachment } from "../types";
import { raisedDialogStyle } from "./Surfaces";

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function truncateFilenameMiddle(name: string, maxLen = 24): string {
  const chars = Array.from(name);
  if (chars.length <= maxLen) return name;
  const dotIdx = name.lastIndexOf(".");
  const ext = dotIdx > 0 && name.length - dotIdx <= 8 ? name.slice(dotIdx) : "";
  const tailLen = Math.max(6, ext.length + 4);
  const headLen = Math.max(6, maxLen - tailLen - 1);
  return `${chars.slice(0, headLen).join("")}…${chars.slice(-tailLen).join("")}`;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function fileToDraftAttachment(name: string, file: File | null): Promise<DraftAttachment> {
  const mime = file?.type || guessMimeFromName(name);
  const isImage = mime.startsWith("image/");
  if (!file) {
    return { name, mime, size: 0, isImage };
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  const dataBase64 = uint8ToBase64(buf);
  const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
  return {
    name,
    mime,
    size: buf.length,
    isImage,
    previewUrl,
    dataBase64,
  };
}

export function guessMimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".md") || lower.endsWith(".txt")) return "text/plain";
  return "application/octet-stream";
}

export function openLightbox(items: Array<{ name: string; src: string }>, index: number) {
  if (!items.length) return;
  lightboxState.set({ items, index: Math.max(0, Math.min(items.length - 1, index)) });
}

export function DraftAttachmentRow(props: {
  items: DraftAttachment[];
  onRemove: (index: number) => void;
}) {
  const imageItems = () =>
    props.items
      .filter((it) => it.isImage && (it.previewUrl || it.id))
      .map((it) => ({ name: it.name, src: it.previewUrl ?? attachmentUrl(it.id!) }));

  return (
    <If when={props.items.length > 0}>
      <View class="flex-row flex-wrap items-center gap-2 pb-1">
        <Each of={props.items} key="index">
          {(item, i) => {
            const src = () => item().previewUrl ?? (item().id ? attachmentUrl(item().id!) : undefined);
            return (
              <View class="flex-row items-center gap-1.5 overflow-hidden rounded-lg border border-border bg-card pr-1">
                <If
                  when={item().isImage && !!src()}
                  else={
                    <View class="flex-row items-center gap-1.5 px-2.5 py-1.5">
                      <Icon name="file" size="xs" class="text-muted-foreground" />
                      <View>
                        <Text class="text-xs font-medium text-foreground">
                          {truncateFilenameMiddle(item().name)}
                        </Text>
                        <If when={item().size > 0}>
                          <Text class="text-xs text-muted-foreground">
                            {formatFileSize(item().size)}
                          </Text>
                        </If>
                      </View>
                    </View>
                  }
                >
                  <View
                    role="button"
                    accessibilityLabel={`预览图片 ${item().name}`}
                    onPress={() => {
                      const imgs = imageItems();
                      const idx = imgs.findIndex((x) => x.name === item().name);
                      openLightbox(imgs, Math.max(0, idx));
                    }}
                  >
                    <Image
                      class="h-12 w-16"
                      src={src()}
                      accessibilityLabel={item().name}
                    />
                  </View>
                </If>
                <Button
                  size="xs"
                  variant="ghost"
                  icon="x"
                  iconOnly
                  accessibilityLabel={`移除附件 ${item().name}`}
                  onPress={() => props.onRemove(i())}
                />
              </View>
            );
          }}
        </Each>
      </View>
    </If>
  );
}

export function SentAttachmentGallery(props: { items: AttachmentRef[] }) {
  const expanded = signal(false);
  const visible = () => (expanded() || props.items.length <= 4 ? props.items : props.items.slice(0, 3));
  const hiddenCount = () => (expanded() ? 0 : Math.max(0, props.items.length - 3));

  const imageItems = () =>
    props.items
      .filter((a) => a.is_image)
      .map((a) => ({ name: a.name, src: attachmentUrl(a.id) }));

  return (
    <If when={props.items.length > 0}>
      <View class="flex-row flex-wrap items-center justify-end gap-2">
        <Each of={visible()} key={(a) => a.id}>
          {(att) => (
            <If
              when={att().is_image}
              else={
                <View class="flex-row items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-2">
                  <Icon name="file" size="xs" class="text-muted-foreground" />
                  <View>
                    <Text class="text-xs font-medium text-foreground">
                      {truncateFilenameMiddle(att().name)}
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      {formatFileSize(att().size)}
                    </Text>
                  </View>
                </View>
              }
            >
              <View
                role="button"
                accessibilityLabel={`查看大图 ${att().name}`}
                class="overflow-hidden rounded-lg border border-border bg-card"
                onPress={() => {
                  const imgs = imageItems();
                  const idx = imgs.findIndex((x) => x.src === attachmentUrl(att().id));
                  openLightbox(imgs, Math.max(0, idx));
                }}
              >
                <Image
                  class={props.items.length === 1 ? "h-44 w-64" : "h-24 w-32"}
                  src={attachmentUrl(att().id)}
                  accessibilityLabel={att().name}
                />
              </View>
            </If>
          )}
        </Each>
        <If when={hiddenCount() > 0}>
          <Button
            variant="outline"
            size="sm"
            accessibilityLabel={`展开其余 ${hiddenCount()} 个附件`}
            onPress={() => expanded.set(true)}
          >
            +{hiddenCount()}
          </Button>
        </If>
      </View>
    </If>
  );
}

export function ImageLightbox() {
  const state = () => lightboxState();
  const current = () => {
    const s = state();
    return s ? s.items[s.index] : null;
  };
  const step = (delta: number) => {
    const s = state();
    if (!s || s.items.length <= 1) return;
    const next = (s.index + delta + s.items.length) % s.items.length;
    lightboxState.set({ ...s, index: next });
  };

  return (
    <Dialog
      open={Boolean(state())}
      onOpenChange={({ open }) => {
        if (!open) lightboxState.set(null);
      }}
    >
      <DialogContent style={raisedDialogStyle()} class="w-[720px] border border-dialog-border p-3">
        <If when={Boolean(current())}>
          <View class="gap-3">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="flex-1 truncate text-xs font-medium text-foreground">
                {current()?.name ?? ""}
                {(state()?.items.length ?? 0) > 1
                  ? `  (${(state()?.index ?? 0) + 1} / ${state()?.items.length ?? 0})`
                  : ""}
              </Text>
              <View class="flex-row items-center gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  icon="copy"
                  accessibilityLabel="复制图片地址"
                  onPress={() => void copyToClipboard(current()?.src ?? "", "已复制图片地址")}
                >
                  复制链接
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  iconOnly
                  icon="x"
                  accessibilityLabel="关闭预览"
                  onPress={() => lightboxState.set(null)}
                />
              </View>
            </View>
            <View class="flex-row items-center justify-center gap-2">
              <If when={(state()?.items.length ?? 0) > 1}>
                <Button
                  size="sm"
                  variant="outline"
                  iconOnly
                  icon="chevron-left"
                  accessibilityLabel="上一张"
                  onPress={() => step(-1)}
                />
              </If>
              <Image
                class="h-[460px] w-[580px] rounded-lg bg-muted"
                src={current()?.src}
                accessibilityLabel={current()?.name ?? "图片预览"}
              />
              <If when={(state()?.items.length ?? 0) > 1}>
                <Button
                  size="sm"
                  variant="outline"
                  iconOnly
                  icon="chevron-right"
                  accessibilityLabel="下一张"
                  onPress={() => step(1)}
                />
              </If>
            </View>
          </View>
        </If>
      </DialogContent>
    </Dialog>
  );
}
