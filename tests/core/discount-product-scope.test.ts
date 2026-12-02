import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, test } from "bun:test";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import type { Database } from "bun:sqlite";
import { previewDiscount } from "../../server/discount/service";
import { createOrder } from "../../server/order/service.ts";
import { invalidateSiteSettings } from "../../server/site/public-settings";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { seedProduct, seedSiteSettings } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  invalidateSiteSettings();
  while (databases.length) databases.pop()!.close();
});

/**
 * Product 1 owns SKU 10; product 2 owns SKU 1. The SKU id deliberately equals
 * another product's id so the old "compare SKU id with productIds" bug shows up.
 */
function seed(sqlite: Database) {
  const now = Date.now();
  seedSiteSettings(sqlite);
  seedProduct(sqlite, { productId: 1, name: "Product One", slug: "product-one", sku: { id: 10, name: "P1 SKU", price: 1000, fixedDeliveryContent: "CODE-P1" } });
  seedProduct(sqlite, { productId: 2, name: "Product Two", slug: "product-two", sku: { id: 1, name: "P2 SKU", price: 1000, fixedDeliveryContent: "CODE-P2" } });
  sqlite.query("INSERT INTO discountCode (code, type, value, productIds, isActive, usedCount, reservedCount, createdAt, updatedAt) VALUES ('P1', 'FIXED', 100, '1', 1, 0, 0, ?, ?)").run(now, now);
}

function orderInput(productId: number, productSkuId: number) {
  return { productId, productSkuId, quantity: 1, paymentProvider: "ALIPAY" as const, contactType: "EMAIL" as const, contactValue: "buyer@example.com", discountCode: "P1" };
}

describe("discount product scope", () => {
  test("applies a product-scoped coupon to its product even when the SKU id differs", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite);
    invalidateSiteSettings();

    const preview = await previewDiscount(context.database, { productId: 1, productSkuId: 10, quantity: 1, discountCode: "P1" });
    assert.equal(preview.code, "P1");
    assert.ok(preview.finalAmount.includes("9.00"), preview.finalAmount);

    const created = await createOrder(context.database, orderInput(1, 10), null);
    assert.equal(created.originalAmount, 1000);
    assert.equal(created.discountAmount, 100);
  });

  test("rejects a product-scoped coupon for another product whose SKU id matches the scope", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite);
    invalidateSiteSettings();

    assert.equal(
      await captureRejectionCode(() => previewDiscount(context.database, { productId: 2, productSkuId: 1, quantity: 1, discountCode: "P1" })),
      "DISCOUNT_CODE_PRODUCT_NOT_ALLOWED",
    );
    assert.equal(
      await captureRejectionCode(() => createOrder(context.database, orderInput(2, 1), null)),
      "DISCOUNT_CODE_PRODUCT_NOT_ALLOWED",
    );
  });
});