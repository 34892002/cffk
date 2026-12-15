import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, test } from "bun:test";
import { allowPasswordResetRequest, passwordResetLimits } from "../../server/auth/reset-rate-limit";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

describe("password reset request throttling", () => {
  test("uses a 60s cooldown, six per hour, and twelve per day", () => {
    assert.equal(passwordResetLimits.cooldownMs, 60_000);
    assert.equal(passwordResetLimits.hourly, 6);
    assert.equal(passwordResetLimits.hourlyWindowMs, 60 * 60 * 1000);
    assert.equal(passwordResetLimits.daily, 12);
    assert.equal(passwordResetLimits.dailyWindowMs, 24 * 60 * 60 * 1000);
  });

  test("throttles resends for one mailbox for 60 seconds", async () => {
    const { database, close } = createTestDatabase();
    const base = new Date("2026-11-24T00:00:00.000Z").getTime();

    try {
      assert.equal(await allowPasswordResetRequest(database, "Admin@Example.com", base), true);
      assert.equal(await allowPasswordResetRequest(database, "admin@example.com", base + passwordResetLimits.cooldownMs - 1), false);
      assert.equal(await allowPasswordResetRequest(database, "admin@example.com", base + passwordResetLimits.cooldownMs), true);
      // Another mailbox is unaffected by the first one's cooldown.
      assert.equal(await allowPasswordResetRequest(database, "other@example.com", base + passwordResetLimits.cooldownMs), true);
    } finally {
      close();
    }
  });

  test("allows six emails per mailbox per hour", async () => {
    const { database, close } = createTestDatabase();
    const base = 1_800_000_000_000;

    try {
      for (let count = 0; count < passwordResetLimits.hourly; count += 1) {
        assert.equal(await allowPasswordResetRequest(database, "admin@example.com", base + count * passwordResetLimits.cooldownMs), true, `attempt ${count}`);
      }
      assert.equal(await allowPasswordResetRequest(database, "admin@example.com", base + passwordResetLimits.hourly * passwordResetLimits.cooldownMs), false);
      assert.equal(await allowPasswordResetRequest(database, "admin@example.com", base + passwordResetLimits.hourlyWindowMs), true);
    } finally {
      close();
    }
  });

  test("allows twelve emails per mailbox per day", async () => {
    const { database, close } = createTestDatabase();
    const base = 1_800_000_000_000;

    try {
      let allowed = 0;
      for (let hour = 0; hour < 6; hour += 1) {
        for (let slot = 0; slot < 2; slot += 1) {
          const at = base + hour * passwordResetLimits.hourlyWindowMs + slot * passwordResetLimits.cooldownMs;
          assert.equal(await allowPasswordResetRequest(database, "admin@example.com", at), true, `attempt ${allowed}`);
          allowed += 1;
        }
      }
      assert.equal(allowed, passwordResetLimits.daily);
      assert.equal(await allowPasswordResetRequest(database, "admin@example.com", base + 6 * passwordResetLimits.hourlyWindowMs), false);
    } finally {
      close();
    }
  });

  test("does not share a quota across different mailboxes", async () => {
    const { database, close } = createTestDatabase();
    const base = 1_800_000_000_000;

    try {
      for (let count = 0; count < 100; count += 1) {
        assert.equal(await allowPasswordResetRequest(database, `user${count}@example.com`, base), true, `mailbox ${count}`);
      }
    } finally {
      close();
    }
  });

  test("never stores raw email addresses in the counter table", async () => {
    const { database, sqlite, close } = createTestDatabase();

    try {
      await allowPasswordResetRequest(database, "admin@example.com", 1_800_000_000_000);
      const rows = sqlite.query("SELECT keyHash FROM orderRequestRateLimit").all() as Array<{ keyHash: string }>;
      assert.ok(rows.length > 0);
      for (const row of rows) {
        assert.match(row.keyHash, /^[a-f0-9]{64}$/);
        assert.ok(!row.keyHash.includes("admin"));
        assert.ok(!row.keyHash.includes("@"));
      }
    } finally {
      close();
    }
  });
});
