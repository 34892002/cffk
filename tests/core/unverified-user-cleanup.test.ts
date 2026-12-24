// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, expect, test } from "bun:test";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import type { Database } from "bun:sqlite";
import {
  UNVERIFIED_USER_RETENTION_MS,
  cleanupAllUnverifiedUsers,
  countEligibleUnverifiedUsers,
  deleteSingleAdminUser,
  pruneExpiredVerifications,
  pruneUnverifiedUsers,
} from "../../server/user/cleanup";
import { createTestDatabase } from "../helpers/sqlite-d1";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

function insertUser(sqlite: Database, id: string, email: string, emailVerified: boolean, createdAt: number) {
  sqlite.query(
    "INSERT INTO user (id, name, email, emailVerified, twoFactorEnabled, createdAt, updatedAt) VALUES (?, ?, ?, ?, 0, ?, ?)",
  ).run(id, id, email, emailVerified ? 1 : 0, createdAt, createdAt);
}

function insertUserRelations(sqlite: Database, userId: string, now: number) {
  sqlite.query("INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, ?, ?)")
    .run(`s-${userId}`, now + 60_000, `t-${userId}`, now, now, userId);
  sqlite.query("INSERT INTO account (id, accountId, providerId, userId, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?)")
    .run(`a-${userId}`, userId, userId, now, now);
  sqlite.query("INSERT INTO twoFactor (id, userId, secret, backupCodes, verified) VALUES (?, ?, 'sec', 'codes', 0)")
    .run(`tf-${userId}`, userId);
  sqlite.query(
    "INSERT INTO customerAddress (userId, recipientName, phone, country, province, city, district, addressLine, isDefault, createdAt, updatedAt) VALUES (?, 'Recv', '13800000000', 'CN', 'GD', 'SZ', 'NS', 'Road 1', 1, ?, ?)",
  ).run(userId, now, now);
}

function userExists(sqlite: Database, userId: string) {
  return Boolean(sqlite.query("SELECT id FROM user WHERE id = ?").get(userId));
}

function insertOrder(sqlite: Database, orderNo: string, ownerUserId: string, now: number) {
  sqlite.query(
    `INSERT INTO "order" (orderNo, ownerUserId, productNameSnapshot, unitPrice, quantity, amount, paymentProvider, deliveryTypeSnapshot, createdAt, updatedAt)
     VALUES (?, ?, 'Prod', 100, 1, 100, 'ALIPAY', 'MANUAL', ?, ?)`,
  ).run(orderNo, ownerUserId, now, now);
}

function insertMedia(sqlite: Database, fileKey: string, uploadedBy: string, now: number) {
  sqlite.query(
    `INSERT INTO media (originalName, storedName, mimeType, fileSize, fileKey, url, uploadedBy, uploadedAt, updatedAt)
     VALUES ('a.png', 'a.png', 'image/png', 10, ?, 'https://example.com/a.png', ?, ?, ?)`,
  ).run(fileKey, uploadedBy, now, now);
}

describe("unverified user cleanup", () => {
  test("pruneUnverifiedUsers deletes expired unverified users and cascades relations while keeping protected users", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);
    const now = new Date("2026-12-24T12:00:00.000Z");
    const expiredAt = now.getTime() - UNVERIFIED_USER_RETENTION_MS;
    const recentAt = now.getTime() - UNVERIFIED_USER_RETENTION_MS + 1;

    insertUser(ctx.sqlite, "u-expired", "expired@example.com", false, expiredAt);
    insertUserRelations(ctx.sqlite, "u-expired", expiredAt);

    insertUser(ctx.sqlite, "u-recent", "recent@example.com", false, recentAt);
    insertUser(ctx.sqlite, "u-verified", "verified@example.com", true, expiredAt);

    insertUser(ctx.sqlite, "u-root", "root@example.com", false, expiredAt);
    ctx.sqlite.query("INSERT INTO adminBootstrap (id, userId, createdAt) VALUES (1, 'u-root', ?)").run(expiredAt);

    insertUser(ctx.sqlite, "u-order", "order@example.com", false, expiredAt);
    insertOrder(ctx.sqlite, "ORD-1", "u-order", expiredAt);

    insertUser(ctx.sqlite, "u-media", "media@example.com", false, expiredAt);
    insertMedia(ctx.sqlite, "key-1", "u-media", expiredAt);

    expect(await countEligibleUnverifiedUsers(ctx.database, { now })).toBe(2);
    expect(await countEligibleUnverifiedUsers(ctx.database, { olderThanMs: UNVERIFIED_USER_RETENTION_MS, now })).toBe(1);

    const result = await pruneUnverifiedUsers(ctx.database, { olderThanMs: UNVERIFIED_USER_RETENTION_MS, now });
    expect(result).toEqual({ deleted: 1 });

    expect(userExists(ctx.sqlite, "u-expired")).toBe(false);
    expect(ctx.sqlite.query("SELECT id FROM session WHERE userId = 'u-expired'").get()).toBeNull();
    expect(ctx.sqlite.query("SELECT id FROM account WHERE userId = 'u-expired'").get()).toBeNull();
    expect(ctx.sqlite.query("SELECT id FROM twoFactor WHERE userId = 'u-expired'").get()).toBeNull();
    expect(ctx.sqlite.query("SELECT id FROM customerAddress WHERE userId = 'u-expired'").get()).toBeNull();

    expect(userExists(ctx.sqlite, "u-recent")).toBe(true);
    expect(userExists(ctx.sqlite, "u-verified")).toBe(true);
    expect(userExists(ctx.sqlite, "u-root")).toBe(true);
    expect(userExists(ctx.sqlite, "u-order")).toBe(true);
    expect(userExists(ctx.sqlite, "u-media")).toBe(true);
  });

  test("cleanupAllUnverifiedUsers deletes all eligible unverified users regardless of age", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);
    const now = new Date("2026-12-24T12:00:00.000Z");

    insertUser(ctx.sqlite, "u-old", "old@example.com", false, now.getTime() - UNVERIFIED_USER_RETENTION_MS * 2);
    insertUser(ctx.sqlite, "u-fresh", "fresh@example.com", false, now.getTime());
    insertUser(ctx.sqlite, "u-verified", "ok@example.com", true, now.getTime());
    insertUser(ctx.sqlite, "u-root", "root@example.com", false, now.getTime());
    ctx.sqlite.query("INSERT INTO adminBootstrap (id, userId, createdAt) VALUES (1, 'u-root', ?)").run(now.getTime());

    const result = await cleanupAllUnverifiedUsers(ctx.database, { now });
    expect(result).toEqual({ deleted: 2 });
    expect(userExists(ctx.sqlite, "u-old")).toBe(false);
    expect(userExists(ctx.sqlite, "u-fresh")).toBe(false);
    expect(userExists(ctx.sqlite, "u-verified")).toBe(true);
    expect(userExists(ctx.sqlite, "u-root")).toBe(true);
  });

  test("deleteSingleAdminUser deletes eligible users and rejects self, root, orders, and media", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);
    const now = Date.now();

    insertUser(ctx.sqlite, "u-root", "root@example.com", true, now);
    ctx.sqlite.query("INSERT INTO adminBootstrap (id, userId, createdAt) VALUES (1, 'u-root', ?)").run(now);
    insertUser(ctx.sqlite, "u-self", "self@example.com", true, now);
    insertUser(ctx.sqlite, "u-order", "order@example.com", true, now);
    insertOrder(ctx.sqlite, "ORD-2", "u-order", now);
    insertUser(ctx.sqlite, "u-media", "media@example.com", true, now);
    insertMedia(ctx.sqlite, "key-2", "u-media", now);
    insertUser(ctx.sqlite, "u-deletable", "del@example.com", false, now);
    insertUserRelations(ctx.sqlite, "u-deletable", now);

    await expect(deleteSingleAdminUser(ctx.database, "u-self", "u-self")).rejects.toMatchObject({ code: "ADMIN_SELF_DELETE_FORBIDDEN" });
    await expect(deleteSingleAdminUser(ctx.database, "u-root", "u-self")).rejects.toMatchObject({ code: "ADMIN_ROOT_USER_DELETE_FORBIDDEN" });
    await expect(deleteSingleAdminUser(ctx.database, "u-order", "u-self")).rejects.toMatchObject({ code: "ADMIN_USER_DELETE_REJECTED" });
    await expect(deleteSingleAdminUser(ctx.database, "u-media", "u-self")).rejects.toMatchObject({ code: "ADMIN_USER_DELETE_REJECTED" });
    await expect(deleteSingleAdminUser(ctx.database, "u-missing", "u-self")).rejects.toMatchObject({ code: "ADMIN_USER_NOT_FOUND" });

    await deleteSingleAdminUser(ctx.database, "u-deletable", "u-self");
    expect(userExists(ctx.sqlite, "u-deletable")).toBe(false);
    expect(userExists(ctx.sqlite, "u-order")).toBe(true);
    expect(userExists(ctx.sqlite, "u-media")).toBe(true);
  });

  test("pruneExpiredVerifications removes only expired verification records", async () => {
    const ctx = createTestDatabase();
    databases.push(ctx);
    const now = new Date("2026-12-24T12:00:00.000Z");

    ctx.sqlite.query("INSERT INTO verification (id, identifier, value, expiresAt) VALUES ('v-expired', 'id1', 'val1', ?)").run(now.getTime());
    ctx.sqlite.query("INSERT INTO verification (id, identifier, value, expiresAt) VALUES ('v-active', 'id2', 'val2', ?)").run(now.getTime() + 1_000);

    expect(await pruneExpiredVerifications(ctx.database, now)).toBe(1);
    expect(ctx.sqlite.query("SELECT id FROM verification WHERE id = 'v-expired'").get()).toBeNull();
    expect(ctx.sqlite.query("SELECT id FROM verification WHERE id = 'v-active'").get()).not.toBeNull();
  });
});
