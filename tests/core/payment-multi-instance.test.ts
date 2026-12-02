// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";

import { getEnabledPaymentProviders } from "../../server/payment/config.ts";
import { PaymentFlowService } from "../../server/payment/flow-service.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

function alipayConfig() {
  return {
    schemaVersion: 1,
    modes: ["web"],
    baseUrl: "https://openapi.alipay.com",
    appId: "app",
    sellerId: "seller",
    privateKey: "private",
    alipayPublicKey: "public",
    notifyUrl: "https://shop.example.com/api/payments/alipay/notify",
    returnUrl: "https://shop.example.com/payment-result",
  };
}

function fixture() {
  const context = createTestDatabase();
  const now = Date.now();
  context.sqlite.query("INSERT INTO siteSetting (id, siteName, siteUrl, registrationEnabled, timezone, createdAt, updatedAt) VALUES (1, 'Shop', 'https://shop.example.com', 0, 'Asia/Shanghai', ?, ?)").run(now, now);
  context.sqlite.query("INSERT INTO paymentProvider (provider, instanceKey, name, displayName, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('ALIPAY', 'alipay_a', '支付宝-账号A', '支付宝-免手续费', 1, 10, ?, ?, ?)").run(JSON.stringify(alipayConfig()), now, now);
  const first = context.sqlite.query("SELECT id FROM paymentProvider WHERE instanceKey = 'alipay_a'").get() as { id: number };
  context.sqlite.query("INSERT INTO paymentProvider (provider, instanceKey, name, displayName, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('ALIPAY', 'alipay_b', '支付宝-账号B', '支付宝-企业B', 1, 20, ?, ?, ?)").run(JSON.stringify(alipayConfig()), now, now);
  const second = context.sqlite.query("SELECT id FROM paymentProvider WHERE instanceKey = 'alipay_b'").get() as { id: number };
  context.sqlite.query("INSERT INTO product_v2 (name, slug, status, sort, paymentProviderIdsJson, createdAt, updatedAt) VALUES ('Product', 'product', 'ACTIVE', 0, ?, ?, ?)").run(JSON.stringify([first.id]), now, now);
  const product = context.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'product'").get() as { id: number };
  context.sqlite.query("INSERT INTO productSku (productId, name, price, status, deliveryType, fixedDeliveryContent, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, 'Default', 100, 'ACTIVE', 'FIXED_CARD', 'LICENSE-1', 1, 1, 0, ?, ?)").run(product.id, now, now);
  const sku = context.sqlite.query("SELECT id FROM productSku WHERE productId = ?").get(product.id) as { id: number };
  context.sqlite.query("INSERT INTO discountCode (code, type, value, usedCount, reservedCount, isActive, createdAt, updatedAt) VALUES ('FREE', 'FIXED', 100, 0, 0, 1, ?, ?)").run(now, now);
  return { context, firstId: first.id, secondId: second.id, productId: product.id, skuId: sku.id };
}

describe("multi-instance payment channels", () => {
  test("lists every enabled instance and enforces the product whitelist", async () => {
    const { context, firstId, secondId, productId, skuId } = fixture();
    try {
      expect((await getEnabledPaymentProviders(context.database)).map((provider) => provider.id)).toEqual([firstId, secondId]);

      const created = await new PaymentFlowService(context.database).create({
        productId,
        productSkuId: skuId,
        quantity: 1,
        paymentProviderId: firstId,
        paymentChannel: "web",
        contactType: "EMAIL",
        contactValue: "buyer@example.com",
        discountCode: "FREE",
      }, null, "zh-CN");

      const stored = context.sqlite.query("SELECT paymentProviderId, paymentProviderNameSnapshot FROM `order` WHERE id = ?").get(created.id);
      expect(stored).toEqual({ paymentProviderId: firstId, paymentProviderNameSnapshot: "支付宝-账号A" });

      await expect(new PaymentFlowService(context.database).create({
        productId,
        productSkuId: skuId,
        quantity: 1,
        paymentProviderId: secondId,
        paymentChannel: "web",
        contactType: "EMAIL",
        contactValue: "buyer@example.com",
      }, null, "zh-CN")).rejects.toThrow("PAYMENT_PROVIDER_NOT_AVAILABLE");
    } finally {
      context.close();
    }
  });
});