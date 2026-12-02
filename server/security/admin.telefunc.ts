import { telefuncAction } from "@/server/telefunc-action";
import { eq } from "drizzle-orm";
import { siteSetting, user } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";

import { requireAdmin } from "@/server/telefunc-context";
import { env } from "@/server/env";
import { getTurnstileConfig } from "@/lib/turnstile-config";
import { getSiteSettings, invalidateSiteSettings } from "@/server/site/public-settings";

async function internalOnGetSecurityStatus() {
  const { database, db, adminUserId } = requireAdmin();
  const [admin] = await db.select({ email: user.email, twoFactorEnabled: user.twoFactorEnabled }).from(user).where(eq(user.id, adminUserId)).limit(1);
  if (!admin) appError("ADMIN_NOT_FOUND");

  const turnstile = getTurnstileConfig(env);
  const settings = await getSiteSettings(database);
  return {
    email: admin.email,
    twoFactorEnabled: admin.twoFactorEnabled,
    turnstile: {
      siteKey: turnstile.siteKey,
      enabled: turnstile.enabled,
      siteKeyConfigured: Boolean(turnstile.siteKey),
      secretConfigured: Boolean(turnstile.secretKey),
      checkoutEnabled: settings.checkoutTurnstileEnabled === true,
    },
  };
}

async function setCheckoutTurnstileEnabled(input: { enabled: boolean }) {
  const { database, db } = requireAdmin();
  const enabled = input?.enabled === true;
  if (enabled && !getTurnstileConfig(env).enabled) appError("TURNSTILE_NOT_CONFIGURED");
  const [record] = await db
    .update(siteSetting)
    .set({ checkoutTurnstileEnabled: enabled, updatedAt: new Date() })
    .where(eq(siteSetting.id, 1))
    .returning({ id: siteSetting.id });
  if (!record) appError("SITE_SETTINGS_NOT_FOUND");
  invalidateSiteSettings(database);
  return { checkoutEnabled: enabled };
}

export const onGetSecurityStatus = telefuncAction(internalOnGetSecurityStatus);
export const onSetCheckoutTurnstileEnabled = telefuncAction(setCheckoutTurnstileEnabled);
