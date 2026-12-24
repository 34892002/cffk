import { asc, desc, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import {
  card,
  category,
  discountCode,
  emailTemplate,
  order,
  paymentProvider,
  productSku,
  productV2,
  pushChannelConfig,
  pushPolicy,
  s3Config,
  siteSetting,
  supplierAccount,
  supplierSyncSettings,
} from "@/database/drizzle/schema";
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
  MIGRATION_MAX_ITEMS,
  parseMigrationJsonText,
  type LocalDeliveryType,
  type MigrationCard,
  type MigrationCategory,
  type MigrationConflictMode,
  type MigrationDiscountCode,
  type MigrationEntityCounts,
  type MigrationExportCounts,
  type MigrationExportResult,
  type MigrationImportMeta,
  type MigrationImportPreview,
  type MigrationImportResult,
  type MigrationImportSummary,
  type MigrationPackage,
  type MigrationPackageData,
  type MigrationProduct,
  type MigrationProductSku,
  type MigrationScopeSelection,
  type MigrationSummary,
} from "@/lib/migration-schema";
import { formatCentsAsYuan, parseAmountToCents } from "@/lib/payment-utils";
import { parseProductPaymentProviderIds, serializeProductPaymentProviderIds } from "@/lib/product-payment-channels";
import { slugify } from "@/lib/slugify";
import { formatWholesaleTiersForAdmin, normalizeWholesaleTiersInput, parseWholesaleTiers, serializeWholesaleTiers } from "@/lib/wholesale-pricing";
import { sanitizeProductDescription, sanitizeProductPopupNotice } from "@/server/catalog/product-description";
import { verifyAdminExportPassword } from "./auth";
import {
  applyConfigMigration,
  exportPaymentProvidersData,
  exportPushChannelsData,
  exportS3ConfigData,
  exportSiteSettingsData,
  exportSuppliersData,
  exportTemplatesAndPoliciesData,
  isValidS3ConfigRow,
  parseValidEmailTemplateRow,
  parseValidPaymentProviderRow,
  parseValidPushChannelRow,
  parseValidSupplierAccountRow,
  planConfigMigration,
  type ConfigMigrationPlan,
} from "./config-handlers";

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

function emptySummary(): MigrationImportSummary {
  return {
    siteSettings: emptyCounts(),
    emailTemplates: emptyCounts(),
    pushPolicies: emptyCounts(),
    categories: emptyCounts(),
    products: emptyCounts(),
    discountCodes: emptyCounts(),
    paymentProviders: emptyCounts(),
    pushChannels: emptyCounts(),
    s3Config: emptyCounts(),
    supplierAccounts: emptyCounts(),
    supplierSyncSettings: emptyCounts(),
    cards: emptyCounts(),
  };
}

function recordCount(counts: MigrationEntityCounts, action: "create" | "update" | "skip") {
  counts.total += 1;
  counts[action] += 1;
}

function normalizeScopeSelection(selection: Partial<MigrationScopeSelection>): MigrationScopeSelection {
  return {
    siteSettings: selection.siteSettings === true,
    templatesAndPolicies: selection.templatesAndPolicies === true,
    categories: selection.categories === true,
    products: selection.products === true,
    discountCodes: selection.discountCodes === true,
    paymentProviders: selection.paymentProviders === true,
    pushChannels: selection.pushChannels === true,
    s3Config: selection.s3Config === true,
    suppliers: selection.suppliers === true,
    cards: selection.cards === true,
  };
}

function cardDedupKey(productSlug: string, skuName: string, content: string) {
  return `${productSlug}\0${skuName}\0${content}`;
}

function buildLocalProductInfo(
  productRows: Array<{ id: number; slug: string }>,
  skuRows: Array<{ id: number; productId: number; name: string; fulfillmentSource: string; deliveryType: string }>,
) {
  const skusByProduct = new Map<number, typeof skuRows>();
  for (const sku of skuRows) {
    const list = skusByProduct.get(sku.productId);
    if (list) list.push(sku);
    else skusByProduct.set(sku.productId, [sku]);
  }

  let localProductCount = 0;
  let supplierProductsExcluded = 0;
  let localSkuCount = 0;
  const localProductSlugById = new Map<number, string>();
  const cardAutoSkuNameById = new Map<number, { productId: number; name: string }>();

  for (const product of productRows) {
    const productSkus = skusByProduct.get(product.id) ?? [];
    if (productSkus.length === 0) continue;
    if (productSkus.some(isSupplierSku)) {
      supplierProductsExcluded += 1;
      continue;
    }
    localProductCount += 1;
    localSkuCount += productSkus.length;
    localProductSlugById.set(product.id, product.slug);
    for (const sku of productSkus) {
      if (sku.fulfillmentSource === "LOCAL" && sku.deliveryType === "CARD_AUTO") {
        cardAutoSkuNameById.set(sku.id, { productId: product.id, name: sku.name });
      }
    }
  }

  return { localProductCount, supplierProductsExcluded, localSkuCount, localProductSlugById, cardAutoSkuNameById };
}

export async function getMigrationSummary(database: D1Database): Promise<MigrationSummary> {
  const db = createDrizzleDb(database);
  const [
    siteRows,
    templateRows,
    policyRows,
    categoryRows,
    productRows,
    skuRows,
    discountRows,
    paymentRows,
    pushChannelRows,
    s3Rows,
    supplierRows,
    supplierSyncRows,
    unusedCardRows,
  ] = await Promise.all([
    db.select({ id: siteSetting.id }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1),
    db.select().from(emailTemplate),
    db.select({ id: pushPolicy.id }).from(pushPolicy),
    db.select({ id: category.id, slug: category.slug }).from(category),
    db.select({ id: productV2.id, slug: productV2.slug }).from(productV2),
    db.select({ id: productSku.id, productId: productSku.productId, name: productSku.name, fulfillmentSource: productSku.fulfillmentSource, deliveryType: productSku.deliveryType }).from(productSku),
    db.select({ id: discountCode.id }).from(discountCode),
    db.select({ provider: paymentProvider.provider, configJson: paymentProvider.configJson }).from(paymentProvider),
    db.select({ channel: pushChannelConfig.channel, provider: pushChannelConfig.provider, configJson: pushChannelConfig.configJson }).from(pushChannelConfig),
    db.select().from(s3Config).where(eq(s3Config.id, 1)).limit(1),
    db.select().from(supplierAccount),
    db.select({ id: supplierSyncSettings.id }).from(supplierSyncSettings).where(eq(supplierSyncSettings.id, 1)).limit(1),
    db.select({ productId: card.productId, productSkuId: card.productSkuId }).from(card).where(eq(card.status, "UNUSED")),
  ]);

  const productInfo = buildLocalProductInfo(productRows, skuRows);
  const eligibleCardCount = unusedCardRows.filter((row) => {
    if (!productInfo.localProductSlugById.has(row.productId)) return false;
    if (row.productSkuId === null) return false;
    const skuInfo = productInfo.cardAutoSkuNameById.get(row.productSkuId);
    return Boolean(skuInfo && skuInfo.productId === row.productId);
  }).length;

  return {
    siteSettings: siteRows.length > 0 ? 1 : 0,
    emailTemplates: templateRows.filter((row) => parseValidEmailTemplateRow(row) !== null).length,
    pushPolicies: policyRows.length,
    categories: categoryRows.filter((row) => row.slug !== "default").length,
    products: productInfo.localProductCount,
    supplierProductsExcluded: productInfo.supplierProductsExcluded,
    skus: productInfo.localSkuCount,
    discountCodes: discountRows.length,
    paymentProviders: paymentRows.filter((row) => parseValidPaymentProviderRow(row) !== null).length,
    pushChannels: pushChannelRows.filter((row) => parseValidPushChannelRow(row) !== null).length,
    s3Config: isValidS3ConfigRow(s3Rows[0]) ? 1 : 0,
    supplierAccounts: supplierRows.filter((row) => parseValidSupplierAccountRow(row) !== null).length,
    supplierSyncSettings: supplierSyncRows.length > 0 ? 1 : 0,
    cards: eligibleCardCount,
  };
}

export async function exportMigrationData(
  database: D1Database,
  input: { scopes: MigrationScopeSelection; password: string; adminUserId: string },
): Promise<MigrationExportResult> {
  // Every export requires re-verifying the current administrator password.
  await verifyAdminExportPassword(database, input.adminUserId, input.password);

  const scopes = normalizeScopeSelection(input.scopes);
  if (!Object.values(scopes).some(Boolean)) {
    appError("MIGRATION_SCOPE_REQUIRED");
  }

  const db = createDrizzleDb(database);
  const data: MigrationPackageData = {};
  const counts: MigrationExportCounts = {
    siteSettings: 0,
    emailTemplates: 0,
    pushPolicies: 0,
    categories: 0,
    products: 0,
    skus: 0,
    discountCodes: 0,
    paymentProviders: 0,
    pushChannels: 0,
    s3Config: 0,
    supplierAccounts: 0,
    supplierSyncSettings: 0,
    cards: 0,
  };
  let excludedSupplierProducts = 0;

  if (scopes.siteSettings) {
    const exported = await exportSiteSettingsData(db);
    if (exported) {
      data.siteSettings = exported;
      counts.siteSettings = 1;
    }
  }

  if (scopes.templatesAndPolicies) {
    const exported = await exportTemplatesAndPoliciesData(db);
    if (exported.emailTemplates.length > 0 || exported.pushPolicies.length > 0) {
      data.templatesAndPolicies = exported;
      counts.emailTemplates = exported.emailTemplates.length;
      counts.pushPolicies = exported.pushPolicies.length;
    }
  }

  if (scopes.paymentProviders) {
    const exported = await exportPaymentProvidersData(db);
    data.paymentProviders = exported;
    counts.paymentProviders = exported.length;
  }

  if (scopes.pushChannels) {
    const exported = await exportPushChannelsData(db);
    data.pushChannels = exported;
    counts.pushChannels = exported.length;
  }

  if (scopes.s3Config) {
    const exported = await exportS3ConfigData(db);
    if (exported) {
      data.s3Config = exported;
      counts.s3Config = 1;
    }
  }

  if (scopes.suppliers) {
    const exported = await exportSuppliersData(db);
    if (exported.accounts.length > 0 || exported.syncSettings !== null) {
      data.suppliers = exported;
      counts.supplierAccounts = exported.accounts.length;
      counts.supplierSyncSettings = exported.syncSettings ? 1 : 0;
    }
  }

  const needAllCategories = scopes.categories || scopes.products;
  const categoryRows = needAllCategories
    ? await db.select().from(category).orderBy(asc(category.sort), desc(category.id))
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
    counts.categories = categories.length;
  }

  const needAllProducts = scopes.products || scopes.discountCodes || scopes.cards;
  const productRows = needAllProducts
    ? await db.select().from(productV2).orderBy(asc(productV2.sort), asc(productV2.id))
    : [];

  const needAllSkus = scopes.products || scopes.cards;
  const skuRows = needAllSkus
    ? await db.select().from(productSku).orderBy(asc(productSku.sort), asc(productSku.id))
    : [];

  if (scopes.products) {
    const categoryIdToSlug = new Map(categoryRows.map((row) => [row.id, row.slug]));
    const paymentRows = await db.select({ id: paymentProvider.id, instanceKey: paymentProvider.instanceKey }).from(paymentProvider);
    const paymentKeyById = new Map(paymentRows.map((row) => [row.id, row.instanceKey]));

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

      const paymentProviderInstanceKeys = (parseProductPaymentProviderIds(row.paymentProviderIdsJson) ?? [])
        .map((id) => paymentKeyById.get(id))
        .filter((key): key is string => Boolean(key));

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
        paymentProviderInstanceKeys,
        skus: mappedSkus,
      });
      counts.skus += mappedSkus.length;
    }

    data.products = products;
    counts.products = products.length;
  }

  if (scopes.cards) {
    const productInfo = buildLocalProductInfo(productRows, skuRows);
    const unusedCards = await db
      .select({
        productId: card.productId,
        productSkuId: card.productSkuId,
        content: card.content,
        batchNo: card.batchNo,
      })
      .from(card)
      .where(eq(card.status, "UNUSED"))
      .orderBy(asc(card.id));

    const exportedCards: MigrationCard[] = [];
    for (const row of unusedCards) {
      const productSlug = productInfo.localProductSlugById.get(row.productId);
      if (!productSlug || row.productSkuId === null) continue;
      const skuInfo = productInfo.cardAutoSkuNameById.get(row.productSkuId);
      if (!skuInfo || skuInfo.productId !== row.productId) continue;
      exportedCards.push({
        productSlug,
        skuName: skuInfo.name,
        content: row.content,
        batchNo: row.batchNo ?? null,
      });
    }

    if (exportedCards.length > MIGRATION_MAX_ITEMS.cards) {
      appError("MIGRATION_CARD_LIMIT_EXCEEDED");
    }

    data.cards = exportedCards;
    counts.cards = exportedCards.length;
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
    counts.discountCodes = discountCodes.length;
  }

  const totalExported = (
    counts.siteSettings
    + counts.emailTemplates
    + counts.pushPolicies
    + counts.categories
    + counts.products
    + counts.discountCodes
    + counts.paymentProviders
    + counts.pushChannels
    + counts.s3Config
    + counts.supplierAccounts
    + counts.supplierSyncSettings
    + counts.cards
  );
  if (totalExported === 0) {
    appError("MIGRATION_NOTHING_TO_EXPORT");
  }

  const now = new Date();
  const pkg: MigrationPackage = {
    format: MIGRATION_FORMAT,
    version: MIGRATION_FORMAT_VERSION,
    appVersion: currentAppVersion(),
    exportedAt: now.toISOString(),
    scopes,
    data,
  };

  return {
    filename: `cffk-migration-${formatExportTimestamp(now)}.json`,
    json: JSON.stringify(pkg, null, 2),
    counts,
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
  preservePaymentProviderIds: boolean;
  paymentProviderInstanceKeys: string[];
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

type PlannedCard = {
  productSlug: string;
  skuName: string;
  content: string;
  batchNo: string | null;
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
  summary: MigrationImportSummary;
  warnings: string[];
  hasChanges: boolean;
  configPlan: ConfigMigrationPlan;
  needsDefaultCategory: boolean;
  clearExistingFeatured: boolean;
  categories: PlannedCategory[];
  products: PlannedProduct[];
  cards: PlannedCard[];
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
  const warnings: string[] = [];
  const summary = emptySummary();

  // 1-6. Plan configuration and credential modules first so effectiveSiteUrl and
  // availablePaymentInstanceKeys feed cleanly into products.
  const configPlan = await planConfigMigration(db, pkg.data, conflictMode, summary, warnings);

  const [existingCategories, existingProducts, existingSkus, allCards, orderProducts, existingDiscounts] = await Promise.all([
    db.select().from(category),
    db.select().from(productV2),
    db.select().from(productSku),
    db.select({ productId: card.productId, productSkuId: card.productSkuId, content: card.content }).from(card),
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
  const existingProductById = new Map(existingProducts.map((row) => [row.id, row]));
  const existingSkusByProduct = new Map<number, typeof existingSkus>();
  const existingSkuById = new Map(existingSkus.map((row) => [row.id, row]));
  for (const sku of existingSkus) {
    const list = existingSkusByProduct.get(sku.productId);
    if (list) list.push(sku);
    else existingSkusByProduct.set(sku.productId, [sku]);
  }
  const referencedProductIds = new Set<number>();
  for (const row of allCards) referencedProductIds.add(row.productId);
  for (const row of orderProducts) {
    if (row.productId !== null) referencedProductIds.add(row.productId);
  }

  const existingDiscountByCode = new Map(existingDiscounts.map((row) => [row.code, row]));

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

  // 7. Validate & plan categories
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

  plannedCategories.sort((a, b) => {
    const levelA = a.parentSlug === null ? 0 : 1;
    const levelB = b.parentSlug === null ? 0 : 1;
    return levelA - levelB || a.sort - b.sort || a.slug.localeCompare(b.slug);
  });

  // 8. Validate & plan products and SKUs
  const plannedProducts: PlannedProduct[] = [];
  const seenProductSlugs = new Set<string>();
  const finalProductSlugs = new Set(existingProducts.map((row) => row.slug));
  let needsDefaultCategory = false;

  // Track which (productSlug, skuName) pairs will be valid LOCAL CARD_AUTO SKUs.
  const availableCardAutoSkus = new Map<string, Set<string>>();
  for (const row of existingProducts) {
    const skus = existingSkusByProduct.get(row.id) ?? [];
    for (const sku of skus) {
      if (sku.fulfillmentSource === "LOCAL" && sku.deliveryType === "CARD_AUTO") {
        let set = availableCardAutoSkus.get(row.slug);
        if (!set) {
          set = new Set();
          availableCardAutoSkus.set(row.slug, set);
        }
        set.add(sku.name);
      }
    }
  }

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
        preservePaymentProviderIds: true,
        paymentProviderInstanceKeys: [],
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

    let preservePaymentProviderIds = false;
    let paymentProviderInstanceKeys: string[] = [];
    if (item.paymentProviderInstanceKeys === undefined) {
      preservePaymentProviderIds = Boolean(existing);
    } else {
      const uniqueKeys = [...new Set(item.paymentProviderInstanceKeys.map((k) => k.trim()).filter(Boolean))];
      if (uniqueKeys.length > 0) {
        const matched = uniqueKeys.filter((key) => configPlan.availablePaymentInstanceKeys.has(key));
        if (matched.length === 0) {
          warnings.push(`商品「${name}」指定的支付渠道在当前站点均不存在，已重置为使用全部启用渠道。`);
        } else if (matched.length < uniqueKeys.length) {
          warnings.push(`商品「${name}」有 ${uniqueKeys.length - matched.length} 个支付渠道在当前站点不存在，仅保留已存在的渠道。`);
        }
        paymentProviderInstanceKeys = matched;
      }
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
      preservePaymentProviderIds,
      paymentProviderInstanceKeys,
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

    if (replaceSkus) {
      availableCardAutoSkus.delete(slug);
    }
    if (firstDeliveryType === "CARD_AUTO") {
      let set = availableCardAutoSkus.get(slug);
      if (!set) {
        set = new Set();
        availableCardAutoSkus.set(slug, set);
      }
      for (const sku of normalizedSkus) set.add(sku.name);
    }

    recordCount(summary.products, action);
  }

  // 9. Validate & plan unused cards (dedup against ALL existing cards including SOLD/DISABLED)
  const existingCardKeys = new Set<string>();
  for (const row of allCards) {
    if (row.productSkuId === null) continue;
    const prod = existingProductById.get(row.productId);
    const sku = existingSkuById.get(row.productSkuId);
    if (prod && sku) {
      existingCardKeys.add(cardDedupKey(prod.slug, sku.name, row.content));
    }
  }

  const plannedCards: PlannedCard[] = [];
  const seenCardKeys = new Set<string>();
  let missingCardTargetCount = 0;
  let duplicateCardCount = 0;

  for (const item of pkg.data.cards ?? []) {
    const content = item.content.trim();
    if (!content) appError("MIGRATION_DATA_INVALID");
    const productSlug = slugify(item.productSlug.trim());
    const skuName = item.skuName?.trim() ?? "";
    const batchNo = optionalText(item.batchNo, 120, "MIGRATION_DATA_INVALID");

    const availableSkus = availableCardAutoSkus.get(productSlug);
    if (!productSlug || !skuName || !availableSkus?.has(skuName)) {
      missingCardTargetCount += 1;
      recordCount(summary.cards, "skip");
      continue;
    }

    const dedupKey = cardDedupKey(productSlug, skuName, content);
    if (existingCardKeys.has(dedupKey) || seenCardKeys.has(dedupKey)) {
      duplicateCardCount += 1;
      recordCount(summary.cards, "skip");
      continue;
    }

    seenCardKeys.add(dedupKey);
    plannedCards.push({ productSlug, skuName, content, batchNo });
    recordCount(summary.cards, "create");
  }

  if (missingCardTargetCount > 0) {
    warnings.push(`有 ${missingCardTargetCount} 条卡密未匹配到目标站点的本地自动发卡商品/规格，已跳过导入。`);
  }
  if (duplicateCardCount > 0) {
    warnings.push(`有 ${duplicateCardCount} 条卡密在目标站点已存在或文件内重复，已自动去重跳过。`);
  }

  // 10. Validate & plan discount codes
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

  const hasChanges = Object.values(summary).some((bucket) => bucket.create + bucket.update > 0);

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
    configPlan,
    needsDefaultCategory: needsDefaultCategory && !existingCatBySlug.has("default"),
    clearExistingFeatured,
    categories: plannedCategories,
    products: plannedProducts,
    cards: plannedCards,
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

  // 1-6. Apply configuration & credentials modules first.
  const paymentIdByInstanceKey = await applyConfigMigration(database, db, plan.configPlan, now);

  // 7. Apply categories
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

  // 8. Apply products & SKUs
  const existingProducts = await db.select({ id: productV2.id, slug: productV2.slug }).from(productV2);
  const productIdBySlug = new Map(existingProducts.map((row) => [row.slug, row.id]));

  for (const item of plan.products) {
    if (item.action === "skip") continue;
    const categoryId = categoryIdBySlug.get(item.targetCategorySlug) ?? categoryIdBySlug.get("default") ?? null;
    const mappedPaymentProviderIds = item.paymentProviderInstanceKeys
      .map((key) => paymentIdByInstanceKey.get(key))
      .filter((id): id is number => id !== undefined);
    const paymentProviderIdsJson = serializeProductPaymentProviderIds(mappedPaymentProviderIds);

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
        paymentProviderIdsJson,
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
        ...(item.preservePaymentProviderIds ? {} : { paymentProviderIdsJson }),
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

  // 9. Apply unused cards in D1-safe batches of 50 statements.
  if (plan.cards.length > 0) {
    const allSkus = await db
      .select({
        id: productSku.id,
        productId: productSku.productId,
        name: productSku.name,
        fulfillmentSource: productSku.fulfillmentSource,
        deliveryType: productSku.deliveryType,
      })
      .from(productSku);
    const skuIdByKey = new Map<string, number>();
    for (const sku of allSkus) {
      if (sku.fulfillmentSource === "LOCAL" && sku.deliveryType === "CARD_AUTO") {
        skuIdByKey.set(`${sku.productId}\0${sku.name}`, sku.id);
      }
    }

    const statement = database.prepare(
      `INSERT INTO card (productId, productSkuId, content, status, batchNo, createdAt, updatedAt)
       VALUES (?, ?, ?, 'UNUSED', ?, ?, ?)`,
    );
    const nowMs = now.getTime();
    const resolvedCards: Array<{ productId: number; productSkuId: number; content: string; batchNo: string | null }> = [];
    for (const item of plan.cards) {
      const productId = productIdBySlug.get(item.productSlug);
      if (productId === undefined) continue;
      const productSkuId = skuIdByKey.get(`${productId}\0${item.skuName}`);
      if (productSkuId === undefined) continue;
      resolvedCards.push({ productId, productSkuId, content: item.content, batchNo: item.batchNo });
    }

    const batchSize = 50;
    for (let offset = 0; offset < resolvedCards.length; offset += batchSize) {
      const slice = resolvedCards.slice(offset, offset + batchSize);
      await database.batch(
        slice.map((row) => statement.bind(row.productId, row.productSkuId, row.content, row.batchNo, nowMs, nowMs)),
      );
    }
  }

  // 10. Apply discount codes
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
