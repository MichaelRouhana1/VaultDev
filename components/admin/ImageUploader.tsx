"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useDropzone } from "react-dropzone";
import { GripVertical, X } from "lucide-react";
import { ImageCropModal } from "@/components/ImageCropModal";
import { ProductImage } from "@/components/storefront/ProductImage";
import {
  ProductPhotoDragGhost,
  type ProductDragGhostModel,
} from "@/components/admin/ProductPhotoDragGhost";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AdminHexColorField } from "@/components/admin/AdminHexColorField";
import { cn } from "@/lib/utils";
import { ensureBrowserDisplayableImage } from "@/lib/ensureBrowserDisplayableImage";
import { adminImageDropzoneAccept } from "@/lib/image-upload-accept";
import { MAX_IMAGE_UPLOAD_BYTES } from "@/lib/image-upload-limits";
import {
  edgeAutoScrollStep,
  movePhotoByIndex,
  targetSlotIndexForCenter,
  type PhotoSlotRect,
} from "@/lib/photo-grid-geometry";
import { toast } from "sonner";

const TOUCH_HOLD_MS = 200;
const TOUCH_SCROLL_SLOP = 8;
const MOUSE_HOLD_MS = 140;
const MOUSE_DRAG_SLOP = 4;

export type ColorImageItem =
  | { id: string; kind: "existing"; url: string }
  | { id: string; kind: "new"; file: File };

export interface ColorEntry {
  id: string | number;
  name: string;
  hexCode: string;
  /** Unified ordered list of existing R2 URLs and newly cropped local Files. */
  images: ColorImageItem[];
  stockBySize: Record<string, number>;
}

interface ImageUploaderProps {
  color: ColorEntry;
  onUpdate: (updates: Partial<Omit<ColorEntry, "id">>) => void;
  onRemove: () => void;
  onAddFiles: (files: File[]) => void;
  onRemoveImage: (index: number) => void;
  onReorderImages: (fromIndex: number, toIndex: number) => void;
  canRemove: boolean;
}

function isDeleteTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  return Boolean((target as Element).closest("[data-photo-delete]"));
}

function readSlotRects(container: HTMLElement | null): PhotoSlotRect[] {
  if (!container) return [];
  const tiles = Array.from(container.querySelectorAll<HTMLElement>("[data-photo-tile]"));
  return tiles.map((el) => {
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      width: r.width,
      height: r.height,
      imageHeight: r.height,
    };
  });
}

function findScrollableAncestor(start: HTMLElement | null): HTMLElement | null {
  let el = start;
  while (el) {
    const overflow = getComputedStyle(el).overflowY;
    if (/(auto|scroll)/.test(overflow) && el.scrollHeight > el.clientHeight) {
      return el;
    }
    el = el.parentElement;
  }
  return document.scrollingElement as HTMLElement | null;
}

export function ImageUploader({
  color,
  onUpdate,
  onRemove,
  onAddFiles,
  onRemoveImage,
  onReorderImages,
  canRemove,
}: ImageUploaderProps) {
  const [cropPending, setCropPending] = useState<{ file: File; objectUrl: string } | null>(null);
  const cropQueueRef = useRef<File[]>([]);

  const gridRef = useRef<HTMLDivElement | null>(null);
  const imagesRef = useRef(color.images);
  imagesRef.current = color.images;
  const onReorderRef = useRef(onReorderImages);
  onReorderRef.current = onReorderImages;

  const cleanupDragRef = useRef<(() => void) | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [ghost, setGhost] = useState<ProductDragGhostModel | null>(null);
  const [pointer, setPointer] = useState({ x: 0, y: 0 });

  // Stable object URLs per File instance so newly cropped photos preview cleanly & survive Undo.
  const previewUrlMapRef = useRef<Map<File, string>>(new Map());
  const getPreviewUrl = useCallback((file: File): string => {
    let url = previewUrlMapRef.current.get(file);
    if (!url) {
      url = URL.createObjectURL(file);
      previewUrlMapRef.current.set(file, url);
    }
    return url;
  }, []);

  useEffect(() => {
    const map = previewUrlMapRef.current;
    return () => {
      cleanupDragRef.current?.();
      for (const url of map.values()) {
        URL.revokeObjectURL(url);
      }
      map.clear();
    };
  }, []);

  const processNextInQueue = useCallback(() => {
    void (async () => {
      const next = cropQueueRef.current.shift();
      if (!next) {
        setCropPending(null);
        return;
      }
      try {
        const file = await ensureBrowserDisplayableImage(next);
        setCropPending({ file, objectUrl: URL.createObjectURL(file) });
      } catch (err) {
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : "This photo format couldn't be converted. Please upload a JPEG or PNG.",
        );
        processNextInQueue();
      }
    })();
  }, []);

  const handleCropComplete = useCallback(
    (blob: Blob) => {
      const current = cropPending;
      if (!current) return;
      URL.revokeObjectURL(current.objectUrl);
      setCropPending(null);
      const file = new File([blob], current.file.name.replace(/\.[^.]+$/, ".jpg"), {
        type: "image/jpeg",
      });
      onAddFiles([file]);
      processNextInQueue();
    },
    [cropPending, onAddFiles, processNextInQueue],
  );

  const handleCropCancel = useCallback(() => {
    if (cropPending) {
      URL.revokeObjectURL(cropPending.objectUrl);
      setCropPending(null);
    }
    processNextInQueue();
  }, [cropPending, processNextInQueue]);

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      if (acceptedFiles.length === 0) return;
      cropQueueRef.current.push(...acceptedFiles);
      if (!cropPending) processNextInQueue();
    },
    [cropPending, processNextInQueue],
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: adminImageDropzoneAccept,
    maxSize: MAX_IMAGE_UPLOAD_BYTES,
  });

  const startReorderSession = (
    item: ColorImageItem,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0) return;
    if (isDeleteTarget(event.target)) return;
    if (imagesRef.current.length < 2) return;

    const targetEl = event.currentTarget;
    const initialRect = targetEl.getBoundingClientRect();
    cleanupDragRef.current?.();

    const pointerId = event.pointerId;
    const pointerType = event.pointerType || "mouse";
    const isTouch = pointerType === "touch";
    const origin = { x: event.clientX, y: event.clientY };
    let currentPoint = { ...origin };
    let activeGhostModel: ProductDragGhostModel | null = null;
    let started = false;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    let autoScrollFrame = 0;
    let previousCursor = "";
    let previousSelect = "";

    const reorderAtPoint = (point: { x: number; y: number }) => {
      if (!activeGhostModel) return;
      const rects = readSlotRects(gridRef.current);
      if (rects.length < 2) return;
      const liveIndex = imagesRef.current.findIndex((img) => img.id === item.id);
      if (liveIndex < 0) return;

      const center = {
        x: point.x - activeGhostModel.offsetX + activeGhostModel.width / 2,
        y: point.y - activeGhostModel.offsetY + activeGhostModel.height / 2,
      };
      const targetIndex = targetSlotIndexForCenter(center, rects, liveIndex);
      if (
        targetIndex !== liveIndex &&
        targetIndex >= 0 &&
        targetIndex < imagesRef.current.length
      ) {
        if (isTouch && typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate(6);
        }
        // Optimistically keep local ref aligned until React re-renders.
        imagesRef.current = movePhotoByIndex(imagesRef.current, liveIndex, targetIndex);
        onReorderRef.current(liveIndex, targetIndex);
      }
    };

    const runAutoScroll = () => {
      if (!started) return;
      const scroller = findScrollableAncestor(gridRef.current);
      if (scroller) {
        const isRoot =
          scroller === document.scrollingElement || scroller === document.documentElement;
        const rect = isRoot
          ? { top: 0, bottom: window.innerHeight }
          : scroller.getBoundingClientRect();
        const top = Math.max(0, rect.top);
        const bottom = Math.min(window.innerHeight, rect.bottom);
        const step = edgeAutoScrollStep(currentPoint.y, top, bottom, 64, 12);
        if (step !== 0) {
          const prevTop = scroller.scrollTop;
          scroller.scrollTop += step;
          if (scroller.scrollTop !== prevTop) {
            reorderAtPoint(currentPoint);
          }
        }
      }
      autoScrollFrame = requestAnimationFrame(runAutoScroll);
    };

    const preventTouchScroll = (e: TouchEvent) => {
      if (started && e.cancelable) e.preventDefault();
    };

    const preventContextMenu = (e: MouseEvent) => {
      if (started || isTouch) e.preventDefault();
    };

    const activate = () => {
      if (started) return;
      if (holdTimer != null) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      const rect = targetEl.getBoundingClientRect() ?? initialRect;
      const src = item.kind === "existing" ? item.url : getPreviewUrl(item.file);
      activeGhostModel = {
        id: item.id,
        src,
        isLocal: item.kind === "new",
        width: rect.width,
        height: rect.height,
        offsetX: currentPoint.x - rect.left,
        offsetY: currentPoint.y - rect.top,
      };
      started = true;
      previousCursor = document.body.style.cursor;
      previousSelect = document.body.style.userSelect;
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";
      if (isTouch && typeof navigator !== "undefined" && navigator.vibrate) {
        navigator.vibrate(10);
      }
      setPointer(currentPoint);
      setGhost(activeGhostModel);
      setDragId(item.id);
      autoScrollFrame = requestAnimationFrame(runAutoScroll);
    };

    const suppressReleaseClick = () => {
      const release = () => {
        clearTimeout(timer);
        window.removeEventListener("click", suppress, true);
        window.removeEventListener("pointerdown", release, true);
      };
      const suppress = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        release();
      };
      const timer = window.setTimeout(release, 400);
      window.addEventListener("click", suppress, true);
      window.addEventListener("pointerdown", release, true);
    };

    const cleanup = () => {
      if (holdTimer != null) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      cancelAnimationFrame(autoScrollFrame);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("touchmove", preventTouchScroll, true);
      window.removeEventListener("contextmenu", preventContextMenu, true);
      window.removeEventListener("pointerup", onEnd, true);
      window.removeEventListener("pointercancel", onEnd, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onCancel);
      if (started) {
        document.body.style.cursor = previousCursor;
        document.body.style.userSelect = previousSelect;
      }
      cleanupDragRef.current = null;
    };

    const onMove = (e: PointerEvent) => {
      if (pointerId && e.pointerId !== pointerId) return;
      currentPoint = { x: e.clientX, y: e.clientY };
      if (!started) {
        const dist = Math.hypot(currentPoint.x - origin.x, currentPoint.y - origin.y);
        if (isTouch) {
          if (dist >= TOUCH_SCROLL_SLOP) {
            cleanup();
          }
          return;
        }
        if (dist >= MOUSE_DRAG_SLOP) {
          activate();
        } else {
          return;
        }
      }
      setPointer(currentPoint);
      reorderAtPoint(currentPoint);
    };

    const finish = () => {
      const wasStarted = started;
      cleanup();
      if (wasStarted) {
        setDragId(null);
        setGhost(null);
        suppressReleaseClick();
      }
    };

    const onEnd = (e: PointerEvent) => {
      if (pointerId && e.pointerId !== pointerId) return;
      finish();
    };

    const onCancel = () => finish();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish();
      }
    };

    holdTimer = setTimeout(activate, isTouch ? TOUCH_HOLD_MS : MOUSE_HOLD_MS);
    cleanupDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("touchmove", preventTouchScroll, {
      capture: true,
      passive: false,
    });
    window.addEventListener("contextmenu", preventContextMenu, true);
    window.addEventListener("pointerup", onEnd, true);
    window.addEventListener("pointercancel", onEnd, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onCancel);
  };

  const activeGhostIndex = ghost
    ? color.images.findIndex((img) => img.id === ghost.id)
    : -1;
  const canReorder = color.images.length >= 2;

  return (
    <div className="border border-border rounded-lg p-4 space-y-4">
      <div className="flex flex-col items-stretch justify-between gap-4 sm:flex-row sm:items-start">
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`color-name-${String(color.id)}`}>Color name</Label>
            <Input
              id={`color-name-${String(color.id)}`}
              placeholder="e.g. Midnight Black"
              value={color.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`color-hex-${color.id}`}>Hex code</Label>
            <AdminHexColorField
              id={`color-hex-${String(color.id)}`}
              value={color.hexCode}
              onChange={(hex) => onUpdate({ hexCode: hex })}
              colorLabel={color.name || "variant"}
              showEyedropper={false}
            />
          </div>
        </div>
        {canRemove && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onRemove}
            className="text-destructive hover:text-destructive"
          >
            Remove
          </Button>
        )}
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Label id={`images-label-${String(color.id)}`}>Images (this color only)</Label>
          {canReorder ? (
            <span className="text-xs text-muted-foreground">
              Drag photos to reorder · first photo is the main image
            </span>
          ) : null}
        </div>

        {color.images.length > 0 && (
          <div
            ref={gridRef}
            className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6"
          >
            {color.images.map((item, index) => {
              const isDragging = dragId === item.id;
              const isMain = index === 0;
              return (
                <div
                  key={item.id}
                  data-photo-tile={item.id}
                  tabIndex={canReorder ? 0 : undefined}
                  aria-label={
                    canReorder
                      ? `Photo ${index + 1} of ${color.images.length}${isMain ? " (Main)" : ""}. Drag or use Left and Right arrow keys to reorder.`
                      : `Photo ${index + 1}`
                  }
                  onPointerDown={(event) => startReorderSession(item, event)}
                  onKeyDown={(event) => {
                    if (!canReorder) return;
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "ArrowLeft" && index > 0) {
                      event.preventDefault();
                      onReorderImages(index, index - 1);
                    } else if (event.key === "ArrowRight" && index < color.images.length - 1) {
                      event.preventDefault();
                      onReorderImages(index, index + 1);
                    }
                  }}
                  className={cn(
                    "group relative aspect-[2/3] overflow-hidden rounded-md border bg-muted select-none transition-[opacity,border-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    canReorder && "cursor-grab touch-pan-y",
                    isDragging
                      ? "border-dashed border-foreground/50 opacity-30"
                      : "border-border hover:border-foreground/45",
                  )}
                >
                  {item.kind === "existing" ? (
                    <ProductImage
                      variant="card"
                      src={item.url}
                      alt=""
                      fill
                      draggable={false}
                      className="pointer-events-none object-cover select-none"
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element -- Local blob preview URL for newly cropped file.
                    <img
                      src={getPreviewUrl(item.file)}
                      alt=""
                      draggable={false}
                      className="pointer-events-none size-full object-cover select-none"
                    />
                  )}

                  {/* Subtle top-left drag grip indicator */}
                  {canReorder && !isDragging ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute left-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded-sm bg-black/55 text-white opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                    >
                      <GripVertical className="size-3.5" />
                    </span>
                  ) : null}

                  {/* Top-right delete button (safe zone excluded from drag start) */}
                  <button
                    type="button"
                    data-photo-delete="true"
                    aria-label={`Remove photo ${index + 1}`}
                    title="Remove photo"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemoveImage(index);
                    }}
                    className="absolute right-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded-sm bg-black/65 text-white opacity-85 backdrop-blur-xs transition-opacity hover:bg-destructive hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>

                  {/* Bottom badges: Main cover + New staged tag */}
                  <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-center justify-between gap-1">
                    {isMain ? (
                      <span className="rounded-sm bg-foreground px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-background">
                        Main
                      </span>
                    ) : (
                      <span className="rounded-sm bg-black/55 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white/90 backdrop-blur-xs">
                        {index + 1}
                      </span>
                    )}
                    {item.kind === "new" ? (
                      <span className="rounded-sm bg-black/65 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-white backdrop-blur-xs">
                        New
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div
          {...getRootProps()}
          className={cn(
            "border-input flex min-h-[100px] cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed p-4 transition-colors",
            isDragActive ? "border-primary bg-primary/5" : "hover:bg-muted/50",
          )}
        >
          <input {...getInputProps()} aria-labelledby={`images-label-${String(color.id)}`} />
          <p className="text-center text-sm text-muted-foreground">
            {isDragActive ? "Drop images here…" : "Drag & drop or click to add images"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">PNG, JPG, WebP, GIF up to 15MB</p>
        </div>
      </div>

      {ghost ? (
        <ProductPhotoDragGhost
          ghost={ghost}
          pointer={pointer}
          showMain={activeGhostIndex === 0}
        />
      ) : null}

      {cropPending && (
        <ImageCropModal
          imageSrc={cropPending.objectUrl}
          onComplete={handleCropComplete}
          onCancel={handleCropCancel}
          aspect={2 / 3}
          title="Crop image (2:3 product ratio)"
          onEyedropperColor={(hex) => onUpdate({ hexCode: hex })}
          eyedropperLabel={color.name || "variant"}
        />
      )}
    </div>
  );
}
