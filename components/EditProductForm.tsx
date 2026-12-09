"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { updateProduct } from "@/actions/updateProduct";
import { isListingStore, type ListingStore } from "@/lib/store-scope";
import type { ProductVariantFormInitial } from "@/actions/product-admin-detail";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PriceInput } from "@/components/admin/PriceInput";
import { ProductTaxonomyFields } from "@/components/admin/ProductTaxonomyFields";
import { ProductAttributeFields } from "@/components/admin/ProductAttributeFields";
import {
  ProductCollectionsFields,
  type CollectionOption,
} from "@/components/admin/ProductCollectionsFields";
import {
  ImageUploader,
  type ColorEntry,
  type ColorImageItem,
} from "@/components/admin/ImageUploader";
import { ProductVideoUploader } from "@/components/admin/ProductVideoUploader";
import { SwipeToast } from "@/components/ui/SwipeToast";
import {
  VariantMatrixEditor,
  type VariantMatrixCell,
} from "@/components/admin/VariantMatrixEditor";
import { buildOptionCombos, comboKey } from "@/lib/product-variant-matrix";
import { movePhotoByIndex } from "@/lib/photo-grid-geometry";
import { uploadImageFileViaPresign } from "@/lib/upload-image-presigned-client";
import { uploadVideoFileViaPresign } from "@/lib/upload-video-presigned-client";
import { extractVideoPoster } from "@/lib/extract-video-poster";
import type { Product, ProductColor } from "@/db/schema";
import type { ProductFormCategoryTree } from "@/actions/categories";
import type { AttributeWithValues } from "@/actions/attributes";

const SIZES = ["XS", "S", "M", "L", "XL"] as const;

const emptyStockBySize = (): Record<string, number> =>
  Object.fromEntries(SIZES.map((s) => [s, 0])) as Record<string, number>;

type OptionDraft = { id: string; name: string; valuesText: string };

type DeleteUndoToast =
  | { id: string; kind: "image"; colorId: string | number; index: number; item: ColorImageItem }
  | {
      id: string;
      kind: "video";
      previousExistingUrl: string | null;
      previousExistingPosterUrl: string | null;
      previousFile: File | null;
      previousPosterFile: File | null;
    };

function readUncontrolledFormSnapshot(form: HTMLFormElement): string {
  const fd = new FormData(form);
  const attrIds = fd
    .getAll("attributeValueIds")
    .map((v) => String(v))
    .sort();
  return JSON.stringify({
    description: String(fd.get("description") ?? ""),
    price: String(fd.get("price") ?? ""),
    mainCategoryId: String(fd.get("mainCategoryId") ?? ""),
    isVisible: fd.get("isVisible") === "true",
    attributeValueIds: attrIds,
  });
}

function parseValuesFromText(text: string): string[] {
  const raw = text
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function buildEditVariantBootstrap(vs: ProductVariantFormInitial) {
  if (!vs.hasVariants) {
    return {
      hasVariants: false,
      optionDrafts: [] as OptionDraft[],
      matrix: {} as Record<string, VariantMatrixCell>,
      defaultSku: vs.defaultSku,
      defaultStock: String(vs.defaultStockQuantity),
    };
  }
  const optionDrafts: OptionDraft[] = vs.options.map((o) => ({
    id: crypto.randomUUID(),
    name: o.name,
    valuesText: o.values.join(", "),
  }));
  const parsedOptionsForCombos = optionDrafts
    .map((o) => ({
      name: o.name.trim(),
      values: parseValuesFromText(o.valuesText),
    }))
    .filter((o) => o.name.length > 0 && o.values.length > 0);
  const combos = buildOptionCombos(parsedOptionsForCombos);
  const optionNames = parsedOptionsForCombos.map((o) => o.name);
  const matrix: Record<string, VariantMatrixCell> = {};
  for (const combo of combos) {
    const k = comboKey(optionNames, combo);
    const match = vs.variantRows.find((r) => comboKey(optionNames, r.optionValues) === k);
    const po = match?.price_override;
    matrix[k] = {
      sku: match?.sku ?? "",
      stockQuantity: String(match?.stock_quantity ?? 0),
      priceOverride: po != null && po > 0 ? String(po) : "",
    };
  }
  return {
    hasVariants: true,
    optionDrafts,
    matrix,
    defaultSku: "",
    defaultStock: "0",
  };
}

function buildInitialColors(
  colors: ProductColor[],
  product: Product & { images?: string[] },
): ColorEntry[] {
  if (colors.length > 0) {
    return colors.map((c) => ({
      id: c.id,
      name: c.name,
      hexCode: c.hexCode ?? "#000000",
      images: (c.imageUrls ?? []).map((url, idx) => ({
        id: `existing-${c.id}-${idx}-${url}`,
        kind: "existing" as const,
        url,
      })),
      stockBySize: emptyStockBySize(),
    }));
  }
  return [
    {
      id: crypto.randomUUID(),
      name: product.color ?? "Default",
      hexCode: "#000000",
      images: (product.images ?? []).map((url, idx) => ({
        id: `existing-fallback-${idx}-${url}`,
        kind: "existing" as const,
        url,
      })),
      stockBySize: emptyStockBySize(),
    },
  ];
}

export function EditProductForm({
  product,
  colors = [],
  categoryTrees,
  collectionsByStore,
  initialCollectionIds,
  attributesWithValues,
  initialAttributeValueIds,
  variantFormInitial,
}: {
  product: Product & { images?: string[] };
  colors?: ProductColor[];
  categoryTrees: Record<ListingStore, ProductFormCategoryTree>;
  collectionsByStore: Record<ListingStore, CollectionOption[]>;
  initialCollectionIds: number[];
  attributesWithValues: AttributeWithValues[];
  initialAttributeValueIds: number[];
  variantFormInitial: ProductVariantFormInitial;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const initialListing: ListingStore = isListingStore(product.storeType) ? product.storeType : "streetwear";

  const [init] = useState(() => buildEditVariantBootstrap(variantFormInitial));
  const [hasVariants, setHasVariants] = useState(init.hasVariants);
  const [options, setOptions] = useState<OptionDraft[]>(init.optionDrafts);
  const [matrix, setMatrix] = useState<Record<string, VariantMatrixCell>>(init.matrix);
  const [defaultSku, setDefaultSku] = useState(init.defaultSku);
  const [defaultStock, setDefaultStock] = useState(init.defaultStock);
  const [productNameDraft, setProductNameDraft] = useState(product.name);

  const [listingStore, setListingStore] = useState<ListingStore>(initialListing);
  const [mainCategoryIdDraft, setMainCategoryIdDraft] = useState<string>(String(product.mainCategoryId));
  const [collectionIds, setCollectionIds] = useState<number[]>(() => [...initialCollectionIds]);
  const skipClearCollectionsRef = useRef(true);
  useEffect(() => {
    if (skipClearCollectionsRef.current) {
      skipClearCollectionsRef.current = false;
      return;
    }
    setCollectionIds([]);
  }, [listingStore]);

  const [colorsState, setColorsState] = useState<ColorEntry[]>(() => buildInitialColors(colors, product));
  const [existingVideoUrl, setExistingVideoUrl] = useState<string | null>(product.videoUrl ?? null);
  const [existingVideoPosterUrl, setExistingVideoPosterUrl] = useState<string | null>(
    product.videoPosterUrl ?? null,
  );
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPosterFile, setVideoPosterFile] = useState<File | null>(null);
  const [videoUploadProgress, setVideoUploadProgress] = useState<number | null>(null);
  const [deleteToasts, setDeleteToasts] = useState<DeleteUndoToast[]>([]);
  const [state, setState] = useState<{ error?: string } | null>(null);
  const [isPending, setIsPending] = useState(false);

  const controlledSnapshot = useMemo(
    () =>
      JSON.stringify({
        name: productNameDraft,
        listingStore,
        mainCategoryId: mainCategoryIdDraft,
        collectionIds: [...collectionIds].sort((a, b) => a - b),
        hasVariants,
        options: options.map((o) => ({ name: o.name, valuesText: o.valuesText })),
        matrix,
        defaultSku,
        defaultStock,
        colors: colorsState.map((c) => ({
          id: c.id,
          name: c.name,
          hexCode: c.hexCode,
          images: c.images.map((img) =>
            img.kind === "existing"
              ? `url:${img.url}`
              : `file:${img.file.name}:${img.file.size}:${img.file.lastModified}`,
          ),
        })),
        existingVideoUrl,
        videoFile: videoFile ? `${videoFile.name}:${videoFile.size}:${videoFile.lastModified}` : null,
      }),
    [
      productNameDraft,
      listingStore,
      mainCategoryIdDraft,
      collectionIds,
      hasVariants,
      options,
      matrix,
      defaultSku,
      defaultStock,
      colorsState,
      existingVideoUrl,
      videoFile,
    ],
  );

  const initialControlledSnapshotRef = useRef<string | null>(null);
  if (initialControlledSnapshotRef.current === null) {
    initialControlledSnapshotRef.current = controlledSnapshot;
  }

  const initialDomSnapshotRef = useRef<string | null>(null);
  const [domSnapshot, setDomSnapshot] = useState<string | null>(null);
  const [dismissedDirtySnapshot, setDismissedDirtySnapshot] = useState<string | null>(null);

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const snap = readUncontrolledFormSnapshot(form);
    initialDomSnapshotRef.current = snap;
    setDomSnapshot(snap);
  }, []);

  const syncDomSnapshot = useCallback(() => {
    const form = formRef.current;
    if (!form) return;
    setDomSnapshot(readUncontrolledFormSnapshot(form));
  }, []);

  const isControlledDirty = controlledSnapshot !== initialControlledSnapshotRef.current;
  const isDomDirty =
    initialDomSnapshotRef.current !== null &&
    domSnapshot !== null &&
    domSnapshot !== initialDomSnapshotRef.current;
  const isDirty = isControlledDirty || isDomDirty;
  const combinedSnapshot = `${controlledSnapshot}|${domSnapshot ?? ""}`;

  useEffect(() => {
    if (!isDirty && dismissedDirtySnapshot !== null) {
      setDismissedDirtySnapshot(null);
    }
  }, [isDirty, dismissedDirtySnapshot]);

  const showSaveToast = isDirty && dismissedDirtySnapshot !== combinedSnapshot;
  const [saveToastMounted, setSaveToastMounted] = useState(false);

  useEffect(() => {
    if (showSaveToast) setSaveToastMounted(true);
  }, [showSaveToast]);

  const parsedOptionsForCombos = useMemo(() => {
    return options
      .map((o) => ({
        name: o.name.trim(),
        values: parseValuesFromText(o.valuesText),
      }))
      .filter((o) => o.name.length > 0 && o.values.length > 0);
  }, [options]);

  const combos = useMemo(
    () => buildOptionCombos(parsedOptionsForCombos),
    [parsedOptionsForCombos],
  );

  const optionNamesForKeys = useMemo(
    () => parsedOptionsForCombos.map((o) => o.name),
    [parsedOptionsForCombos],
  );

  useEffect(() => {
    if (!hasVariants || combos.length === 0) {
      return;
    }
    setMatrix((prev) => {
      const next: Record<string, VariantMatrixCell> = {};
      for (const c of combos) {
        const k = comboKey(optionNamesForKeys, c);
        const existing = prev[k];
        next[k] = existing ?? { sku: "", stockQuantity: "0", priceOverride: "" };
      }
      return next;
    });
  }, [hasVariants, combos, optionNamesForKeys]);

  const updateMatrixCell = useCallback((key: string, patch: Partial<VariantMatrixCell>) => {
    setMatrix((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] ?? { sku: "", stockQuantity: "0", priceOverride: "" }),
        ...patch,
      },
    }));
  }, []);

  const addColor = () => {
    setColorsState((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        name: "",
        hexCode: "#000000",
        images: [],
        stockBySize: emptyStockBySize(),
      },
    ]);
  };

  const removeColor = (id: string | number) => {
    setColorsState((prev) => prev.filter((c) => c.id !== id));
  };

  const updateColor = (id: string | number, updates: Partial<Omit<ColorEntry, "id">>) => {
    setColorsState((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)));
  };

  const addFilesToColor = (id: string | number, files: File[]) => {
    const newItems: ColorImageItem[] = files.map((file) => ({
      id: crypto.randomUUID(),
      kind: "new",
      file,
    }));
    setColorsState((prev) =>
      prev.map((c) => (c.id === id ? { ...c, images: [...c.images, ...newItems] } : c)),
    );
  };

  const removeImageFromColor = (colorId: string | number, imageIndex: number) => {
    const targetColor = colorsState.find((c) => c.id === colorId);
    const removedItem = targetColor?.images[imageIndex];
    setColorsState((prev) =>
      prev.map((c) =>
        c.id === colorId
          ? { ...c, images: c.images.filter((_, i) => i !== imageIndex) }
          : c,
      ),
    );
    if (removedItem) {
      setDeleteToasts((prev) => [
        ...prev,
        { id: crypto.randomUUID(), kind: "image", colorId, index: imageIndex, item: removedItem },
      ]);
    }
  };

  const reorderImagesInColor = (colorId: string | number, fromIndex: number, toIndex: number) => {
    setColorsState((prev) =>
      prev.map((c) =>
        c.id === colorId
          ? { ...c, images: movePhotoByIndex(c.images, fromIndex, toIndex) }
          : c,
      ),
    );
  };

  const handleRemoveVideo = () => {
    if (!existingVideoUrl && !videoFile) return;
    const prevExisting = existingVideoUrl;
    const prevExistingPoster = existingVideoPosterUrl;
    const prevFile = videoFile;
    const prevPoster = videoPosterFile;
    setVideoFile(null);
    setVideoPosterFile(null);
    setExistingVideoUrl(null);
    setExistingVideoPosterUrl(null);
    setDeleteToasts((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        kind: "video",
        previousExistingUrl: prevExisting,
        previousExistingPosterUrl: prevExistingPoster,
        previousFile: prevFile,
        previousPosterFile: prevPoster,
      },
    ]);
  };

  const handleUndoDelete = (toastItem: DeleteUndoToast) => {
    if (toastItem.kind === "image") {
      setColorsState((prev) =>
        prev.map((c) => {
          if (c.id !== toastItem.colorId) return c;
          if (c.images.some((img) => img.id === toastItem.item.id)) return c;
          const next = [...c.images];
          const insertAt = Math.min(toastItem.index, next.length);
          next.splice(insertAt, 0, toastItem.item);
          return { ...c, images: next };
        }),
      );
    } else if (toastItem.kind === "video") {
      setExistingVideoUrl(toastItem.previousExistingUrl);
      setExistingVideoPosterUrl(toastItem.previousExistingPosterUrl);
      setVideoFile(toastItem.previousFile);
      setVideoPosterFile(toastItem.previousPosterFile);
    }
  };

  const dismissDeleteToast = (id: string) => {
    setDeleteToasts((prev) => prev.filter((item) => item.id !== id));
  };

  const addOption = () => {
    setOptions((prev) => [...prev, { id: crypto.randomUUID(), name: "", valuesText: "" }]);
  };

  const removeOption = (id: string) => {
    setOptions((prev) => prev.filter((o) => o.id !== id));
  };

  const updateOption = (id: string, patch: Partial<Omit<OptionDraft, "id">>) => {
    setOptions((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  };

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!formRef.current) return;

    if (colorsState.length === 0) {
      setState({ error: "Add at least one color (for product images)" });
      return;
    }

    const invalidColors = colorsState.filter((c) => !c.name.trim());
    if (invalidColors.length > 0) {
      setState({ error: "Each color must have a name" });
      return;
    }

    if (!hasVariants) {
      if (colorsState.length !== 1) {
        setState({
          error:
            "Single-variant mode allows exactly one color (for images). Turn on options for multiple colors, or remove extra colors.",
        });
        return;
      }
      if (!defaultSku.trim()) {
        setState({ error: "SKU is required" });
        return;
      }
      const st = parseInt(defaultStock, 10);
      if (!Number.isFinite(st) || st < 0) {
        setState({ error: "Stock quantity must be a non-negative number" });
        return;
      }
    } else {
      if (parsedOptionsForCombos.length === 0) {
        setState({ error: "Add at least one option with a name and values" });
        return;
      }
      const incomplete = options.some(
        (o) => o.name.trim() && parseValuesFromText(o.valuesText).length === 0,
      );
      if (incomplete) {
        setState({ error: "Each option with a name must list at least one value" });
        return;
      }
      const unnamed = options.some((o) => !o.name.trim() && parseValuesFromText(o.valuesText).length > 0);
      if (unnamed) {
        setState({ error: "Each option with values must have a name" });
        return;
      }

      if (combos.length === 0) {
        setState({ error: "Could not build variant combinations from options" });
        return;
      }

      for (const c of combos) {
        const k = comboKey(optionNamesForKeys, c);
        const cell = matrix[k];
        if (!cell?.sku?.trim()) {
          setState({ error: "Every variant row needs a SKU" });
          return;
        }
        const sq = parseInt(cell.stockQuantity, 10);
        if (!Number.isFinite(sq) || sq < 0) {
          setState({ error: "Every variant row needs a valid stock quantity" });
          return;
        }
        const po = cell.priceOverride.trim();
        if (po !== "") {
          const n = parseFloat(po);
          if (!Number.isFinite(n) || n <= 0) {
            setState({ error: "Price override must be empty or a positive number" });
            return;
          }
        }
      }
    }

    setIsPending(true);
    setState(null);

    try {
      const formData = new FormData(formRef.current);
      collectionIds.forEach((id) => formData.append("collectionIds", String(id)));
      formData.set("hasVariants", hasVariants ? "true" : "false");
      formData.set("color_count", String(colorsState.length));
      for (let i = 0; i < colorsState.length; i++) {
        const color = colorsState[i]!;
        if (typeof color.id === "number") {
          formData.set(`color_${i}_id`, String(color.id));
        }
        formData.set(`color_${i}_name`, color.name.trim());
        formData.set(`color_${i}_hex`, color.hexCode || "#000000");
        const orderedUrls: string[] = [];
        for (const item of color.images) {
          if (item.kind === "existing") {
            orderedUrls.push(item.url);
          } else {
            const up = await uploadImageFileViaPresign(item.file, "product-images");
            if ("error" in up) {
              setState({ error: up.error });
              return;
            }
            orderedUrls.push(up.publicUrl);
          }
        }
        formData.set(`color_${i}_existing_urls`, JSON.stringify(orderedUrls));
        formData.set(`color_${i}_newImageUrls`, JSON.stringify([]));
      }

      if (videoFile) {
        setVideoUploadProgress(0);
        const videoUp = await uploadVideoFileViaPresign(videoFile, "product-videos", {
          onProgress: setVideoUploadProgress,
        });
        setVideoUploadProgress(null);
        if ("error" in videoUp) {
          setState({ error: videoUp.error });
          return;
        }
        formData.set("videoUrl", videoUp.publicUrl);

        const posterToUpload = videoPosterFile ?? (await extractVideoPoster(videoFile));
        if (posterToUpload) {
          const posterUp = await uploadImageFileViaPresign(posterToUpload, "product-images");
          if (!("error" in posterUp)) {
            formData.set("videoPosterUrl", posterUp.publicUrl);
          } else {
            formData.set("videoPosterUrl", "");
          }
        } else {
          formData.set("videoPosterUrl", "");
        }
      } else {
        formData.set("videoUrl", existingVideoUrl ?? "");
        formData.set("videoPosterUrl", existingVideoUrl ? (existingVideoPosterUrl ?? "") : "");
      }

      if (hasVariants) {
        formData.set("optionsJson", JSON.stringify(parsedOptionsForCombos));
        const variantsPayload = combos.map((combo) => {
          const k = comboKey(optionNamesForKeys, combo);
          const cell = matrix[k]!;
          const po = cell.priceOverride.trim();
          let price_override: number | null = null;
          if (po !== "") {
            price_override = parseFloat(po);
          }
          return {
            sku: cell.sku.trim(),
            stock_quantity: parseInt(cell.stockQuantity, 10) || 0,
            price_override,
            optionValues: combo,
          };
        });
        formData.set("variantsJson", JSON.stringify(variantsPayload));
      } else {
        formData.set("defaultSku", defaultSku.trim());
        formData.set("defaultStockQuantity", String(parseInt(defaultStock, 10) || 0));
      }

      const result = await updateProduct(product.id, formData);
      setState(result);
      if (!result?.error) {
        setDeleteToasts([]);
        initialControlledSnapshotRef.current = controlledSnapshot;
        if (formRef.current) {
          const cleanDom = readUncontrolledFormSnapshot(formRef.current);
          initialDomSnapshotRef.current = cleanDom;
          setDomSnapshot(cleanDom);
        }
        router.push("/admin/products");
        router.refresh();
      }
    } catch (err) {
      console.error("Failed to save product:", err);
      setState({
        error:
          err instanceof Error && err.message
            ? err.message
            : "Could not save product changes. Please try again.",
      });
    } finally {
      setVideoUploadProgress(null);
      setIsPending(false);
    }
  }

  const price = typeof product.price === "string" ? product.price : String(product.price);
  const canAddAnotherColor = hasVariants || colorsState.length === 0;
  const showVariantMatrix = hasVariants && combos.length > 0;

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      onInput={syncDomSnapshot}
      onChange={syncDomSnapshot}
    >
      <input type="hidden" name="hasVariants" value={hasVariants ? "true" : "false"} />

      <Card className="w-full max-w-7xl">
        <CardHeader>
          <CardTitle>Edit product</CardTitle>
          <CardDescription>Update product details</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <Label htmlFor="name">Name</Label>
            <Input
              id="name"
              name="name"
              required
              placeholder="Product name"
              value={productNameDraft}
              onChange={(e) => setProductNameDraft(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="description">Description</Label>
            <textarea
              id="description"
              name="description"
              rows={3}
              className="border-input w-full rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
              placeholder="Product description"
              defaultValue={product.description ?? ""}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <PriceInput defaultValue={price} />
            <ProductTaxonomyFields
              categoryTrees={categoryTrees}
              initialStoreType={initialListing}
              initialMainCategoryId={product.mainCategoryId}
              listingStore={listingStore}
              onListingStoreChange={setListingStore}
              onMainCategoryChange={setMainCategoryIdDraft}
            />
            <ProductCollectionsFields
              collectionsByStore={collectionsByStore}
              listingStore={listingStore}
              selectedIds={collectionIds}
              onChange={setCollectionIds}
            />
          </div>

          <div className="rounded-md border border-border bg-muted/20 p-4 space-y-3">
            <div className="flex items-start gap-3">
              <input
                type="checkbox"
                id="hasVariantsToggle"
                checked={hasVariants}
                onChange={(e) => setHasVariants(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-input"
              />
              <div>
                <Label htmlFor="hasVariantsToggle" className="font-medium cursor-pointer">
                  This product has options, like size or color
                </Label>
                <p className="text-xs text-muted-foreground mt-1">
                  When off, you set one SKU and stock. When on, build options and a variant matrix (each row is a sellable SKU).
                </p>
              </div>
            </div>

            {!hasVariants ? (
              <div className="grid grid-cols-1 gap-4 border-t border-border pt-2 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="defaultSku">SKU</Label>
                  <Input
                    id="defaultSku"
                    value={defaultSku}
                    onChange={(e) => setDefaultSku(e.target.value)}
                    placeholder="e.g. VAULT-SHIRT-001"
                    autoComplete="off"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="defaultStock">Stock quantity</Label>
                  <Input
                    id="defaultStock"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={defaultStock}
                    onChange={(e) => setDefaultStock(e.target.value)}
                  />
                </div>
              </div>
            ) : null}
          </div>

          <ProductAttributeFields
            attributesWithValues={attributesWithValues}
            initialSelectedIds={initialAttributeValueIds}
          />

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="isVisible"
              name="isVisible"
              value="true"
              defaultChecked={product.isVisible}
              className="h-4 w-4 rounded border-input"
            />
            <Label htmlFor="isVisible" className="font-normal">
              Visible in store
            </Label>
          </div>

          <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div>
                <h3 className="text-sm font-medium">Colors &amp; images</h3>
                <p className="text-xs text-muted-foreground">
                  {hasVariants
                    ? "Add a color for each swatch. If you use a “Color” option, values should match these names."
                    : "Exactly one color (used for gallery images on the product page)."}
                </p>
              </div>
              {canAddAnotherColor ? (
                <Button type="button" variant="outline" size="sm" className="w-full shrink-0 sm:w-auto" onClick={addColor}>
                  Add color
                </Button>
              ) : null}
            </div>

            {colorsState.map((color) => (
              <ImageUploader
                key={String(color.id)}
                color={color}
                onUpdate={(updates) => updateColor(color.id, updates)}
                onRemove={() => removeColor(color.id)}
                onAddFiles={(files) => addFilesToColor(color.id, files)}
                onRemoveImage={(idx) => removeImageFromColor(color.id, idx)}
                onReorderImages={(from, to) => reorderImagesInColor(color.id, from, to)}
                canRemove={hasVariants && colorsState.length > 1}
              />
            ))}

            {colorsState.length === 0 && (
              <div className="border-2 border-dashed border-border rounded-lg p-8 text-center">
                <p className="text-sm text-muted-foreground mb-4">Add at least one color with images.</p>
                <Button type="button" variant="outline" onClick={addColor}>
                  Add first color
                </Button>
              </div>
            )}
          </div>

          <ProductVideoUploader
            existingUrl={existingVideoUrl}
            existingPosterUrl={existingVideoPosterUrl}
            videoFile={videoFile}
            posterFile={videoPosterFile}
            onSelectFile={(file) => {
              setVideoFile(file);
              setVideoPosterFile(null);
            }}
            onPosterReady={setVideoPosterFile}
            onRemove={handleRemoveVideo}
            uploadProgress={videoUploadProgress}
            disabled={isPending}
          />

          {hasVariants ? (
            <div className="space-y-4 border-t border-border pt-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div>
                  <h3 className="text-sm font-medium">Options</h3>
                  <p className="text-xs text-muted-foreground">
                    Name each option (e.g. Size) and list values separated by commas (e.g. 32, 34, 36).
                  </p>
                </div>
                <Button type="button" variant="outline" size="sm" className="w-full shrink-0 sm:w-auto" onClick={addOption}>
                  Add option
                </Button>
              </div>

              {options.length === 0 ? (
                <p className="text-sm text-muted-foreground">No options yet. Click “Add option” to build variants.</p>
              ) : (
                <div className="space-y-3">
                  {options.map((opt) => (
                    <div
                      key={opt.id}
                      className="grid grid-cols-1 gap-3 border border-border rounded-md p-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end"
                    >
                      <div className="space-y-2">
                        <Label className="text-xs">Option name</Label>
                        <Input
                          value={opt.name}
                          onChange={(e) => updateOption(opt.id, { name: e.target.value })}
                          placeholder="e.g. Size, Color"
                        />
                      </div>
                      <div className="space-y-2 sm:col-span-1">
                        <Label className="text-xs">Values (comma-separated)</Label>
                        <Input
                          value={opt.valuesText}
                          onChange={(e) => updateOption(opt.id, { valuesText: e.target.value })}
                          placeholder="e.g. 32, 34, 36 or Red, Blue"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="w-full text-destructive sm:w-auto"
                        onClick={() => removeOption(opt.id)}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {showVariantMatrix ? (
                <VariantMatrixEditor
                  productName={productNameDraft}
                  optionNamesForKeys={optionNamesForKeys}
                  combos={combos}
                  matrix={matrix}
                  setMatrix={setMatrix}
                  updateMatrixCell={updateMatrixCell}
                />
              ) : null}
            </div>
          ) : null}

          {state?.error && <p className="text-sm text-destructive">{state.error}</p>}

          <div className="flex gap-4">
            <Button type="submit" disabled={isPending || colorsState.length === 0}>
              {isPending ? "Saving…" : "Save changes"}
            </Button>
            <Button type="button" variant="outline" onClick={() => router.push("/admin/products")}>
              Cancel
            </Button>
          </div>
        </CardContent>
      </Card>

      {saveToastMounted ? (
        <SwipeToast
          key="unsaved-changes-prompt"
          open={showSaveToast}
          title={isPending ? "Saving changes…" : "Unsaved changes"}
          description={isPending ? "Applying your product updates." : "Save to apply your changes."}
          actionLabel={isPending ? "Saving…" : "Save changes"}
          actionDisabled={isPending || colorsState.length === 0}
          keepOpenOnAction
          duration={0}
          fuse="none"
          width={320}
          dismissible={!isPending}
          layer={0}
          onAction={() => formRef.current?.requestSubmit()}
          onClose={(reason) => {
            setSaveToastMounted(false);
            if (reason === "swipe" || reason === "escape") {
              setDismissedDirtySnapshot(combinedSnapshot);
            }
          }}
        />
      ) : null}

      {deleteToasts.map((toastItem, index) => (
        <SwipeToast
          key={toastItem.id}
          title={toastItem.kind === "video" ? "Video removed" : "Image deleted"}
          description="Save changes to confirm."
          actionLabel="Undo"
          fuseColor="#ed2f2f"
          duration={4500}
          stack={(showSaveToast ? 82 : 0) + (deleteToasts.length - 1 - index) * 72}
          layer={index + 1}
          onAction={() => handleUndoDelete(toastItem)}
          onClose={() => dismissDeleteToast(toastItem.id)}
        />
      ))}
    </form>
  );
}
