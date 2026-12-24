import { and, asc, count, eq, inArray, lte, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { account, adminBootstrap, customerAddress, media, order, session, twoFactor, user, verification } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";

export const UNVERIFIED_USER_RETENTION_MS = 24 * 60 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 100;
const MAX_CLEANUP_ITERATIONS = 20;

function eligibleUnverifiedWhere(cutoff?: Date) {
  return and(
    eq(user.emailVerified, false),
    sql`NOT EXISTS (SELECT 1 FROM adminBootstrap WHERE adminBootstrap.userId = ${user.id})`,
    sql`NOT EXISTS (SELECT 1 FROM "order" WHERE "order".ownerUserId = ${user.id})`,
    sql`NOT EXISTS (SELECT 1 FROM media WHERE media.uploadedBy = ${user.id})`,
    cutoff ? lte(user.createdAt, cutoff) : undefined,
  );
}

async function deleteUsersByIds(db: ReturnType<typeof createDrizzleDb>, userIds: string[]) {
  if (userIds.length === 0) return 0;
  await db.batch([
    db.delete(session).where(inArray(session.userId, userIds)),
    db.delete(account).where(inArray(account.userId, userIds)),
    db.delete(twoFactor).where(inArray(twoFactor.userId, userIds)),
    db.delete(customerAddress).where(inArray(customerAddress.userId, userIds)),
    db.delete(user).where(inArray(user.id, userIds)),
  ]);
  return userIds.length;
}

export async function countEligibleUnverifiedUsers(
  database: D1Database,
  options?: { olderThanMs?: number; now?: Date },
): Promise<number> {
  const now = options?.now ?? new Date();
  const cutoff = options?.olderThanMs !== undefined ? new Date(now.getTime() - options.olderThanMs) : undefined;
  const [row] = await createDrizzleDb(database)
    .select({ value: count() })
    .from(user)
    .where(eligibleUnverifiedWhere(cutoff));
  return row?.value ?? 0;
}

export async function pruneUnverifiedUsers(
  database: D1Database,
  options?: { olderThanMs?: number; now?: Date; limit?: number },
): Promise<{ deleted: number }> {
  const db = createDrizzleDb(database);
  const now = options?.now ?? new Date();
  const cutoff = options?.olderThanMs !== undefined ? new Date(now.getTime() - options.olderThanMs) : undefined;
  const limit = Math.max(1, Math.min(CLEANUP_BATCH_SIZE, Math.floor(options?.limit ?? CLEANUP_BATCH_SIZE)));
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(eligibleUnverifiedWhere(cutoff))
    .orderBy(asc(user.createdAt), asc(user.id))
    .limit(limit);
  const deleted = await deleteUsersByIds(db, rows.map((row) => row.id));
  return { deleted };
}

export async function cleanupAllUnverifiedUsers(
  database: D1Database,
  options?: { olderThanMs?: number; now?: Date },
): Promise<{ deleted: number }> {
  let totalDeleted = 0;
  for (let iteration = 0; iteration < MAX_CLEANUP_ITERATIONS; iteration += 1) {
    const result = await pruneUnverifiedUsers(database, { ...options, limit: CLEANUP_BATCH_SIZE });
    totalDeleted += result.deleted;
    if (result.deleted === 0) break;
  }
  return { deleted: totalDeleted };
}

export async function pruneExpiredVerifications(database: D1Database, now = new Date()): Promise<number> {
  const deleted = await createDrizzleDb(database)
    .delete(verification)
    .where(lte(verification.expiresAt, now))
    .returning({ id: verification.id });
  return deleted.length;
}

export async function deleteSingleAdminUser(database: D1Database, userId: string, adminUserId: string) {
  if (userId === adminUserId) appError("ADMIN_SELF_DELETE_FORBIDDEN");
  const db = createDrizzleDb(database);
  const [target] = await db
    .select({ id: user.id, isRoot: adminBootstrap.userId })
    .from(user)
    .leftJoin(adminBootstrap, and(eq(adminBootstrap.id, 1), eq(adminBootstrap.userId, user.id)))
    .where(eq(user.id, userId))
    .limit(1);
  if (!target) appError("ADMIN_USER_NOT_FOUND");
  if (target.isRoot) appError("ADMIN_ROOT_USER_DELETE_FORBIDDEN");

  const [[existingOrder], [existingMedia]] = await Promise.all([
    db.select({ id: order.id }).from(order).where(eq(order.ownerUserId, userId)).limit(1),
    db.select({ id: media.id }).from(media).where(eq(media.uploadedBy, userId)).limit(1),
  ]);
  if (existingOrder || existingMedia) appError("ADMIN_USER_DELETE_REJECTED");

  await deleteUsersByIds(db, [userId]);
}
