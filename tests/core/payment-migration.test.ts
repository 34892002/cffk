// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { Database } from "bun:sqlite";

import { applyMigrationFiles, listMigrationFiles } from "../helpers/sqlite-d1.ts";

describe("multi-instance payment migration", () => {
  test("backfills legacy orders and removes untouched seed providers", () => {
    const sqlite = new Database(":memory:");
    try {
      sqlite.run("PRAGMA foreign_keys = ON");
      applyMigrationFiles(sqlite, listMigrationFiles().filter((name) => name < "0007_custom_order_fields.sql"));
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (name, slug, status, sort, createdAt, updatedAt) VALUES ('Legacy product', 'legacy-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      const product = sqlite.query("SELECT id FROM product_v2 WHERE slug = 'legacy-product'").get() as { id: number };
      sqlite.query("INSERT INTO paymentProvider (provider, name, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('ALIPAY', '支付宝-旧账号', 1, 10, '{}', ?, ?)").run(now, now + 1);
      const configured = sqlite.query("SELECT id FROM paymentProvider WHERE provider = 'ALIPAY'").get() as { id: number };
      sqlite.query("INSERT INTO paymentProvider (provider, name, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('EPAY', '易支付', 0, 20, '{}', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (orderNo, productId, productNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES ('LEGACY-1', ?, 'Legacy product', 100, 1, 100, 'EMAIL', 'ALIPAY', 'FIXED_CARD', 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)").run(product.id, now, now);
      const order = sqlite.query("SELECT id FROM `order` WHERE orderNo = 'LEGACY-1'").get() as { id: number };
      sqlite.query("INSERT INTO paymentAttempt (orderId, provider, channel, status, createdAt, updatedAt) VALUES (?, 'ALIPAY', 'web', 'PENDING', ?, ?)").run(order.id, now, now);

      applyMigrationFiles(sqlite, ["0007_custom_order_fields.sql"]);

      expect(sqlite.query("SELECT id, provider, instanceKey, displayName, isEnabled FROM paymentProvider ORDER BY id").all()).toEqual([
        { id: configured.id, provider: "ALIPAY", instanceKey: `legacy_alipay_${configured.id}`, displayName: "支付宝-旧账号", isEnabled: 1 },
      ]);
      expect(sqlite.query("SELECT paymentProviderId, paymentProviderNameSnapshot FROM `order` WHERE id = ?").get(order.id)).toEqual({
        paymentProviderId: configured.id,
        paymentProviderNameSnapshot: "支付宝-旧账号",
      });
      expect(sqlite.query("SELECT paymentProviderId FROM paymentAttempt WHERE orderId = ?").get(order.id)).toEqual({ paymentProviderId: configured.id });
      expect(sqlite.query("SELECT paymentProviderIdsJson FROM product_v2 WHERE id = ?").get(product.id)).toEqual({ paymentProviderIdsJson: null });
      expect(sqlite.query("SELECT name FROM sqlite_master WHERE name = 'paymentProvider_provider_unique'").get()).toBeNull();
      const columns = sqlite.query("PRAGMA table_info(paymentProvider)").all() as Array<{ name: string; notnull: number; dflt_value: string | null }>;
      expect(columns.find((column) => column.name === "instanceKey")).toMatchObject({ notnull: 1, dflt_value: null });
      expect(columns.find((column) => column.name === "displayName")).toMatchObject({ notnull: 1, dflt_value: null });
      expect(sqlite.query("SELECT name FROM sqlite_master WHERE name = 'paymentProvider_enabled_sort_idx'").get()).toEqual({ name: "paymentProvider_enabled_sort_idx" });

      sqlite.query("INSERT INTO paymentProvider (provider, instanceKey, name, displayName, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('ALIPAY', 'alipay_second', '支付宝-新账号', '支付宝-新通道', 1, 30, '{}', ?, ?)").run(now, now);
      expect(sqlite.query("SELECT COUNT(*) AS count FROM paymentProvider WHERE provider = 'ALIPAY'").get()).toEqual({ count: 2 });
    } finally {
      sqlite.close();
    }
  });
});