import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { t } from "@/lib/i18n";

/** 按视口展示完整图片；image 为 null 时关闭，Esc、遮罩及关闭按钮触发 onClose。 */
export function ImagePreviewDialog({
  image,
  onClose,
}: {
  readonly image: { readonly src: string; readonly alt: string } | null;
  readonly onClose: () => void;
}) {
  return (
    <Dialog.Root open={image !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/75 transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup className="group fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-2rem)] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 outline-none">
          <Dialog.Title className="sr-only">
            {image ? t("预览图片 {alt}", { alt: image.alt }) : t("预览图片")}
          </Dialog.Title>
          {image ? (
            <img
              src={image.src}
              alt={image.alt}
              className="block max-h-[calc(100vh-2rem)] max-w-[calc(100vw-2rem)] rounded-lg object-contain shadow-2xl"
            />
          ) : null}
          <Dialog.Close
            type="button"
            title={t("关闭图片预览")}
            aria-label={t("关闭图片预览")}
            className="pointer-events-none absolute top-2 right-2 flex size-8 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white opacity-0 shadow-md outline-none transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 hover:bg-black/85 focus-visible:ring-2 focus-visible:ring-white/80"
          >
            <X className="size-4" />
          </Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
