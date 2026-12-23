// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, expect, test } from "bun:test";
import { hashPassword } from "better-auth/crypto";
import { provideTelefuncContext } from "telefunc";

import { AppError } from "../../lib/app-error.ts";
import { MIGRATION_FORMAT, MIGRATION_FORMAT_VERSION } from "../../lib/migration-schema.ts";
import {
  MAX_WHOLESALE_TIERS,
  normalizeWholesaleTiersInput,
  parseWholesaleTiers,
  resolveMatchedWholesaleTier,
  resolveSkuOrderPricing,
} from "../../lib/wholesale-pricing.ts";
import {
  onGetCatalogAdminData,
  onGetProductAdminDetail,
  onSaveProduct,
  onSaveProductSku,
  onSaveSupplierProductPresentation,
} from "../../server/catalog/admin.telefunc.ts";
import { sanitizeProductPopupNotice } from "../../server/catalog/product-description.ts";
import { getPublicCatalog, getPublicProductDetail } from "../../server/catalog/public.ts";
import { maskDiscountError, previewDiscount } from "../../server/discount/service.ts";
import { onExportMigrationData, onImportMigrationData } from "../../server/migration/admin.telefunc.ts";
import { createOrder } from "../../server/order/service.ts";
import {
  extractRichTextPlainText,
  hasVisibleRichTextContent,
} from "@/pages/@adminPath/catalog/products/product-form";
import { invalidateSiteSettings } from "../../server/site/public-settings.ts";
import { captureErrorCode, captureRejectionCode } from "../helpers/assertions.ts";
import { seedProduct, seedSiteSettings } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

function createContext() {
  const ctx = createTestDatabase();
  databases.push(ctx);
  seedSiteSettings(ctx.sqlite, { siteName: "Merch Shop", currency: "CNY", exchangeRate: 1 });
  invalidateSiteSettings(ctx.database);
  const now = Date.now();
  ctx.sqlite
    .query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('分类', 'cat', 'ACTIVE', 0, ?, ?)")
    .run(now, now);
  const category = ctx.sqlite.query("SELECT id FROM category WHERE slug = 'cat'").get() as { id: number };
  provideTelefuncContext({ env: { DB: ctx.database }, user: { id: "root" }, isAdmin: true });
  return { ...ctx, categoryId: category.id };
}

function insertOrder(
  sqlite: ReturnType<typeof createTestDatabase>["sqlite"],
  input: { orderNo: string; productId: number; skuId: number; quantity: number; paymentStatus: string; status: string },
) {
  const now = Date.now();
  sqlite
    .query(
      `INSERT INTO \`order\` (orderNo, productId, productSkuId, productNameSnapshot, unitPrice, quantity, amount, currency, exchangeRate, baseAmount, contactType, contactValue, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, physicalStockReserved, status, paymentStatus, deliveryStatus, createdAt, updatedAt)
       VALUES (?, ?, ?, 'Snap', 100, ?, ?, 'CNY', 1, ?, 'EMAIL', 'buyer@example.com', 'ALIPAY', 'LOCAL', 'MANUAL', 0, ?, ?, 'NOT_DELIVERED', ?, ?)`,
    )
    .run(
      input.orderNo,
      input.productId,
      input.skuId,
      input.quantity,
      input.quantity * 100,
      input.quantity * 100,
      input.status,
      input.paymentStatus,
      now,
      now,
    );
}

describe("sold count", () => {
  test("aggregates paid quantity across all SKUs, ignores unpaid/closed, defaults to 0, and respects showSoldCount", async () => {
    const ctx = createContext();
    const { productId, skuId: sku1 } = seedProduct(ctx.sqlite, {
      categoryId: ctx.categoryId,
      slug: "sold-local",
      name: "本地商品",
      description: "<p>详情</p>",
      sku: { name: "基础版", price: 300, deliveryType: "MANUAL", physicalStock: 50, fixedDeliveryContent: null, maxBuy: 50 },
    });
    const now = Date.now();
    ctx.sqlite
      .query("INSERT INTO productSku (productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, '豪华版', 500, 'ACTIVE', 'LOCAL', 'MANUAL', 50, 1, 50, 1, ?, ?)")
      .run(productId, now, now);
    const sku2 = (ctx.sqlite.query("SELECT id FROM productSku WHERE productId = ? AND name = '豪华版'").get(productId) as { id: number }).id;

    // Default 0 before any paid orders
    expect((await getPublicCatalog(ctx.database)).products[0]?.soldCount).toBe(0);
    expect((await getPublicProductDetail(ctx.database, "sold-local"))?.soldCount).toBe(0);

    // Paid orders across both SKUs count; unpaid/closed/failed-unpaid do not
    insertOrder(ctx.sqlite, { orderNo: "ORD-1", productId, skuId: sku1, quantity: 3, paymentStatus: "PAID", status: "PAID" });
    insertOrder(ctx.sqlite, { orderNo: "ORD-2", productId, skuId: sku2, quantity: 7, paymentStatus: "PAID", status: "DELIVERED" });
    insertOrder(ctx.sqlite, { orderNo: "ORD-3", productId, skuId: sku1, quantity: 9, paymentStatus: "UNPAID", status: "PENDING" });
    insertOrder(ctx.sqlite, { orderNo: "ORD-4", productId, skuId: sku1, quantity: 4, paymentStatus: "UNPAID", status: "CLOSED" });
    insertOrder(ctx.sqlite, { orderNo: "ORD-5", productId, skuId: sku1, quantity: 2, paymentStatus: "FAILED", status: "FAILED" });

    expect((await getPublicCatalog(ctx.database)).products[0]?.soldCount).toBe(10);
    expect((await getPublicProductDetail(ctx.database, "sold-local"))?.soldCount).toBe(10);

    // Hide sold count
    ctx.sqlite.query("UPDATE product_v2 SET showSoldCount = 0 WHERE id = ?").run(productId);
    expect((await getPublicCatalog(ctx.database)).products[0]?.soldCount).toBeNull();
    expect((await getPublicProductDetail(ctx.database, "sold-local"))?.soldCount).toBeNull();
  });

  test("never exposes soldCount, originalPrice, or wholesaleTiers for supplier products", async () => {
    const ctx = createContext();
    const { productId, skuId } = seedProduct(ctx.sqlite, {
      categoryId: ctx.categoryId,
      slug: "supplier-only",
      name: "供应商商品",
      description: "<p>上游</p>",
      sku: { name: "上游规格", price: 1000, fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", fixedDeliveryContent: null },
    });
    // Even if DB rows manually contain values, public endpoints exclude them for supplier products
    ctx.sqlite.query("UPDATE product_v2 SET showSoldCount = 1 WHERE id = ?").run(productId);
    ctx.sqlite
      .query("UPDATE productSku SET originalPrice = 2000, costPrice = 500, wholesalePricingJson = ? WHERE id = ?")
      .run(JSON.stringify([{ minQuantity: 2, price: 800 }]), skuId);
    insertOrder(ctx.sqlite, { orderNo: "ORD-SUP-1", productId, skuId, quantity: 5, paymentStatus: "PAID", status: "DELIVERED" });

    const catalogItem = (await getPublicCatalog(ctx.database)).products[0]!;
    expect(catalogItem.soldCount).toBeNull();
    expect(catalogItem.originalPrice).toBeNull();
    expect(catalogItem.originalPriceMinor).toBeNull();
    expect("costPrice" in catalogItem).toBe(false);

    const detail = (await getPublicProductDetail(ctx.database, "supplier-only"))!;
    expect(detail.soldCount).toBeNull();
    expect(detail.originalPrice).toBeNull();
    expect(detail.skus[0]?.wholesaleTiers).toEqual([]);
    expect(detail.skus[0]?.originalPrice).toBeNull();
    expect("costPrice" in detail.skus[0]!).toBe(false);

    const adminList = await onGetCatalogAdminData();
    const adminItem = adminList.items.find((item) => item.id === productId)!;
    expect(adminItem.originalPrice).toBeNull();
    expect(adminItem.costPrice).toBeNull();
  });
});

describe("original price and cost price", () => {
  test("persists in admin, converts originalPrice by currency, and never exposes costPrice publicly", async () => {
    const ctx = createContext();
    const saved = await onSaveProduct({
      categoryId: ctx.categoryId,
      name: "价格测试商品",
      slug: "price-test",
      description: "<p>详情</p>",
      status: "ACTIVE",
      sort: 0,
      deliveryType: "MANUAL",
      showSoldCount: true,
      skus: [
        {
          name: "标准版",
          price: "10.00",
          originalPrice: "20.00",
          costPrice: "3.50",
          wholesaleTiers: [{ minQuantity: 10, price: "6.00" }],
          status: "ACTIVE",
          deliveryType: "MANUAL",
          physicalStock: 100,
          minBuy: 1,
          maxBuy: 50,
          sort: 0,
        },
      ],
    });

    const adminList = await onGetCatalogAdminData();
    expect(adminList.items.find((item) => item.id === saved.id)).toMatchObject({
      price: "10.00",
      originalPrice: "20.00",
      costPrice: "3.50",
    });

    const adminDetail = await onGetProductAdminDetail({ id: saved.id });
    expect(adminDetail.skus[0]).toMatchObject({
      price: "10.00",
      originalPrice: "20.00",
      costPrice: "3.50",
      wholesaleTiers: [{ minQuantity: 10, price: "6.00" }],
    });

    // Switch store currency to USD (1 CNY = 0.15 USD)
    seedSiteSettings(ctx.sqlite, { siteName: "Merch Shop", currency: "USD", exchangeRate: 0.15 });
    invalidateSiteSettings(ctx.database);
    const catalog = await getPublicCatalog(ctx.database);
    const catalogItem = catalog.products.find((item) => item.id === saved.id)!;
    expect(catalogItem.priceMinor).toBe(150);
    expect(catalogItem.originalPriceMinor).toBe(300);
    expect(catalogItem.originalPrice).toBe("$3.00");
    expect(JSON.stringify(catalog)).not.toContain("costPrice");

    const detail = (await getPublicProductDetail(ctx.database, "price-test"))!;
    expect(detail.exchangeRate).toBe(0.15);
    expect(detail.skus[0]?.originalPriceMinor).toBe(300);
    expect(detail.skus[0]?.originalPrice).toBe("$3.00");
    expect(detail.skus[0]?.wholesaleTiers).toEqual([
      { minQuantity: 10, price: "$0.90", priceMinor: 90, basePriceMinor: 600 },
    ]);
    expect(JSON.stringify(detail)).not.toContain("costPrice");

    // Validation rejects invalid originalPrice / negative costPrice
    const existingSkuId = adminDetail.skus[0]!.id;
    expect(
      await captureRejectionCode(() =>
        onSaveProductSku({
          id: existingSkuId,
          productId: saved.id,
          name: "标准版",
          price: "10.00",
          originalPrice: "0",
          costPrice: "3.50",
          status: "ACTIVE",
          deliveryType: "MANUAL",
          physicalStock: 100,
          minBuy: 1,
          maxBuy: 50,
          sort: 0,
        }),
      ),
    ).toBe("PRODUCT_ORIGINAL_PRICE_INVALID");

    expect(
      await captureRejectionCode(() =>
        onSaveProductSku({
          id: existingSkuId,
          productId: saved.id,
          name: "标准版",
          price: "10.00",
          originalPrice: "20.00",
          costPrice: "-1",
          status: "ACTIVE",
          deliveryType: "MANUAL",
          physicalStock: 100,
          minBuy: 1,
          maxBuy: 50,
          sort: 0,
        }),
      ),
    ).toBe("PRODUCT_COST_PRICE_INVALID");
  });
});

describe("wholesale pricing and discount non-stacking", () => {
  test("validates structural rules while allowing admin discretion on maxBuy and price comparisons", () => {
    expect(
      normalizeWholesaleTiersInput([
        { minQuantity: 50, price: "0.80" },
        { minQuantity: 10, price: "1.00" },
        { minQuantity: 5, price: "5.00" }, // Allowed even if >= basePrice
      ]),
    ).toEqual([
      { minQuantity: 5, price: 500 },
      { minQuantity: 10, price: 100 },
      { minQuantity: 50, price: 80 },
    ]);

    expect(captureErrorCode(() => normalizeWholesaleTiersInput([{ minQuantity: 1, price: "1.00" }]))).toBe("PRODUCT_WHOLESALE_PRICING_INVALID");
    expect(captureErrorCode(() => normalizeWholesaleTiersInput([{ minQuantity: 2.5, price: "1.00" }]))).toBe("PRODUCT_WHOLESALE_PRICING_INVALID");
    expect(captureErrorCode(() => normalizeWholesaleTiersInput([{ minQuantity: 10, price: "1.00" }, { minQuantity: 10, price: "0.90" }]))).toBe("PRODUCT_WHOLESALE_QUANTITY_DUPLICATE");
    expect(captureErrorCode(() => normalizeWholesaleTiersInput([{ minQuantity: 10, price: "0" }]))).toBe("PRODUCT_WHOLESALE_PRICE_INVALID");
    expect(
      captureErrorCode(() =>
        normalizeWholesaleTiersInput(Array.from({ length: MAX_WHOLESALE_TIERS + 1 }, (_, i) => ({ minQuantity: i + 2, price: "1.00" }))),
      ),
    ).toBe("PRODUCT_WHOLESALE_PRICING_LIMIT_EXCEEDED");

    const parsed = parseWholesaleTiers(JSON.stringify([{ minQuantity: 10, price: 100 }, { minQuantity: 1, price: 50 }, { minQuantity: 10, price: 90 }]));
    expect(parsed).toEqual([{ minQuantity: 10, price: 100 }]);
    expect(resolveMatchedWholesaleTier(parsed, 9)).toBeNull();
    expect(resolveMatchedWholesaleTier(parsed, 10)).toEqual({ minQuantity: 10, price: 100 });
    expect(resolveSkuOrderPricing(300, parsed, 10)).toEqual({
      appliedTier: { minQuantity: 10, price: 100 },
      isWholesale: true,
      baseUnitPriceMinor: 100,
      baseSubtotalMinor: 1000,
    });
  });

  test("applies highest matched tier in CNY and USD, blocks stacking with coupons, and clears tiers for FIXED_CARD", async () => {
    const ctx = createContext();
    const saved = await onSaveProduct({
      categoryId: ctx.categoryId,
      name: "批发测试",
      slug: "wholesale-test",
      description: "<p>详情</p>",
      status: "ACTIVE",
      sort: 0,
      deliveryType: "MANUAL",
      skus: [
        {
          name: "单卡",
          price: "3.00",
          wholesaleTiers: [
            { minQuantity: 10, price: "1.00" },
            { minQuantity: 50, price: "0.80" },
            { minQuantity: 200, price: "0.50" }, // Allowed even though > maxBuy (100)
          ],
          status: "ACTIVE",
          deliveryType: "MANUAL",
          physicalStock: 500,
          minBuy: 1,
          maxBuy: 100,
          sort: 0,
        },
      ],
    });
    const detail = await onGetProductAdminDetail({ id: saved.id });
    const skuId = detail.skus[0]!.id;
    const now = Date.now();
    ctx.sqlite
      .query("INSERT INTO discountCode (code, type, value, usedCount, reservedCount, isActive, createdAt, updatedAt) VALUES ('SAVE1', 'FIXED', 100, 0, 0, 1, ?, ?)")
      .run(now, now);

    // Quantity 9 -> regular price ¥3.00, coupon allowed
    const preview9 = await previewDiscount(ctx.database, { productId: saved.id, productSkuId: skuId, quantity: 9, discountCode: "SAVE1" });
    expect(preview9.originalAmount).toBe("¥27.00");
    expect(preview9.finalAmount).toBe("¥26.00");

    // Quantity 10 -> wholesale ¥1.00, coupon rejected
    expect(
      await captureRejectionCode(() => previewDiscount(ctx.database, { productId: saved.id, productSkuId: skuId, quantity: 10, discountCode: "SAVE1" })),
    ).toBe("DISCOUNT_CODE_NOT_STACKABLE_WITH_WHOLESALE");
    expect(
      captureErrorCode(() => maskDiscountError(new AppError("DISCOUNT_CODE_NOT_STACKABLE_WITH_WHOLESALE"))),
    ).toBe("DISCOUNT_CODE_NOT_STACKABLE_WITH_WHOLESALE");
    expect(
      await captureRejectionCode(() =>
        createOrder(ctx.database, {
          productId: saved.id,
          productSkuId: skuId,
          quantity: 10,
          paymentProvider: "ALIPAY",
          contactType: "EMAIL",
          contactValue: "buyer@example.com",
          discountCode: "SAVE1",
        }, null),
      ),
    ).toBe("DISCOUNT_CODE_NOT_STACKABLE_WITH_WHOLESALE");

    // Order in CNY at qty 10 -> ¥10.00
    const cnyOrder = await createOrder(ctx.database, {
      productId: saved.id,
      productSkuId: skuId,
      quantity: 10,
      paymentProvider: "ALIPAY",
      contactType: "EMAIL",
      contactValue: "buyer@example.com",
    }, null);
    expect(cnyOrder.amount).toBe(1000);
    expect(cnyOrder.baseAmount).toBe(1000);

    // Order in USD at qty 50 -> 50 * 80 = 4000 CNY cents * 0.15 = 600 USD cents
    seedSiteSettings(ctx.sqlite, { siteName: "Merch Shop", currency: "USD", exchangeRate: 0.15 });
    invalidateSiteSettings(ctx.database);
    const usdOrder = await createOrder(ctx.database, {
      productId: saved.id,
      productSkuId: skuId,
      quantity: 50,
      paymentProvider: "ALIPAY",
      contactType: "EMAIL",
      contactValue: "buyer@example.com",
    }, null);
    expect(usdOrder.amount).toBe(600);
    const usdRow = ctx.sqlite.query("SELECT unitPrice, amount, currency FROM `order` WHERE id = ?").get(usdOrder.id);
    expect(usdRow).toEqual({ unitPrice: 12, amount: 600, currency: "USD" });

    // FIXED_CARD clears wholesale tiers on save
    const fixedProduct = await onSaveProduct({
      categoryId: ctx.categoryId,
      name: "固定商品",
      slug: "fixed-no-wholesale",
      description: "<p>详情</p>",
      status: "ACTIVE",
      sort: 0,
      deliveryType: "FIXED_CARD",
      skus: [
        {
          name: "默认",
          price: "10.00",
          wholesaleTiers: [{ minQuantity: 5, price: "5.00" }],
          status: "ACTIVE",
          deliveryType: "FIXED_CARD",
          fixedDeliveryContent: "KEY-1",
          physicalStock: null,
          minBuy: 1,
          maxBuy: 1,
          sort: 0,
        },
      ],
    });
    const fixedDetail = await onGetProductAdminDetail({ id: fixedProduct.id });
    expect(fixedDetail.skus[0]?.wholesaleTiers).toEqual([]);
  });
});

describe("product popup notice", () => {
  test("sanitizes HTML, normalizes visually empty editor markup to null, and falls back across locales", async () => {
    expect(sanitizeProductPopupNotice("")).toBeNull();
    expect(sanitizeProductPopupNotice("   ")).toBeNull();
    expect(sanitizeProductPopupNotice("<p></p>")).toBeNull();
    expect(sanitizeProductPopupNotice("<p><br></p>")).toBeNull();
    expect(sanitizeProductPopupNotice("<p>&nbsp; </p>")).toBeNull();
    expect(sanitizeProductPopupNotice("<script>alert(1)</script>")).toBeNull();
    expect(sanitizeProductPopupNotice('<p><img src="https://example.com/a.png" alt="ok"></p>')).toContain("<img");
    expect(sanitizeProductPopupNotice('<p>注意</p><img src="x" onerror="alert(1)">')).toBe("<p>注意</p>");

    const ctx = createContext();
    const saved = await onSaveProduct({
      categoryId: ctx.categoryId,
      name: "公告商品",
      slug: "popup-local",
      description: "<p>详情</p>",
      popupNotice: '<p>重要提醒</p><script>alert(1)</script>',
      status: "ACTIVE",
      sort: 0,
      deliveryType: "FIXED_CARD",
      translations: {
        "en-US": { popupNotice: "<p>Important notice</p>" },
        "zh-TW": { popupNotice: "<p><br></p>" },
      },
      skus: [
        {
          name: "默认",
          price: "10.00",
          status: "ACTIVE",
          deliveryType: "FIXED_CARD",
          fixedDeliveryContent: "KEY",
          physicalStock: null,
          minBuy: 1,
          maxBuy: 1,
          sort: 0,
        },
      ],
    });
    expect(saved.popupNotice).toBe("<p>重要提醒</p>");

    const detail = (await getPublicProductDetail(ctx.database, "popup-local"))!;
    expect(detail.popupNotice).toEqual({
      "zh-CN": "<p>重要提醒</p>",
      "zh-TW": "<p>重要提醒</p>",
      "en-US": "<p>Important notice</p>",
    });
  });

  test("supports popupNotice on supplier products without changing supplier restrictions", async () => {
    const ctx = createContext();
    const { productId, skuId } = seedProduct(ctx.sqlite, {
      categoryId: ctx.categoryId,
      slug: "supplier-popup",
      name: "供应商公告商品",
      description: "<p>上游</p>",
      sku: { name: "上游规格", price: 1000, fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", fixedDeliveryContent: null },
    });

    await onSaveSupplierProductPresentation({
      id: productId,
      categoryId: ctx.categoryId,
      name: "供应商公告商品",
      slug: "supplier-popup",
      description: "<p>上游</p>",
      popupNotice: '<p>供应商强提醒</p><script>bad()</script>',
      status: "DRAFT",
      sort: 0,
      translations: { "en-US": { popupNotice: "<p>Supplier notice</p>" } },
      skus: [{ id: skuId, name: "上游规格", price: "10.00", status: "ACTIVE", sort: 0 }],
    });
    ctx.sqlite.query("UPDATE product_v2 SET status = 'ACTIVE' WHERE id = ?").run(productId);

    const detail = (await getPublicProductDetail(ctx.database, "supplier-popup"))!;
    expect(detail.popupNotice).toEqual({
      "zh-CN": "<p>供应商强提醒</p>",
      "zh-TW": "<p>供应商强提醒</p>",
      "en-US": "<p>Supplier notice</p>",
    });
    expect(detail.soldCount).toBeNull();
    expect(detail.skus[0]?.wholesaleTiers).toEqual([]);
  });

  test("extracts plain text and detects visible rich-text content for editor summaries", () => {
    for (const empty of ["", null, undefined, "<p></p>", "<p><br></p>", "<p>&nbsp; </p>"]) {
      expect(hasVisibleRichTextContent(empty)).toBe(false);
      expect(extractRichTextPlainText(empty)).toBe("");
    }

    expect(hasVisibleRichTextContent('<p><img src="/media/proxy/a.png"></p>')).toBe(true);
    expect(extractRichTextPlainText('<p><img src="/media/proxy/a.png"></p>')).toBe("");

    const html = "<p>请先阅读 &amp; 确认</p><p>第二行 &lt;提示&gt;</p>";
    expect(hasVisibleRichTextContent(html)).toBe(true);
    expect(extractRichTextPlainText(html)).toBe("请先阅读 & 确认 第二行 <提示>");
  });
});

describe("migration compatibility for new merchandising fields", () => {
  test("exports and imports new fields and accepts legacy v1 JSON lacking them", async () => {
    const source = createContext();
    const target = createTestDatabase();
    databases.push(target);

    await onSaveProduct({
      categoryId: source.categoryId,
      name: "迁移测试",
      slug: "merch-migrate",
      description: "<p>详情</p>",
      popupNotice: "<p>弹窗提醒</p>",
      showSoldCount: false,
      status: "ACTIVE",
      sort: 0,
      deliveryType: "MANUAL",
      translations: { "en-US": { popupNotice: "<p>Popup</p>" } },
      skus: [
        {
          name: "标准",
          price: "10.00",
          originalPrice: "18.00",
          costPrice: "4.25",
          wholesaleTiers: [{ minQuantity: 10, price: "6.50" }],
          status: "ACTIVE",
          deliveryType: "MANUAL",
          physicalStock: 20,
          minBuy: 1,
          maxBuy: 50,
          sort: 0,
        },
      ],
    });

    const now = Date.now();
    const password = "AdminPassword!123";
    const passwordHash = await hashPassword(password);
    source.sqlite.query(
      "INSERT OR IGNORE INTO user (id, name, email, emailVerified, twoFactorEnabled, createdAt, updatedAt) VALUES ('root', 'Root', 'root@example.com', 1, 0, ?, ?)",
    ).run(now, now);
    source.sqlite.query(
      "INSERT OR REPLACE INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('acc-root', 'root', 'credential', 'root', ?, ?, ?)",
    ).run(passwordHash, now, now);

    provideTelefuncContext({ env: { DB: source.database }, user: { id: "root" }, isAdmin: true });
    const exported = await onExportMigrationData({
      scopes: {
        siteSettings: false,
        templatesAndPolicies: false,
        categories: true,
        products: true,
        discountCodes: false,
        paymentProviders: false,
        pushChannels: false,
        s3Config: false,
        suppliers: false,
        cards: false,
      },
      password,
    });

    provideTelefuncContext({ env: { DB: target.database }, user: { id: "root" }, isAdmin: true });
    await onImportMigrationData({ json: exported.json, conflictMode: "skip" });

    const importedProduct = target.sqlite.query("SELECT showSoldCount, popupNotice FROM product_v2 WHERE slug = 'merch-migrate'").get();
    expect(importedProduct).toEqual({ showSoldCount: 0, popupNotice: "<p>弹窗提醒</p>" });
    const importedSku = target.sqlite.query("SELECT originalPrice, costPrice, wholesalePricingJson FROM productSku LIMIT 1").get() as Record<string, unknown>;
    expect(importedSku.originalPrice).toBe(1800);
    expect(importedSku.costPrice).toBe(425);
    expect(JSON.parse(String(importedSku.wholesalePricingJson))).toEqual([{ minQuantity: 10, price: 650 }]);

    // Legacy v1 JSON without any of the new fields still imports cleanly with defaults
    const legacyJson = JSON.stringify({
      format: MIGRATION_FORMAT,
      version: MIGRATION_FORMAT_VERSION,
      appVersion: "1.0.0",
      exportedAt: new Date().toISOString(),
      scopes: { categories: false, products: true, discountCodes: false },
      data: {
        products: [
          {
            name: "旧包商品",
            slug: "legacy-pkg-product",
            categorySlug: null,
            subtitle: null,
            description: "<p>旧详情</p>",
            coverImage: null,
            translations: {},
            status: "DRAFT",
            manualDeliveryHint: null,
            purchaseNote: null,
            sort: 0,
            customFields: [],
            skus: [
              {
                name: "默认",
                price: "9.90",
                status: "ACTIVE",
                deliveryType: "MANUAL",
                fixedDeliveryContent: null,
                physicalStock: 10,
                minBuy: 1,
                maxBuy: 5,
                sort: 0,
                translations: {},
              },
            ],
          },
        ],
      },
    });
    await onImportMigrationData({ json: legacyJson, conflictMode: "skip" });
    const legacyProduct = target.sqlite.query("SELECT showSoldCount, popupNotice FROM product_v2 WHERE slug = 'legacy-pkg-product'").get();
    expect(legacyProduct).toEqual({ showSoldCount: 1, popupNotice: null });
    const legacySku = target.sqlite.query("SELECT originalPrice, costPrice, wholesalePricingJson FROM productSku WHERE name = '默认'").get();
    expect(legacySku).toEqual({ originalPrice: null, costPrice: null, wholesalePricingJson: null });
  });
});
