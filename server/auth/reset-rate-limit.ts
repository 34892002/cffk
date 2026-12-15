/**
 * `/request-password-reset` protection is scoped to the recipient: at most
 * 6 emails per mailbox per hour, 12 per day, with a 60s resend cooldown.
 *
 * There is deliberately no global or per-IP bucket. A shared bucket lets one
 * caller lock the whole site out of password resets while doing nothing to
 * stop a distributed sender, so the useful goal here is bounding how often a
 * single mailbox can be mailed, not absorbing a DDoS.
 *
 * Counters reuse the shared rate-limit table with SHA-256 keys, so no email
 * address is ever stored in the counter table.
 */
const HOURLY_WINDOW_MS = 60 * 60 * 1000;
const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const HOURLY_LIMIT = 6;
const DAILY_LIMIT = 12;
const COOLDOWN_MS = 60 * 1000;

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function counterKey(scope: string) {
  const payload = new TextEncoder().encode(`password-reset:${scope}`);
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", payload)));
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

export const passwordResetLimits = {
  cooldownMs: COOLDOWN_MS,
  hourly: HOURLY_LIMIT,
  hourlyWindowMs: HOURLY_WINDOW_MS,
  daily: DAILY_LIMIT,
  dailyWindowMs: DAILY_WINDOW_MS,
} as const;

/**
 * Returns false when the reset email must not be sent. The caller is expected
 * to answer with the same generic response either way so the endpoint does not
 * leak whether an address is registered.
 *
 * The cooldown is checked first so impatient resends do not consume the hourly
 * and daily allowances.
 */
export async function allowPasswordResetRequest(database: D1Database, email: string, now = Date.now()) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return true;

  const cooldown = await incrementCounter(database, await counterKey(`cooldown:${normalized}`), now, COOLDOWN_MS);
  if (cooldown > 1) return false;

  const hourly = await incrementCounter(database, await counterKey(`hourly:${normalized}`), now, HOURLY_WINDOW_MS);
  if (hourly > HOURLY_LIMIT) return false;

  const daily = await incrementCounter(database, await counterKey(`daily:${normalized}`), now, DAILY_WINDOW_MS);
  return daily <= DAILY_LIMIT;
}
