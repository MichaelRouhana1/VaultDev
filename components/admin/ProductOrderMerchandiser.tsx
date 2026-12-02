"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  GripVertical,
  LayoutGrid,
  List,
  PackageX,
  Pin,
  PinOff,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn, getProductDisplayPrice, isProductOnSale } from "@/lib/utils";
import type { ListingStore } from "@/lib/store-scope";
import { resetStoreProductOrder, saveStoreProductOrder } from "@/actions/product-order";

export interface MerchandiserProduct {
  id: number;
  name: string;
  price: string;
  salePrice: string | null;
  saleStartsAt?: Date | string | null;
  saleEndsAt?: Date | string | null;
  isSaleActive?: boolean;
  images: string[];
  isVisible: boolean;
  isArchived?: boolean;
  totalStock: number;
  categorySlug: string;
  categoryLabel: string;
  sortOrder: number | null;
}

interface ProductOrderMerchandiserProps {
  products: MerchandiserProduct[];
  storeType: ListingStore;
  /** Active category filter slug (`"all"` for whole store). */
  categoryFilter: string;
  /** Active search filter string. */
  searchQuery: string;
  /** Immediately sync committed pin sequence back to parent state (0ms optimistic updates, no full page refresh). */
  onPinnedIdsCommitted?: (pinnedIds: number[]) => void;
}

function getInitialPinnedIds(products: MerchandiserProduct[]): number[] {
  return products
    .filter((p) => p.sortOrder != null)
    .sort((a, b) => (a.sortOrder! - b.sortOrder!) || (b.id - a.id))
    .map((p) => p.id);
}

function arraysEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function ProductOrderMerchandiser({
  products,
  storeType,
  categoryFilter,
  searchQuery,
  onPinnedIdsCommitted,
}: ProductOrderMerchandiserProps) {
  const [viewLayout, setViewLayout] = useState<"grid" | "list">("grid");
  const serverPinnedIds = useMemo(() => getInitialPinnedIds(products), [products]);
  const [pinnedIds, setPinnedIds] = useState<number[]>(serverPinnedIds);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [dropTargetId, setDropTargetId] = useState<number | "pinned-end" | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  useEffect(() => {
    setPinnedIds(serverPinnedIds);
  }, [serverPinnedIds]);

  const hasUnsavedChanges = useMemo(
    () => !arraysEqual(pinnedIds, serverPinnedIds),
    [pinnedIds, serverPinnedIds],
  );

  const productById = useMemo(() => {
    const map = new Map<number, MerchandiserProduct>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const matchesCurrentFilter = useCallback(
    (p: MerchandiserProduct) => {
      if (categoryFilter && categoryFilter !== "all" && p.categorySlug !== categoryFilter) {
        return false;
      }
      const tokens = searchQuery
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2);
      if (tokens.length === 0) return true;
      const hay = `${p.name} ${p.categoryLabel}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    },
    [categoryFilter, searchQuery],
  );

  /** Only active storefront-visible items appear in the merchandiser; count hidden/archived quietly. */
  const { activeProducts, hiddenOrArchivedCount } = useMemo(() => {
    let excluded = 0;
    const active: MerchandiserProduct[] = [];
    for (const p of products) {
      if (p.isArchived || !p.isVisible) {
        excluded++;
        continue;
      }
      if (matchesCurrentFilter(p)) {
        active.push(p);
      }
    }
    return { activeProducts: active, hiddenOrArchivedCount: excluded };
  }, [products, matchesCurrentFilter]);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const pinnedInStock = useMemo(() => {
    const out: MerchandiserProduct[] = [];
    for (const id of pinnedIds) {
      const p = productById.get(id);
      if (!p || p.isArchived || !p.isVisible || p.totalStock <= 0) continue;
      if (!matchesCurrentFilter(p)) continue;
      out.push(p);
    }
    return out;
  }, [pinnedIds, productById, matchesCurrentFilter]);

  const autoInStock = useMemo(
    () =>
      activeProducts
        .filter((p) => p.totalStock > 0 && !pinnedSet.has(p.id))
        .sort((a, b) => b.id - a.id),
    [activeProducts, pinnedSet],
  );

  const outOfStock = useMemo(() => {
    const items = activeProducts.filter((p) => p.totalStock <= 0);
    const rankMap = new Map(pinnedIds.map((id, idx) => [id, idx]));
    return items.sort((a, b) => {
      const aRank = rankMap.get(a.id);
      const bRank = rankMap.get(b.id);
      if (aRank != null && bRank != null) return aRank - bRank;
      if (aRank != null) return -1;
      if (bRank != null) return 1;
      return b.id - a.id;
    });
  }, [activeProducts, pinnedIds]);

  /**
   * Reorder within the currently visible pinned subset while keeping pinned items
   * from other categories in their exact global slots.
   */
  const movePinnedWithinVisible = useCallback(
    (sourceId: number, targetIndexInVisible: number) => {
      setPinnedIds((prev) => {
        const visibleIds = prev.filter((id) => {
          const p = productById.get(id);
          return p != null && !p.isArchived && p.isVisible && p.totalStock > 0 && matchesCurrentFilter(p);
        });

        const withoutSource = visibleIds.filter((id) => id !== sourceId);
        const clampedIndex = Math.max(0, Math.min(targetIndexInVisible, withoutSource.length));
        withoutSource.splice(clampedIndex, 0, sourceId);

        const visibleSet = new Set(visibleIds);
        const isNewPin = !prev.includes(sourceId);

        if (isNewPin) {
          // Insert newly pinned item into the global pinned list at the matching slot
          const next = [...prev];
          const anchorAfter = withoutSource[clampedIndex + 1];
          const anchorBefore = withoutSource[clampedIndex - 1];
          if (anchorAfter != null) {
            const idx = next.indexOf(anchorAfter);
            next.splice(idx >= 0 ? idx : next.length, 0, sourceId);
          } else if (anchorBefore != null) {
            const idx = next.indexOf(anchorBefore);
            next.splice(idx >= 0 ? idx + 1 : next.length, 0, sourceId);
          } else {
            next.push(sourceId);
          }
          return next;
        }

        // Replace only the visible subset slots in place so other categories stay untouched
        let cursor = 0;
        return prev.map((id) => (visibleSet.has(id) ? withoutSource[cursor++]! : id));
      });
    },
    [productById, matchesCurrentFilter],
  );

  const handlePinItem = useCallback((id: number, toTop = false) => {
    setPinnedIds((prev) => {
      const filtered = prev.filter((x) => x !== id);
      return toTop ? [id, ...filtered] : [...filtered, id];
    });
  }, []);

  const handleUnpinItem = useCallback((id: number) => {
    setPinnedIds((prev) => prev.filter((x) => x !== id));
  }, []);

  const handleMoveStep = useCallback(
    (id: number, delta: -1 | 1) => {
      const idx = pinnedInStock.findIndex((p) => p.id === id);
      if (idx < 0) return;
      const target = idx + delta;
      if (target < 0 || target >= pinnedInStock.length) return;
      movePinnedWithinVisible(id, target);
    },
    [pinnedInStock, movePinnedWithinVisible],
  );

  const handleMoveToTop = useCallback(
    (id: number) => {
      movePinnedWithinVisible(id, 0);
    },
    [movePinnedWithinVisible],
  );

  const handleDropOnPinnedTarget = useCallback(
    (targetId: number | "pinned-end") => {
      if (draggedId == null) return;
      if (targetId === "pinned-end") {
        movePinnedWithinVisible(draggedId, pinnedInStock.length);
      } else if (targetId !== draggedId) {
        const idx = pinnedInStock.findIndex((p) => p.id === targetId);
        if (idx >= 0) {
          movePinnedWithinVisible(draggedId, idx);
        }
      }
      setDraggedId(null);
      setDropTargetId(null);
    },
    [draggedId, pinnedInStock, movePinnedWithinVisible],
  );

  const handleSave = async () => {
    const previousPinnedIds = serverPinnedIds;
    const nextPinnedIds = [...pinnedIds];
    const nextPinnedSet = new Set(nextPinnedIds);
    const unpinnedIds = previousPinnedIds.filter((id) => !nextPinnedSet.has(id));

    // Commit optimistically in 0ms so the save bar clears immediately
    onPinnedIdsCommitted?.(nextPinnedIds);
    toast.success(
      nextPinnedIds.length > 0
        ? `Storefront order saved (${nextPinnedIds.length} pinned)`
        : "Storefront order saved (newest first)",
      { id: "product-order-toast" },
    );
    setIsSaving(true);
    try {
      const res = await saveStoreProductOrder({
        storeType,
        pinnedProductIds: nextPinnedIds,
        unpinnedProductIds: unpinnedIds,
      });
      if (res.success === false) {
        onPinnedIdsCommitted?.(previousPinnedIds);
        setPinnedIds(nextPinnedIds);
        toast.error(res.error, { id: "product-order-toast" });
        return;
      }
      onPinnedIdsCommitted?.(res.pinnedIds);
    } catch {
      onPinnedIdsCommitted?.(previousPinnedIds);
      setPinnedIds(nextPinnedIds);
      toast.error("Failed to save storefront order", { id: "product-order-toast" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetAll = async () => {
    if (
      !confirm(
        "Unpin all products in this store? Every item will sort automatically from newest to oldest.",
      )
    ) {
      return;
    }
    const previousPinnedIds = serverPinnedIds;
    const previousDraftIds = pinnedIds;

    // Reset optimistically in 0ms
    setPinnedIds([]);
    onPinnedIdsCommitted?.([]);
    toast.success("Store reset to newest first", { id: "product-order-toast" });
    setIsResetting(true);
    try {
      const res = await resetStoreProductOrder(storeType);
      if (res.success === false) {
        onPinnedIdsCommitted?.(previousPinnedIds);
        setPinnedIds(previousDraftIds);
        toast.error(res.error, { id: "product-order-toast" });
        return;
      }
    } catch {
      onPinnedIdsCommitted?.(previousPinnedIds);
      setPinnedIds(previousDraftIds);
      toast.error("Failed to reset storefront order", { id: "product-order-toast" });
    } finally {
      setIsResetting(false);
    }
  };

  const globalPinRank = useMemo(() => new Map(pinnedIds.map((id, idx) => [id, idx + 1])), [pinnedIds]);

  const renderPrice = (p: MerchandiserProduct) => {
    const onSale = isProductOnSale(p);
    const displayPrice = getProductDisplayPrice(p);
    return onSale ? (
      <span className="inline-flex items-center gap-1.5 tabular-nums">
        <span className="text-destructive font-medium">${displayPrice}</span>
        <span className="line-through text-muted-foreground text-xs">${p.price}</span>
      </span>
    ) : (
      <span className="tabular-nums text-muted-foreground">${p.price}</span>
    );
  };

  if (activeProducts.length === 0) {
    return (
      <div className="rounded-md border border-border bg-card px-6 py-12 text-center">
        <p className="text-sm font-medium text-foreground">No visible products match this filter</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Clear your search or category filter, or make products visible in the Catalog tab to arrange them here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-16">
      {/* Quiet workspace toolbar */}
      <div className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-0.5">
          <p className="text-sm font-medium text-foreground">
            Featured storefront order
          </p>
          <p className="text-xs text-muted-foreground">
            Pinned items appear first in your exact order, followed by newest drops. Out-of-stock products move to the bottom automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            className="inline-flex items-center rounded-md border border-border bg-background p-0.5"
            role="group"
            aria-label="Layout density"
          >
            <button
              type="button"
              onClick={() => setViewLayout("grid")}
              aria-pressed={viewLayout === "grid"}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground",
                viewLayout === "grid"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Grid
            </button>
            <button
              type="button"
              onClick={() => setViewLayout("list")}
              aria-pressed={viewLayout === "list"}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground",
                viewLayout === "list"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <List className="h-3.5 w-3.5" />
              List
            </button>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleResetAll()}
            disabled={isResetting || isSaving || (pinnedIds.length === 0 && serverPinnedIds.length === 0)}
            className="gap-1.5"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {isResetting ? "Resetting…" : "Reset to newest"}
          </Button>
        </div>
      </div>

      {/* Section 1: Pinned to top */}
      <section aria-labelledby="pinned-order-heading" className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="pinned-order-heading" className="text-sm font-semibold text-foreground">
            Pinned to top{" "}
            <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
              ({pinnedInStock.length})
            </span>
          </h2>
          {pinnedInStock.length > 1 && (
            <span className="text-xs text-muted-foreground">
              Drag cards or use arrows to reorder
            </span>
          )}
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (dropTargetId !== "pinned-end" && pinnedInStock.length === 0) {
              setDropTargetId("pinned-end");
            }
          }}
          onDragLeave={() => {
            if (dropTargetId === "pinned-end") setDropTargetId(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (pinnedInStock.length === 0 || dropTargetId === "pinned-end") {
              handleDropOnPinnedTarget("pinned-end");
            }
          }}
        >
          {pinnedInStock.length === 0 ? (
            <div
              className={cn(
                "rounded-md border border-dashed px-6 py-8 text-center transition-colors duration-150",
                dropTargetId === "pinned-end"
                  ? "border-foreground bg-muted/60"
                  : "border-border bg-card/50",
              )}
            >
              <Pin className="mx-auto h-5 w-5 text-muted-foreground" />
              <p className="mt-2 text-sm font-medium text-foreground">
                No products pinned yet
              </p>
              <p className="mt-1 text-xs text-muted-foreground max-w-md mx-auto">
                Everything currently sorts newest to oldest. Drag any product from below into this box—or click Pin—to lock hero pieces at the top of the shop.
              </p>
            </div>
          ) : viewLayout === "grid" ? (
            <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
              {pinnedInStock.map((p, index) => {
                const isDragging = draggedId === p.id;
                const isDropTarget = dropTargetId === p.id && draggedId !== p.id;
                const globalPos = globalPinRank.get(p.id) ?? index + 1;
                return (
                  <div
                    key={p.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", String(p.id));
                      setDraggedId(p.id);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (dropTargetId !== p.id) setDropTargetId(p.id);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDropTargetId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleDropOnPinnedTarget(p.id);
                    }}
                    className={cn(
                      "group flex flex-col rounded-md border bg-card overflow-hidden transition-[opacity,box-shadow,border-color] duration-150 cursor-grab active:cursor-grabbing",
                      isDragging && "opacity-45",
                      isDropTarget
                        ? "border-foreground ring-2 ring-foreground"
                        : "border-border hover:border-foreground/40",
                    )}
                  >
                    <div className="relative aspect-[2/3] w-full bg-muted overflow-hidden">
                      {p.images[0] ? (
                        <Image
                          src={p.images[0]}
                          alt={p.name}
                          fill
                          className="object-cover pointer-events-none"
                          sizes="(max-width: 768px) 50vw, (max-width: 1024px) 33vw, 25vw"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                          No image
                        </div>
                      )}
                      <span
                        className="absolute left-2 top-2 inline-flex items-center rounded bg-foreground px-2 py-0.5 text-xs font-semibold text-background tabular-nums shadow-sm"
                        title={`Storefront position #${globalPos}`}
                      >
                        #{index + 1}
                      </span>
                      <span
                        className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded bg-background/90 text-foreground border border-border/70 shadow-sm"
                        aria-hidden="true"
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </span>
                    </div>

                    <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                        <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate">{p.categoryLabel}</span>
                          {renderPrice(p)}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-1 border-t border-border pt-2">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleMoveToTop(p.id)}
                            disabled={index === 0}
                            aria-label={`Move ${p.name} to position 1`}
                            title="Move to #1"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-foreground transition-colors hover:bg-muted disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                          >
                            <ArrowUpToLine className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveStep(p.id, -1)}
                            disabled={index === 0}
                            aria-label={`Move ${p.name} earlier`}
                            title="Move earlier"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-foreground transition-colors hover:bg-muted disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveStep(p.id, 1)}
                            disabled={index === pinnedInStock.length - 1}
                            aria-label={`Move ${p.name} later`}
                            title="Move later"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-foreground transition-colors hover:bg-muted disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleUnpinItem(p.id)}
                          aria-label={`Unpin ${p.name}`}
                          className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                        >
                          <PinOff className="h-3.5 w-3.5" />
                          Unpin
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-md border border-border bg-card divide-y divide-border overflow-hidden">
              {pinnedInStock.map((p, index) => {
                const isDragging = draggedId === p.id;
                const isDropTarget = dropTargetId === p.id && draggedId !== p.id;
                return (
                  <div
                    key={p.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", String(p.id));
                      setDraggedId(p.id);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (dropTargetId !== p.id) setDropTargetId(p.id);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDropTargetId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleDropOnPinnedTarget(p.id);
                    }}
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 transition-colors duration-150 cursor-grab active:cursor-grabbing",
                      isDragging && "opacity-45",
                      isDropTarget ? "bg-muted ring-1 ring-inset ring-foreground" : "hover:bg-muted/30",
                    )}
                  >
                    <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="w-8 shrink-0 text-center rounded bg-foreground px-1.5 py-0.5 text-xs font-semibold text-background tabular-nums">
                      #{index + 1}
                    </span>
                    <div className="relative h-12 w-9 shrink-0 overflow-hidden rounded bg-muted">
                      {p.images[0] ? (
                        <Image src={p.images[0]} alt={p.name} fill className="object-cover pointer-events-none" sizes="36px" />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {p.categoryLabel} · <span className="tabular-nums">{p.totalStock}</span> in stock
                      </p>
                    </div>
                    <div className="hidden sm:block text-sm shrink-0">{renderPrice(p)}</div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleMoveToTop(p.id)}
                        disabled={index === 0}
                        aria-label={`Move ${p.name} to position 1`}
                        title="Move to #1"
                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-foreground transition-colors hover:bg-muted disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                      >
                        <ArrowUpToLine className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveStep(p.id, -1)}
                        disabled={index === 0}
                        aria-label={`Move ${p.name} earlier`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-foreground transition-colors hover:bg-muted disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveStep(p.id, 1)}
                        disabled={index === pinnedInStock.length - 1}
                        aria-label={`Move ${p.name} later`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-foreground transition-colors hover:bg-muted disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUnpinItem(p.id)}
                        aria-label={`Unpin ${p.name}`}
                        className="ml-1 inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                      >
                        <PinOff className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Unpin</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Drop target footer when dragging an unpinned card onto a non-empty pinned list */}
          {pinnedInStock.length > 0 && draggedId != null && !pinnedSet.has(draggedId) && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (dropTargetId !== "pinned-end") setDropTargetId("pinned-end");
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleDropOnPinnedTarget("pinned-end");
              }}
              className={cn(
                "mt-3 rounded-md border border-dashed px-4 py-3 text-center text-xs font-medium transition-colors duration-150",
                dropTargetId === "pinned-end"
                  ? "border-foreground bg-muted text-foreground"
                  : "border-border text-muted-foreground",
              )}
            >
              Drop here to pin at position #{pinnedInStock.length + 1}
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Automatic newest-first */}
      <section aria-labelledby="auto-order-heading" className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="auto-order-heading" className="text-sm font-semibold text-foreground">
            Automatic — Newest first{" "}
            <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
              ({autoInStock.length})
            </span>
          </h2>
          <span className="text-xs text-muted-foreground">
            New products land at the top here automatically
          </span>
        </div>

        {autoInStock.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4">
            Every in-stock product in this view is currently pinned above.
          </p>
        ) : viewLayout === "grid" ? (
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
            {autoInStock.map((p, index) => {
              const projectedPosition = pinnedInStock.length + index + 1;
              return (
                <div
                  key={p.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(p.id));
                    setDraggedId(p.id);
                  }}
                  onDragEnd={() => {
                    setDraggedId(null);
                    setDropTargetId(null);
                  }}
                  className={cn(
                    "group flex flex-col rounded-md border border-border bg-card overflow-hidden transition-[opacity,border-color] duration-150 hover:border-foreground/30 cursor-grab active:cursor-grabbing",
                    draggedId === p.id && "opacity-45",
                  )}
                >
                  <div className="relative aspect-[2/3] w-full bg-muted overflow-hidden">
                    {p.images[0] ? (
                      <Image
                        src={p.images[0]}
                        alt={p.name}
                        fill
                        className="object-cover pointer-events-none"
                        sizes="(max-width: 768px) 50vw, (max-width: 1024px) 33vw, 25vw"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                        No image
                      </div>
                    )}
                    <span className="absolute left-2 top-2 inline-flex items-center rounded bg-background/90 border border-border/80 px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                      #{projectedPosition}
                    </span>
                  </div>

                  <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate">{p.categoryLabel}</span>
                        {renderPrice(p)}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 border-t border-border pt-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handlePinItem(p.id, true)}
                        className="h-7 flex-1 gap-1 px-2 text-xs"
                      >
                        <Pin className="h-3 w-3" />
                        Pin to #1
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handlePinItem(p.id, false)}
                        title="Add to end of pinned list"
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                      >
                        Pin
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-md border border-border bg-card divide-y divide-border overflow-hidden">
            {autoInStock.map((p, index) => {
              const projectedPosition = pinnedInStock.length + index + 1;
              return (
                <div
                  key={p.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(p.id));
                    setDraggedId(p.id);
                  }}
                  onDragEnd={() => {
                    setDraggedId(null);
                    setDropTargetId(null);
                  }}
                  className={cn(
                    "flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/30 cursor-grab active:cursor-grabbing",
                    draggedId === p.id && "opacity-45",
                  )}
                >
                  <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                  <span className="w-8 shrink-0 text-center text-xs font-medium text-muted-foreground tabular-nums">
                    #{projectedPosition}
                  </span>
                  <div className="relative h-12 w-9 shrink-0 overflow-hidden rounded bg-muted">
                    {p.images[0] ? (
                      <Image src={p.images[0]} alt={p.name} fill className="object-cover pointer-events-none" sizes="36px" />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {p.categoryLabel} · <span className="tabular-nums">{p.totalStock}</span> in stock
                    </p>
                  </div>
                  <div className="hidden sm:block text-sm shrink-0">{renderPrice(p)}</div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handlePinItem(p.id, true)}
                      className="h-7 gap-1 px-2.5 text-xs"
                    >
                      <Pin className="h-3 w-3" />
                      Pin to #1
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Out of stock (automatically pushed to bottom) */}
      {outOfStock.length > 0 && (
        <section aria-labelledby="oos-order-heading" className="space-y-3 border-t border-border pt-6">
          <div className="flex items-center justify-between gap-4">
            <h2 id="oos-order-heading" className="inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              <PackageX className="h-4 w-4" />
              Out of stock — Shown last
              <span className="font-normal tabular-nums">({outOfStock.length})</span>
            </h2>
            <span className="text-xs text-muted-foreground">
              Automatically returns to its rank when restocked
            </span>
          </div>

          <div className="rounded-md border border-border bg-card/70 divide-y divide-border overflow-hidden">
            {outOfStock.map((p) => {
              const isPinned = pinnedSet.has(p.id);
              const rank = globalPinRank.get(p.id);
              return (
                <div key={p.id} className="flex items-center gap-3 px-3 py-2.5 opacity-80">
                  <div className="relative h-10 w-8 shrink-0 overflow-hidden rounded bg-muted">
                    {p.images[0] ? (
                      <Image src={p.images[0]} alt={p.name} fill className="object-cover" sizes="32px" />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {p.categoryLabel} · Sold out
                      {isPinned && rank != null ? ` · Pinned #${rank} (waiting for stock)` : ""}
                    </p>
                  </div>
                  {isPinned && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleUnpinItem(p.id)}
                      className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground shrink-0"
                    >
                      <PinOff className="h-3.5 w-3.5" />
                      Unpin
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {hiddenOrArchivedCount > 0 && (
        <p className="text-xs text-muted-foreground">
          {hiddenOrArchivedCount} hidden or archived {hiddenOrArchivedCount === 1 ? "product is" : "products are"} excluded because{" "}
          {hiddenOrArchivedCount === 1 ? "it does" : "they do"} not appear on the storefront.
        </p>
      )}

      {/* Sticky save bar when unsaved changes exist */}
      {hasUnsavedChanges && (
        <div
          role="region"
          aria-label="Unsaved storefront order changes"
          className="sticky bottom-4 z-20 flex flex-col gap-3 rounded-lg border border-border bg-card/95 px-4 py-3 shadow-lg backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-center gap-2.5 text-sm">
            <span className="h-2 w-2 rounded-full bg-foreground shrink-0" aria-hidden="true" />
            <span className="font-medium text-foreground">Unsaved storefront order</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              ({pinnedIds.length} pinned)
            </span>
          </div>
          <div className="flex items-center gap-2 justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPinnedIds(serverPinnedIds)}
              disabled={isSaving}
            >
              Discard
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => void handleSave()}
              disabled={isSaving}
            >
              {isSaving ? "Saving…" : "Save order"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
