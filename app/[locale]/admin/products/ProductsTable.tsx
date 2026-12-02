"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  useReactTable,
  getCoreRowModel,
  getFilteredRowModel,
  flexRender,
  type ColumnDef,
  type RowSelectionState,
} from "@tanstack/react-table";
import { StockHoverCell, productHasLowStock, type AdminVariantStockRow } from "./StockHoverCell";
import { DEFAULT_LOW_STOCK_THRESHOLD } from "@/lib/low-stock-threshold";
import { useRouter } from "@/i18n/navigation";
import Image from "next/image";
import { Link } from "@/i18n/navigation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { ArrowUpDown, MoreHorizontal, Pin, PinOff, Table2 } from "lucide-react";
import { deleteProduct } from "@/actions/deleteProduct";
import { unarchiveProduct } from "@/actions/unarchiveProduct";
import { pinProductToTop, unpinProduct } from "@/actions/product-order";
import { storeTypeLabelEn } from "@/lib/store-type-display";
import { isListingStore } from "@/lib/store-scope";
import { forceDeleteProduct } from "@/actions/forceDeleteProduct";
import { bulkArchiveProducts } from "@/actions/bulkArchiveProducts";
import { bulkUnarchiveProducts } from "@/actions/bulkUnarchiveProducts";
import { bulkForceDeleteProducts } from "@/actions/bulkForceDeleteProducts";
import { applyBulkDiscount, removeBulkDiscount, clearExpiredSales } from "@/actions/bulk-discount";
import { cn, getProductDisplayPrice, isProductOnSale, getProductDiscountPercent } from "@/lib/utils";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { ProductOrderMerchandiser } from "@/components/admin/ProductOrderMerchandiser";

interface ProductWithMeta {
  id: number;
  name: string;
  /** Lowercased name + description, used for instant local search. */
  searchText: string;
  price: string;
  salePrice: string | null;
  saleStartsAt?: Date | string | null;
  saleEndsAt?: Date | string | null;
  isSaleActive?: boolean;
  images: string[];
  isVisible: boolean;
  isArchived?: boolean;
  sortOrder: number | null;
  totalStock: number;
  variantStockRows: AdminVariantStockRow[];
  categorySlug: string;
  categoryLabel: string;
  colorLabel: string;
}

interface ProductCategoryRow {
  id: number;
  slug: string;
  label: string;
}

interface ProductsTableProps {
  products: ProductWithMeta[];
  initialQuery?: string;
  initialCategory?: string;
  categories: ProductCategoryRow[];
  storeType?: string;
  /** Admin-configured low-stock threshold (variants with qty in (0, threshold)). */
  lowStockThreshold?: number;
}

export function ProductsTable({
  products,
  initialQuery = "",
  initialCategory = "all",
  categories,
  storeType = "streetwear",
  lowStockThreshold = DEFAULT_LOW_STOCK_THRESHOLD,
}: ProductsTableProps) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState(initialCategory);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [discountModalOpen, setDiscountModalOpen] = useState(false);
  const [discountPercent, setDiscountPercent] = useState("");
  const [saleStartDate, setSaleStartDate] = useState("");
  const [saleEndDate, setSaleEndDate] = useState("");
  const [isApplying, setIsApplying] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [isClearingExpired, setIsClearingExpired] = useState(false);
  const [rowActionsProduct, setRowActionsProduct] = useState<ProductWithMeta | null>(null);
  const [forceDeleteTarget, setForceDeleteTarget] = useState<{
    ids: number[];
    summary: string;
  } | null>(null);
  const [isBulkArchiving, startBulkArchive] = useTransition();
  const [isBulkUnarchiving, startBulkUnarchive] = useTransition();
  const [isForceDeleting, setIsForceDeleting] = useState(false);
  const [activeView, setActiveView] = useState<"catalog" | "order">("catalog");
  const [recentlyChangedId, setRecentlyChangedId] = useState<number | null>(null);
  const pinMutationSeqRef = useRef(0);

  /** Shared optimistic pin sequence (`#1..#N`) so Catalog & Storefront Order update in 0ms without a full page reload. */
  const serverPinnedIds = useMemo(
    () =>
      products
        .filter((p) => p.sortOrder != null)
        .sort((a, b) => (a.sortOrder! - b.sortOrder!) || (b.id - a.id))
        .map((p) => p.id),
    [products],
  );
  const [livePinnedIds, setLivePinnedIds] = useState<number[]>(serverPinnedIds);

  useEffect(() => {
    setLivePinnedIds(serverPinnedIds);
  }, [serverPinnedIds]);

  const productsWithLiveOrder = useMemo(() => {
    const rankById = new Map<number, number>();
    livePinnedIds.forEach((id, idx) => rankById.set(id, idx + 1));

    return products
      .map((p) => ({
        ...p,
        sortOrder: rankById.get(p.id) ?? null,
      }))
      .sort((a, b) => {
        if (a.sortOrder != null && b.sortOrder != null) {
          if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        } else if (a.sortOrder != null) {
          return -1;
        } else if (b.sortOrder != null) {
          return 1;
        }
        return b.id - a.id;
      });
  }, [products, livePinnedIds]);

  const pinnedCount = useMemo(
    () => productsWithLiveOrder.filter((p) => !p.isArchived && p.isVisible && p.sortOrder != null).length,
    [productsWithLiveOrder],
  );

  const flashProductRow = (id: number) => {
    setRecentlyChangedId(id);
    window.setTimeout(() => {
      setRecentlyChangedId((curr) => (curr === id ? null : curr));
    }, 500);
  };

  const handleTogglePin = async (p: ProductWithMeta) => {
    const wasPinned = p.sortOrder != null;
    const previousPinnedIds = livePinnedIds;
    const optimisticPinnedIds = wasPinned
      ? previousPinnedIds.filter((id) => id !== p.id)
      : [p.id, ...previousPinnedIds.filter((id) => id !== p.id)];

    const seq = ++pinMutationSeqRef.current;

    // Apply immediately (0ms perceived latency)
    setLivePinnedIds(optimisticPinnedIds);
    flashProductRow(p.id);
    toast.success(
      wasPinned
        ? `Unpinned "${p.name}" (returns to newest-first)`
        : `Pinned "${p.name}" to #1`,
      { id: "product-order-toast" },
    );

    try {
      const res = wasPinned ? await unpinProduct(p.id) : await pinProductToTop(p.id);
      if (seq !== pinMutationSeqRef.current) return;
      if (res.success === false) {
        setLivePinnedIds(previousPinnedIds);
        toast.error(res.error, { id: "product-order-toast" });
        return;
      }
      // Reconcile with exact server sequence (e.g. if another admin tab edited simultaneously)
      setLivePinnedIds(res.pinnedIds);
    } catch {
      if (seq !== pinMutationSeqRef.current) return;
      setLivePinnedIds(previousPinnedIds);
      toast.error(wasPinned ? "Failed to unpin product" : "Failed to pin product", {
        id: "product-order-toast",
      });
    }
  };

  const visibleProducts = useMemo(() => {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((token) => token.length >= 2);
    return productsWithLiveOrder.filter((product) => {
      if (category && category !== "all" && product.categorySlug !== category) return false;
      if (tokens.length === 0) return true;
      return tokens.every((token) => product.searchText.includes(token));
    });
  }, [productsWithLiveOrder, query, category]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const trimmed = query.trim();
    if (trimmed) params.set("q", trimmed);
    else params.delete("q");
    if (category && category !== "all") params.set("category", category);
    else params.delete("category");
    const qs = params.toString();
    const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const current = `${window.location.pathname}${window.location.search}`;
    if (next !== current) {
      window.history.replaceState(null, "", next);
    }
  }, [query, category]);

  useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      setQuery(params.get("q") ?? "");
      setCategory(params.get("category") ?? "all");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const handleCategoryChange = (value: string) => {
    setCategory(value);
  };

  const handleArchive = async (id: number, name: string) => {
    if (
      !confirm(
        `Archive "${name}"? It will disappear from the storefront but stay in the admin list and order history.`,
      )
    )
      return;
    const archived = await deleteProduct(id);
    if (archived.success === false) {
      toast.error(archived.error);
      return;
    }
    toast.success("Product archived");
    setRowSelection((prev) => {
      const next = { ...prev };
      delete next[String(id)];
      return next;
    });
    router.refresh();
  };

  const handleBulkArchive = () => {
    if (selectedCount === 0) return;
    if (
      !confirm(
        `Archive ${selectedCount} product${selectedCount !== 1 ? "s" : ""}? They will be hidden from the storefront.`,
      )
    )
      return;
    startBulkArchive(async () => {
      const res = await bulkArchiveProducts(selectedIds);
      if (res.success === false) {
        toast.error(res.error);
        return;
      }
      toast.success(`Archived ${res.archived} product(s)`);
      setRowSelection({});
      router.refresh();
    });
  };

  const handleUnarchive = async (id: number, name: string) => {
    if (
      !confirm(
        `Unarchive "${name}"? It will be eligible for the storefront again (if visible).`,
      )
    )
      return;
    const res = await unarchiveProduct(id);
    if (res.success === false) {
      toast.error(res.error);
      return;
    }
    toast.success("Product unarchived");
    setRowSelection((prev) => {
      const next = { ...prev };
      delete next[String(id)];
      return next;
    });
    router.refresh();
  };

  const handleBulkUnarchive = () => {
    if (selectedCount === 0) return;
    if (
      !confirm(
        `Unarchive ${selectedCount} product${selectedCount !== 1 ? "s" : ""}? They can appear on the storefront again (if visible).`,
      )
    )
      return;
    startBulkUnarchive(async () => {
      const res = await bulkUnarchiveProducts(selectedIds);
      if (res.success === false) {
        toast.error(res.error);
        return;
      }
      toast.success(`Unarchived ${res.unarchived} product(s)`);
      setRowSelection({});
      router.refresh();
    });
  };

  const openForceDeleteDialog = (ids: number[], summary: string) => {
    setForceDeleteTarget({ ids, summary });
  };

  const runForceDelete = async () => {
    if (!forceDeleteTarget) return;
    const { ids } = forceDeleteTarget;
    setForceDeleteTarget(null);
    setIsForceDeleting(true);
    try {
      if (ids.length === 1) {
        const res = await forceDeleteProduct(ids[0]!);
        if (res.success === false) {
          toast.error(res.error);
          return;
        }
        toast.success("Product permanently deleted");
      } else {
        const res = await bulkForceDeleteProducts(ids);
        if (res.success === false) {
          toast.error(res.error);
          return;
        }
        toast.success(`Permanently deleted ${res.deleted} product(s)`);
      }
      setRowSelection((prev) => {
        const next = { ...prev };
        for (const id of ids) delete next[String(id)];
        return next;
      });
      router.refresh();
    } finally {
      setIsForceDeleting(false);
    }
  };

  const selectedIds = Object.keys(rowSelection)
    .filter((key) => rowSelection[key])
    .map(Number);
  const selectedCount = selectedIds.length;

  const handleApplyDiscount = async () => {
    const pct = parseFloat(discountPercent);
    if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) {
      toast.error("Enter a valid percentage (e.g. 20)");
      return;
    }
    setIsApplying(true);
    try {
      const options: { saleStartsAt?: Date | string | null; saleEndsAt?: Date | string | null } = {};
      if (saleStartDate) options.saleStartsAt = saleStartDate;
      if (saleEndDate) options.saleEndsAt = saleEndDate;
      const applied = await applyBulkDiscount(selectedIds, "PERCENTAGE", pct, options);
      if (applied && "success" in applied && applied.success === false) {
        toast.error(applied.error);
        return;
      }
      toast.success(`Discount applied to ${selectedCount} product(s)`);
      setRowSelection({});
      setDiscountModalOpen(false);
      setDiscountPercent("");
      setSaleStartDate("");
      setSaleEndDate("");
      router.refresh();
    } catch {
      toast.error("Failed to apply discount");
    } finally {
      setIsApplying(false);
    }
  };

  const previewProduct = products.find((p) => selectedIds.includes(p.id));
  const previewOriginal = previewProduct ? parseFloat(String(previewProduct.price)) : 0;
  const previewPct = parseFloat(discountPercent);
  const previewNew =
    Number.isFinite(previewPct) && previewPct > 0 && previewPct < 100
      ? previewOriginal * (1 - previewPct / 100)
      : 0;

  const handleRemoveDiscount = async () => {
    setIsRemoving(true);
    try {
      const removed = await removeBulkDiscount(selectedIds);
      if (removed && "success" in removed && removed.success === false) {
        toast.error(removed.error);
        return;
      }
      toast.success(`Discount removed from ${selectedCount} product(s)`);
      setRowSelection({});
      router.refresh();
    } catch {
      toast.error("Failed to remove discount");
    } finally {
      setIsRemoving(false);
    }
  };

  const handleClearExpiredSales = async () => {
    setIsClearingExpired(true);
    try {
      const clearedResult = await clearExpiredSales();
      if ("success" in clearedResult) {
        toast.error(clearedResult.error);
        return;
      }
      const { cleared } = clearedResult;
      toast.success(cleared > 0 ? `Cleared ${cleared} expired sale(s)` : "No expired sales found");
      router.refresh();
    } catch {
      toast.error("Failed to clear expired sales");
    } finally {
      setIsClearingExpired(false);
    }
  };

  const columns: ColumnDef<ProductWithMeta>[] = [
    {
      id: "select",
      size: 40,
      header: ({ table }) => (
        <div className="w-10">
          <Checkbox
            checked={
              table.getIsAllPageRowsSelected() ||
              (table.getIsSomePageRowsSelected() && "indeterminate")
            }
            onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
            aria-label="Select all"
          />
        </div>
      ),
      cell: ({ row }) => (
        <div className="w-10">
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            aria-label="Select row"
          />
        </div>
      ),
      enableSorting: false,
      enableHiding: false,
    },
    {
      accessorKey: "name",
      header: "Product",
      cell: ({ row }) => {
        const p = row.original;
        return (
          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative w-12 h-12 shrink-0 bg-muted overflow-hidden rounded">
              {p.images[0] ? (
                <Image
                  src={p.images[0]}
                  alt={p.name}
                  fill
                  className="object-cover"
                  sizes="48px"

                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-muted-foreground text-xs">
                  —
                </div>
              )}
            </div>
            <span className="font-medium">{p.name}</span>
            {p.isArchived ? (
              <Badge variant="secondary" className="shrink-0 text-muted-foreground">
                Archived
              </Badge>
            ) : null}
          </div>
        );
      },
    },
    { accessorKey: "categoryLabel", header: "Category" },
    {
      id: "stock",
      header: "Stock",
      cell: ({ row }) => {
        const p = row.original;
        const low = productHasLowStock(p.variantStockRows, lowStockThreshold);
        return (
          <div
            className={low ? "rounded-md bg-amber-500/5 px-1 py-0.5 -mx-1 -my-0.5" : undefined}
            title={
              low
                ? `At least one variant has stock above 0 but below ${lowStockThreshold} units`
                : undefined
            }
          >
            <StockHoverCell
              totalStock={p.totalStock}
              variants={p.variantStockRows}
              lowStockThreshold={lowStockThreshold}
            />
          </div>
        );
      },
    },
    {
      id: "price",
      header: "Price",
      cell: ({ row }) => {
        const p = row.original;
        const price = typeof p.price === "string" ? p.price : String(p.price);
        const onSale = isProductOnSale(p);
        const displayPrice = getProductDisplayPrice(p);
        const discountPct = getProductDiscountPercent(p);
        return (
          <span className="flex items-center gap-2">
            {onSale ? (
              <>
                <span className="line-through text-muted-foreground">${price}</span>
                <span className="text-destructive font-medium">${displayPrice}</span>
                <span className="inline-block px-1.5 py-0.5 text-[10px] font-semibold uppercase bg-destructive/20 text-destructive rounded">
                  Sale
                </span>
                {discountPct > 0 && (
                  <span className="text-[10px] text-muted-foreground">{discountPct}% OFF</span>
                )}
              </>
            ) : (
              `$${price}`
            )}
          </span>
        );
      },
    },
    { accessorKey: "colorLabel", header: "Color" },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => (
        <span
          className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${row.original.isVisible
            ? "bg-muted text-foreground"
            : "bg-muted/50 text-muted-foreground"
            }`}
        >
          {row.original.isVisible ? "Visible" : "Hidden"}
        </span>
      ),
    },
    {
      id: "order",
      header: "Order",
      cell: ({ row }) => {
        const p = row.original;
        const isPinned = p.sortOrder != null;
        return (
          <div className="flex items-center gap-1.5">
            {isPinned ? (
              <span
                className="inline-flex items-center rounded bg-foreground px-2 py-0.5 text-xs font-semibold text-background tabular-nums"
                title={`Pinned at position #${p.sortOrder}`}
              >
                #{p.sortOrder}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">Auto</span>
            )}
            {!p.isArchived && (
              <button
                type="button"
                onClick={() => void handleTogglePin(p)}
                title={isPinned ? "Unpin (return to newest-first)" : "Pin to #1"}
                aria-label={isPinned ? `Unpin ${p.name}` : `Pin ${p.name} to top`}
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-transparent text-foreground/60 transition-[color,background-color,border-color,transform] duration-150 hover:border-border hover:bg-muted hover:text-foreground active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
              >
                {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        );
      },
    },
    {
      id: "actions",
      header: () => <span className="text-right block">Actions</span>,
      cell: ({ row }) => {
        const p = row.original;
        return (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <Link
              href={`/admin/products/${p.id}/edit`}
              className="whitespace-nowrap text-sm text-foreground hover:underline"
            >
              Edit
            </Link>
            <button
              type="button"
              onClick={() => setRowActionsProduct(p)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border text-foreground hover:bg-muted"
              aria-label={`More actions for ${p.name}`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </div>
        );
      },
    },
  ];

  const table = useReactTable({
    data: visibleProducts,
    columns,
    getRowId: (row) => String(row.id),
    state: { rowSelection },
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center flex-1">
          <div
            className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 self-start shrink-0"
            role="tablist"
            aria-label="Products workspace view"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "catalog"}
              onClick={() => setActiveView("catalog")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground",
                activeView === "catalog"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Table2 className="h-3.5 w-3.5" />
              Catalog
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "order"}
              onClick={() => setActiveView("order")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground",
                activeView === "order"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
              Storefront order
              {pinnedCount > 0 && (
                <span className="ml-0.5 inline-flex items-center rounded-full bg-foreground px-1.5 py-0.25 text-[10px] font-semibold text-background tabular-nums">
                  {pinnedCount}
                </span>
              )}
            </button>
          </div>

          <Input
            placeholder="Search by name..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full sm:max-w-xs"
          />
          <Select value={category} onValueChange={handleCategoryChange}>
            <SelectTrigger className="w-full sm:w-[200px]">
              <SelectValue placeholder="All categories" />
            </SelectTrigger>
            <SelectContent>
              {[
                { value: "all", label: "All categories" },
                ...categories.map((c) => ({ value: c.slug, label: c.label })),
              ].map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {activeView === "catalog" && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleClearExpiredSales}
            disabled={isClearingExpired}
            className="w-full shrink-0 sm:w-auto"
          >
            {isClearingExpired ? "Clearing…" : "Clear expired sales"}
          </Button>
        )}
      </div>

      {activeView === "order" ? (
        <ProductOrderMerchandiser
          products={productsWithLiveOrder}
          storeType={isListingStore(storeType) ? storeType : "streetwear"}
          categoryFilter={category}
          searchQuery={query}
          onPinnedIdsCommitted={setLivePinnedIds}
        />
      ) : (
      <>

      {selectedCount > 0 && (
        <div className="flex flex-col gap-3 p-4 bg-muted/50 rounded-lg border border-border sm:flex-row sm:items-center sm:justify-between">
          <span className="text-sm font-medium">
            {selectedCount} selected
          </span>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleBulkArchive}
              disabled={isBulkArchiving}
            >
              {isBulkArchiving ? "Archiving…" : "Archive selected"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleBulkUnarchive}
              disabled={isBulkUnarchiving}
            >
              {isBulkUnarchiving ? "Unarchiving…" : "Unarchive selected"}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() =>
                openForceDeleteDialog(
                  selectedIds,
                  `${selectedCount} product${selectedCount !== 1 ? "s" : ""}`,
                )
              }
              disabled={isForceDeleting}
            >
              Force delete selected
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleRemoveDiscount}
              disabled={isRemoving}
            >
              {isRemoving ? "Removing…" : "Remove discount"}
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={() => setDiscountModalOpen(true)}
              disabled={isApplying}
            >
              Apply discount
            </Button>
          </div>
        </div>
      )}

      <div className="w-full min-w-0 overflow-x-auto overflow-y-hidden rounded-md border border-border">
        <table className="w-full min-w-[800px] text-sm">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="bg-muted/50">
                {headerGroup.headers.map((header) => (
                  <th
                    key={header.id}
                    className="text-left px-4 py-3 font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-4 py-8 text-center text-muted-foreground"
                >
                  No items found for this store. Add your first{" "}
                  <span>{storeTypeLabelEn(isListingStore(storeType) ? storeType : "streetwear")}</span> item.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  className={cn(
                    "border-t border-border transition-colors duration-300",
                    recentlyChangedId === row.original.id
                      ? "bg-foreground/[0.06]"
                      : "hover:bg-muted/30",
                  )}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-4 py-3 overflow-visible">
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext()
                      )}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      </>
      )}

      <Dialog
        open={rowActionsProduct != null}
        onOpenChange={(open) => !open && setRowActionsProduct(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Product actions</DialogTitle>
          </DialogHeader>
          {rowActionsProduct && (
            <div className="flex flex-col gap-2 py-2">
              <p className="text-sm text-muted-foreground line-clamp-2">{rowActionsProduct.name}</p>
              {!rowActionsProduct.isArchived && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-center gap-2"
                  onClick={() => {
                    const p = rowActionsProduct;
                    setRowActionsProduct(null);
                    void handleTogglePin(p);
                  }}
                >
                  {rowActionsProduct.sortOrder != null ? (
                    <>
                      <PinOff className="h-4 w-4" />
                      Unpin from top
                    </>
                  ) : (
                    <>
                      <Pin className="h-4 w-4" />
                      Pin to #1 on storefront
                    </>
                  )}
                </Button>
              )}
              {!rowActionsProduct.isArchived ? (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-center"
                  onClick={() => {
                    const p = rowActionsProduct;
                    setRowActionsProduct(null);
                    void handleArchive(p.id, p.name);
                  }}
                >
                  Archive
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-center"
                  onClick={() => {
                    const p = rowActionsProduct;
                    setRowActionsProduct(null);
                    void handleUnarchive(p.id, p.name);
                  }}
                >
                  Unarchive
                </Button>
              )}
              <Button
                type="button"
                variant="destructive"
                className="w-full justify-center"
                onClick={() => {
                  const p = rowActionsProduct;
                  setRowActionsProduct(null);
                  openForceDeleteDialog([p.id], `"${p.name}"`);
                }}
              >
                Force delete…
              </Button>
              <Button type="button" variant="ghost" className="w-full" onClick={() => setRowActionsProduct(null)}>
                Close
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={forceDeleteTarget != null}
        onOpenChange={(open) => !open && setForceDeleteTarget(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Permanently delete {forceDeleteTarget?.summary ?? ""}?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This cannot be undone. All variants, colours, and linked data that cascade will be removed. Products
            that appear on past orders cannot be deleted.
          </p>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setForceDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void runForceDelete()}
              disabled={isForceDeleting}
            >
              {isForceDeleting ? "Deleting…" : "Delete permanently"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={discountModalOpen} onOpenChange={setDiscountModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apply bulk discount</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <label htmlFor="discount-percent" className="text-sm font-medium">
                Discount percentage
              </label>
              <Input
                id="discount-percent"
                type="number"
                min={1}
                max={99}
                placeholder="e.g. 20"
                value={discountPercent}
                onChange={(e) => setDiscountPercent(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label htmlFor="sale-start" className="text-sm font-medium">
                  Start date (optional)
                </label>
                <Input
                  id="sale-start"
                  type="datetime-local"
                  value={saleStartDate}
                  onChange={(e) => setSaleStartDate(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <label htmlFor="sale-end" className="text-sm font-medium">
                  End date (optional)
                </label>
                <Input
                  id="sale-end"
                  type="datetime-local"
                  value={saleEndDate}
                  onChange={(e) => setSaleEndDate(e.target.value)}
                />
              </div>
            </div>
            {previewProduct && (
              <div className="rounded-lg border border-border bg-muted/30 p-4 text-sm">
                <p className="font-medium mb-2">Preview</p>
                <p className="text-muted-foreground">
                  Original: ${previewOriginal.toFixed(2)} → New: $
                  {Number.isFinite(previewNew) ? previewNew.toFixed(2) : "—"}
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiscountModalOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleApplyDiscount}
              disabled={isApplying || !discountPercent.trim()}
            >
              {isApplying ? "Applying…" : "Apply"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
