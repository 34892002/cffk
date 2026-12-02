import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, test } from "bun:test";
import { generateOrderNo } from "../../server/order/order-number";
import {
  enforceOrderRequestRateLimit,
  hashOrderRequestKey,
  orderRequestIdentity,
  orderRequestLimit,
} from "../../server/order/rate-limit";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

describe("public order request rate limiting", () => {
  test("uses separate guest and account limits per action", () => {
    assert.equal(orderRequestLimit("QUERY", false), 10);
    assert.equal(orderRequestLimit("RESUME", false), 3);
    assert.equal(orderRequestLimit("RECOVERY", false), 3);
    assert.equal(orderRequestLimit("PREVIEW_DISCOUNT", false), 20);
    assert.equal(orderRequestLimit("PREVIEW_DISCOUNT", true), 60);
    assert.equal(orderRequestLimit("CREATE_PAYMENT", false), 10);
    assert.equal(orderRequestLimit("QUERY", true), 60);
    assert.equal(orderRequestLimit("RESUME", true), 10);
    assert.equal(orderRequestLimit("CREATE_PAYMENT", true), 30);
  });

  test("hashes action and requester identity without storing raw identifiers", async () => {
    const identity = orderRequestIdentity(null, " 203.0.113.7 ");
    const queryHash = await hashOrderRequestKey("QUERY", identity);
    const resumeHash = await hashOrderRequestKey("RESUME", identity);

    assert.equal(identity, "ip:203.0.113.7");
    assert.match(queryHash, /^[a-f0-9]{64}$/);
    assert.notEqual(queryHash, resumeHash);
    assert.ok(!queryHash.includes("203.0.113.7"));
    assert.equal(orderRequestIdentity("user-123", "203.0.113.7"), "user:user-123");
  });

  test("rejects after the guest limit and resets an expired window", async () => {
    const { database, close } = createTestDatabase();
    const base = new Date("2026-08-13T00:00:00.000Z");
    const input = { action: "RESUME" as const, userId: null, clientIp: "203.0.113.8" };

    try {
      for (let count = 0; count < 3; count += 1) {
        await enforceOrderRequestRateLimit(database, { ...input, now: base });
      }
      assert.equal(
        await captureRejectionCode(() => enforceOrderRequestRateLimit(database, { ...input, now: base })),
        "ORDER_QUERY_RATE_LIMITED",
      );

      await enforceOrderRequestRateLimit(database, {
        ...input,
        now: new Date(base.getTime() + 60_000),
      });
    } finally {
      close();
    }
  });

  test("caps order creation bursts per requester", async () => {
    const { database, close } = createTestDatabase();
    const base = new Date("2026-08-13T00:00:00.000Z");
    const input = { action: "CREATE_PAYMENT" as const, userId: null, clientIp: "203.0.113.10" };

    try {
      for (let count = 0; count < orderRequestLimit("CREATE_PAYMENT", false); count += 1) {
        await enforceOrderRequestRateLimit(database, { ...input, now: base });
      }
      assert.equal(
        await captureRejectionCode(() => enforceOrderRequestRateLimit(database, { ...input, now: base })),
        "ORDER_QUERY_RATE_LIMITED",
      );
    } finally {
      close();
    }
  });

  test("generates opaque order numbers with 128 random bits", () => {
    const values = new Set(Array.from({ length: 100 }, () => generateOrderNo()));
    assert.equal(values.size, 100);
    for (const orderNo of values) assert.match(orderNo, /^ORD[a-f0-9]{32}$/);
  });
});
