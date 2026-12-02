import { asc, eq } from "drizzle-orm";

import { createDrizzleDb } from "@/database/drizzle";
import { paymentProvider } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import type { CurrencyCode } from "@/lib/money";
import { readContentTranslations, type ContentTranslations } from "@/lib/content-translations";
import { buildLocalizedText, type LocalizedText } from "@/lib/i18n/localized-text";
import { getSiteSettings, storeCurrency } from "@/server/site/public-settings";
import { getProviderDefinition, parseProviderConfig, type PaymentChannel, type PaymentProviderKind, type ProviderDefinition } from "./registry";

export type { PaymentProviderKind } from "./registry";

/** Storefront-facing provider: no internal channel name or secrets. */
export type PublicPaymentProvider = {
  id: number;
  provider: PaymentProviderKind;
  displayName: LocalizedText;
  channels: PaymentChannel[];
  configStatus: "valid" | "invalid";
};

export type EnabledPaymentProvider = {
  id: number;
  provider: PaymentProviderKind;
  name: string;
  displayName: string;
  displayNameTranslations: ContentTranslations;
  instanceKey: string;
  configJson: string;
  isEnabled: boolean;
  channels: PaymentChannel[];
  configStatus: "valid" | "invalid";
};

type PaymentProviderRecord = typeof paymentProvider.$inferSelect;

export function validatePaymentProviderConfig(provider: PaymentProviderKind, configJson: string) {
  return parseProviderConfig(provider, configJson);
}

/** Whether a configured provider can charge an order in `currency`. */
export function providerSupportsCurrency(definition: ProviderDefinition, config: Record<string, unknown>, currency: CurrencyCode) {
  if (definition.supportedCurrencies === "config") {
    const configured = typeof config.currency === "string" ? config.currency.toUpperCase() : "";
    return configured === currency;
  }
  return definition.supportedCurrencies.includes(currency);
}

function buildProvider(record: PaymentProviderRecord): EnabledPaymentProvider | null {
  const definition = getProviderDefinition(record.provider);
  if (!definition) return null;
  let channels: PaymentChannel[] = [];
  let configStatus: "valid" | "invalid" = "valid";
  try {
    channels = definition.getChannels(parseProviderConfig(record.provider, record.configJson));
  } catch {
    configStatus = "invalid";
  }
  return {
    id: record.id,
    provider: record.provider as PaymentProviderKind,
    name: record.name,
    displayName: record.displayName.trim() || record.name,
    displayNameTranslations: readContentTranslations(record.displayNameTranslationsJson, ["displayName"]),
    instanceKey: record.instanceKey,
    isEnabled: record.isEnabled,
    configJson: record.configJson,
    channels,
    configStatus,
  };
}

export async function getEnabledPaymentProviders(database: D1Database): Promise<PublicPaymentProvider[]> {
  const db = createDrizzleDb(database);
  const records = await db
    .select()
    .from(paymentProvider)
    .where(eq(paymentProvider.isEnabled, true))
    .orderBy(asc(paymentProvider.sort), asc(paymentProvider.id));

  const currency = storeCurrency(await getSiteSettings(database));
  return records.flatMap((record) => {
    const built = buildProvider(record);
    if (!built || built.configStatus !== "valid") return [];
    try {
      const definition = getProviderDefinition(record.provider);
      const config = parseProviderConfig(record.provider, record.configJson) as unknown as Record<string, unknown>;
      if (!definition || !providerSupportsCurrency(definition, config, currency)) return [];
    } catch {
      return [];
    }
    return [{
      id: built.id,
      provider: built.provider,
      displayName: buildLocalizedText(built.displayName, built.displayNameTranslations, "displayName"),
      channels: built.channels,
      configStatus: built.configStatus,
    }];
  });
}

export async function getPaymentProviderById(database: D1Database, id: number): Promise<EnabledPaymentProvider | null> {
  if (!Number.isInteger(id) || id < 1) return null;
  const [record] = await createDrizzleDb(database).select().from(paymentProvider).where(eq(paymentProvider.id, id)).limit(1);
  return record ? buildProvider(record) : null;
}

export async function getPaymentProviderByInstanceKey(database: D1Database, instanceKey: string): Promise<EnabledPaymentProvider | null> {
  const key = instanceKey.trim();
  if (!key) return null;
  const [record] = await createDrizzleDb(database).select().from(paymentProvider).where(eq(paymentProvider.instanceKey, key)).limit(1);
  return record ? buildProvider(record) : null;
}

/** The pre-multi-instance row for a provider kind; used by legacy callbacks. */
export async function getLegacyPaymentProvider(database: D1Database, provider: PaymentProviderKind): Promise<EnabledPaymentProvider | null> {
  const [record] = await createDrizzleDb(database)
    .select()
    .from(paymentProvider)
    .where(eq(paymentProvider.provider, provider))
    .orderBy(asc(paymentProvider.id))
    .limit(1);
  return record ? buildProvider(record) : null;
}

async function providerMatchesCurrency(database: D1Database, provider: EnabledPaymentProvider, currency?: CurrencyCode) {
  try {
    const definition = getProviderDefinition(provider.provider);
    if (!definition) return false;
    const config = parseProviderConfig(provider.provider, provider.configJson) as unknown as Record<string, unknown>;
    const target = currency ?? storeCurrency(await getSiteSettings(database));
    return providerSupportsCurrency(definition, config, target);
  } catch {
    return false;
  }
}

export async function getEnabledPaymentProviderById(database: D1Database, id: number, currency?: CurrencyCode) {
  const provider = await getPaymentProviderById(database, id);
  if (!provider || !provider.isEnabled || provider.configStatus !== "valid") return null;
  return (await providerMatchesCurrency(database, provider, currency)) ? provider : null;
}

/** First enabled instance for a provider kind, kept for legacy scheduled reconciliation. */
export async function getEnabledPaymentProvider(database: D1Database, provider: PaymentProviderKind, currency?: CurrencyCode) {
  const configured = await getLegacyPaymentProvider(database, provider);
  if (!configured || !configured.isEnabled || configured.configStatus !== "valid") return null;
  return (await providerMatchesCurrency(database, configured, currency)) ? configured : null;
}

/** Legacy lookup used by older tests/callers; resolves the pre-multi-instance row. */
export const getPaymentProvider = getLegacyPaymentProvider;

export function requirePaymentChannel(provider: PaymentProviderKind, configJson: string, channel: string | undefined) {
  const definition = getProviderDefinition(provider);
  if (!definition) appError("PAYMENT_PROVIDER_NOT_IMPLEMENTED");
  const config = parseProviderConfig(provider, configJson);
  const selected = channel || definition.getChannels(config)[0];
  if (selected && !definition.getChannels(config).includes(selected as PaymentChannel)) appError("PAYMENT_CHANNEL_INVALID");
  return selected as PaymentChannel | undefined;
}
