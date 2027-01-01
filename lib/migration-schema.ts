import { z } from "zod";
import { appError } from "@/lib/app-error";
import type { ContentTranslations } from "@/lib/content-translations";
import type { CustomFieldConfig } from "@/lib/custom-fields";
import type { WholesaleTierInput } from "@/lib/wholesale-pricing";

export const MIGRATION_FORMAT = "cffk-migration" as const;
export const MIGRATION_FORMAT_VERSION = 1 as const;
export const MAX_MIGRATION_JSON_BYTES = 10 * 1024 * 1024;
export const MIGRATION_MAX_ITEMS = {
  categories: 500,
  products: 1_000,
  skusPerProduct: 100,
  discountCodes: 1_000,
  paymentProviders: 100,
  pushChannels: 100,
  supplierAccounts: 100,
  cards: 10_000,
} as const;

export type MigrationScopeSelection = {
  siteSettings: boolean;
  templatesAndPolicies: boolean;
  categories: boolean;
  products: boolean;
  discountCodes: boolean;
  paymentProviders: boolean;
  pushChannels: boolean;
  s3Config: boolean;
  suppliers: boolean;
  cards: boolean;
};

export type MigrationConflictMode = "skip" | "overwrite";
export type LocalDeliveryType = "CARD_AUTO" | "FIXED_CARD" | "MANUAL" | "EXPRESS";
export type MigrationPaymentProviderKind = "ALIPAY" | "EPAY" | "BEPUSDT" | "STRIPE" | "HASHPAY" | "PERPAY" | "NANO";
export type MigrationPushChannelKind = "EMAIL" | "WECHAT" | "TELEGRAM";
export type MigrationPushScene = "ORDER_PAID" | "DELIVERY_SUCCESS" | "DELIVERY_FAILED" | "PAYMENT_EXCEPTION";

export type MigrationSiteSettings = {
  siteName: string;
  siteUrl: string | null;
  siteSubtitle: string | null;
  logo: string | null;
  logoIcon: string | null;
  notice: string | null;
  noticePopupEnabled: boolean;
  noticePopupAlways: boolean;
  supportContact: string | null;
  footerText: string | null;
  orderNotice: string | null;
  headCode: string | null;
  footerCode: string | null;
  translations: ContentTranslations;
  registrationEnabled: boolean;
  checkoutTurnstileEnabled: boolean;
  timezone: string;
  currency: string;
  exchangeRate: number;
};

export type MigrationEmailTemplate = {
  scene: string;
  name: string;
  subject: string;
  body: string;
  format: "text" | "html";
  variables: string[];
  translations: Record<string, { subject: string; body: string }>;
};

export type MigrationPushPolicy = {
  messageType: "NORMAL" | "ADMIN";
  scene: MigrationPushScene;
  channels: MigrationPushChannelKind[];
  isEnabled: boolean;
};

export type MigrationTemplatesAndPolicies = {
  emailTemplates: MigrationEmailTemplate[];
  pushPolicies: MigrationPushPolicy[];
};

export type MigrationPaymentProvider = {
  provider: MigrationPaymentProviderKind;
  instanceKey: string;
  name: string;
  displayName: string;
  displayNameTranslations: ContentTranslations;
  isEnabled: boolean;
  sort: number;
  config: Record<string, unknown>;
};

export type MigrationPushChannel = {
  channel: MigrationPushChannelKind;
  provider: string;
  name: string;
  isEnabled: boolean;
  config: Record<string, unknown>;
};

export type MigrationS3Config = {
  endpoint: string;
  region: string;
  bucket: string;
  pathPrefix: string;
  cacheControl: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
};

export type MigrationSupplierAccount = {
  id?: string;
  provider: "acg" | "dujiao_next";
  protocolVersion: string;
  baseUrl: string;
  name: string;
  currency: string;
  currencyDecimals: number;
  credentials: Record<string, unknown>;
  reserveBalanceMinor: string;
  lowBalanceMinor: string;
  maxOrderCostMinor: string | null;
  enabled: boolean;
};

export type MigrationSupplierSyncSettings = {
  enabled: boolean;
  intervalMs: number;
};

export type MigrationSuppliers = {
  accounts: MigrationSupplierAccount[];
  syncSettings: MigrationSupplierSyncSettings | null;
};

export type MigrationCategory = {
  name: string;
  slug: string;
  parentSlug: string | null;
  description: string | null;
  translations: ContentTranslations;
  sort: number;
  status: "ACTIVE" | "DISABLED";
  isFeatured: boolean;
};

export type MigrationProductSku = {
  name: string;
  price: string;
  originalPrice?: string | null;
  costPrice?: string | null;
  wholesaleTiers?: WholesaleTierInput[];
  status: "ACTIVE" | "INACTIVE";
  deliveryType: LocalDeliveryType;
  fixedDeliveryContent: string | null;
  physicalStock: number | null;
  minBuy: number;
  maxBuy: number;
  sort: number;
  translations: ContentTranslations;
};

export type MigrationProduct = {
  name: string;
  slug: string;
  categorySlug: string | null;
  subtitle: string | null;
  description: string;
  coverImage: string | null;
  translations: ContentTranslations;
  status: "DRAFT" | "ACTIVE" | "INACTIVE";
  showSoldCount?: boolean;
  popupNotice?: string | null;
  manualDeliveryHint: string | null;
  purchaseNote: string | null;
  sort: number;
  customFields: CustomFieldConfig[];
  paymentProviderInstanceKeys?: string[];
  skus: MigrationProductSku[];
};

export type MigrationCard = {
  productSlug: string;
  skuName: string | null;
  content: string;
  batchNo: string | null;
};

export type MigrationDiscountCode = {
  code: string;
  type: "FIXED" | "PERCENT";
  value: string;
  minAmount: string | null;
  maxUses: number | null;
  productSlugs: string[];
  expiresAt: string | null;
  isActive: boolean;
};

export type MigrationPackageData = {
  siteSettings?: MigrationSiteSettings;
  templatesAndPolicies?: MigrationTemplatesAndPolicies;
  categories?: MigrationCategory[];
  products?: MigrationProduct[];
  discountCodes?: MigrationDiscountCode[];
  paymentProviders?: MigrationPaymentProvider[];
  pushChannels?: MigrationPushChannel[];
  s3Config?: MigrationS3Config;
  suppliers?: MigrationSuppliers;
  cards?: MigrationCard[];
};

export type MigrationPackage = {
  format: typeof MIGRATION_FORMAT;
  version: typeof MIGRATION_FORMAT_VERSION;
  appVersion: string;
  exportedAt: string;
  scopes: MigrationScopeSelection;
  data: MigrationPackageData;
};

export type MigrationEntityCounts = {
  total: number;
  create: number;
  update: number;
  skip: number;
};

export type MigrationImportMeta = {
  appVersion: string;
  exportedAt: string;
  scopes: MigrationScopeSelection;
};

export type MigrationImportSummary = {
  siteSettings: MigrationEntityCounts;
  emailTemplates: MigrationEntityCounts;
  pushPolicies: MigrationEntityCounts;
  categories: MigrationEntityCounts;
  products: MigrationEntityCounts;
  discountCodes: MigrationEntityCounts;
  paymentProviders: MigrationEntityCounts;
  pushChannels: MigrationEntityCounts;
  s3Config: MigrationEntityCounts;
  supplierAccounts: MigrationEntityCounts;
  supplierSyncSettings: MigrationEntityCounts;
  cards: MigrationEntityCounts;
};

export type MigrationImportPreview = {
  meta: MigrationImportMeta;
  conflictMode: MigrationConflictMode;
  summary: MigrationImportSummary;
  warnings: string[];
  hasChanges: boolean;
};

export type MigrationImportResult = MigrationImportPreview;

export type MigrationSummary = {
  siteSettings: number;
  emailTemplates: number;
  pushPolicies: number;
  categories: number;
  products: number;
  supplierProductsExcluded: number;
  skus: number;
  discountCodes: number;
  paymentProviders: number;
  pushChannels: number;
  s3Config: number;
  supplierAccounts: number;
  supplierSyncSettings: number;
  cards: number;
};

export type MigrationExportCounts = {
  siteSettings: number;
  emailTemplates: number;
  pushPolicies: number;
  categories: number;
  products: number;
  skus: number;
  discountCodes: number;
  paymentProviders: number;
  pushChannels: number;
  s3Config: number;
  supplierAccounts: number;
  supplierSyncSettings: number;
  cards: number;
};

export type MigrationExportResult = {
  filename: string;
  json: string;
  counts: MigrationExportCounts;
  excludedSupplierProducts: number;
};

const contentTranslationsSchema = z.record(z.string(), z.record(z.string(), z.string())).optional().default({});

const siteSettingsSchema = z.object({
  siteName: z.string(),
  siteUrl: z.string().nullable().optional().default(null),
  siteSubtitle: z.string().nullable().optional().default(null),
  logo: z.string().nullable().optional().default(null),
  logoIcon: z.string().nullable().optional().default(null),
  notice: z.string().nullable().optional().default(null),
  noticePopupEnabled: z.boolean().optional().default(false),
  noticePopupAlways: z.boolean().optional().default(false),
  supportContact: z.string().nullable().optional().default(null),
  footerText: z.string().nullable().optional().default(null),
  orderNotice: z.string().nullable().optional().default(null),
  headCode: z.string().nullable().optional().default(null),
  footerCode: z.string().nullable().optional().default(null),
  translations: contentTranslationsSchema,
  registrationEnabled: z.boolean().optional().default(false),
  checkoutTurnstileEnabled: z.boolean().optional().default(false),
  timezone: z.string(),
  currency: z.string(),
  exchangeRate: z.number(),
});

const emailTemplateSchema = z.object({
  scene: z.string(),
  name: z.string(),
  subject: z.string(),
  body: z.string(),
  format: z.enum(["text", "html"]).optional().default("text"),
  variables: z.array(z.string()).optional().default([]),
  translations: z.record(z.string(), z.object({ subject: z.string(), body: z.string() })).optional().default({}),
});

const pushPolicySchema = z.object({
  messageType: z.enum(["NORMAL", "ADMIN"]),
  scene: z.enum(["ORDER_PAID", "DELIVERY_SUCCESS", "DELIVERY_FAILED", "PAYMENT_EXCEPTION"]),
  channels: z.array(z.enum(["EMAIL", "WECHAT", "TELEGRAM"])),
  isEnabled: z.boolean(),
});

const templatesAndPoliciesSchema = z.object({
  emailTemplates: z.array(emailTemplateSchema).optional().default([]),
  pushPolicies: z.array(pushPolicySchema).optional().default([]),
});

const paymentProviderSchema = z.object({
  provider: z.enum(["ALIPAY", "EPAY", "BEPUSDT", "STRIPE", "HASHPAY", "PERPAY", "NANO"]),
  instanceKey: z.string(),
  name: z.string(),
  displayName: z.string(),
  displayNameTranslations: contentTranslationsSchema,
  isEnabled: z.boolean(),
  sort: z.number(),
  config: z.record(z.string(), z.unknown()),
});

const pushChannelSchema = z.object({
  channel: z.enum(["EMAIL", "WECHAT", "TELEGRAM"]),
  provider: z.string(),
  name: z.string(),
  isEnabled: z.boolean(),
  config: z.record(z.string(), z.unknown()),
});

const s3ConfigSchema = z.object({
  endpoint: z.string(),
  region: z.string(),
  bucket: z.string(),
  pathPrefix: z.string(),
  cacheControl: z.string(),
  forcePathStyle: z.boolean(),
  accessKeyId: z.string(),
  secretAccessKey: z.string(),
});

const supplierAccountSchema = z.object({
  id: z.string().optional(),
  provider: z.enum(["acg", "dujiao_next"]),
  protocolVersion: z.string(),
  baseUrl: z.string(),
  name: z.string(),
  currency: z.string(),
  currencyDecimals: z.number(),
  credentials: z.record(z.string(), z.unknown()),
  reserveBalanceMinor: z.string(),
  lowBalanceMinor: z.string(),
  maxOrderCostMinor: z.string().nullable().optional().default(null),
  enabled: z.boolean(),
});

const supplierSyncSettingsSchema = z.object({
  enabled: z.boolean(),
  intervalMs: z.number(),
});

const suppliersSchema = z.object({
  accounts: z.array(supplierAccountSchema).optional().default([]),
  syncSettings: supplierSyncSettingsSchema.nullable().optional().default(null),
});

const categorySchema = z.object({
  name: z.string(),
  slug: z.string().optional().default(""),
  parentSlug: z.string().nullable().optional().default(null),
  description: z.string().nullable().optional().default(null),
  translations: contentTranslationsSchema,
  sort: z.number(),
  status: z.enum(["ACTIVE", "DISABLED"]),
  isFeatured: z.boolean().optional().default(false),
});

const wholesaleTierSchema = z.object({
  minQuantity: z.number(),
  price: z.string(),
});

const skuSchema = z.object({
  name: z.string(),
  price: z.string(),
  originalPrice: z.string().nullable().optional().default(null),
  costPrice: z.string().nullable().optional().default(null),
  wholesaleTiers: z.array(wholesaleTierSchema).optional().default([]),
  status: z.enum(["ACTIVE", "INACTIVE"]),
  deliveryType: z.enum(["CARD_AUTO", "FIXED_CARD", "MANUAL", "EXPRESS"]),
  fixedDeliveryContent: z.string().nullable().optional().default(null),
  physicalStock: z.number().nullable().optional().default(null),
  minBuy: z.number(),
  maxBuy: z.number(),
  sort: z.number(),
  translations: contentTranslationsSchema,
});

const productSchema = z.object({
  name: z.string(),
  slug: z.string().optional().default(""),
  categorySlug: z.string().nullable().optional().default(null),
  subtitle: z.string().nullable().optional().default(null),
  description: z.string(),
  coverImage: z.string().nullable().optional().default(null),
  translations: contentTranslationsSchema,
  status: z.enum(["DRAFT", "ACTIVE", "INACTIVE"]),
  showSoldCount: z.boolean().optional().default(true),
  popupNotice: z.string().nullable().optional().default(null),
  manualDeliveryHint: z.string().nullable().optional().default(null),
  purchaseNote: z.string().nullable().optional().default(null),
  sort: z.number(),
  customFields: z.array(z.unknown()).optional().default([]),
  paymentProviderInstanceKeys: z.array(z.string()).optional(),
  skus: z.array(skuSchema),
});

const cardSchema = z.object({
  productSlug: z.string(),
  skuName: z.string().nullable().optional().default(null),
  content: z.string(),
  batchNo: z.string().nullable().optional().default(null),
});

const discountCodeSchema = z.object({
  code: z.string(),
  type: z.enum(["FIXED", "PERCENT"]),
  value: z.string(),
  minAmount: z.string().nullable().optional().default(null),
  maxUses: z.number().nullable().optional().default(null),
  productSlugs: z.array(z.string()).optional().default([]),
  expiresAt: z.string().nullable().optional().default(null),
  isActive: z.boolean(),
});

const scopesSchema = z.object({
  siteSettings: z.boolean().optional().default(false),
  templatesAndPolicies: z.boolean().optional().default(false),
  categories: z.boolean().optional().default(false),
  products: z.boolean().optional().default(false),
  discountCodes: z.boolean().optional().default(false),
  paymentProviders: z.boolean().optional().default(false),
  pushChannels: z.boolean().optional().default(false),
  s3Config: z.boolean().optional().default(false),
  suppliers: z.boolean().optional().default(false),
  cards: z.boolean().optional().default(false),
});

const packageSchema = z.object({
  format: z.literal(MIGRATION_FORMAT),
  version: z.literal(MIGRATION_FORMAT_VERSION),
  appVersion: z.string().optional().default("unknown"),
  exportedAt: z.string().optional().default(""),
  scopes: scopesSchema.optional().default({
    siteSettings: false,
    templatesAndPolicies: false,
    categories: false,
    products: false,
    discountCodes: false,
    paymentProviders: false,
    pushChannels: false,
    s3Config: false,
    suppliers: false,
    cards: false,
  }),
  data: z.object({
    siteSettings: siteSettingsSchema.optional(),
    templatesAndPolicies: templatesAndPoliciesSchema.optional(),
    categories: z.array(categorySchema).optional(),
    products: z.array(productSchema).optional(),
    discountCodes: z.array(discountCodeSchema).optional(),
    paymentProviders: z.array(paymentProviderSchema).optional(),
    pushChannels: z.array(pushChannelSchema).optional(),
    s3Config: s3ConfigSchema.optional(),
    suppliers: suppliersSchema.optional(),
    cards: z.array(cardSchema).optional(),
  }),
});

export function parseMigrationJsonText(rawJson: string): MigrationPackage {
  if (typeof rawJson !== "string") appError("MIGRATION_JSON_INVALID");
  if (new TextEncoder().encode(rawJson).byteLength > MAX_MIGRATION_JSON_BYTES) {
    appError("MIGRATION_FILE_TOO_LARGE");
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawJson);
  } catch {
    appError("MIGRATION_JSON_INVALID");
  }

  if (!parsedRaw || typeof parsedRaw !== "object" || Array.isArray(parsedRaw)) {
    appError("MIGRATION_FORMAT_UNSUPPORTED");
  }

  const root = parsedRaw as Record<string, unknown>;
  if (root.format !== MIGRATION_FORMAT || root.version !== MIGRATION_FORMAT_VERSION) {
    appError("MIGRATION_FORMAT_UNSUPPORTED");
  }

  const result = packageSchema.safeParse(parsedRaw);
  if (!result.success) appError("MIGRATION_DATA_INVALID");

  const data = result.data.data;
  if (data.categories && data.categories.length > MIGRATION_MAX_ITEMS.categories) appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
  if (data.products) {
    if (data.products.length > MIGRATION_MAX_ITEMS.products) appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
    for (const product of data.products) {
      if (product.skus.length > MIGRATION_MAX_ITEMS.skusPerProduct) appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
    }
  }
  if (data.discountCodes && data.discountCodes.length > MIGRATION_MAX_ITEMS.discountCodes) appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
  if (data.paymentProviders && data.paymentProviders.length > MIGRATION_MAX_ITEMS.paymentProviders) appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
  if (data.pushChannels && data.pushChannels.length > MIGRATION_MAX_ITEMS.pushChannels) appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
  if (data.suppliers?.accounts && data.suppliers.accounts.length > MIGRATION_MAX_ITEMS.supplierAccounts) appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
  if (data.cards && data.cards.length > MIGRATION_MAX_ITEMS.cards) appError("MIGRATION_CARD_LIMIT_EXCEEDED");

  const hasData = Boolean(
    data.siteSettings
    || (data.templatesAndPolicies && (data.templatesAndPolicies.emailTemplates.length > 0 || data.templatesAndPolicies.pushPolicies.length > 0))
    || (data.categories && data.categories.length > 0)
    || (data.products && data.products.length > 0)
    || (data.discountCodes && data.discountCodes.length > 0)
    || (data.paymentProviders && data.paymentProviders.length > 0)
    || (data.pushChannels && data.pushChannels.length > 0)
    || data.s3Config
    || (data.suppliers && (data.suppliers.accounts.length > 0 || data.suppliers.syncSettings !== null))
    || (data.cards && data.cards.length > 0),
  );
  if (!hasData) appError("MIGRATION_EMPTY_PAYLOAD");

  const rawScopes = result.data.scopes;
  const normalizedScopes: MigrationScopeSelection = {
    siteSettings: rawScopes.siteSettings || Boolean(data.siteSettings),
    templatesAndPolicies: rawScopes.templatesAndPolicies || Boolean(data.templatesAndPolicies && (data.templatesAndPolicies.emailTemplates.length || data.templatesAndPolicies.pushPolicies.length)),
    categories: rawScopes.categories || Boolean(data.categories?.length),
    products: rawScopes.products || Boolean(data.products?.length),
    discountCodes: rawScopes.discountCodes || Boolean(data.discountCodes?.length),
    paymentProviders: rawScopes.paymentProviders || Boolean(data.paymentProviders?.length),
    pushChannels: rawScopes.pushChannels || Boolean(data.pushChannels?.length),
    s3Config: rawScopes.s3Config || Boolean(data.s3Config),
    suppliers: rawScopes.suppliers || Boolean(data.suppliers && (data.suppliers.accounts.length || data.suppliers.syncSettings)),
    cards: rawScopes.cards || Boolean(data.cards?.length),
  };

  return {
    format: result.data.format,
    version: result.data.version,
    appVersion: result.data.appVersion,
    exportedAt: result.data.exportedAt,
    scopes: normalizedScopes,
    data: {
      ...(data.siteSettings !== undefined ? { siteSettings: data.siteSettings } : {}),
      ...(data.templatesAndPolicies !== undefined ? { templatesAndPolicies: data.templatesAndPolicies } : {}),
      ...(data.categories !== undefined ? { categories: data.categories } : {}),
      ...(data.products !== undefined ? { products: data.products as MigrationProduct[] } : {}),
      ...(data.discountCodes !== undefined ? { discountCodes: data.discountCodes } : {}),
      ...(data.paymentProviders !== undefined ? { paymentProviders: data.paymentProviders } : {}),
      ...(data.pushChannels !== undefined ? { pushChannels: data.pushChannels } : {}),
      ...(data.s3Config !== undefined ? { s3Config: data.s3Config } : {}),
      ...(data.suppliers !== undefined ? { suppliers: data.suppliers } : {}),
      ...(data.cards !== undefined ? { cards: data.cards } : {}),
    },
  };
}
