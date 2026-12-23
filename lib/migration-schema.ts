import { z } from "zod";
import { appError } from "@/lib/app-error";
import type { ContentTranslations } from "@/lib/content-translations";
import type { CustomFieldConfig } from "@/lib/custom-fields";
import type { WholesaleTierInput } from "@/lib/wholesale-pricing";

export const MIGRATION_FORMAT = "cffk-catalog-migration" as const;
export const MIGRATION_FORMAT_VERSION = 1 as const;
export const MAX_MIGRATION_JSON_BYTES = 5 * 1024 * 1024;
export const MIGRATION_MAX_ITEMS = {
  categories: 500,
  products: 1_000,
  skusPerProduct: 100,
  discountCodes: 1_000,
} as const;

export type MigrationScopeSelection = {
  categories: boolean;
  products: boolean;
  discountCodes: boolean;
};

export type MigrationConflictMode = "skip" | "overwrite";
export type LocalDeliveryType = "CARD_AUTO" | "FIXED_CARD" | "MANUAL" | "EXPRESS";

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
  skus: MigrationProductSku[];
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

export type CatalogMigrationPackage = {
  format: typeof MIGRATION_FORMAT;
  version: typeof MIGRATION_FORMAT_VERSION;
  appVersion: string;
  exportedAt: string;
  scopes: MigrationScopeSelection;
  data: {
    categories?: MigrationCategory[];
    products?: MigrationProduct[];
    discountCodes?: MigrationDiscountCode[];
  };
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

export type MigrationImportPreview = {
  meta: MigrationImportMeta;
  conflictMode: MigrationConflictMode;
  summary: {
    categories: MigrationEntityCounts;
    products: MigrationEntityCounts;
    discountCodes: MigrationEntityCounts;
  };
  warnings: string[];
  hasChanges: boolean;
};

export type MigrationImportResult = MigrationImportPreview;

export type MigrationSummary = {
  categories: number;
  products: number;
  supplierProductsExcluded: number;
  skus: number;
  discountCodes: number;
};

export type MigrationExportResult = {
  filename: string;
  json: string;
  counts: {
    categories: number;
    products: number;
    skus: number;
    discountCodes: number;
  };
  excludedSupplierProducts: number;
};

const contentTranslationsSchema = z.record(z.string(), z.record(z.string(), z.string())).optional().default({});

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
  skus: z.array(skuSchema),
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

const packageSchema = z.object({
  format: z.literal(MIGRATION_FORMAT),
  version: z.literal(MIGRATION_FORMAT_VERSION),
  appVersion: z.string().optional().default("unknown"),
  exportedAt: z.string().optional().default(""),
  scopes: z.object({
    categories: z.boolean().optional().default(false),
    products: z.boolean().optional().default(false),
    discountCodes: z.boolean().optional().default(false),
  }).optional().default({ categories: false, products: false, discountCodes: false }),
  data: z.object({
    categories: z.array(categorySchema).optional(),
    products: z.array(productSchema).optional(),
    discountCodes: z.array(discountCodeSchema).optional(),
  }),
});

export function parseMigrationJsonText(rawJson: string): CatalogMigrationPackage {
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

  const { categories, products, discountCodes } = result.data.data;
  if (categories && categories.length > MIGRATION_MAX_ITEMS.categories) {
    appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
  }
  if (products) {
    if (products.length > MIGRATION_MAX_ITEMS.products) {
      appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
    }
    for (const product of products) {
      if (product.skus.length > MIGRATION_MAX_ITEMS.skusPerProduct) {
        appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
      }
    }
  }
  if (discountCodes && discountCodes.length > MIGRATION_MAX_ITEMS.discountCodes) {
    appError("MIGRATION_ITEM_LIMIT_EXCEEDED");
  }

  const totalItems = (categories?.length ?? 0) + (products?.length ?? 0) + (discountCodes?.length ?? 0);
  if (totalItems === 0) appError("MIGRATION_EMPTY_PAYLOAD");

  const normalizedScopes: MigrationScopeSelection = {
    categories: result.data.scopes.categories || Boolean(categories?.length),
    products: result.data.scopes.products || Boolean(products?.length),
    discountCodes: result.data.scopes.discountCodes || Boolean(discountCodes?.length),
  };

  return {
    format: result.data.format,
    version: result.data.version,
    appVersion: result.data.appVersion,
    exportedAt: result.data.exportedAt,
    scopes: normalizedScopes,
    data: {
      ...(categories !== undefined ? { categories } : {}),
      ...(products !== undefined ? { products: products as MigrationProduct[] } : {}),
      ...(discountCodes !== undefined ? { discountCodes } : {}),
    },
  };
}
