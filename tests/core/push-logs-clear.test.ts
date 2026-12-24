// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";

import { onClearPushLogs } from "../../server/push/admin.telefunc";
import { captureRejectionCode } from "../helpers/assertions";
import { createTestDatabase } from "../helpers/sqlite-d1";

function countRows(sqlite: ReturnType<typeof createTestDatabase>["sqlite"], table: "pushLog" | "pushRetry" | "orderEvent") {
  return (sqlite.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

describe("onClearPushLogs", () => {
  test("rejects unauthenticated and non-admin callers", async () => {
    const context = createTestDatabase();
    try {
      provideTelefuncContext({ env: { DB: context.database }, user: null, isAdmin: false });
      expect(await captureRejectionCode(() => onClearPushLogs())).toBe("AUTH_REQUIRED");

      provideTelefuncContext({ env: { DB: context.database }, user: { id: "member" }, isAdmin: false });
      expect(await captureRejectionCode(() => onClearPushLogs())).toBe("ADMIN_ACCESS_REQUIRED");
    } finally {
      context.close();
    }
  });

  test("deletes all pushLog and pushRetry rows while preserving orderEvent rows", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      const orderInsert = context.sqlite.query(
        `INSERT INTO "order" (orderNo, productNameSnapshot, unitPrice, quantity, amount, paymentProvider, deliveryTypeSnapshot, createdAt, updatedAt)
         VALUES ('ORD-PUSH-1', 'Test Product', 1000, 1, 1000, 'ALIPAY', 'FIXED_CARD', ?, ?)`,
      ).run(now, now);
      const orderId = Number(orderInsert.lastInsertRowid);

      const log1 = context.sqlite.query(
        `INSERT INTO pushLog (orderId, messageType, channel, provider, scene, recipient, status, attemptCount, createdAt, updatedAt)
         VALUES (?, 'NORMAL', 'EMAIL', 'CLOUDFLARE', 'ORDER_PAID', 'buyer@example.com', 'SUCCESS', 1, ?, ?)`,
      ).run(orderId, now, now);
      const log2 = context.sqlite.query(
        `INSERT INTO pushLog (orderId, messageType, channel, provider, scene, recipient, status, attemptCount, error, createdAt, updatedAt)
         VALUES (?, 'ADMIN', 'TELEGRAM', 'TELEGRAM_BOT', 'DELIVERY_FAILED', '管理员', 'FAILED', 2, 'TIMEOUT', ?, ?)`,
      ).run(orderId, now, now);

      context.sqlite.query(
        `INSERT INTO pushRetry (pushLogId, payloadJson, status, attemptCount, maxAttempts, nextAttemptAt, createdAt, updatedAt)
         VALUES (?, '{}', 'PENDING', 1, 3, ?, ?, ?)`,
      ).run(Number(log2.lastInsertRowid), now + 60_000, now, now);

      context.sqlite.query(
        `INSERT INTO orderEvent (eventKey, orderId, scene, status, attemptCount, availableAt, createdAt, updatedAt)
         VALUES ('evt-1', ?, 'ORDER_PAID', 'PENDING', 0, ?, ?, ?)`,
      ).run(orderId, now, now, now);

      expect(Number(log1.lastInsertRowid)).toBeGreaterThan(0);
      expect(countRows(context.sqlite, "pushLog")).toBe(2);
      expect(countRows(context.sqlite, "pushRetry")).toBe(1);
      expect(countRows(context.sqlite, "orderEvent")).toBe(1);

      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });
      await onClearPushLogs();

      expect(countRows(context.sqlite, "pushLog")).toBe(0);
      expect(countRows(context.sqlite, "pushRetry")).toBe(0);
      expect(countRows(context.sqlite, "orderEvent")).toBe(1);
    } finally {
      context.close();
    }
  });

  test("succeeds cleanly when push logs are already empty", async () => {
    const context = createTestDatabase();
    try {
      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });
      await onClearPushLogs();
      expect(countRows(context.sqlite, "pushLog")).toBe(0);
      expect(countRows(context.sqlite, "pushRetry")).toBe(0);
    } finally {
      context.close();
    }
  });
});
