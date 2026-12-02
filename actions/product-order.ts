"use server";

import { and, eq, isNotNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { products } from "@/db/schema";
import { auditLog } from "@/lib/audit";
import { requireAdminAction } from "@/lib/security";
import type { ListingStore } from "@/lib/store-scope";

const listingStoreSchema = z.enum(["streetwear", "formal", "women"]);

const saveOrderSchema = z.object({
  storeType: listingStoreSchema,
  pinnedProductIds: z.array(z.number().int().positive()).max(1000),
  unpinnedProductIds: z.array(z.number().int().positive()).max(1000).default([]),
});

type UpdatedRankRow = {
  id: number;
  sortOrder: number | null;
  storeType: ListingStore;
};

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows;
  }
  return [];
}

/**
 * Revalidate storefront listing/home routes without forcing Next.js to synchronously
 * re-render `/admin/products` inside the Server Action payload (admin uses instant optimistic state).
 */
function revalidateStorefrontOrderPaths(storeType: ListingStore) {
  revalidatePath("/[locale]/[storeType]/shop", "page");
  revalidatePath("/[locale]/[storeType]", "page");
  revalidatePath(`/${storeType}/shop`);
  revalidatePath(`/${storeType}`);
}

/**
 * Persist manual merchandising order for a store in ONE single SQL statement.
 * `pinnedProductIds` are assigned contiguous ranks `1..N`; `unpinnedProductIds` reset to `null` (newest-first).
 */
export async function saveStoreProductOrder(input: {
  storeType: ListingStore;
  pinnedProductIds: number[];
  unpinnedProductIds?: number[];
}): Promise<
  | { success: true; pinnedCount: number; pinnedIds: number[] }
  | { success: false; error: string }
> {
  const parsed = saveOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid product order payload" };
  }

  const gate = await requireAdminAction({ auditTarget: "product.reorder" });
  if (!gate.authorized) return gate.response;

  const { storeType } = parsed.data;
  const pinnedUnique = [...new Set(parsed.data.pinnedProductIds)];
  const pinnedSet = new Set(pinnedUnique);
  const unpinnedUnique = [...new Set(parsed.data.unpinnedProductIds)].filter((id) => !pinnedSet.has(id));

  const updates: { id: number; rank: number | null }[] = [
    ...pinnedUnique.map((id, idx) => ({ id, rank: idx + 1 })),
    ...unpinnedUnique.map((id) => ({ id, rank: null })),
  ];

  if (updates.length > 0) {
    const payloadJson = JSON.stringify(updates);
    await db.execute(sql`
      UPDATE "products" AS p
      SET "sort_order" = v.rank
      FROM jsonb_to_recordset(${payloadJson}::jsonb) AS v(id int, rank int)
      WHERE p."id" = v.id
        AND p."store_type" = ${storeType}
    `);
  }

  auditLog({
    userId: gate.userId,
    action: "product.reorder",
    target: storeType,
    details: {
      mode: "save_order",
      pinnedCount: pinnedUnique.length,
      unpinnedCount: unpinnedUnique.length,
    },
  });

  revalidateStorefrontOrderPaths(storeType);
  return { success: true, pinnedCount: pinnedUnique.length, pinnedIds: pinnedUnique };
}

/**
 * Pin a single product to position #1 in its store in ONE atomic SQL query,
 * shifting existing pinned items down contiguously (`1..N`).
 */
export async function pinProductToTop(
  productId: number,
): Promise<
  | { success: true; pinnedIds: number[] }
  | { success: false; error: string }
> {
  const parsedId = z.number().int().positive().safeParse(productId);
  if (!parsedId.success) {
    return { success: false, error: "Invalid product ID" };
  }

  const gate = await requireAdminAction({ auditTarget: "product.reorder" });
  if (!gate.authorized) return gate.response;

  const raw = await db.execute(sql`
    WITH target AS (
      SELECT "id", "store_type"
      FROM "products"
      WHERE "id" = ${parsedId.data}
    ),
    reordered AS (
      SELECT
        p."id",
        ROW_NUMBER() OVER (
          ORDER BY
            CASE WHEN p."id" = t."id" THEN 0 ELSE 1 END,
            p."sort_order" ASC,
            p."id" DESC
        )::int AS new_rank
      FROM "products" p
      INNER JOIN target t ON p."store_type" = t."store_type"
      WHERE p."id" = t."id" OR p."sort_order" IS NOT NULL
    ),
    updated AS (
      UPDATE "products" p
      SET "sort_order" = r.new_rank
      FROM reordered r
      WHERE p."id" = r."id"
      RETURNING p."id", p."sort_order" AS "sortOrder", p."store_type" AS "storeType"
    )
    SELECT "id", "sortOrder", "storeType"
    FROM updated
    ORDER BY "sortOrder" ASC
  `);

  const rows = extractRows<UpdatedRankRow>(raw);
  if (rows.length === 0) {
    return { success: false, error: "Product not found" };
  }

  const storeType = rows[0]!.storeType;
  const pinnedIds = rows
    .filter((r) => r.sortOrder != null)
    .map((r) => Number(r.id));

  auditLog({
    userId: gate.userId,
    action: "product.reorder",
    target: String(parsedId.data),
    details: { mode: "pin_to_top", storeType },
  });

  revalidateStorefrontOrderPaths(storeType);
  return { success: true, pinnedIds };
}

/**
 * Remove manual pin from a single product and compact remaining pin ranks in ONE atomic SQL query.
 */
export async function unpinProduct(
  productId: number,
): Promise<
  | { success: true; pinnedIds: number[] }
  | { success: false; error: string }
> {
  const parsedId = z.number().int().positive().safeParse(productId);
  if (!parsedId.success) {
    return { success: false, error: "Invalid product ID" };
  }

  const gate = await requireAdminAction({ auditTarget: "product.reorder" });
  if (!gate.authorized) return gate.response;

  const raw = await db.execute(sql`
    WITH target AS (
      SELECT "id", "store_type"
      FROM "products"
      WHERE "id" = ${parsedId.data}
    ),
    remaining AS (
      SELECT
        p."id",
        ROW_NUMBER() OVER (
          ORDER BY p."sort_order" ASC, p."id" DESC
        )::int AS new_rank
      FROM "products" p
      INNER JOIN target t ON p."store_type" = t."store_type"
      WHERE p."id" <> t."id" AND p."sort_order" IS NOT NULL
    ),
    desired AS (
      SELECT "id", NULL::int AS new_rank FROM target
      UNION ALL
      SELECT "id", new_rank FROM remaining
    ),
    updated AS (
      UPDATE "products" p
      SET "sort_order" = d.new_rank
      FROM desired d
      WHERE p."id" = d."id"
      RETURNING p."id", p."sort_order" AS "sortOrder", p."store_type" AS "storeType"
    )
    SELECT "id", "sortOrder", "storeType"
    FROM updated
    ORDER BY "sortOrder" ASC NULLS LAST
  `);

  const rows = extractRows<UpdatedRankRow>(raw);
  if (rows.length === 0) {
    return { success: false, error: "Product not found" };
  }

  const storeType = rows[0]!.storeType;
  const pinnedIds = rows
    .filter((r) => r.sortOrder != null)
    .map((r) => Number(r.id));

  auditLog({
    userId: gate.userId,
    action: "product.reorder",
    target: String(parsedId.data),
    details: { mode: "unpin", storeType },
  });

  revalidateStorefrontOrderPaths(storeType);
  return { success: true, pinnedIds };
}

/** Clear all manual pins for a store in ONE SQL query so every product falls back to newest-first. */
export async function resetStoreProductOrder(
  storeType: ListingStore,
): Promise<{ success: true; pinnedIds: number[] } | { success: false; error: string }> {
  const parsed = listingStoreSchema.safeParse(storeType);
  if (!parsed.success) {
    return { success: false, error: "Invalid store type" };
  }

  const gate = await requireAdminAction({ auditTarget: "product.reorder" });
  if (!gate.authorized) return gate.response;

  await db
    .update(products)
    .set({ sortOrder: null })
    .where(and(eq(products.storeType, parsed.data), isNotNull(products.sortOrder)));

  auditLog({
    userId: gate.userId,
    action: "product.reorder",
    target: parsed.data,
    details: { mode: "reset_all" },
  });

  revalidateStorefrontOrderPaths(parsed.data);
  return { success: true, pinnedIds: [] };
}
