import { eq } from "drizzle-orm";
import { auth } from "@clerk/nextjs/server";
import { db } from "@/db";
import { productColors, productVariants, wishlists } from "@/db/schema";
import { ShopClient } from "@/components/ShopClient";
import type { ShopSortOption } from "@/components/FilterPanel";
import { getValidCategorySlugs, getStoreCategorySlugs } from "@/actions/categories";
import { getStoreCategories } from "@/lib/storefront-categories";
import {
  getShopProductsForStore,
  getShopAttributeFacetsForListingContext,
  getShopProductIdsForListingContext,
  getProductVariantsByProductIds,
  getProductColorsByProductIds,
  getPrimaryCategorySlugByProductIds,
  getProductCategoryFilterTagsByProductIds,
  getProductAttributeValueSlugsByProductIds,
} from "@/actions/storefront-products";
import { storefrontLocaleFromParam } from "@/lib/storefront-product-locale";
import { parseShopSortParam, shopListingNavKeyFromState } from "@/lib/shop-listing-nav-key";
import { notFound } from "next/navigation";
import { isListingStore, type ListingStore } from "@/lib/store-scope";

interface ShopPageProps {
  params: Promise<{ locale: string; storeType: string }>;
  searchParams: Promise<{ category?: string; cat?: string; sort?: string; q?: string }>;
}

import type { Metadata } from "next";

const SHOP_META: Record<ListingStore, { title: string; description: string }> = {
  streetwear: {
    title: "Shop Streetwear",
    description: "Browse our streetwear catalog. Modern hoodies, tees, and statement pieces for urban culture.",
  },
  formal: {
    title: "Shop Classic",
    description:
      "Explore our classic wear catalog. Bespoke trousers, blazers, and shirts for an elegant, confident look.",
  },
  women: {
    title: "Shop Women",
    description: "Browse the VAULT women's catalog. Everyday essentials, statement pieces, and new arrivals.",
  },
};

export async function generateMetadata({ params }: ShopPageProps): Promise<Metadata> {
  const { storeType } = await params;
  const { title, description } = isListingStore(storeType)
    ? SHOP_META[storeType]
    : { title: "Shop", description: "Browse the complete VAULT catalog." };

  return {
    title: `VAULT | ${title}`,
    description,
    openGraph: {
      title: `VAULT | ${title}`,
      description,
      type: "website",
      siteName: "VAULT",
    },
    twitter: {
      card: "summary_large_image",
      title: `VAULT | ${title}`,
      description,
    },
  };
}

export default async function ShopPage({ params, searchParams }: ShopPageProps) {
  const { storeType, locale: localeParam } = await params;
  if (!isListingStore(storeType)) notFound();
  const locale = storefrontLocaleFromParam(localeParam);
  const search = await searchParams;
  const cat = search.cat;
  const q = search.q?.trim();
  const initialSort: ShopSortOption = parseShopSortParam(search.sort);
  const serverSort =
    initialSort === "price-low"
      ? "price-asc"
      : initialSort === "price-high"
        ? "price-desc"
        : initialSort;

  const [validSlugs, storeSlugs, storeCategories] = await Promise.all([
    getValidCategorySlugs(),
    getStoreCategorySlugs(storeType),
    getStoreCategories(storeType),
  ]);

  const catFilter = cat && validSlugs.includes(cat) && storeSlugs.includes(cat);

  const st = storeType;
  const listingContext = {
    categorySlug: catFilter && cat ? cat : undefined,
    searchQuery: q ?? "",
  };

  const [attributeSectionsForFilters, facetProductIds, productList] = await Promise.all([
    getShopAttributeFacetsForListingContext(st, listingContext),
    getShopProductIdsForListingContext(st, listingContext),
    getShopProductsForStore(st, listingContext, locale, { sort: serverSort }),
  ]);

  let filterVariantSizes: string[] = [];
  let filterProductColorNames: string[] = [];
  if (facetProductIds.length > 0) {
    const [facetVariants, facetColors] = await Promise.all([
      getProductVariantsByProductIds(facetProductIds),
      getProductColorsByProductIds(facetProductIds),
    ]);
    const sizes = new Set<string>();
    for (const v of facetVariants) {
      if (v.stock > 0) sizes.add(v.size);
    }
    filterVariantSizes = [...sizes].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const colorNames = new Set<string>();
    for (const c of facetColors) {
      const n = typeof c.name === "string" ? c.name.trim() : "";
      if (n) colorNames.add(n);
    }
    filterProductColorNames = [...colorNames].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }

  const productIds = productList.map((p) => p.id);
  const [primarySlugByProductId, categoryFilterTags, attributeSlugsByProductId] =
    productIds.length > 0
      ? await Promise.all([
          getPrimaryCategorySlugByProductIds(productIds),
          getProductCategoryFilterTagsByProductIds(productIds),
          getProductAttributeValueSlugsByProductIds(productIds),
        ])
      : [{}, {}, {}];
  const [variantsList, colorsList] =
    productIds.length > 0
      ? await Promise.all([
          getProductVariantsByProductIds(productIds),
          getProductColorsByProductIds(productIds),
        ])
      : [[], []];

  const colorsByProductId = colorsList.reduce<Record<number, typeof productColors.$inferSelect[]>>(
    (acc, c) => {
      if (!acc[c.productId]) acc[c.productId] = [];
      acc[c.productId].push(c);
      return acc;
    },
    {},
  );

  const firstImageByProductId: Record<number, string> = {};
  for (const c of colorsList) {
    if (!firstImageByProductId[c.productId] && c.imageUrls?.[0]) {
      firstImageByProductId[c.productId] = c.imageUrls[0];
    }
  }
  const productsWithImages = productList.map((p) => ({
    ...p,
    images: firstImageByProductId[p.id] ? [firstImageByProductId[p.id]] : [],
    categorySlug: primarySlugByProductId[p.id] ?? null,
  }));

  const variantsByProductId = variantsList.reduce<Record<number, typeof productVariants.$inferSelect[]>>(
    (acc, v) => {
      if (!acc[v.productId]) acc[v.productId] = [];
      acc[v.productId].push(v);
      return acc;
    },
    {},
  );

  let shopFilterContext: "all" | "main" = "all";
  if (catFilter && cat && storeCategories.some((c) => c.slug === cat)) {
    shopFilterContext = "main";
  }

  const categoryLabel =
    catFilter && cat ? (storeCategories.find((c) => c.slug === cat)?.label ?? null) : null;

  const listingNavKey = shopListingNavKeyFromState({
    categorySlug: catFilter && cat ? cat : null,
    sort: initialSort,
    searchQuery: q ?? "",
  });

  let wishlistProductIds: number[] = [];
  const { userId } = await auth();
  if (userId) {
    const userWishlist = await db
      .select({ productId: wishlists.productId })
      .from(wishlists)
      .where(eq(wishlists.userId, userId));
    wishlistProductIds = userWishlist.map((w) => w.productId);
  }

  return (
    <div className="pt-14">
      <ShopClient
        listingNavKey={listingNavKey}
        initialSort={initialSort}
        products={productsWithImages}
        variantsByProductId={variantsByProductId}
        colorsByProductId={colorsByProductId}
        attributeSlugsByProductId={attributeSlugsByProductId}
        wishlistProductIds={wishlistProductIds}
        categoryLabel={categoryLabel}
        storeMainCategories={storeCategories}
        attributeSectionsForFilters={attributeSectionsForFilters}
        filterVariantSizes={filterVariantSizes}
        filterProductColorNames={filterProductColorNames}
        shopFilterContext={shopFilterContext}
        categoryFilterTags={categoryFilterTags}
        storeType={storeType}
      />
    </div>
  );
}
