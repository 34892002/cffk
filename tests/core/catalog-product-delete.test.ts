// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { provideTelefuncContext } from "telefunc";

import { onDeleteProduct } from "../../server/catalog/admin.telefunc.ts";
import { createDrizzleDb } from "../../database/drizzle";
import { card, order, productSku, productV2, supplierBinding } from "../../database/drizzle/schema";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

async function seedSupplierProduct() {
  const context = createTestDatabase();
  const db = createDrizzleDb(context.database);
  provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });

  const now = new Date();
  const [product] = await db.insert(productV2).values({ name: "Supplier product", slug: "supplier-product", status: "DRAFT", createdAt: now, updatedAt: now }).returning();
  const [sku] = await db.insert(productSku).values({ productId: product!.id, name: "Supplier SKU", price: 100, fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", status: "INACTIVE", minBuy: 1, maxBuy: 1, createdAt: now, updatedAt: now }).returning();
  await db.insert(supplierBinding).values({ productSkuId: sku!.id, provider: "dujiao_next", normalizedApiOrigin: "https://supplier.example", protocolVersion: "1.3.1-upstream-v1", upstreamProductId: "product-1", upstreamSkuId: "sku-1", upstreamProductName: "Supplier product", upstreamSkuName: "Supplier SKU", referenceCostMinor: "10", maxCostMinor: "10", createdAt: now, updatedAt: now });

  return { context, db, product: product!, sku: sku! };
}

describe("catalog product deletion", () => {
  test("removes an imported supplier product, its SKU, and binding when nothing references them", async () => {
    const { context, db, product } = await seedSupplierProduct();
    try {
      await expect(onDeleteProduct({ id: product.id })).resolves.toEqual({ id: product.id });

      expect(await db.select().from(productV2)).toHaveLength(0);
      expect(await db.select().from(productSku)).toHaveLength(0);
      expect(await db.select().from(supplierBinding)).toHaveLength(0);
      expect(context.sqlite.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
    } finally {
      context.close();
    }
  });

  test("rejects invalid and unknown product ids", async () => {
    const { context, db, product } = await seedSupplierProduct();
    try {
      expect(await captureRejectionCode(() => onDeleteProduct({ id: 0 }))).toBe("PRODUCT_ID_INVALID");
      expect(await captureRejectionCode(() => onDeleteProduct({ id: 9999 }))).toBe("PRODUCT_NOT_FOUND");

      expect(await db.select({ id: productV2.id }).from(productV2)).toEqual([{ id: product.id }]);
    } finally {
      context.close();
    }
  });

  test("rejects deletion while stock cards still reference the product", async () => {
    const { context, db, product, sku } = await seedSupplierProduct();
    try {
      const now = new Date();
      await db.insert(card).values({ productId: product.id, productSkuId: sku.id, content: "CARD-1", createdAt: now, updatedAt: now });

      expect(await captureRejectionCode(() => onDeleteProduct({ id: product.id }))).toBe("PRODUCT_DELETE_REJECTED");
      expect(await db.select({ id: productV2.id }).from(productV2)).toEqual([{ id: product.id }]);
    } finally {
      context.close();
    }
  });

  for (const [label, status, paymentStatus] of [
    ["pending order", "PENDING", "UNPAID"],
    ["paid closed order", "CLOSED", "PAID"],
    ["delivered order", "DELIVERED", "PAID"],
  ] as const) {
    test(`rejects deletion while a ${label} references the product`, async () => {
      const { context, db, product, sku } = await seedSupplierProduct();
      try {
        const now = new Date();
        await db.insert(order).values({ orderNo: "ORDER-LIVE-1", productId: product.id, productSkuId: sku.id, productNameSnapshot: "Supplier product", unitPrice: 100, quantity: 1, amount: 100, contactType: "EMAIL", paymentProvider: "ALIPAY", deliveryTypeSnapshot: "SUPPLIER", status, paymentStatus, createdAt: now, updatedAt: now });

        expect(await captureRejectionCode(() => onDeleteProduct({ id: product.id }))).toBe("PRODUCT_DELETE_REJECTED");
        expect(await db.select({ id: productV2.id }).from(productV2)).toEqual([{ id: product.id }]);
      } finally {
        context.close();
      }
    });
  }

  test("keeps a closed unpaid order snapshot when its product is deleted", async () => {
    const { context, db, product, sku } = await seedSupplierProduct();
    try {
      const now = new Date();
      const [createdOrder] = await db.insert(order).values({ orderNo: "EXPIRED-1", productId: product.id, productSkuId: sku.id, productNameSnapshot: "Supplier product", productSkuNameSnapshot: "Supplier SKU", unitPrice: 100, quantity: 1, amount: 100, contactType: "EMAIL", paymentProvider: "ALIPAY", deliveryTypeSnapshot: "SUPPLIER", status: "CLOSED", paymentStatus: "UNPAID", deliveryStatus: "NOT_DELIVERED", createdAt: now, updatedAt: now }).returning();

      await expect(onDeleteProduct({ id: product.id })).resolves.toEqual({ id: product.id });

      expect(await db.select({ id: productV2.id }).from(productV2).where(eq(productV2.id, product.id))).toHaveLength(0);
      expect(await db.select({ productId: order.productId, productSkuId: order.productSkuId, productName: order.productNameSnapshot }).from(order).where(eq(order.id, createdOrder!.id))).toEqual([{ productId: null, productSkuId: null, productName: "Supplier product" }]);
      expect(context.sqlite.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
    } finally {
      context.close();
    }
  });
});