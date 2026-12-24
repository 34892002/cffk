// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, expect, test } from "bun:test";
import {
  UNVERIFIED_VERIFICATION_COOLDOWN_MS,
  UNVERIFIED_VERIFICATION_WINDOW_LIMIT,
  UNVERIFIED_VERIFICATION_WINDOW_MS,
  allowUnverifiedVerificationEmail,
  recordPendingUnverifiedEmailChange,
} from "../../server/auth/verification-rate-limit";
import { createTestDatabase } from "../helpers/sqlite-d1";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

describe("unverified verification email rate limiting", () => {
  test("60s cooldown blocks rapid resends without consuming the 4-hour quota", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);
    const { database } = ctx;
    const base = 1_800_000_000_000;

    // 1st send succeeds
    expect(await allowUnverifiedVerificationEmail(database, "user:u1", base)).toEqual({ allowed: true });
    // Rapid retries during cooldown return COOLDOWN and do NOT burn quota
    expect(await allowUnverifiedVerificationEmail(database, "user:u1", base + 1_000)).toEqual({ allowed: false, reason: "COOLDOWN" });
    expect(await allowUnverifiedVerificationEmail(database, "user:u1", base + 30_000)).toEqual({ allowed: false, reason: "COOLDOWN" });
    expect(await allowUnverifiedVerificationEmail(database, "user:u1", base + UNVERIFIED_VERIFICATION_COOLDOWN_MS - 1)).toEqual({ allowed: false, reason: "COOLDOWN" });

    // Remaining 3 sends after cooldown still succeed (total 4)
    for (let index = 1; index < UNVERIFIED_VERIFICATION_WINDOW_LIMIT; index += 1) {
      expect(await allowUnverifiedVerificationEmail(database, "user:u1", base + index * UNVERIFIED_VERIFICATION_COOLDOWN_MS)).toEqual({ allowed: true });
    }

    // 5th attempt fails with WINDOW_LIMIT even after waiting 60s
    expect(
      await allowUnverifiedVerificationEmail(database, "user:u1", base + UNVERIFIED_VERIFICATION_WINDOW_LIMIT * UNVERIFIED_VERIFICATION_COOLDOWN_MS),
    ).toEqual({ allowed: false, reason: "WINDOW_LIMIT" });
  });

  test("allows 4 sends per 4 hours and resets after the window expires", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);
    const { database } = ctx;
    const base = 1_800_000_000_000;

    for (let index = 0; index < UNVERIFIED_VERIFICATION_WINDOW_LIMIT; index += 1) {
      expect(
        await allowUnverifiedVerificationEmail(database, "email:user@example.com", base + index * UNVERIFIED_VERIFICATION_COOLDOWN_MS),
      ).toEqual({ allowed: true });
    }

    // Still blocked just before the 4-hour mark
    expect(
      await allowUnverifiedVerificationEmail(database, "email:user@example.com", base + UNVERIFIED_VERIFICATION_WINDOW_MS - 1),
    ).toEqual({ allowed: false, reason: "WINDOW_LIMIT" });

    // Allowed again once the 4-hour window elapses
    expect(
      await allowUnverifiedVerificationEmail(database, "email:user@example.com", base + UNVERIFIED_VERIFICATION_WINDOW_MS),
    ).toEqual({ allowed: true });

    // Different scope has its own independent quota
    expect(await allowUnverifiedVerificationEmail(database, "user:u2", base)).toEqual({ allowed: true });
  });

  test("stores only SHA-256 hex hashes without raw user IDs or email addresses", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);

    await allowUnverifiedVerificationEmail(ctx.database, "email:secret-user@example.com", 1_800_000_000_000);
    await allowUnverifiedVerificationEmail(ctx.database, "user:secret-user-id-123", 1_800_000_000_000);

    const rows = ctx.sqlite.query("SELECT keyHash FROM orderRequestRateLimit").all() as Array<{ keyHash: string }>;
    expect(rows.length).toBe(4);
    for (const row of rows) {
      expect(row.keyHash).toMatch(/^[a-f0-9]{64}$/);
      expect(row.keyHash).not.toContain("secret-user");
      expect(row.keyHash).not.toContain("@");
    }
  });

  test("recordPendingUnverifiedEmailChange updates only unverified users and leaves emailChangeRequestedAt untouched", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);
    const createdAt = 1_800_000_000_000;
    const sentAt = new Date(createdAt + 5_000);

    ctx.sqlite.query(
      "INSERT INTO user (id, name, email, emailVerified, twoFactorEnabled, emailChangeRequestedAt, emailChangePendingEmail, createdAt, updatedAt) VALUES ('u-unverified', 'Unverified', 'old@example.com', 0, 0, NULL, NULL, ?, ?)",
    ).run(createdAt, createdAt);
    ctx.sqlite.query(
      "INSERT INTO user (id, name, email, emailVerified, twoFactorEnabled, emailChangeRequestedAt, emailChangePendingEmail, createdAt, updatedAt) VALUES ('u-verified', 'Verified', 'ok@example.com', 1, 0, NULL, NULL, ?, ?)",
    ).run(createdAt, createdAt);

    await recordPendingUnverifiedEmailChange(ctx.database, "u-unverified", "  New@Example.com ", sentAt);
    await recordPendingUnverifiedEmailChange(ctx.database, "u-verified", "other@example.com", sentAt);

    const unverifiedRow = ctx.sqlite.query(
      "SELECT emailChangePendingEmail AS pending, emailChangeRequestedAt AS requestedAt, emailChangeLastSentAt AS lastSentAt FROM user WHERE id = 'u-unverified'",
    ).get() as { pending: string | null; requestedAt: number | null; lastSentAt: number | null };
    const verifiedRow = ctx.sqlite.query(
      "SELECT emailChangePendingEmail AS pending, emailChangeRequestedAt AS requestedAt, emailChangeLastSentAt AS lastSentAt FROM user WHERE id = 'u-verified'",
    ).get() as { pending: string | null; requestedAt: number | null; lastSentAt: number | null };

    expect(unverifiedRow).toEqual({ pending: "new@example.com", requestedAt: null, lastSentAt: sentAt.getTime() });
    expect(verifiedRow).toEqual({ pending: null, requestedAt: null, lastSentAt: null });
  });
});
