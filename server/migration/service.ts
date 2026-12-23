import { asc, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { card, category, discountCode, order, productSku, productV2 } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { orderCategoryHierarchy } from "@/lib/category-hierarchy";
import {
  CATEGORY_TRANSLATION_FIELDS,
  PRODUCT_TRANSLATION_FIELDS,
  SKU_TRANSLATION_FIELDS,
  normalizeContentTranslations,
  readContentTranslations,
  serializeContentTranslations,
  type ContentTranslation,
  type ContentTranslationLocale,
  type ContentTranslations,
} from "@/lib/content-translations";
import { normalizeCustomFieldConfig, parseCustomFieldConfig, serializeCustomFieldConfig } from "@/lib/custom-fields";
import { discountAmountsToCents, discountAmountsToYuan } from "@/lib/discount-amounts";
import {
  MIGRATION_FORMAT,
  MIGRATION_FORMAT_VERSION,
  parseMigrationJsonText,
  type CatalogMigrationPackage,
  type LocalDeliveryType,
  type MigrationCategory,
  type MigrationConflictMode,
  type MigrationDiscountCode,
  type MigrationEntityCounts,
  type MigrationExportResult,
  type MigrationImportMeta,
  type MigrationImportPreview,
  type MigrationImportResult,
  type MigrationProduct,
  type MigrationProductSku,
  type MigrationScopeSelection,
  type MigrationSummary,
} from "@/lib/migration-schema";
import { formatCentsAsYuan, parseAmountToCents } from "@/lib/payment-utils";
import { formatWholesaleTiersForAdmin, normalizeWholesaleTiersInput, parseWholesaleTiers, serializeWholesaleTiers } from "@/lib/wholesale-pricing";
import { slugify } from "@/lib/slugify";
import { sanitizeProductDescription, sanitizeProductPopupNotice } from "@/server/catalog/product-description";

type ProductStatus = "DRAFT" | "ACTIVE" | "INACTIVE";
type CategoryStatus = "ACTIVE" | "DISABLED";
type DiscountType = "FIXED" | "PERCENT";

const localDeliveryTypeSet = new Set<LocalDeliveryType>(["CARD_AUTO", "FIXED_CARD", "MANUAL", "EXPRESS"]);
const productStatusSet = new Set<ProductStatus>(["DRAFT", "ACTIVE", "INACTIVE"]);
const categoryStatusSet = new Set<CategoryStatus>(["ACTIVE", "DISABLED"]);

function requiredText(value: unknown, maxLength: number, errorCode = "MIGRATION_DATA_INVALID") {
  if (typeof value !== "string") appError(errorCode);
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) appError(errorCode);
  return normalized;
}

function optionalText(value: unknown, maxLength: number, errorCode = "MIGRATION_DATA_INVALID") {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") appError(errorCode);
  const normalized = value.trim();
  if (normalized.length > maxLength) appError(errorCode);
  return normalized || null;
}

function nonNegativeInteger(value: unknown, errorCode = "MIGRATION_DATA_INVALID") {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) appError(errorCode);
  return value;
}

function resolveSlug(slug: unknown, fallback: string, errorCode = "MIGRATION_DATA_INVALID") {
  if (slug !== undefined && slug !== null && typeof slug !== "string") appError(errorCode);
  const raw = typeof slug === "string" && slug.trim() ? slug.trim() : fallback;
  const normalized = slugify(raw);
  if (!normalized || normalized.length > 160) appError(errorCode);
  return normalized;
}

function resolveCoverImage(value: unknown) {
  const image = optionalText(value, 2_048, "PRODUCT_COVER_IMAGE_INVALID");
  if (!image) return null;
  if (image.startsWith("/media/proxy/")) return image;
  try {
    const url = new URL(image);
    if (url.protocol === "http:" || url.protocol === "https:") return image;
  } catch { /* Invalid URLs are rejected below. */ }
  appError("PRODUCT_COVER_IMAGE_INVALID");
}

function normalizeTranslationFields(
  input: unknown,
  fields: readonly string[],
  normalize: (content: ContentTranslation) => ContentTranslation,
): ContentTranslations {
  const translations = normalizeContentTranslations(input, fields);
  const values: ContentTranslations = {};
  for (const [locale, content] of Object.entries(translations)) {
    if (!content) continue;
    const normalized = normalize(content);
    const entry: ContentTranslation = {};
    for (const [field, value] of Object.entries(normalized)) {
      if (value) entry[field] = value;
    }
    if (Object.keys(entry).length > 0) values[locale as ContentTranslationLocale] = entry;
  }
  return values;
}

function normalizeCategoryTranslations(input: unknown) {
  return normalizeTranslationFields(input, CATEGORY_TRANSLATION_FIELDS, (content) => ({
    name: content.name ? requiredText(content.name, 120, "CATEGORY_NAME_TOO_LONG") : undefined,
    description: content.description ? optionalText(content.description, 2_000, "CATEGORY_DESCRIPTION_INVALID") ?? undefined : undefined,
  }));
}

function optionalPriceCents(value: unknown, errorCode: string, allowZero = false): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") appError(errorCode);
  const trimmed = value.trim();
  if (!trimmed) return null;
  const cents = parseAmountToCents(trimmed);
  if (cents === null || (allowZero ? cents < 0 : cents < 1)) appError(errorCode);
  return cents;
}

function normalizeProductTranslations(input: unknown) {
  return normalizeTranslationFields(input, PRODUCT_TRANSLATION_FIELDS, (content) => ({
    name: content.name ? requiredText(content.name, 120, "PRODUCT_NAME_TOO_LONG") : undefined,
    subtitle: content.subtitle ? optionalText(content.subtitle, 300, "PRODUCT_SUBTITLE_INVALID") ?? undefined : undefined,
    description: content.description ? sanitizeProductDescription(content.description) ?? undefined : undefined,
    popupNotice: content.popupNotice ? sanitizeProductPopupNotice(content.popupNotice) ?? undefined : undefined,
  }));
}

function normalizeSkuTranslations(input: unknown) {
  return normalizeTranslationFields(input, SKU_TRANSLATION_FIELDS, (content) => ({
    name: content.name ? requiredText(content.name, 120, "PRODUCT_SKU_NAME_TOO_LONG") : undefined,
  }));
}

function normalizeDiscountCode(value: unknown) {
  if (typeof value !== "string") appError("DISCOUNT_CODE_INVALID");
  const result = value.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,64}$/.test(result)) appError("DISCOUNT_CODE_INVALID");
  return result;
}

function parseDiscountProductIds(raw: string | null | undefined): number[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((item) => Number(item.trim())).filter((id) => Number.isInteger(id) && id > 0))];
}

function parseOptionalIsoDate(value: string | null | undefined): Date | null {
  if (!value || !value.trim()) return null;
  const parsed = new Date(value.trim());
  if (Number.isNaN(parsed.getTime())) appError("DISCOUNT_EXPIRES_AT_INVALID");
  return parsed;
}

function formatExportTimestamp(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

function currentAppVersion() {
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
}

function isSupplierSku(sku: { fulfillmentSource: string; deliveryType: string }) {
  return sku.fulfillmentSource === "SUPPLIER" || sku.deliveryType === "SUPPLIER";
}

function emptyCounts(): MigrationEntityCounts {
  return { total: 0, create: 0, update: 0, skip: 0 };
}

function recordCount(counts: MigrationEntityCounts, action: "create" | "update" | "skip") {
  counts.total += 1;
  counts[action] += 1;
}

export async function getMigrationSummary(database: D1Database): Promise<MigrationSummary> {
  const db = createDrizzleDb(database);
  const [categoryRows, productRows, skuRows, discountRows] = await Promise.all([
    db.select({ id: category.id, slug: category.slug }).from(category),
    db.select({ id: productV2.id }).from(productV2),
    db.select({ productId: productSku.productId, fulfillmentSource: productSku.fulfillmentSource, deliveryType: productSku.deliveryType }).from(productSku),
    db.select({ id: discountCode.id }).from(discountCode),
  ]);

  const skusByProduct = new Map<number, Array<{ fulfillmentSource: string; deliveryType: string }>>();
  for (const sku of skuRows) {
    const list = skusByProduct.get(sku.productId);
    if (list) list.push(sku);
    else skusByProduct.set(sku.productId, [sku]);
  }

  let products = 0;
  let supplierProductsExcluded = 0;
  let skus = 0;

  for (const product of productRows) {
    const productSkus = skusByProduct.get(product.id) ?? [];
    if (productSkus.length === 0) continue;
    if (productSkus.some(isSupplierSku)) {
      supplierProductsExcluded += 1;
      continue;
    }
    products += 1;
    skus += productSkus.length;
  }

  return {
    categories: categoryRows.filter((row) => row.slug !== "default").length,
    products,
    supplierProductsExcluded,
    skus,
    discountCodes: discountRows.length,
  };
}

export async function exportMigrationData(
  database: D1Database,
  selection: MigrationScopeSelection,
): Promise<MigrationExportResult> {
  const scopes: MigrationScopeSelection = {
    categories: selection.categories === true,
    products: selection.products === true,
    discountCodes: selection.discountCodes === true,
  };
  if (!scopes.categories && !scopes.products && !scopes.discountCodes) {
    appError("MIGRATION_SCOPE_REQUIRED");
  }

  const db = createDrizzleDb(database);
  const data: CatalogMigrationPackage["data"] = {};
  let exportedCategories = 0;
  let exportedProducts = 0;
  let exportedSkus = 0;
  let exportedDiscounts = 0;
  let excludedSupplierProducts = 0;

  const needAllCategories = scopes.categories || scopes.products;
  const categoryRows = needAllCategories
    ? await db.select().from(category).orderBy(asc(category.sort), asc(category.id))
    : [];

  if (scopes.categories) {
    const nonDefaultRows = categoryRows.filter((row) => row.slug !== "default");
    const nonDefaultIdToSlug = new Map(nonDefaultRows.map((row) => [row.id, row.slug]));
    const ordered = orderCategoryHierarchy(nonDefaultRows);
    const categories: MigrationCategory[] = ordered.map((row) => ({
      name: row.name,
      slug: row.slug,
      parentSlug: row.parentId !== null ? (nonDefaultIdToSlug.get(row.parentId) ?? null) : null,
      description: row.description ?? null,
      translations: readContentTranslations(row.translationsJson, CATEGORY_TRANSLATION_FIELDS),
      sort: row.sort,
      status: row.status,
      isFeatured: row.isFeatured === true,
    }));
    data.categories = categories;
    exportedCategories = categories.length;
  }

  const needAllProducts = scopes.products || scopes.discountCodes;
  const productRows = needAllProducts
    ? await db.select().from(productV2).orderBy(asc(productV2.sort), asc(productV2.id))
    : [];

  if (scopes.products) {
    const categoryIdToSlug = new Map(categoryRows.map((row) => [row.id, row.slug]));
    const skuRows = await db.select().from(productSku).orderBy(asc(productSku.sort), asc(productSku.id));
    const skusByProduct = new Map<number, typeof skuRows>();
    for (const sku of skuRows) {
      const list = skusByProduct.get(sku.productId);
      if (list) list.push(sku);
      else skusByProduct.set(sku.productId, [sku]);
    }

    const products: MigrationProduct[] = [];
    for (const row of productRows) {
      const productSkus = skusByProduct.get(row.id) ?? [];
      if (productSkus.length === 0) continue;
      if (productSkus.some(isSupplierSku)) {
        excludedSupplierProducts += 1;
        continue;
      }

      const mappedSkus: MigrationProductSku[] = productSkus.map((sku) => ({
        name: sku.name,
        price: formatCentsAsYuan(sku.price),
        originalPrice: sku.originalPrice !== null ? formatCentsAsYuan(sku.originalPrice) : null,
        costPrice: sku.costPrice !== null ? formatCentsAsYuan(sku.costPrice) : null,
        wholesaleTiers: sku.deliveryType === "FIXED_CARD" ? [] : formatWholesaleTiersForAdmin(parseWholesaleTiers(sku.wholesalePricingJson)),
        status: sku.status,
        deliveryType: sku.deliveryType as LocalDeliveryType,
        fixedDeliveryContent: sku.deliveryType === "FIXED_CARD" ? (sku.fixedDeliveryContent ?? null) : null,
        physicalStock: sku.deliveryType === "MANUAL" || sku.deliveryType === "EXPRESS" ? (sku.physicalStock ?? 0) : null,
        minBuy: sku.minBuy,
        maxBuy: sku.maxBuy,
        sort: sku.sort,
        translations: readContentTranslations(sku.translationsJson, SKU_TRANSLATION_FIELDS),
      }));

      products.push({
        name: row.name,
        slug: row.slug,
        categorySlug: row.categoryId !== null ? (categoryIdToSlug.get(row.categoryId) ?? "default") : "default",
        subtitle: row.subtitle ?? null,
        description: row.description ?? "",
        coverImage: row.coverImage ?? null,
        translations: readContentTranslations(row.translationsJson, PRODUCT_TRANSLATION_FIELDS),
        status: row.status,
        showSoldCount: row.showSoldCount !== false,
        popupNotice: row.popupNotice ?? null,
        manualDeliveryHint: row.manualDeliveryHint ?? null,
        purchaseNote: row.purchaseNote ?? null,
        sort: row.sort,
        customFields: parseCustomFieldConfig(row.customFieldsJson),
        skus: mappedSkus,
      });
      exportedSkus += mappedSkus.length;
    }

    data.products = products;
    exportedProducts = products.length;
  }

  if (scopes.discountCodes) {
    const productIdToSlug = new Map(productRows.map((row) => [row.id, row.slug]));
    const discountRows = await db.select().from(discountCode).orderBy(asc(discountCode.createdAt), asc(discountCode.id));
    const discountCodes: MigrationDiscountCode[] = discountRows.map((row) => {
      const amounts = discountAmountsToYuan(row.type, row.value, row.minAmount);
      const productSlugs = [...new Set(
        parseDiscountProductIds(row.productIds)
          .map((productId) => productIdToSlug.get(productId))
          .filter((slug): slug is string => Boolean(slug)),
      )];
      return {
        code: row.code,
        type: row.type,
        value: amounts.value,
        minAmount: amounts.minAmount,
        maxUses: row.maxUses ?? null,
        productSlugs,
        expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
        isActive: row.isActive === true,
      };
    });
    data.discountCodes = discountCodes;
    exportedDiscounts = discountCodes.length;
  }

  if (exportedCategories + exportedProducts + exportedDiscounts === 0) {
    appError("MIGRATION_NOTHING_TO_EXPORT");
  }

  const now = new Date();
  const pkg: CatalogMigrationPackage = {
    format: MIGRATION_FORMAT,
    version: MIGRATION_FORMAT_VERSION,
    appVersion: currentAppVersion(),
    exportedAt: now.toISOString(),
    scopes,
    data,
  };

  return {
    filename: `cffk-catalog-migration-${formatExportTimestamp(now)}.json`,
    json: JSON.stringify(pkg, null, 2),
    counts: {
      categories: exportedCategories,
      products: exportedProducts,
      skus: exportedSkus,
      discountCodes: exportedDiscounts,
    },
    excludedSupplierProducts,
  };
}

type PlannedCategory = {
  action: "create" | "update" | "skip";
  existingId?: number;
  name: string;
  slug: string;
  parentSlug: string | null;
  description: string | null;
  translationsJson: string | null;
  sort: number;
  status: CategoryStatus;
  isFeatured: boolean;
};

type PlannedSku = {
  name: string;
  price: number;
  originalPrice: number | null;
  costPrice: number | null;
  wholesalePricingJson: string | null;
  status: "ACTIVE" | "INACTIVE";
  deliveryType: LocalDeliveryType;
  fixedDeliveryContent: string | null;
  physicalStock: number | null;
  minBuy: number;
  maxBuy: number;
  sort: number;
  translationsJson: string | null;
};

type PlannedProduct = {
  action: "create" | "update" | "skip";
  existingId?: number;
  replaceSkus?: boolean;
  name: string;
  slug: string;
  targetCategorySlug: string;
  subtitle: string | null;
  description: string;
  coverImage: string | null;
  translationsJson: string | null;
  status: ProductStatus;
  showSoldCount: boolean;
  popupNotice: string | null;
  manualDeliveryHint: string | null;
  purchaseNote: string | null;
  sort: number;
  customFieldsJson: string | null;
  skus: PlannedSku[];
};

type PlannedDiscountCode = {
  action: "create" | "update" | "skip";
  existingId?: number;
  code: string;
  type: DiscountType;
  value: number;
  minAmount: number | null;
  maxUses: number | null;
  resolvedProductSlugs: string[];
  expiresAt: Date | null;
  isActive: boolean;
};

type MigrationPlan = {
  meta: MigrationImportMeta;
  conflictMode: MigrationConflictMode;
  summary: MigrationImportPreview["summary"];
  warnings: string[];
  hasChanges: boolean;
  needsDefaultCategory: boolean;
  clearExistingFeatured: boolean;
  categories: PlannedCategory[];
  products: PlannedProduct[];
  discountCodes: PlannedDiscountCode[];
};

async function planMigrationImport(
  database: D1Database,
  rawJson: string,
  conflictMode: MigrationConflictMode,
): Promise<MigrationPlan> {
  if (conflictMode !== "skip" && conflictMode !== "overwrite") {
    appError("MIGRATION_CONFLICT_MODE_INVALID");
  }

  const pkg = parseMigrationJsonText(rawJson);
  const db = createDrizzleDb(database);

  const [existingCategories, existingProducts, existingSkus, cardProducts, orderProducts, existingDiscounts] = await Promise.all([
    db.select().from(category),
    db.select().from(productV2),
    db.select().from(productSku),
    db.select({ productId: card.productId }).from(card),
    db.select({ productId: order.productId }).from(order),
    db.select().from(discountCode),
  ]);

  const existingCatBySlug = new Map(existingCategories.map((row) => [row.slug, row]));
  const existingCatById = new Map(existingCategories.map((row) => [row.id, row]));
  const existingChildIdsByParent = new Map<number, number[]>();
  for (const row of existingCategories) {
    if (row.parentId === null) continue;
    const list = existingChildIdsByParent.get(row.parentId);
    if (list) list.push(row.id);
    else existingChildIdsByParent.set(row.parentId, [row.id]);
  }
  const existingFeaturedCat = existingCategories.find((row) => row.isFeatured === true) ?? null;

  const existingProductBySlug = new Map(existingProducts.map((row) => [row.slug, row]));
  const existingSkusByProduct = new Map<number, typeof existingSkus>();
  for (const sku of existingSkus) {
    const list = existingSkusByProduct.get(sku.productId);
    if (list) list.push(sku);
    else existingSkusByProduct.set(sku.productId, [sku]);
  }
  const referencedProductIds = new Set<number>();
  for (const row of cardProducts) referencedProductIds.add(row.productId);
  for (const row of orderProducts) {
    if (row.productId !== null) referencedProductIds.add(row.productId);
  }

  const existingDiscountByCode = new Map(existingDiscounts.map((row) => [row.code, row]));

  const warnings: string[] = [];
  const summary: MigrationImportPreview["summary"] = {
    categories: emptyCounts(),
    products: emptyCounts(),
    discountCodes: emptyCounts(),
  };

  // Pre-index incoming product statuses so category deactivation checks know
  // whether an existing active product is being deactivated in the same import.
  const incomingProductStatusBySlug = new Map<string, ProductStatus>();
  if (pkg.data.products) {
    for (const item of pkg.data.products) {
      if (typeof item.name !== "string" || !item.name.trim()) continue;
      const slug = slugify((item.slug && item.slug.trim()) || item.name.trim());
      if (slug && productStatusSet.has(item.status)) {
        incomingProductStatusBySlug.set(slug, item.status);
      }
    }
  }

  // 1. Validate & plan categories
  type NormalizedCategoryInput = {
    name: string;
    slug: string;
    parentSlug: string | null;
    description: string | null;
    translationsJson: string | null;
    sort: number;
    status: CategoryStatus;
    isFeatured: boolean;
  };

  const normalizedCategories: NormalizedCategoryInput[] = [];
  const seenCategorySlugs = new Set<string>();
  for (const item of pkg.data.categories ?? []) {
    const name = requiredText(item.name, 120, "CATEGORY_NAME_TOO_LONG");
    const slug = resolveSlug(item.slug, name, "SLUG_REQUIRED");
    if (!categoryStatusSet.has(item.status)) appError("MIGRATION_DATA_INVALID");
    if (slug === "default") {
      warnings.push("已跳过内置默认分类（default），系统默认分类不可覆盖。");
      recordCount(summary.categories, "skip");
      continue;
    }
    if (seenCategorySlugs.has(slug)) appError("MIGRATION_DUPLICATE_KEY");
    seenCategorySlugs.add(slug);

    const parentSlug = item.parentSlug && item.parentSlug.trim()
      ? resolveSlug(item.parentSlug, item.parentSlug, "MIGRATION_CATEGORY_HIERARCHY_INVALID")
      : null;
    if (parentSlug === "default" || parentSlug === slug) {
      appError("MIGRATION_CATEGORY_HIERARCHY_INVALID");
    }

    normalizedCategories.push({
      name,
      slug,
      parentSlug,
      description: optionalText(item.description, 2_000, "CATEGORY_DESCRIPTION_INVALID"),
      translationsJson: serializeContentTranslations(normalizeCategoryTranslations(item.translations), CATEGORY_TRANSLATION_FIELDS),
      sort: nonNegativeInteger(item.sort, "CATEGORY_SORT_INVALID"),
      status: item.status,
      isFeatured: item.isFeatured === true,
    });
  }

  const normalizedCatBySlug = new Map(normalizedCategories.map((item) => [item.slug, item]));

  // Validate two-level hierarchy strictly against effective parent state.
  for (const item of normalizedCategories) {
    if (item.parentSlug === null) continue;
    const incomingParent = normalizedCatBySlug.get(item.parentSlug);
    const existingParent = existingCatBySlug.get(item.parentSlug);

    if (incomingParent) {
      const parentWillSkip = Boolean(existingParent && conflictMode === "skip");
      const parentIsTopLevel = parentWillSkip
        ? existingParent!.parentId === null
        : incomingParent.parentSlug === null;
      if (!parentIsTopLevel) appError("MIGRATION_CATEGORY_HIERARCHY_INVALID");
    } else if (existingParent) {
      if (existingParent.slug === "default" || existingParent.parentId !== null) {
        appError("MIGRATION_CATEGORY_HIERARCHY_INVALID");
      }
    } else {
      appError("MIGRATION_CATEGORY_HIERARCHY_INVALID");
    }

    const existingSelf = existingCatBySlug.get(item.slug);
    if (existingSelf && conflictMode === "overwrite" && existingChildIdsByParent.has(existingSelf.id)) {
      appError("CATEGORY_HAS_CHILDREN");
    }
  }

  const activeExistingProductsByCat = new Map<number, typeof existingProducts>();
  for (const product of existingProducts) {
    if (product.status !== "ACTIVE" || product.categoryId === null) continue;
    const list = activeExistingProductsByCat.get(product.categoryId);
    if (list) list.push(product);
    else activeExistingProductsByCat.set(product.categoryId, [product]);
  }

  const plannedCategories: PlannedCategory[] = [];
  const finalCategoryStatusBySlug = new Map<string, CategoryStatus>();
  for (const row of existingCategories) {
    finalCategoryStatusBySlug.set(row.slug, row.status);
  }

  let featuredChosenSlug: string | null = null;
  let clearExistingFeatured = false;

  for (const item of normalizedCategories) {
    const existing = existingCatBySlug.get(item.slug);
    if (existing && conflictMode === "skip") {
      plannedCategories.push({
        action: "skip",
        existingId: existing.id,
        name: existing.name,
        slug: existing.slug,
        parentSlug: existing.parentId !== null ? (existingCatById.get(existing.parentId)?.slug ?? null) : null,
        description: existing.description,
        translationsJson: existing.translationsJson,
        sort: existing.sort,
        status: existing.status,
        isFeatured: existing.isFeatured === true,
      });
      finalCategoryStatusBySlug.set(existing.slug, existing.status);
      recordCount(summary.categories, "skip");
      continue;
    }

    let effectiveStatus = item.status;
    if (existing && effectiveStatus === "DISABLED") {
      const childIds = existingChildIdsByParent.get(existing.id) ?? [];
      const scopeIds = [existing.id, ...childIds];
      const hasRemainingActiveProduct = scopeIds.some((catId) => {
        const activeProducts = activeExistingProductsByCat.get(catId) ?? [];
        return activeProducts.some((product) => {
          if (conflictMode !== "overwrite") return true;
          const incomingStatus = incomingProductStatusBySlug.get(product.slug);
          return incomingStatus === undefined || incomingStatus === "ACTIVE";
        });
      });
      if (hasRemainingActiveProduct) {
        effectiveStatus = "ACTIVE";
        warnings.push(`分类「${item.name}」下存在上架商品，已保持启用状态。`);
      }
    }

    let isFeatured = false;
    if (item.isFeatured && item.parentSlug === null && effectiveStatus === "ACTIVE") {
      if (featuredChosenSlug === null) {
        if (conflictMode === "skip" && existingFeaturedCat && existingFeaturedCat.slug !== item.slug) {
          warnings.push(`目标站点已存在首页推荐分类，已取消导入分类「${item.name}」的推荐标记。`);
        } else {
          isFeatured = true;
          featuredChosenSlug = item.slug;
          if (existingFeaturedCat && existingFeaturedCat.slug !== item.slug) {
            clearExistingFeatured = true;
          }
        }
      }
    }

    const action: "create" | "update" = existing ? "update" : "create";
    plannedCategories.push({
      action,
      ...(existing ? { existingId: existing.id } : {}),
      name: item.name,
      slug: item.slug,
      parentSlug: item.parentSlug,
      description: item.description,
      translationsJson: item.translationsJson,
      sort: item.sort,
      status: effectiveStatus,
      isFeatured,
    });
    finalCategoryStatusBySlug.set(item.slug, effectiveStatus);
    recordCount(summary.categories, action);
  }

  // Ensure parents are inserted/updated before children.
  plannedCategories.sort((a, b) => {
    const levelA = a.parentSlug === null ? 0 : 1;
    const levelB = b.parentSlug === null ? 0 : 1;
    return levelA - levelB || a.sort - b.sort || a.slug.localeCompare(b.slug);
  });

  // 2. Validate & plan products and SKUs
  const plannedProducts: PlannedProduct[] = [];
  const seenProductSlugs = new Set<string>();
  const finalProductSlugs = new Set(existingProducts.map((row) => row.slug));
  let needsDefaultCategory = false;

  for (const item of pkg.data.products ?? []) {
    const name = requiredText(item.name, 120, "PRODUCT_NAME_TOO_LONG");
    const slug = resolveSlug(item.slug, name, "PRODUCT_SLUG_INVALID");
    if (seenProductSlugs.has(slug)) appError("MIGRATION_DUPLICATE_KEY");
    seenProductSlugs.add(slug);

    if (!productStatusSet.has(item.status)) appError("PRODUCT_STATUS_INVALID");
    if (!Array.isArray(item.skus) || item.skus.length < 1) appError("PRODUCT_SKU_REQUIRED");
    if (item.skus.length > 100) appError("PRODUCT_SKU_LIMIT_EXCEEDED");

    const sanitizedDescription = sanitizeProductDescription(item.description);
    if (!sanitizedDescription) appError("PRODUCT_DESCRIPTION_REQUIRED");

    const firstDeliveryType = item.skus[0]!.deliveryType;
    if (!localDeliveryTypeSet.has(firstDeliveryType)) appError("PRODUCT_DELIVERY_TYPE_INVALID");

    const normalizedSkus: PlannedSku[] = item.skus.map((sku) => {
      if (!localDeliveryTypeSet.has(sku.deliveryType)) appError("PRODUCT_DELIVERY_TYPE_INVALID");
      if (sku.deliveryType !== firstDeliveryType) appError("PRODUCT_SKU_DELIVERY_TYPE_CONFLICT");
      if (sku.status !== "ACTIVE" && sku.status !== "INACTIVE") appError("PRODUCT_SKU_STATUS_INVALID");

      const skuName = requiredText(sku.name, 120, "PRODUCT_SKU_NAME_TOO_LONG");
      const price = parseAmountToCents(sku.price.trim());
      if (!price || price < 1) appError("PRODUCT_PRICE_INVALID");
      const originalPrice = optionalPriceCents(sku.originalPrice, "PRODUCT_ORIGINAL_PRICE_INVALID", false);
      const costPrice = optionalPriceCents(sku.costPrice, "PRODUCT_COST_PRICE_INVALID", true);
      const wholesalePricingJson = sku.deliveryType === "FIXED_CARD" ? null : serializeWholesaleTiers(normalizeWholesaleTiersInput(sku.wholesaleTiers));

      const minBuy = sku.deliveryType === "FIXED_CARD" ? 1 : nonNegativeInteger(sku.minBuy, "PRODUCT_BUY_RANGE_INVALID");
      const maxBuy = sku.deliveryType === "FIXED_CARD" ? 1 : nonNegativeInteger(sku.maxBuy, "PRODUCT_BUY_RANGE_INVALID");
      if (minBuy < 1 || maxBuy < minBuy) appError("PRODUCT_BUY_RANGE_INVALID");

      const physicalStock = sku.deliveryType === "MANUAL" || sku.deliveryType === "EXPRESS"
        ? (sku.physicalStock === null || sku.physicalStock === undefined
          ? appError("PHYSICAL_STOCK_REQUIRED")
          : nonNegativeInteger(sku.physicalStock, "PHYSICAL_STOCK_INVALID"))
        : null;

      const fixedDeliveryContent = optionalText(sku.fixedDeliveryContent, 10_000, "FIXED_DELIVERY_CONTENT_INVALID");

      return {
        name: skuName,
        price,
        originalPrice,
        costPrice,
        wholesalePricingJson,
        status: sku.status,
        deliveryType: sku.deliveryType,
        fixedDeliveryContent: sku.deliveryType === "FIXED_CARD" ? fixedDeliveryContent : null,
        physicalStock,
        minBuy,
        maxBuy,
        sort: nonNegativeInteger(sku.sort, "PRODUCT_SORT_INVALID"),
        translationsJson: serializeContentTranslations(normalizeSkuTranslations(sku.translations), SKU_TRANSLATION_FIELDS),
      };
    });

    if (new Set(normalizedSkus.map((sku) => sku.name)).size !== normalizedSkus.length) {
      appError("PRODUCT_SKU_NAME_CONFLICT");
    }

    const subtitle = optionalText(item.subtitle, 300, "PRODUCT_SUBTITLE_INVALID");
    const coverImage = resolveCoverImage(item.coverImage);
    const showSoldCount = item.showSoldCount !== false;
    const popupNotice = sanitizeProductPopupNotice(item.popupNotice);
    const manualDeliveryHint = optionalText(item.manualDeliveryHint, 2_000, "PRODUCT_MANUAL_DELIVERY_HINT_INVALID");
    const purchaseNote = optionalText(item.purchaseNote, 2_000, "PRODUCT_PURCHASE_NOTE_INVALID");
    const sort = nonNegativeInteger(item.sort, "PRODUCT_SORT_INVALID");
    const customFieldsJson = serializeCustomFieldConfig(normalizeCustomFieldConfig(item.customFields));
    const translationsJson = serializeContentTranslations(normalizeProductTranslations(item.translations), PRODUCT_TRANSLATION_FIELDS);

    const existing = existingProductBySlug.get(slug);
    if (existing && conflictMode === "skip") {
      recordCount(summary.products, "skip");
      plannedProducts.push({
        action: "skip",
        existingId: existing.id,
        name,
        slug,
        targetCategorySlug: "default",
        subtitle,
        description: sanitizedDescription,
        coverImage,
        translationsJson,
        status: existing.status,
        showSoldCount,
        popupNotice,
        manualDeliveryHint,
        purchaseNote,
        sort,
        customFieldsJson,
        skus: normalizedSkus,
      });
      continue;
    }

    let replaceSkus = false;
    if (existing && conflictMode === "overwrite") {
      const currentSkus = existingSkusByProduct.get(existing.id) ?? [];
      if (currentSkus.some(isSupplierSku)) {
        warnings.push(`商品「${name}」在当前站点为供应商商品，已跳过覆盖。`);
        recordCount(summary.products, "skip");
        continue;
      }
      const deliveryTypeChanged = currentSkus.some((sku) => sku.deliveryType !== firstDeliveryType);
      if (deliveryTypeChanged && referencedProductIds.has(existing.id)) {
        warnings.push(`商品「${name}」已有订单或卡密记录且发货方式不一致，已跳过覆盖。`);
        recordCount(summary.products, "skip");
        continue;
      }
      replaceSkus = deliveryTypeChanged;
    }

    const rawCatSlug = item.categorySlug && item.categorySlug.trim()
      ? resolveSlug(item.categorySlug, item.categorySlug, "PRODUCT_CATEGORY_INVALID")
      : null;

    let targetCategorySlug = "default";
    let effectiveStatus: ProductStatus = item.status;

    if (rawCatSlug && rawCatSlug !== "default" && finalCategoryStatusBySlug.has(rawCatSlug)) {
      targetCategorySlug = rawCatSlug;
      if (effectiveStatus === "ACTIVE" && finalCategoryStatusBySlug.get(rawCatSlug) === "DISABLED") {
        effectiveStatus = "DRAFT";
        warnings.push(`商品「${name}」所属分类已停用，已以草稿状态导入。`);
      }
    } else {
      targetCategorySlug = "default";
      needsDefaultCategory = true;
      if (rawCatSlug && rawCatSlug !== "default") {
        warnings.push(`商品「${name}」所属分类「${rawCatSlug}」不存在，已归入默认分类。`);
      }
    }

    if (effectiveStatus === "ACTIVE") {
      const activeSkus = normalizedSkus.filter((sku) => sku.status === "ACTIVE");
      const hasMissingFixedContent = firstDeliveryType === "FIXED_CARD" && activeSkus.some((sku) => !sku.fixedDeliveryContent?.trim());
      if (activeSkus.length === 0 || hasMissingFixedContent) {
        effectiveStatus = "DRAFT";
        warnings.push(`商品「${name}」缺少可售规格或固定发货内容，已以草稿状态导入。`);
      }
    }

    const action: "create" | "update" = existing ? "update" : "create";
    plannedProducts.push({
      action,
      ...(existing ? { existingId: existing.id, replaceSkus } : {}),
      name,
      slug,
      targetCategorySlug,
      subtitle,
      description: sanitizedDescription,
      coverImage,
      translationsJson,
      status: effectiveStatus,
      showSoldCount,
      popupNotice,
      manualDeliveryHint,
      purchaseNote,
      sort,
      customFieldsJson,
      skus: normalizedSkus,
    });
    finalProductSlugs.add(slug);
    recordCount(summary.products, action);
  }

  // 3. Validate & plan discount codes
  const plannedDiscounts: PlannedDiscountCode[] = [];
  const seenDiscountCodes = new Set<string>();

  for (const item of pkg.data.discountCodes ?? []) {
    const code = normalizeDiscountCode(item.code);
    if (seenDiscountCodes.has(code)) appError("MIGRATION_DUPLICATE_KEY");
    seenDiscountCodes.add(code);

    const type: DiscountType = item.type === "PERCENT" ? "PERCENT" : "FIXED";
    const valueText = item.value.trim();
    if (!valueText) appError("DISCOUNT_VALUE_INVALID");
    if (type === "PERCENT" && !/^\d+$/.test(valueText)) appError("DISCOUNT_PERCENT_INVALID");

    const minAmountRaw = item.minAmount === null || item.minAmount === undefined ? null : item.minAmount.trim();
    const amounts = discountAmountsToCents(type, valueText, minAmountRaw || null);
    if (amounts.value === null || amounts.value < 1) appError("DISCOUNT_VALUE_INVALID");
    if (type === "PERCENT" && amounts.value > 100) appError("DISCOUNT_PERCENT_INVALID");
    if (minAmountRaw && minAmountRaw !== "0" && minAmountRaw !== "0.00" && amounts.minAmount === null) {
      appError("DISCOUNT_MIN_AMOUNT_INVALID");
    }

    const maxUses = item.maxUses === null || item.maxUses === undefined || item.maxUses === 0
      ? null
      : (Number.isSafeInteger(item.maxUses) && item.maxUses >= 1 ? item.maxUses : appError("DISCOUNT_MAX_USES_INVALID"));

    const expiresAt = parseOptionalIsoDate(item.expiresAt);
    const normalizedSlugs = [...new Set(
      (item.productSlugs ?? [])
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => slugify(entry))
        .filter(Boolean),
    )];

    const existing = existingDiscountByCode.get(code);
    if (existing && conflictMode === "skip") {
      recordCount(summary.discountCodes, "skip");
      plannedDiscounts.push({
        action: "skip",
        existingId: existing.id,
        code,
        type,
        value: amounts.value,
        minAmount: amounts.minAmount,
        maxUses,
        resolvedProductSlugs: [],
        expiresAt,
        isActive: item.isActive === true,
      });
      continue;
    }

    let resolvedProductSlugs: string[] = [];
    if (normalizedSlugs.length > 0) {
      resolvedProductSlugs = normalizedSlugs.filter((slug) => finalProductSlugs.has(slug));
      if (resolvedProductSlugs.length === 0) {
        warnings.push(`优惠券「${code}」指定的适用商品在当前站点均不存在，为防止变为全站通用券已跳过导入。`);
        recordCount(summary.discountCodes, "skip");
        continue;
      }
      if (resolvedProductSlugs.length < normalizedSlugs.length) {
        warnings.push(`优惠券「${code}」有 ${normalizedSlugs.length - resolvedProductSlugs.length} 个指定商品不存在，仅关联已存在的商品。`);
      }
    }

    const action: "create" | "update" = existing ? "update" : "create";
    plannedDiscounts.push({
      action,
      ...(existing ? { existingId: existing.id } : {}),
      code,
      type,
      value: amounts.value,
      minAmount: amounts.minAmount,
      maxUses,
      resolvedProductSlugs,
      expiresAt,
      isActive: item.isActive === true,
    });
    recordCount(summary.discountCodes, action);
  }

  const hasChanges = (
    summary.categories.create + summary.categories.update
    + summary.products.create + summary.products.update
    + summary.discountCodes.create + summary.discountCodes.update
  ) > 0;

  return {
    meta: {
      appVersion: pkg.appVersion,
      exportedAt: pkg.exportedAt,
      scopes: pkg.scopes,
    },
    conflictMode,
    summary,
    warnings,
    hasChanges,
    needsDefaultCategory: needsDefaultCategory && !existingCatBySlug.has("default"),
    clearExistingFeatured,
    categories: plannedCategories,
    products: plannedProducts,
    discountCodes: plannedDiscounts,
  };
}

export async function previewMigrationImport(
  database: D1Database,
  input: { json: string; conflictMode: MigrationConflictMode },
): Promise<MigrationImportPreview> {
  const plan = await planMigrationImport(database, input.json, input.conflictMode);
  return {
    meta: plan.meta,
    conflictMode: plan.conflictMode,
    summary: plan.summary,
    warnings: plan.warnings,
    hasChanges: plan.hasChanges,
  };
}

export async function importMigrationData(
  database: D1Database,
  input: { json: string; conflictMode: MigrationConflictMode },
): Promise<MigrationImportResult> {
  const plan = await planMigrationImport(database, input.json, input.conflictMode);
  if (!plan.hasChanges) {
    return {
      meta: plan.meta,
      conflictMode: plan.conflictMode,
      summary: plan.summary,
      warnings: plan.warnings,
      hasChanges: false,
    };
  }

  const db = createDrizzleDb(database);
  const now = new Date();

  const existingCats = await db.select({ id: category.id, slug: category.slug }).from(category);
  const categoryIdBySlug = new Map(existingCats.map((row) => [row.slug, row.id]));

  if (plan.needsDefaultCategory && !categoryIdBySlug.has("default")) {
    const [insertedDefault] = await db.insert(category).values({
      name: "默认分类",
      slug: "default",
      parentId: null,
      description: "未指定分类的商品会归入这里。",
      translationsJson: null,
      sort: 0,
      status: "ACTIVE",
      isFeatured: false,
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing().returning({ id: category.id, slug: category.slug });

    if (insertedDefault) {
      categoryIdBySlug.set(insertedDefault.slug, insertedDefault.id);
    } else {
      const [fallback] = await db.select({ id: category.id }).from(category).where(eq(category.slug, "default")).limit(1);
      if (fallback) categoryIdBySlug.set("default", fallback.id);
    }
  }

  if (plan.clearExistingFeatured) {
    await db.update(category).set({ isFeatured: false, updatedAt: now }).where(eq(category.isFeatured, true));
  }

  for (const item of plan.categories) {
    if (item.action === "skip") continue;
    const parentId = item.parentSlug !== null ? (categoryIdBySlug.get(item.parentSlug) ?? null) : null;
    if (item.action === "create") {
      const [inserted] = await db.insert(category).values({
        name: item.name,
        slug: item.slug,
        parentId,
        description: item.description,
        translationsJson: item.translationsJson,
        sort: item.sort,
        status: item.status,
        isFeatured: item.isFeatured,
        createdAt: now,
        updatedAt: now,
      }).returning({ id: category.id });
      if (inserted) categoryIdBySlug.set(item.slug, inserted.id);
    } else if (item.existingId !== undefined) {
      await db.update(category).set({
        name: item.name,
        parentId,
        description: item.description,
        translationsJson: item.translationsJson,
        sort: item.sort,
        status: item.status,
        isFeatured: item.isFeatured,
        updatedAt: now,
      }).where(eq(category.id, item.existingId));
      categoryIdBySlug.set(item.slug, item.existingId);
    }
  }

  const existingProducts = await db.select({ id: productV2.id, slug: productV2.slug }).from(productV2);
  const productIdBySlug = new Map(existingProducts.map((row) => [row.slug, row.id]));

  for (const item of plan.products) {
    if (item.action === "skip") continue;
    const categoryId = categoryIdBySlug.get(item.targetCategorySlug) ?? categoryIdBySlug.get("default") ?? null;

    if (item.action === "create") {
      const [inserted] = await db.insert(productV2).values({
        categoryId,
        name: item.name,
        slug: item.slug,
        subtitle: item.subtitle,
        description: item.description,
        coverImage: item.coverImage,
        translationsJson: item.translationsJson,
        status: item.status,
        showSoldCount: item.showSoldCount,
        popupNotice: item.popupNotice,
        manualDeliveryHint: item.manualDeliveryHint,
        purchaseNote: item.purchaseNote,
        sort: item.sort,
        customFieldsJson: item.customFieldsJson,
        paymentProviderIdsJson: null,
        createdAt: now,
        updatedAt: now,
      }).returning({ id: productV2.id });

      if (inserted) {
        productIdBySlug.set(item.slug, inserted.id);
        for (const sku of item.skus) {
          await db.insert(productSku).values({
            productId: inserted.id,
            name: sku.name,
            price: sku.price,
            originalPrice: sku.originalPrice,
            costPrice: sku.costPrice,
            wholesalePricingJson: sku.wholesalePricingJson,
            status: sku.status,
            fulfillmentSource: "LOCAL",
            deliveryType: sku.deliveryType,
            fixedDeliveryContent: sku.fixedDeliveryContent,
            physicalStock: sku.physicalStock,
            minBuy: sku.minBuy,
            maxBuy: sku.maxBuy,
            sort: sku.sort,
            translationsJson: sku.translationsJson,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
    } else if (item.existingId !== undefined) {
      await db.update(productV2).set({
        categoryId,
        name: item.name,
        subtitle: item.subtitle,
        description: item.description,
        coverImage: item.coverImage,
        translationsJson: item.translationsJson,
        status: item.status,
        showSoldCount: item.showSoldCount,
        popupNotice: item.popupNotice,
        manualDeliveryHint: item.manualDeliveryHint,
        purchaseNote: item.purchaseNote,
        sort: item.sort,
        customFieldsJson: item.customFieldsJson,
        updatedAt: now,
      }).where(eq(productV2.id, item.existingId));
      productIdBySlug.set(item.slug, item.existingId);

      if (item.replaceSkus) {
        await db.delete(productSku).where(eq(productSku.productId, item.existingId));
        for (const sku of item.skus) {
          await db.insert(productSku).values({
            productId: item.existingId,
            name: sku.name,
            price: sku.price,
            originalPrice: sku.originalPrice,
            costPrice: sku.costPrice,
            wholesalePricingJson: sku.wholesalePricingJson,
            status: sku.status,
            fulfillmentSource: "LOCAL",
            deliveryType: sku.deliveryType,
            fixedDeliveryContent: sku.fixedDeliveryContent,
            physicalStock: sku.physicalStock,
            minBuy: sku.minBuy,
            maxBuy: sku.maxBuy,
            sort: sku.sort,
            translationsJson: sku.translationsJson,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else {
        const currentSkus = await db.select({ id: productSku.id, name: productSku.name }).from(productSku).where(eq(productSku.productId, item.existingId));
        const skuIdByName = new Map(currentSkus.map((sku) => [sku.name, sku.id]));
        for (const sku of item.skus) {
          const existingSkuId = skuIdByName.get(sku.name);
          if (existingSkuId !== undefined) {
            await db.update(productSku).set({
              price: sku.price,
              originalPrice: sku.originalPrice,
              costPrice: sku.costPrice,
              wholesalePricingJson: sku.wholesalePricingJson,
              status: sku.status,
              fulfillmentSource: "LOCAL",
              deliveryType: sku.deliveryType,
              fixedDeliveryContent: sku.fixedDeliveryContent,
              physicalStock: sku.physicalStock,
              minBuy: sku.minBuy,
              maxBuy: sku.maxBuy,
              sort: sku.sort,
              translationsJson: sku.translationsJson,
              updatedAt: now,
            }).where(eq(productSku.id, existingSkuId));
          } else {
            await db.insert(productSku).values({
              productId: item.existingId,
              name: sku.name,
              price: sku.price,
              originalPrice: sku.originalPrice,
              costPrice: sku.costPrice,
              wholesalePricingJson: sku.wholesalePricingJson,
              status: sku.status,
              fulfillmentSource: "LOCAL",
              deliveryType: sku.deliveryType,
              fixedDeliveryContent: sku.fixedDeliveryContent,
              physicalStock: sku.physicalStock,
              minBuy: sku.minBuy,
              maxBuy: sku.maxBuy,
              sort: sku.sort,
              translationsJson: sku.translationsJson,
              createdAt: now,
              updatedAt: now,
            });
          }
        }
      }
    }
  }

  for (const item of plan.discountCodes) {
    if (item.action === "skip") continue;
    const mappedProductIds = item.resolvedProductSlugs
      .map((slug) => productIdBySlug.get(slug))
      .filter((id): id is number => id !== undefined);
    const productIdsValue = mappedProductIds.length > 0 ? [...new Set(mappedProductIds)].join(",") : null;

    if (item.action === "create") {
      await db.insert(discountCode).values({
        code: item.code,
        type: item.type,
        value: item.value,
        minAmount: item.minAmount,
        maxUses: item.maxUses,
        usedCount: 0,
        reservedCount: 0,
        productIds: productIdsValue,
        expiresAt: item.expiresAt,
        isActive: item.isActive,
        createdAt: now,
        updatedAt: now,
      });
    } else if (item.existingId !== undefined) {
      await db.update(discountCode).set({
        type: item.type,
        value: item.value,
        minAmount: item.minAmount,
        maxUses: item.maxUses,
        productIds: productIdsValue,
        expiresAt: item.expiresAt,
        isActive: item.isActive,
        updatedAt: now,
      }).where(eq(discountCode.id, item.existingId));
    }
  }

  return {
    meta: plan.meta,
    conflictMode: plan.conflictMode,
    summary: plan.summary,
    warnings: plan.warnings,
    hasChanges: true,
  };
}
