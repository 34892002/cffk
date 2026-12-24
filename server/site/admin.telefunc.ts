import { and, desc, eq, sql } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";

import { productSku, productV2, pushChannelConfig, siteSetting } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { BASE_CURRENCY, convertFromBaseMinor, currencyLabel, formatMinor, isCurrencyCode, parseExchangeRate } from "@/lib/money";
import { validateSiteSettingsInput, type SiteSettingsInput } from "@/lib/validators/site";
import { SITE_TRANSLATION_FIELDS, normalizeContentTranslations, readContentTranslations, serializeContentTranslations, type ContentTranslationLocale, type ContentTranslations } from "@/lib/content-translations";
import { isValidEmailProviderConfig } from "@/server/push/provider-definitions";
import { requireAdmin } from "@/server/telefunc-context";
import { getSiteSettings, invalidateSiteSettings } from "./public-settings";

async function internalOnGetSiteSettings() {
  const { database } = requireAdmin();
  const record = await getSiteSettings(database);
  const { translationsJson, ...settings } = record;
  return { ...settings, translations: readContentTranslations(translationsJson, SITE_TRANSLATION_FIELDS) };
}

function normalizeSiteTranslations(input: unknown) {
  const translations = normalizeContentTranslations(input, SITE_TRANSLATION_FIELDS);
  const values: ContentTranslations = {};
  for (const [locale, content] of Object.entries(translations)) {
    if (!content) continue;
    if ((content.subtitle?.length ?? 0) > 300) appError("SITE_SUBTITLE_TOO_LONG");
    if ((content.notice?.length ?? 0) > 2_000) appError("SITE_NOTICE_TOO_LONG");
    if ((content.footerText?.length ?? 0) > 1_000) appError("SITE_FOOTER_TEXT_TOO_LONG");
    if ((content.orderNotice?.length ?? 0) > 2_000) appError("SITE_ORDER_NOTICE_TOO_LONG");
    if ((content.supportContact?.length ?? 0) > 2_000) appError("SITE_SUPPORT_CONTACT_TOO_LONG");
    values[locale as ContentTranslationLocale] = content;
  }
  return values;
}

async function internalOnSaveSiteSettings(input: SiteSettingsInput) {
  const { database, db } = requireAdmin();
  const values = validateSiteSettingsInput(input);
  if (values.registrationEnabled) {
    const enabledEmailProviders = await db
      .select({ provider: pushChannelConfig.provider, configJson: pushChannelConfig.configJson })
      .from(pushChannelConfig)
      .where(and(eq(pushChannelConfig.channel, "EMAIL"), eq(pushChannelConfig.isEnabled, true)));
    const hasEnabledEmail = enabledEmailProviders.some((row) => isValidEmailProviderConfig(row.provider, row.configJson));
    if (!hasEnabledEmail) appError("REGISTRATION_EMAIL_REQUIRED");
  }
  const now = new Date();
  const translationsJson = serializeContentTranslations(normalizeSiteTranslations(input.translations), SITE_TRANSLATION_FIELDS);
  const [record] = await db
    .insert(siteSetting)
    .values({ id: 1, ...values, translationsJson, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: siteSetting.id, set: { ...values, translationsJson, updatedAt: now } })
    .returning();

  if (!record) appError("SITE_SETTINGS_NOT_FOUND");
  invalidateSiteSettings(database);
  const { translationsJson: savedTranslationsJson, ...saved } = record;
  return { ...saved, translations: readContentTranslations(savedTranslationsJson, SITE_TRANSLATION_FIELDS) };
}

export const onGetSiteSettings = telefuncAction(internalOnGetSiteSettings);
export const onSaveSiteSettings = telefuncAction(internalOnSaveSiteSettings);

const CURRENCY_PREVIEW_LIMIT = 5;
const EXAMPLE_CNY_MINOR = [90, 990, 5000, 10000, 20000];

async function internalOnGetCurrencySwitchPreview(input: { currency: string; exchangeRate: number | string }) {
  const { db } = requireAdmin();
  if (!isCurrencyCode(input?.currency)) appError("SITE_CURRENCY_INVALID");
  const currency = input.currency;
  const rate = currency === BASE_CURRENCY ? 1 : parseExchangeRate(input.exchangeRate);
  if (rate === null) appError("SITE_EXCHANGE_RATE_INVALID");

  // One read, only when the admin opens the confirmation dialog.
  const rows = await db
    .select({ name: productV2.name, price: sql<number>`max(${productSku.price})` })
    .from(productSku)
    .innerJoin(productV2, and(eq(productSku.productId, productV2.id), eq(productV2.status, "ACTIVE")))
    .where(eq(productSku.status, "ACTIVE"))
    .groupBy(productV2.id, productV2.name)
    .orderBy(desc(sql`max(${productSku.price})`))
    .limit(CURRENCY_PREVIEW_LIMIT);

  const items = rows.length
    ? rows.map((row) => ({
        name: row.name,
        cnyMinor: Number(row.price),
        convertedMinor: convertFromBaseMinor(Number(row.price), currency, rate),
      }))
    : EXAMPLE_CNY_MINOR.map((price, index) => ({
        name: `示例商品${index + 1}`,
        cnyMinor: price,
        convertedMinor: convertFromBaseMinor(price, currency, rate),
      }));

  return {
    currency,
    currencyLabel: currencyLabel(currency),
    exchangeRate: rate,
    items: items.map((item) => ({
      ...item,
      cnyAmount: formatMinor(item.cnyMinor, BASE_CURRENCY),
      convertedAmount: formatMinor(item.convertedMinor, currency),
    })),
    hasProducts: rows.length > 0,
  };
}

async function internalOnSwitchCurrency(input: { currency: string; exchangeRate: number | string }) {
  const { database, db } = requireAdmin();
  if (!isCurrencyCode(input?.currency)) appError("SITE_CURRENCY_INVALID");
  const currency = input.currency;
  const rate = currency === BASE_CURRENCY ? 1 : parseExchangeRate(input.exchangeRate);
  if (rate === null) appError("SITE_EXCHANGE_RATE_INVALID");

  const now = new Date();
  const [record] = await db
    .update(siteSetting)
    .set({ currency, exchangeRate: rate, currencyUpdatedAt: now, updatedAt: now })
    .where(eq(siteSetting.id, 1))
    .returning();
  if (!record) appError("SITE_SETTINGS_NOT_FOUND");
  invalidateSiteSettings(database);
  return { currency: record.currency, exchangeRate: record.exchangeRate, currencyUpdatedAt: record.currencyUpdatedAt };
}

export const onGetCurrencySwitchPreview = telefuncAction(internalOnGetCurrencySwitchPreview);
export const onSwitchCurrency = telefuncAction(internalOnSwitchCurrency);

