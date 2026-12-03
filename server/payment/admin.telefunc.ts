import { telefuncAction } from "@/server/telefunc-action";
import { asc, count, desc, eq } from "drizzle-orm";

import { requireAdmin } from "@/server/telefunc-context";
import { paymentLog, paymentProvider, siteSetting } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { mergeJsonFormValues, redactJsonFormValues, type JsonFormSubmitValues, type JsonFormValues } from "@/lib/json-form-values";
import { normalizeContentTranslations, readContentTranslations, type ContentTranslations } from "@/lib/content-translations";
import { getPaymentUrlDefaults, getPaymentUrlPaths, getProviderDefinition, paymentProviderDefinitions, parseProviderConfig, type PaymentProviderKind } from "./registry";
import { paymentRepository } from "./repository";

function now() {
  return new Date();
}

export function rebasePaymentUrl(value: unknown, fallback: string, siteUrl: string | null) {
  if (!siteUrl || typeof value !== "string" || !value.trim()) return fallback;
  try {
    const currentOrigin = new URL(siteUrl).origin;
    const url = new URL(value, `${currentOrigin}/`);
    return `${currentOrigin}${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

export function mergePaymentUrls(provider: PaymentProviderKind, siteUrl: string | null | undefined, values: Record<string, unknown>, instanceKey?: string): Record<string, string> {
  const defaults = getPaymentUrlDefaults(provider, siteUrl, instanceKey);
  const paths = getPaymentUrlPaths(provider, instanceKey);
  const hasNotifyUrl = getProviderDefinition(provider)?.fields.some((field) => field.key === "notifyUrl") ?? false;
  if (!defaults.returnUrl || (hasNotifyUrl && !defaults.notifyUrl)) appError("PAYMENT_SITE_URL_REQUIRED");
  const origin = new URL(siteUrl!).origin;
  const rawReturnUrl = typeof values.returnUrl === "string" && values.returnUrl.trim() ? values.returnUrl.trim() : defaults.returnUrl;
  let parsedReturnUrl: URL;
  try { parsedReturnUrl = new URL(rawReturnUrl, `${origin}/`); } catch { appError("PAYMENT_RETURN_URL_INVALID"); }
  if (parsedReturnUrl.origin !== origin || parsedReturnUrl.username || parsedReturnUrl.password || !parsedReturnUrl.pathname.startsWith("/")) appError("PAYMENT_RETURN_URL_INVALID");
  if (hasNotifyUrl) {
    const rawNotifyUrl = typeof values.notifyUrl === "string" && values.notifyUrl.trim() ? values.notifyUrl.trim() : defaults.notifyUrl;
    let parsedNotifyUrl: URL;
    try { parsedNotifyUrl = new URL(rawNotifyUrl, `${origin}/`); } catch { appError("PAYMENT_NOTIFY_URL_INVALID"); }
    if (parsedNotifyUrl.origin !== origin || parsedNotifyUrl.username || parsedNotifyUrl.password || parsedNotifyUrl.pathname !== paths.notifyUrl || parsedNotifyUrl.search || parsedNotifyUrl.hash) appError("PAYMENT_NOTIFY_URL_INVALID");
  }
  const result: Record<string, string> = { returnUrl: `${parsedReturnUrl.pathname}${parsedReturnUrl.search}${parsedReturnUrl.hash}` };
  if (hasNotifyUrl) result.notifyUrl = paths.notifyUrl;
  return result;
}

export function mergePaymentProviderConfig(input: {
  provider: PaymentProviderKind;
  currentConfigJson?: string;
  values: JsonFormSubmitValues;
}) {
  const definition = getProviderDefinition(input.provider);
  if (!definition) appError("PAYMENT_PROVIDER_NOT_IMPLEMENTED");
  let existing: Record<string, unknown> = {};
  if (input.currentConfigJson) {
    try {
      const parsed: unknown = JSON.parse(input.currentConfigJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) existing = parsed as Record<string, unknown>;
    } catch { /* Invalid stored JSON cannot block a complete replacement. */ }
  }
  let config: Record<string, unknown>;
  const submittedValues: JsonFormSubmitValues = { ...(input.values ?? {}) };
  // Fields added after a configuration was stored fall back to their declared
  // default, matching what the admin form pre-fills on open.
  for (const field of definition.fields) {
    if (field.secret || field.key in submittedValues || field.key in existing) continue;
    const fallback = definition.defaults[field.key];
    if (fallback !== undefined) submittedValues[field.key] = fallback;
  }
  try { config = mergeJsonFormValues(definition.fields, submittedValues, existing); } catch { appError("PAYMENT_CONFIG_INVALID"); }
  config.schemaVersion = definition.schemaVersion;
  const configJson = JSON.stringify(config);
  try { parseProviderConfig(input.provider, configJson); } catch { appError("PAYMENT_CONFIG_INVALID"); }
  return configJson;
}

function safeProvider(record: typeof paymentProvider.$inferSelect, siteUrl: string | null) {
  const definition = getProviderDefinition(record.provider);
  if (!definition) return null;
  let parsed: Record<string, unknown> = {};
  let valid = true;
  try {
    const raw: unknown = JSON.parse(record.configJson);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
    parseProviderConfig(record.provider, record.configJson);
  } catch {
    valid = false;
  }
  const currency = definition.supportedCurrencies === "config"
    ? (typeof parsed.currency === "string" && parsed.currency.trim() ? parsed.currency.trim().toUpperCase() : "未配置")
    : definition.supportedCurrencies.join("/");
  const urls = getPaymentUrlDefaults(record.provider as PaymentProviderKind, siteUrl, record.instanceKey);
  return {
    id: record.id,
    provider: record.provider as PaymentProviderKind,
    providerTitle: definition.title,
    name: record.name,
    displayName: record.displayName.trim() || record.name,
    isEnabled: record.isEnabled,
    sort: record.sort,
    updatedAt: record.updatedAt.toISOString(),
    valid,
    currency,
    channels: valid ? definition.getChannels(parseProviderConfig(record.provider, record.configJson)) : [],
    notifyUrl: urls.notifyUrl,
    returnUrl: urls.returnUrl,
  };
}

function requireProviderId(value: unknown) {
  if (!Number.isInteger(value) || (value as number) < 1) appError("PAYMENT_PROVIDER_ID_INVALID");
  return value as number;
}

function generateInstanceKey(provider: PaymentProviderKind) {
  return `${provider.toLowerCase()}_${crypto.randomUUID()}`;
}

async function nextSort(rows: Array<{ sort: number }>) {
  return (rows[0]?.sort ?? 0) + 10;
}

async function internalOnGetPaymentProviders() {
  const { db } = requireAdmin();
  const [settings] = await db.select({ siteUrl: siteSetting.siteUrl }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1);
  const records = await db.select().from(paymentProvider).orderBy(asc(paymentProvider.sort), asc(paymentProvider.id));
  return {
    siteUrl: settings?.siteUrl ?? null,
    providers: records.flatMap((record) => {
      const provider = safeProvider(record, settings?.siteUrl ?? null);
      return provider ? [provider] : [];
    }),
  };
}

async function internalOnGetPaymentProviderDefinitions() {
  requireAdmin();
  return Object.values(paymentProviderDefinitions).map((definition) => ({
    provider: definition.provider,
    title: definition.title,
    fields: definition.fields.filter((field) => field.key !== "notifyUrl" && field.key !== "returnUrl"),
    defaults: Object.fromEntries(Object.entries(definition.defaults).filter(([key]) => key !== "notifyUrl" && key !== "returnUrl")),
  }));
}

async function internalOnGetPaymentProviderForm(input: { id: number }) {
  const { db } = requireAdmin();
  const id = requireProviderId(input?.id);
  const [record, settings] = await Promise.all([
    db.select().from(paymentProvider).where(eq(paymentProvider.id, id)).limit(1).then(([item]) => item),
    db.select({ siteUrl: siteSetting.siteUrl }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1).then(([item]) => item),
  ]);
  if (!record) appError("PAYMENT_PROVIDER_NOT_FOUND");
  const definition = getProviderDefinition(record.provider);
  if (!definition) appError("PAYMENT_PROVIDER_NOT_IMPLEMENTED");
  let parsed: Record<string, unknown> = {};
  try {
    const raw: unknown = JSON.parse(record.configJson);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
  } catch { /* Invalid stored JSON has no recoverable fields. */ }
  const urlDefaults = getPaymentUrlDefaults(record.provider as PaymentProviderKind, settings?.siteUrl ?? null, record.instanceKey);
  const displayValues = {
    ...definition.defaults,
    ...parsed,
    notifyUrl: urlDefaults.notifyUrl,
    returnUrl: rebasePaymentUrl(parsed.returnUrl, urlDefaults.returnUrl, settings?.siteUrl ?? null),
  };
  const { values, configuredSecrets } = redactJsonFormValues(definition.fields, displayValues);
  return {
    id: record.id,
    provider: record.provider as PaymentProviderKind,
    providerTitle: definition.title,
    name: record.name,
    displayName: record.displayName,
    displayNameTranslations: readContentTranslations(record.displayNameTranslationsJson, ["displayName"]),
    isEnabled: record.isEnabled,
    fields: definition.fields.filter((field) => field.key !== "notifyUrl" && field.key !== "returnUrl"),
    values: values as JsonFormValues,
    configuredSecrets,
  };
}

async function updatePaymentProvider(input: {
  id: number;
  name: string;
  displayName: string;
  displayNameTranslations?: ContentTranslations;
  isEnabled: boolean;
  values: JsonFormSubmitValues;
}) {
  const { db } = requireAdmin();
  const id = requireProviderId(input?.id);
  const name = input.name.trim();
  const displayName = input.displayName.trim();
  if (!name) appError("PAYMENT_PROVIDER_NAME_REQUIRED");
  if (!displayName) appError("PAYMENT_PROVIDER_DISPLAY_NAME_REQUIRED");
  const [record, settings] = await Promise.all([
    db.select().from(paymentProvider).where(eq(paymentProvider.id, id)).limit(1).then(([item]) => item),
    db.select({ siteUrl: siteSetting.siteUrl }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1).then(([item]) => item),
  ]);
  if (!record) appError("PAYMENT_PROVIDER_NOT_FOUND");
  const definition = getProviderDefinition(record.provider);
  if (!definition) appError("PAYMENT_PROVIDER_NOT_IMPLEMENTED");
  const urls = mergePaymentUrls(record.provider as PaymentProviderKind, settings?.siteUrl, input.values, record.instanceKey);
  const configJson = mergePaymentProviderConfig({ provider: record.provider as PaymentProviderKind, currentConfigJson: record.configJson, values: { ...input.values, ...urls } });
  const displayNameTranslations = normalizeContentTranslations(input.displayNameTranslations, ["displayName"]);
  const displayNameTranslationsJson = Object.keys(displayNameTranslations).length > 0 ? JSON.stringify(displayNameTranslations) : null;
  await db.update(paymentProvider).set({
    name,
    displayName,
    displayNameTranslationsJson,
    isEnabled: input.isEnabled,
    configJson,
    updatedAt: now(),
  }).where(eq(paymentProvider.id, id));
  return { id, provider: record.provider as PaymentProviderKind };
}

async function createPaymentProvider(input: {
  provider: PaymentProviderKind;
  name: string;
  displayName: string;
  displayNameTranslations?: ContentTranslations;
  isEnabled: boolean;
  values: JsonFormSubmitValues;
}) {
  const { db } = requireAdmin();
  const definition = getProviderDefinition(input.provider);
  if (!definition) appError("PAYMENT_PROVIDER_NOT_IMPLEMENTED");
  const name = input.name.trim();
  const displayName = input.displayName.trim();
  if (!name) appError("PAYMENT_PROVIDER_NAME_REQUIRED");
  if (!displayName) appError("PAYMENT_PROVIDER_DISPLAY_NAME_REQUIRED");
  const displayNameTranslations = normalizeContentTranslations(input.displayNameTranslations, ["displayName"]);
  const displayNameTranslationsJson = Object.keys(displayNameTranslations).length > 0 ? JSON.stringify(displayNameTranslations) : null;
  const [settings, rows] = await Promise.all([
    db.select({ siteUrl: siteSetting.siteUrl }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1).then(([record]) => record),
    db.select({ sort: paymentProvider.sort }).from(paymentProvider).orderBy(desc(paymentProvider.sort)).limit(1),
  ]);
  const instanceKey = generateInstanceKey(input.provider);
  const urls = mergePaymentUrls(input.provider, settings?.siteUrl, input.values, instanceKey);
  const configJson = mergePaymentProviderConfig({ provider: input.provider, values: { ...input.values, ...urls } });
  const timestamp = now();
  const [record] = await db.insert(paymentProvider).values({
    provider: input.provider,
    instanceKey,
    name,
    displayName,
    displayNameTranslationsJson,
    isEnabled: input.isEnabled,
    sort: await nextSort(rows),
    configJson,
    createdAt: timestamp,
    updatedAt: timestamp,
  }).returning({ id: paymentProvider.id });
  return { id: record!.id, instanceKey };
}

async function duplicatePaymentProvider(input: { id: number }) {
  const { db } = requireAdmin();
  const id = requireProviderId(input?.id);
  const [record, settings] = await Promise.all([
    db.select().from(paymentProvider).where(eq(paymentProvider.id, id)).limit(1).then(([item]) => item),
    db.select({ siteUrl: siteSetting.siteUrl }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1).then(([item]) => item),
  ]);
  if (!record) appError("PAYMENT_PROVIDER_NOT_FOUND");
  const definition = getProviderDefinition(record.provider);
  if (!definition) appError("PAYMENT_PROVIDER_NOT_IMPLEMENTED");
  const instanceKey = generateInstanceKey(record.provider as PaymentProviderKind);
  let parsed: Record<string, unknown>;
  try {
    const raw: unknown = JSON.parse(record.configJson);
    parsed = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  } catch {
    appError("PAYMENT_CONFIG_INVALID");
  }
  const urls = mergePaymentUrls(record.provider as PaymentProviderKind, settings?.siteUrl, { ...parsed, notifyUrl: "", returnUrl: "" }, instanceKey);
  const configJson = JSON.stringify({ ...parsed, ...urls, schemaVersion: definition.schemaVersion });
  try { parseProviderConfig(record.provider, configJson); } catch { appError("PAYMENT_CONFIG_INVALID"); }
  const sourceTranslations = readContentTranslations(record.displayNameTranslationsJson, ["displayName"]);
  const translatedDisplayNames = Object.fromEntries(Object.entries(sourceTranslations).map(([locale, content]) => [locale, { displayName: `${content?.displayName || record.displayName}-副本` }]));
  const displayNameTranslationsJson = Object.keys(translatedDisplayNames).length > 0 ? JSON.stringify(translatedDisplayNames) : null;
  const [rows, timestamp] = await Promise.all([
    db.select({ sort: paymentProvider.sort }).from(paymentProvider).orderBy(desc(paymentProvider.sort)).limit(1),
    Promise.resolve(now()),
  ]);
  const [created] = await db.insert(paymentProvider).values({
    provider: record.provider,
    instanceKey,
    name: `${record.name}-副本`,
    displayName: `${record.displayName || record.name}-副本`,
    displayNameTranslationsJson,
    isEnabled: false,
    sort: await nextSort(rows),
    configJson,
    createdAt: timestamp,
    updatedAt: timestamp,
  }).returning({ id: paymentProvider.id });
  return { id: created!.id, instanceKey };
}

async function setPaymentProviderEnabled(input: { id: number; isEnabled: boolean }) {
  const { db } = requireAdmin();
  const id = requireProviderId(input?.id);
  const [record] = await db.select().from(paymentProvider).where(eq(paymentProvider.id, id)).limit(1);
  if (!record) appError("PAYMENT_PROVIDER_NOT_FOUND");
  if (input.isEnabled) {
    try { parseProviderConfig(record.provider, record.configJson); } catch { appError("PAYMENT_CONFIG_INVALID"); }
  }
  await db.update(paymentProvider).set({ isEnabled: input.isEnabled, updatedAt: now() }).where(eq(paymentProvider.id, id));
  return { id, isEnabled: input.isEnabled };
}

async function deletePaymentProvider(input: { id: number }) {
  const { db } = requireAdmin();
  const id = requireProviderId(input?.id);
  const [record] = await db.select({ id: paymentProvider.id }).from(paymentProvider).where(eq(paymentProvider.id, id)).limit(1);
  if (!record) appError("PAYMENT_PROVIDER_NOT_FOUND");
  await db.delete(paymentProvider).where(eq(paymentProvider.id, id));
  return { id };
}

async function internalOnGetPaymentLogs(input?: { provider?: PaymentProviderKind; page?: number; pageSize?: number }) {
  const { database, db } = requireAdmin();
  const page = Math.max(1, Math.floor(input?.page ?? 1));
  const pageSize = Math.min(100, Math.max(10, Math.floor(input?.pageSize ?? 20)));
  const provider = input?.provider;
  const rows = await paymentRepository(database).listLogs({ provider, page, pageSize });
  const where = provider ? eq(paymentLog.provider, provider) : undefined;
  const [total] = await db.select({ value: count() }).from(paymentLog).where(where);
  return { rows, total: total?.value ?? 0, page, pageSize };
}

async function clearPaymentLogs() {
  const { db } = requireAdmin();
  await db.delete(paymentLog);
}

export const onGetPaymentProviders = telefuncAction(internalOnGetPaymentProviders);
export const onGetPaymentProviderDefinitions = telefuncAction(internalOnGetPaymentProviderDefinitions);
export const onGetPaymentProviderForm = telefuncAction(internalOnGetPaymentProviderForm);
export const onCreatePaymentProvider = telefuncAction(createPaymentProvider);
export const onUpdatePaymentProvider = telefuncAction(updatePaymentProvider);
export const onDuplicatePaymentProvider = telefuncAction(duplicatePaymentProvider);
export const onSetPaymentProviderEnabled = telefuncAction(setPaymentProviderEnabled);
export const onDeletePaymentProvider = telefuncAction(deletePaymentProvider);
export const onGetPaymentLogs = telefuncAction(internalOnGetPaymentLogs);
export const onClearPaymentLogs = telefuncAction(clearPaymentLogs);
