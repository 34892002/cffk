import { verifyPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { account } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";

export async function verifyAdminExportPassword(
  database: D1Database,
  adminUserId: string,
  password: unknown,
): Promise<void> {
  if (typeof password !== "string" || password.length < 1 || password.length > 256) {
    appError("MIGRATION_PASSWORD_REQUIRED");
  }

  const db = createDrizzleDb(database);
  const [record] = await db
    .select({ password: account.password })
    .from(account)
    .where(and(eq(account.userId, adminUserId), eq(account.providerId, "credential")))
    .limit(1);

  if (!record?.password) {
    appError("MIGRATION_PASSWORD_INVALID");
  }

  const matched = await verifyPassword({ hash: record.password, password });
  if (!matched) {
    appError("MIGRATION_PASSWORD_INVALID");
  }
}
