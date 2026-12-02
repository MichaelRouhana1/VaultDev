import { Link } from "@/i18n/navigation";
import { db } from "@/db";
import {
  categories,
  products,
  productVariants,
  productColors,
  productOptions,
  productOptionValues,
  variantOptionValues,
} from "@/db/schema";
import { inArray, desc, asc, eq, sql } from "drizzle-orm";
import { ProductsTable } from "./ProductsTable";
import type { AdminVariantStockRow } from "./StockHoverCell";
import { getAdminStoreType } from "@/actions/admin-store";
import { getLowStockThreshold } from "@/actions/inventory-settings";
import { LowStockThresholdForm } from "@/components/admin/LowStockThresholdForm";
import { requireAdmin } from "@/lib/security";
import { ProductPageCopyButton } from "@/components/admin/ProductPageCopyButton";
import { storeRowMatches } from "@/lib/store-scope";
import { storeTypeLabelEn } from "@/lib/store-type-display";

type VariantAgg = {
  productId: number;
  sku: string | null;
  qty: number;
  legacySize: string;
  parts: { sort: number; name: string; value: string }[];
};

function displayLabelFor(a: VariantAgg): string {
  if (a.parts.length > 0) {
    const sorted = [...a.parts].sort(
      (x, y) => x.sort - y.sort || x.name.localeCompare(y.name) || x.value.localeCompare(y.value),
    );
    const seen = new Set<string>();
    const values: string[] = [];
    for (const p of sorted) {
      const key = `${p.sort}:${p.name}:${p.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(p.value);
    }
    return values.join(" / ");
  }
  if (a.sku?.trim()) return a.sku.trim();
  if (a.legacySize && a.legacySize !== "DEFAULT") return a.legacySize;
  return "Default";
}

function buildVariantRowsFromJoin(
  rows: {
    variantId: number;
    productId: number;
    sku: string | null;
    stockQuantity: number;
    stock: number;
    legacySize: string;
    optionName: string | null;
    optionSortOrder: number | null;
    optionValue: string | null;
  }[],
): Map<number, VariantAgg> {
  const byVariant = new Map<number, VariantAgg>();

  for (const r of rows) {
    let a = byVariant.get(r.variantId);
    if (!a) {
      a = {
        productId: r.productId,
        sku: r.sku,
        qty: r.stockQuantity ?? r.stock ?? 0,
        legacySize: r.legacySize,
        parts: [],
      };
      byVariant.set(r.variantId, a);
    }
    if (r.optionValue != null && r.optionSortOrder != null && r.optionName != null && r.optionName.trim() !== "") {
      a.parts.push({ sort: r.optionSortOrder, name: r.optionName.trim(), value: r.optionValue.trim() });
    }
  }

  return byVariant;
}

export default async function AdminProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; category?: string }>;
}) {
  const params = await searchParams;
  const q = params.q?.trim();
  const category = params.category;

  await requireAdmin();
  const adminStore = await getAdminStoreType();

  const [lowStockThreshold, categoryRows, productList] = await Promise.all([
    getLowStockThreshold(),
    db
      .select({
        id: categories.id,
        slug: categories.slug,
        label: categories.label,
        storeType: categories.storeType,
        level: categories.level,
      })
      .from(categories)
      .orderBy(asc(categories.sortOrder), asc(categories.id)),
    db
      .select({
        id: products.id,
        name: products.name,
        description: products.description,
        price: products.price,
        salePrice: products.salePrice,
        saleStartsAt: products.saleStartsAt,
        saleEndsAt: products.saleEndsAt,
        isSaleActive: products.isSaleActive,
        color: products.color,
        isVisible: products.isVisible,
        isArchived: products.isArchived,
        sortOrder: products.sortOrder,
        categorySlug: categories.slug,
        categoryLabel: categories.label,
      })
      .from(products)
      .innerJoin(categories, eq(products.mainCategoryId, categories.id))
      .where(eq(products.storeType, adminStore))
      .orderBy(
        sql`CASE WHEN ${products.sortOrder} IS NULL THEN 1 ELSE 0 END ASC`,
        asc(products.sortOrder),
        desc(products.id),
      ),
  ]);

  const categoryList = categoryRows
    .filter((c) => storeRowMatches(c.storeType, adminStore) && c.level !== "root")
    .map((c) => ({ id: c.id, slug: c.slug, label: c.label }));

  const productIds = productList.map((p) => p.id);

  const [variantJoinRows, colorRows] =
    productIds.length > 0
      ? await Promise.all([
          db
            .select({
              variantId: productVariants.id,
              productId: productVariants.productId,
              sku: productVariants.sku,
              stockQuantity: productVariants.stockQuantity,
              stock: productVariants.stock,
              legacySize: productVariants.size,
              optionName: productOptions.name,
              optionSortOrder: productOptions.sortOrder,
              optionValue: productOptionValues.value,
            })
            .from(productVariants)
            .leftJoin(
              variantOptionValues,
              eq(variantOptionValues.productVariantId, productVariants.id),
            )
            .leftJoin(
              productOptionValues,
              eq(productOptionValues.id, variantOptionValues.productOptionValueId),
            )
            .leftJoin(productOptions, eq(productOptions.id, productOptionValues.productOptionId))
            .where(inArray(productVariants.productId, productIds)),
          db
            .select({
              productId: productColors.productId,
              imageUrl: sql<string | null>`${productColors.imageUrls}[1]`,
            })
            .from(productColors)
            .where(inArray(productColors.productId, productIds)),
        ])
      : [[], []];

  const variantAggs = buildVariantRowsFromJoin(variantJoinRows);

  const variantsByProductId: Record<number, AdminVariantStockRow[]> = {};
  const totalStockByProduct: Record<number, number> = {};

  for (const [variantId, agg] of variantAggs) {
    const pid = agg.productId;
    const sortedParts = [...agg.parts].sort(
      (x, y) => x.sort - y.sort || x.name.localeCompare(y.name) || x.value.localeCompare(y.value),
    );
    const optionValues: Record<string, string> = {};
    const orderedOptionNames: string[] = [];
    const seenNames = new Set<string>();
    for (const p of sortedParts) {
      optionValues[p.name] = p.value;
      if (!seenNames.has(p.name)) {
        seenNames.add(p.name);
        orderedOptionNames.push(p.name);
      }
    }
    const row: AdminVariantStockRow = {
      variantId,
      displayLabel: displayLabelFor(agg),
      quantity: agg.qty,
      sku: agg.sku,
      optionValues,
      orderedOptionNames,
    };
    if (!variantsByProductId[pid]) variantsByProductId[pid] = [];
    variantsByProductId[pid].push(row);
    totalStockByProduct[pid] = (totalStockByProduct[pid] ?? 0) + agg.qty;
  }

  for (const pid of productIds) {
    variantsByProductId[pid]?.sort((a, b) => {
      const la = a.displayLabel.toLowerCase();
      const lb = b.displayLabel.toLowerCase();
      if (la !== lb) return la.localeCompare(lb);
      return a.variantId - b.variantId;
    });
  }

  const firstImageByProductId: Record<number, string> = {};
  for (const c of colorRows) {
    if (!firstImageByProductId[c.productId] && c.imageUrl) {
      firstImageByProductId[c.productId] = c.imageUrl;
    }
  }

  const productsWithStock = productList.map((p) => ({
    id: p.id,
    name: p.name,
    searchText: `${p.name} ${p.description ?? ""}`.toLowerCase(),
    price: p.price,
    salePrice: p.salePrice,
    saleStartsAt: p.saleStartsAt,
    saleEndsAt: p.saleEndsAt,
    isSaleActive: p.isSaleActive,
    images: firstImageByProductId[p.id] ? [firstImageByProductId[p.id]] : [],
    isVisible: p.isVisible,
    isArchived: p.isArchived,
    sortOrder: p.sortOrder ?? null,
    totalStock: totalStockByProduct[p.id] ?? 0,
    variantStockRows: variantsByProductId[p.id] ?? [],
    categorySlug: p.categorySlug,
    categoryLabel: p.categoryLabel,
    colorLabel: p.color ?? deriveColor(p.name, p.description),
  }));

  return (
    <div>
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center gap-4">
          <h1 className="text-2xl font-bold">Products</h1>
          <span className="px-2.5 py-1 text-xs font-medium bg-muted text-muted-foreground rounded-full capitalize">
            Managing: {storeTypeLabelEn(adminStore)}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <ProductPageCopyButton storeType={adminStore} />
          <Link
            href="/admin/products/new"
            className="px-6 py-2.5 bg-foreground text-background text-sm font-medium uppercase tracking-wider hover:opacity-90 transition-opacity"
          >
            Add Product
          </Link>
        </div>
      </div>

      <div className="mb-8">
        <LowStockThresholdForm initialThreshold={lowStockThreshold} />
      </div>

      <ProductsTable
        products={productsWithStock}
        initialQuery={q}
        initialCategory={category}
        categories={categoryList}
        storeType={adminStore}
        lowStockThreshold={lowStockThreshold}
      />
    </div>
  );
}

function deriveColor(name: string, description: string | null): string {
  const text = `${name} ${description ?? ""}`.toLowerCase();
  const colors = [
    "black",
    "white",
    "indigo",
    "charcoal",
    "camel",
    "navy",
    "grey",
    "gray",
    "blue",
    "beige",
  ];
  for (const c of colors) {
    if (text.includes(c)) {
      return c.charAt(0).toUpperCase() + c.slice(1);
    }
  }
  return "—";
}
