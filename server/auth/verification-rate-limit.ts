import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { user } from "@/database/drizzle/schema";

export const UNVERIFIED_VERIFICATION_COOLDOWN_MS = 60 * 1000;
export const UNVERIFIED_VERIFICATION_WINDOW_MS = 4 * 60 * 60 * 1000;
export const UNVERIFIED_VERIFICATION_WINDOW_LIMIT = 4;

export type VerificationEmailRateLimitDecision =
  | { allowed: true }
  | { allowed: false; reason: "COOLDOWN" | "WINDOW_LIMIT" };

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function counterKey(scope: string) {
  const payload = new TextEncoder().encode(`verification-email:${scope}`);
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", payload)));
}

async function readActiveCount(database: D1Database, keyHash: string, now: number) {
  const row = await database
    .prepare("SELECT requestCount, expiresAt FROM orderRequestRateLimit WHERE keyHash = ?")
    .bind(keyHash)
    .first<{ requestCount: number; expiresAt: number }>();
  if (!row || row.expiresAt <= now) return 0;
  return row.requestCount;
}

async function incrementCounter(database: D1Database, keyHash: string, now: number, windowMs: number) {
  const expiresAt = now + windowMs;
  const result = await database.prepare(`
    INSERT INTO orderRequestRateLimit (keyHash, requestCount, expiresAt, createdAt, updatedAt)
    VALUES (?, 1, ?, ?, ?)
    ON CONFLICT(keyHash) DO UPDATE SET
      requestCount = CASE
        WHEN orderRequestRateLimit.expiresAt <= excluded.updatedAt THEN 1
        ELSE orderRequestRateLimit.requestCount + 1
      END,
      expiresAt = CASE
        WHEN orderRequestRateLimit.expiresAt <= excluded.updatedAt THEN excluded.expiresAt
        ELSE orderRequestRateLimit.expiresAt
      END,
      updatedAt = excluded.updatedAt
    RETURNING requestCount
  `).bind(keyHash, expiresAt, now, now).first<{ requestCount: number }>();
  return result?.requestCount ?? 0;
}

export async function allowUnverifiedVerificationEmail(
  database: D1Database,
  scope: string,
  now = Date.now(),
): Promise<VerificationEmailRateLimitDecision> {
  const normalizedScope = scope.trim().toLowerCase();
  if (!normalizedScope) return { allowed: true };

  const windowKey = await counterKey(`4h:${normalizedScope}`);
  if ((await readActiveCount(database, windowKey, now)) >= UNVERIFIED_VERIFICATION_WINDOW_LIMIT) {
    return { allowed: false, reason: "WINDOW_LIMIT" };
  }

  const cooldownKey = await counterKey(`cooldown:${normalizedScope}`);
  const cooldownCount = await incrementCounter(database, cooldownKey, now, UNVERIFIED_VERIFICATION_COOLDOWN_MS);
  if (cooldownCount > 1) {
    return { allowed: false, reason: "COOLDOWN" };
  }

  const windowCount = await incrementCounter(database, windowKey, now, UNVERIFIED_VERIFICATION_WINDOW_MS);
  if (windowCount > UNVERIFIED_VERIFICATION_WINDOW_LIMIT) {
    return { allowed: false, reason: "WINDOW_LIMIT" };
  }

  return { allowed: true };
}

export async function recordPendingUnverifiedEmailChange(
  database: D1Database,
  userId: string,
  newEmail: string,
  now = new Date(),
) {
  await createDrizzleDb(database)
    .update(user)
    .set({
      emailChangePendingEmail: newEmail.trim().toLowerCase(),
      emailChangeLastSentAt: now,
    })
    .where(and(eq(user.id, userId), eq(user.emailVerified, false)));
}
