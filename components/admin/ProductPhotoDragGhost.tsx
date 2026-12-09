"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ProductImage } from "@/components/storefront/ProductImage";
import { cn } from "@/lib/utils";

export type ProductDragGhostModel = {
  id: string;
  src: string;
  isLocal: boolean;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
};

export function ProductPhotoDragGhost({
  ghost,
  pointer,
  showMain = false,
}: {
  ghost: ProductDragGhostModel;
  pointer: { x: number; y: number };
  showMain?: boolean;
}) {
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    setPortalRoot(document.body);
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  if (!portalRoot) return null;

  const left = pointer.x - ghost.offsetX;
  const top = pointer.y - ghost.offsetY;

  return createPortal(
    <div
      aria-hidden
      className={cn(
        "pointer-events-none fixed z-[9999] overflow-hidden rounded-md border border-foreground/40 bg-card",
        !reducedMotion && "scale-[1.05] shadow-[0_16px_40px_rgba(0,0,0,0.34)]",
      )}
      style={{
        left,
        top,
        width: ghost.width,
        height: ghost.height,
      }}
    >
      {ghost.isLocal ? (
        // eslint-disable-next-line @next/next/no-img-element -- Local blob preview URL for newly cropped file.
        <img
          src={ghost.src}
          alt=""
          draggable={false}
          className="size-full object-cover select-none"
        />
      ) : (
        <ProductImage
          variant="card"
          src={ghost.src}
          alt=""
          fill
          draggable={false}
          className="object-cover select-none"
        />
      )}
      {showMain ? (
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-sm bg-foreground px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-background">
          Main
        </span>
      ) : null}
    </div>,
    portalRoot,
  );
}
