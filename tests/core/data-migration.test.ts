// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";

import { MAX_MIGRATION_JSON_BYTES, MIGRATION_FORMAT, MIGRATION_FORMAT_VERSION } from "../../lib/migration-schema.ts";
import {
  onExportMigrationData,
  onGetMigrationSummary,
  onImportMigrationData,
  onPreviewMigrationImport,
} from "../../server/migration/admin.telefunc.ts";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { seedProduct } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

function setAdminContext(database: D1Database) {
  provideTelefuncContext({ env: { DB: database }, user: { id: "root" }, isAdmin: true });
}

describe("data migration authorization boundary", () => {
  test("rejects guest and non-admin callers on all endpoints", async () => {
    const context = createTestDatabase();
    try {
      const sampleJson = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.0.0",
        exportedAt: new Date().toISOString(),
        scopes: { categories: true, products: false, discountCodes: false },
        data: { categories: [{ name: "Cat", slug: "cat", parentSlug: null, description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false }] },
      });

      provideTelefuncContext({ env: { DB: context.database }, user: null, isAdmin: false });
      expect(await captureRejectionCode(() => onGetMigrationSummary())).toBe("AUTH_REQUIRED");
      expect(await captureRejectionCode(() => onExportMigrationData({ categories: true, products: false, discountCodes: false }))).toBe("AUTH_REQUIRED");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: sampleJson, conflictMode: "skip" }))).toBe("AUTH_REQUIRED");
      expect(await captureRejectionCode(() => onImportMigrationData({ json: sampleJson, conflictMode: "skip" }))).toBe("AUTH_REQUIRED");

      provideTelefuncContext({ env: { DB: context.database }, user: { id: "user-1" }, isAdmin: false });
      expect(await captureRejectionCode(() => onGetMigrationSummary())).toBe("ADMIN_ACCESS_REQUIRED");
      expect(await captureRejectionCode(() => onExportMigrationData({ categories: true, products: false, discountCodes: false }))).toBe("ADMIN_ACCESS_REQUIRED");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: sampleJson, conflictMode: "skip" }))).toBe("ADMIN_ACCESS_REQUIRED");
      expect(await captureRejectionCode(() => onImportMigrationData({ json: sampleJson, conflictMode: "skip" }))).toBe("ADMIN_ACCESS_REQUIRED");

      setAdminContext(context.database);
      expect(await onGetMigrationSummary()).toEqual({
        categories: 0,
        products: 0,
        supplierProductsExcluded: 0,
        skus: 0,
        discountCodes: 0,
      });
    } finally {
      context.close();
    }
  });
});

describe("data migration summary and export", () => {
  test("validates scope selection and empty export", async () => {
    const context = createTestDatabase();
    try {
      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onExportMigrationData({ categories: false, products: false, discountCodes: false }))).toBe("MIGRATION_SCOPE_REQUIRED");
      expect(await captureRejectionCode(() => onExportMigrationData({ categories: true, products: true, discountCodes: true }))).toBe("MIGRATION_NOTHING_TO_EXPORT");
    } finally {
      context.close();
    }
  });

  test("excludes default category and supplier products and exports only selected scopes", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('默认分类', 'default', 'ACTIVE', 0, ?, ?)").run(now, now);
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, isFeatured, createdAt, updatedAt) VALUES ('游戏', 'games', 'ACTIVE', 1, 1, ?, ?)").run(now, now);
      const gamesCat = context.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number };

      const local = seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "local-item",
        name: "本地商品",
        description: "<p>详情</p>",
        paymentProviderIdsJson: "[1,2]",
        sku: { name: "月卡", price: 1990, deliveryType: "FIXED_CARD", fixedDeliveryContent: "KEY-1" },
      });
      seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "supplier-item",
        name: "供应商商品",
        description: "<p>上游</p>",
        sku: { name: "上游规格", price: 500, fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", fixedDeliveryContent: null },
      });
      context.sqlite.query(
        "INSERT INTO discountCode (code, type, value, minAmount, maxUses, usedCount, reservedCount, productIds, isActive, createdAt, updatedAt) VALUES ('SAVE10', 'FIXED', 500, 1000, 50, 9, 2, ?, 1, ?, ?)",
      ).run(String(local.productId), now, now);

      setAdminContext(context.database);
      expect(await onGetMigrationSummary()).toEqual({
        categories: 1,
        products: 1,
        supplierProductsExcluded: 1,
        skus: 1,
        discountCodes: 1,
      });

      const catOnly = await onExportMigrationData({ categories: true, products: false, discountCodes: false });
      const catPkg = JSON.parse(catOnly.json);
      expect(Object.keys(catPkg.data)).toEqual(["categories"]);
      expect(catPkg.data.categories).toHaveLength(1);
      expect(catPkg.data.categories[0].slug).toBe("games");

      const prodOnly = await onExportMigrationData({ categories: false, products: true, discountCodes: false });
      expect(prodOnly.excludedSupplierProducts).toBe(1);
      const prodPkg = JSON.parse(prodOnly.json);
      expect(Object.keys(prodPkg.data)).toEqual(["products"]);
      expect(prodPkg.data.products).toHaveLength(1);
      expect(prodPkg.data.products[0].slug).toBe("local-item");
      expect(prodPkg.data.products[0].paymentProviderIdsJson).toBeUndefined();
      expect(prodPkg.data.products[0].skus[0].price).toBe("19.90");

      const discountOnly = await onExportMigrationData({ categories: false, products: false, discountCodes: true });
      const discountPkg = JSON.parse(discountOnly.json);
      expect(Object.keys(discountPkg.data)).toEqual(["discountCodes"]);
      expect(discountPkg.data.discountCodes[0]).toMatchObject({
        code: "SAVE10",
        type: "FIXED",
        value: "5.00",
        minAmount: "10.00",
        maxUses: 50,
        productSlugs: ["local-item"],
        isActive: true,
      });
      expect(discountPkg.data.discountCodes[0].usedCount).toBeUndefined();
      expect(discountPkg.data.discountCodes[0].reservedCount).toBeUndefined();
    } finally {
      context.close();
    }
  });
});

describe("data migration round-trip import", () => {
  test("exports from source DB and imports cleanly into empty target DB with remapped IDs and sanitized HTML", async () => {
    const source = createTestDatabase();
    const target = createTestDatabase();
    try {
      const now = Date.now();
      source.sqlite.query(
        "INSERT INTO category (name, slug, parentId, description, translationsJson, sort, status, isFeatured, createdAt, updatedAt) VALUES ('游戏', 'games', NULL, '游戏分类', ?, 1, 'ACTIVE', 1, ?, ?)",
      ).run(JSON.stringify({ "en-US": { name: "Games" } }), now, now);
      const parent = source.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number };
      source.sqlite.query(
        "INSERT INTO category (name, slug, parentId, description, sort, status, isFeatured, createdAt, updatedAt) VALUES ('原神', 'genshin', ?, '原神子分类', 0, 'ACTIVE', 0, ?, ?)",
      ).run(parent.id, now, now);
      const child = source.sqlite.query("SELECT id FROM category WHERE slug = 'genshin'").get() as { id: number };

      const customFieldsJson = JSON.stringify([{ id: "uid", type: "text", label: "游戏 UID", required: true }]);
      source.sqlite.query(
        `INSERT INTO product_v2 (categoryId, name, slug, subtitle, description, translationsJson, status, sort, customFieldsJson, paymentProviderIdsJson, createdAt, updatedAt)
         VALUES (?, '月卡充值', 'welkin-moon', '秒发', '<p>安全</p><script>alert(1)</script>', ?, 'ACTIVE', 1, ?, '[99]', ?, ?)`,
      ).run(child.id, JSON.stringify({ "en-US": { name: "Welkin", description: "<p>Safe</p><script>bad()</script>" } }), customFieldsJson, now, now);
      const product = source.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'welkin-moon'").get() as { id: number };
      source.sqlite.query(
        "INSERT INTO productSku (productId, name, price, status, fulfillmentSource, deliveryType, fixedDeliveryContent, minBuy, maxBuy, sort, translationsJson, createdAt, updatedAt) VALUES (?, '30天', 3000, 'ACTIVE', 'LOCAL', 'FIXED_CARD', 'CDK-30', 1, 1, 0, ?, ?, ?)",
      ).run(product.id, JSON.stringify({ "en-US": { name: "30 Days" } }), now, now);
      source.sqlite.query(
        "INSERT INTO productSku (productId, name, price, status, fulfillmentSource, deliveryType, fixedDeliveryContent, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, '90天', 8800, 'ACTIVE', 'LOCAL', 'FIXED_CARD', 'CDK-90', 1, 1, 1, ?, ?)",
      ).run(product.id, now, now);
      source.sqlite.query(
        "INSERT INTO discountCode (code, type, value, minAmount, maxUses, usedCount, reservedCount, productIds, expiresAt, isActive, createdAt, updatedAt) VALUES ('WELKIN10', 'PERCENT', 10, 2000, 100, 12, 3, ?, ?, 1, ?, ?)",
      ).run(String(product.id), now + 86_400_000, now, now);

      setAdminContext(source.database);
      const exported = await onExportMigrationData({ categories: true, products: true, discountCodes: true });

      setAdminContext(target.database);
      const preview = await onPreviewMigrationImport({ json: exported.json, conflictMode: "skip" });
      expect(preview.hasChanges).toBe(true);
      expect(preview.summary).toEqual({
        categories: { total: 2, create: 2, update: 0, skip: 0 },
        products: { total: 1, create: 1, update: 0, skip: 0 },
        discountCodes: { total: 1, create: 1, update: 0, skip: 0 },
      });
      // Preview must not write to the target database.
      expect((target.sqlite.query("SELECT COUNT(*) AS n FROM category").get() as { n: number }).n).toBe(0);

      const imported = await onImportMigrationData({ json: exported.json, conflictMode: "skip" });
      expect(imported.summary).toEqual(preview.summary);

      const targetParent = target.sqlite.query("SELECT * FROM category WHERE slug = 'games'").get() as Record<string, unknown>;
      const targetChild = target.sqlite.query("SELECT * FROM category WHERE slug = 'genshin'").get() as Record<string, unknown>;
      expect(targetParent.isFeatured).toBe(1);
      expect(JSON.parse(String(targetParent.translationsJson))).toEqual({ "en-US": { name: "Games" } });
      expect(targetChild.parentId).toBe(targetParent.id);

      const targetProduct = target.sqlite.query("SELECT * FROM product_v2 WHERE slug = 'welkin-moon'").get() as Record<string, unknown>;
      expect(targetProduct.categoryId).toBe(targetChild.id);
      expect(targetProduct.description).toBe("<p>安全</p>");
      expect(JSON.parse(String(targetProduct.translationsJson))).toEqual({ "en-US": { name: "Welkin", description: "<p>Safe</p>" } });
      expect(JSON.parse(String(targetProduct.customFieldsJson))).toEqual([{ id: "uid", type: "text", label: "游戏 UID", required: true }]);
      expect(targetProduct.paymentProviderIdsJson).toBeNull();

      const targetSkus = target.sqlite.query("SELECT name, price, translationsJson FROM productSku WHERE productId = ? ORDER BY sort").all(targetProduct.id) as Array<{ name: string; price: number; translationsJson: string | null }>;
      expect(targetSkus.map((s) => ({ name: s.name, price: s.price }))).toEqual([
        { name: "30天", price: 3000 },
        { name: "90天", price: 8800 },
      ]);
      expect(JSON.parse(String(targetSkus[0]!.translationsJson))).toEqual({ "en-US": { name: "30 Days" } });

      const targetDiscount = target.sqlite.query("SELECT * FROM discountCode WHERE code = 'WELKIN10'").get() as Record<string, unknown>;
      expect(targetDiscount.productIds).toBe(String(targetProduct.id));
      expect(targetDiscount.minAmount).toBe(2000);
      expect(targetDiscount.usedCount).toBe(0);
      expect(targetDiscount.reservedCount).toBe(0);
    } finally {
      source.close();
      target.close();
    }
  });
});

describe("data migration conflict modes and safety guards", () => {
  test("skip preserves existing rows while overwrite updates safely without breaking FKs or supplier products", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('旧分类', 'games', 'ACTIVE', 0, ?, ?)").run(now, now);
      const gamesCat = context.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number };

      const existingLocal = seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "local-keep",
        name: "旧商品名",
        description: "<p>旧详情</p>",
        paymentProviderIdsJson: "[5,6]",
        sku: { name: "标准版", price: 1000, deliveryType: "CARD_AUTO", fixedDeliveryContent: null },
      });
      context.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, createdAt, updatedAt) VALUES (?, ?, 'C-1', 'UNUSED', ?, ?)").run(existingLocal.productId, existingLocal.skuId, now, now);

      const existingMismatch = seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "type-mismatch",
        name: "发货冲突商品",
        description: "<p>已有卡密</p>",
        sku: { name: "卡密", price: 1000, deliveryType: "CARD_AUTO", fixedDeliveryContent: null },
      });
      context.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, createdAt, updatedAt) VALUES (?, ?, 'C-2', 'UNUSED', ?, ?)").run(existingMismatch.productId, existingMismatch.skuId, now, now);

      seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "supplier-guard",
        name: "供应商商品",
        description: "<p>供应商</p>",
        sku: { name: "上游", price: 500, fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", fixedDeliveryContent: null },
      });

      context.sqlite.query(
        "INSERT INTO discountCode (code, type, value, usedCount, reservedCount, productIds, isActive, createdAt, updatedAt) VALUES ('KEEP5', 'FIXED', 200, 7, 1, ?, 1, ?, ?)",
      ).run(String(existingLocal.productId), now, now);

      const payload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date(now).toISOString(),
        scopes: { categories: true, products: true, discountCodes: true },
        data: {
          categories: [{ name: "新分类名", slug: "games", parentSlug: null, description: "新说明", translations: {}, sort: 2, status: "ACTIVE", isFeatured: false }],
          products: [
            {
              name: "新商品名",
              slug: "local-keep",
              categorySlug: "games",
              subtitle: null,
              description: "<p>新详情</p>",
              coverImage: null,
              translations: {},
              status: "ACTIVE",
              manualDeliveryHint: null,
              purchaseNote: null,
              sort: 0,
              customFields: [],
              skus: [
                { name: "标准版", price: "25.00", status: "ACTIVE", deliveryType: "CARD_AUTO", fixedDeliveryContent: null, physicalStock: null, minBuy: 1, maxBuy: 5, sort: 0, translations: {} },
                { name: "高级版", price: "50.00", status: "ACTIVE", deliveryType: "CARD_AUTO", fixedDeliveryContent: null, physicalStock: null, minBuy: 1, maxBuy: 5, sort: 1, translations: {} },
              ],
            },
            {
              name: "尝试改发货方式",
              slug: "type-mismatch",
              categorySlug: "games",
              subtitle: null,
              description: "<p>改为固定卡</p>",
              coverImage: null,
              translations: {},
              status: "ACTIVE",
              manualDeliveryHint: null,
              purchaseNote: null,
              sort: 1,
              customFields: [],
              skus: [{ name: "卡密", price: "10.00", status: "ACTIVE", deliveryType: "FIXED_CARD", fixedDeliveryContent: "X", physicalStock: null, minBuy: 1, maxBuy: 1, sort: 0, translations: {} }],
            },
            {
              name: "尝试覆盖供应商",
              slug: "supplier-guard",
              categorySlug: "games",
              subtitle: null,
              description: "<p>覆盖</p>",
              coverImage: null,
              translations: {},
              status: "ACTIVE",
              manualDeliveryHint: null,
              purchaseNote: null,
              sort: 2,
              customFields: [],
              skus: [{ name: "本地", price: "10.00", status: "ACTIVE", deliveryType: "FIXED_CARD", fixedDeliveryContent: "Y", physicalStock: null, minBuy: 1, maxBuy: 1, sort: 0, translations: {} }],
            },
          ],
          discountCodes: [
            { code: "KEEP5", type: "FIXED", value: "8.00", minAmount: null, maxUses: 100, productSlugs: ["local-keep"], expiresAt: null, isActive: true },
          ],
        },
      });

      setAdminContext(context.database);
      const skipResult = await onImportMigrationData({ json: payload, conflictMode: "skip" });
      expect(skipResult.hasChanges).toBe(false);
      expect(skipResult.summary.categories.skip).toBe(1);
      expect(skipResult.summary.products.skip).toBe(3);
      expect(skipResult.summary.discountCodes.skip).toBe(1);

      const overwriteResult = await onImportMigrationData({ json: payload, conflictMode: "overwrite" });
      expect(overwriteResult.summary.categories).toEqual({ total: 1, create: 0, update: 1, skip: 0 });
      expect(overwriteResult.summary.products).toEqual({ total: 3, create: 0, update: 1, skip: 2 });
      expect(overwriteResult.summary.discountCodes).toEqual({ total: 1, create: 0, update: 1, skip: 0 });
      expect(overwriteResult.warnings.length).toBeGreaterThanOrEqual(2);

      const updatedCat = context.sqlite.query("SELECT name FROM category WHERE slug = 'games'").get() as { name: string };
      expect(updatedCat.name).toBe("新分类名");

      const updatedProduct = context.sqlite.query("SELECT name, paymentProviderIdsJson FROM product_v2 WHERE slug = 'local-keep'").get() as { name: string; paymentProviderIdsJson: string | null };
      expect(updatedProduct.name).toBe("新商品名");
      expect(updatedProduct.paymentProviderIdsJson).toBe("[5,6]");

      const preservedSku = context.sqlite.query("SELECT id, price FROM productSku WHERE id = ?").get(existingLocal.skuId) as { id: number; price: number };
      expect(preservedSku).toEqual({ id: existingLocal.skuId, price: 2500 });
      const cardRow = context.sqlite.query("SELECT productSkuId FROM card WHERE content = 'C-1'").get() as { productSkuId: number };
      expect(cardRow.productSkuId).toBe(existingLocal.skuId);

      const updatedDiscount = context.sqlite.query("SELECT value, usedCount, reservedCount FROM discountCode WHERE code = 'KEEP5'").get() as { value: number; usedCount: number; reservedCount: number };
      expect(updatedDiscount).toEqual({ value: 800, usedCount: 7, reservedCount: 1 });
    } finally {
      context.close();
    }
  });

  test("handles missing category fallback, unpublishable draft downgrade, orphan discount skip, and invalid payloads", async () => {
    const context = createTestDatabase();
    try {
      setAdminContext(context.database);

      const edgePayload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date().toISOString(),
        scopes: { categories: false, products: true, discountCodes: true },
        data: {
          products: [{
            name: "待补充固定卡",
            slug: "needs-content",
            categorySlug: "missing-cat",
            subtitle: null,
            description: "<p>详情</p>",
            coverImage: null,
            translations: {},
            status: "ACTIVE",
            manualDeliveryHint: null,
            purchaseNote: null,
            sort: 0,
            customFields: [],
            skus: [{ name: "默认", price: "9.90", status: "ACTIVE", deliveryType: "FIXED_CARD", fixedDeliveryContent: null, physicalStock: null, minBuy: 1, maxBuy: 1, sort: 0, translations: {} }],
          }],
          discountCodes: [{
            code: "ORPHAN1",
            type: "PERCENT",
            value: "15",
            minAmount: null,
            maxUses: null,
            productSlugs: ["non-existent-product"],
            expiresAt: null,
            isActive: true,
          }],
        },
      });

      const imported = await onImportMigrationData({ json: edgePayload, conflictMode: "skip" });
      expect(imported.summary.products).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(imported.summary.discountCodes).toEqual({ total: 1, create: 0, update: 0, skip: 1 });
      expect(imported.warnings.length).toBeGreaterThanOrEqual(3);

      const defaultCat = context.sqlite.query("SELECT id FROM category WHERE slug = 'default'").get() as { id: number } | null;
      expect(defaultCat).not.toBeNull();
      const prod = context.sqlite.query("SELECT categoryId, status FROM product_v2 WHERE slug = 'needs-content'").get() as { categoryId: number; status: string };
      expect(prod).toEqual({ categoryId: defaultCat!.id, status: "DRAFT" });
      expect(context.sqlite.query("SELECT id FROM discountCode WHERE code = 'ORPHAN1'").get()).toBeNull();

      // Malformed / unsupported / oversized / duplicate / invalid hierarchy cases.
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: "{bad json", conflictMode: "skip" }))).toBe("MIGRATION_JSON_INVALID");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: JSON.stringify({ format: "other", version: 1, data: {} }), conflictMode: "skip" }))).toBe("MIGRATION_FORMAT_UNSUPPORTED");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: "a".repeat(MAX_MIGRATION_JSON_BYTES + 1), conflictMode: "skip" }))).toBe("MIGRATION_FILE_TOO_LARGE");

      const dupPayload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date().toISOString(),
        scopes: { categories: true, products: false, discountCodes: false },
        data: {
          categories: [
            { name: "A", slug: "dup", parentSlug: null, description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
            { name: "B", slug: "dup", parentSlug: null, description: null, translations: {}, sort: 1, status: "ACTIVE", isFeatured: false },
          ],
        },
      });
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: dupPayload, conflictMode: "skip" }))).toBe("MIGRATION_DUPLICATE_KEY");

      const deepCatPayload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date().toISOString(),
        scopes: { categories: true, products: false, discountCodes: false },
        data: {
          categories: [
            { name: "一级", slug: "l1", parentSlug: null, description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
            { name: "二级", slug: "l2", parentSlug: "l1", description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
            { name: "三级", slug: "l3", parentSlug: "l2", description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
          ],
        },
      });
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: deepCatPayload, conflictMode: "skip" }))).toBe("MIGRATION_CATEGORY_HIERARCHY_INVALID");

      const childOfDefaultPayload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date().toISOString(),
        scopes: { categories: true, products: false, discountCodes: false },
        data: {
          categories: [
            { name: "挂默认", slug: "under-default", parentSlug: "default", description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
          ],
        },
      });
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: childOfDefaultPayload, conflictMode: "skip" }))).toBe("MIGRATION_CATEGORY_HIERARCHY_INVALID");
    } finally {
      context.close();
    }
  });
});
