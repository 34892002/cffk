// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import type { Database } from "bun:sqlite";

export type SiteSettingSeed = {
  siteName?: string;
  siteUrl?: string | null;
  registrationEnabled?: boolean;
  timezone?: string;
  currency?: string;
  exchangeRate?: number;
  checkoutTurnstileEnabled?: boolean;
};

/**
 * Inserts (or replaces) the single site settings row every storefront test
 * depends on. Defaults mirror the production seed so callers only pass the
 * fields their scenario actually cares about.
 */
export function seedSiteSettings(sqlite: Database, overrides: SiteSettingSeed = {}) {
  const now = Date.now();
  const values = {
    siteName: "Shop",
    siteUrl: null as string | null,
    registrationEnabled: false,
    timezone: "Asia/Shanghai",
    currency: "CNY",
    exchangeRate: 1,
    checkoutTurnstileEnabled: false,
    ...overrides,
  };

  sqlite
    .query(
      `INSERT INTO siteSetting (id, siteName, siteUrl, registrationEnabled, timezone, currency, exchangeRate, checkoutTurnstileEnabled, createdAt, updatedAt)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         siteName = excluded.siteName,
         siteUrl = excluded.siteUrl,
         registrationEnabled = excluded.registrationEnabled,
         timezone = excluded.timezone,
         currency = excluded.currency,
         exchangeRate = excluded.exchangeRate,
         checkoutTurnstileEnabled = excluded.checkoutTurnstileEnabled,
         updatedAt = excluded.updatedAt`,
    )
    .run(
      values.siteName,
      values.siteUrl,
      values.registrationEnabled ? 1 : 0,
      values.timezone,
      values.currency,
      values.exchangeRate,
      values.checkoutTurnstileEnabled ? 1 : 0,
      now,
      now,
    );
}

export type SkuSeed = {
  id?: number;
  name?: string;
  price?: number;
  status?: string;
  fulfillmentSource?: string;
  deliveryType?: string;
  fixedDeliveryContent?: string | null;
  physicalStock?: number | null;
  minBuy?: number;
  maxBuy?: number;
  sort?: number;
  translationsJson?: string | null;
};

export type ProductSeed = {
  productId?: number;
  name?: string;
  slug: string;
  categoryId?: number | null;
  status?: string;
  sort?: number;
  subtitle?: string | null;
  description?: string | null;
  translationsJson?: string | null;
  paymentProviderIdsJson?: string | null;
  sku?: SkuSeed;
};

/**
 * Creates one local product with an optional fixed-card SKU, returning the ids
 * that most storefront tests need to build orders.
 */
export function seedProduct(sqlite: Database, input: ProductSeed) {
  const now = Date.now();
  const name = input.name ?? input.slug;
  const status = input.status ?? "ACTIVE";
  const sort = input.sort ?? 0;
  const categoryId = input.categoryId ?? null;
  const subtitle = input.subtitle ?? null;
  const description = input.description ?? null;
  const translationsJson = input.translationsJson ?? null;
  const paymentProviderIdsJson = input.paymentProviderIdsJson ?? null;

  if (input.productId === undefined) {
    sqlite
      .query(
        `INSERT INTO product_v2 (categoryId, name, slug, subtitle, description, status, sort, translationsJson, paymentProviderIdsJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(categoryId, name, input.slug, subtitle, description, status, sort, translationsJson, paymentProviderIdsJson, now, now);
  } else {
    sqlite
      .query(
        `INSERT INTO product_v2 (id, categoryId, name, slug, subtitle, description, status, sort, translationsJson, paymentProviderIdsJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.productId, categoryId, name, input.slug, subtitle, description, status, sort, translationsJson, paymentProviderIdsJson, now, now);
  }

  const productId = input.productId ?? (sqlite.query("SELECT id FROM product_v2 WHERE slug = ?").get(input.slug) as { id: number }).id;

  const sku = input.sku ?? {};
  const skuValues = {
    id: sku.id,
    name: sku.name ?? "Default",
    price: sku.price ?? 100,
    status: sku.status ?? "ACTIVE",
    fulfillmentSource: sku.fulfillmentSource ?? "LOCAL",
    deliveryType: sku.deliveryType ?? "FIXED_CARD",
    fixedDeliveryContent: sku.fixedDeliveryContent === undefined ? "LICENSE" : sku.fixedDeliveryContent,
    physicalStock: sku.physicalStock ?? null,
    minBuy: sku.minBuy ?? 1,
    maxBuy: sku.maxBuy ?? 1,
    sort: sku.sort ?? 0,
    translationsJson: sku.translationsJson ?? null,
  };

  if (skuValues.id === undefined) {
    sqlite
      .query(
        `INSERT INTO productSku (productId, name, price, status, fulfillmentSource, deliveryType, fixedDeliveryContent, physicalStock, minBuy, maxBuy, sort, translationsJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(productId, skuValues.name, skuValues.price, skuValues.status, skuValues.fulfillmentSource, skuValues.deliveryType, skuValues.fixedDeliveryContent, skuValues.physicalStock, skuValues.minBuy, skuValues.maxBuy, skuValues.sort, skuValues.translationsJson, now, now);
  } else {
    sqlite
      .query(
        `INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, fixedDeliveryContent, physicalStock, minBuy, maxBuy, sort, translationsJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(skuValues.id, productId, skuValues.name, skuValues.price, skuValues.status, skuValues.fulfillmentSource, skuValues.deliveryType, skuValues.fixedDeliveryContent, skuValues.physicalStock, skuValues.minBuy, skuValues.maxBuy, skuValues.sort, skuValues.translationsJson, now, now);
  }

  const skuId = skuValues.id ?? (sqlite.query("SELECT id FROM productSku WHERE productId = ? ORDER BY id LIMIT 1").get(productId) as { id: number }).id;
  return { productId, skuId };
}