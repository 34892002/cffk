import { and, asc, eq, ne } from "drizzle-orm";
import type { AppDb } from "@/database/drizzle";
import {
  emailTemplate,
  paymentProvider,
  pushChannelConfig,
  pushPolicy,
  s3Config,
  siteSetting,
  supplierAccount,
  supplierSyncSettings,
} from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { parseEmailTemplateConfig, parseS3Config, type EmailTemplateConfig } from "@/lib/config-schemas";
import {
  SITE_TRANSLATION_FIELDS,
  normalizeContentTranslations,
  readContentTranslations,
  serializeContentTranslations,
  type ContentTranslationLocale,
  type ContentTranslations,
} from "@/lib/content-translations";
import type {
  MigrationEntityCounts,
  MigrationPaymentProvider,
  MigrationPaymentProviderKind,
  MigrationPackageData,
  MigrationPushChannel,
  MigrationPushChannelKind,
  MigrationPushPolicy,
  MigrationPushScene,
  MigrationS3Config,
  MigrationSiteSettings,
  MigrationSupplierAccount,
  MigrationSupplierSyncSettings,
  MigrationTemplatesAndPolicies,
} from "@/lib/migration-schema";
import { BASE_CURRENCY, isCurrencyCode, parseExchangeRate } from "@/lib/money";
import { validateSiteSettingsInput } from "@/lib/validators/site";
import { emailTemplateDefinitions, getEmailTemplateDefinition } from "@/server/email/template-definitions";
import { rebasePaymentUrl } from "@/server/payment/admin.telefunc";
import { getPaymentUrlDefaults, getPaymentUrlPaths, getProviderDefinition, parseProviderConfig } from "@/server/payment/registry";
import { isValidEmailProviderConfig, parseEmailProviderConfigForKind, type EmailProviderKind } from "@/server/push/provider-definitions";
import { parseTelegramProviderConfig } from "@/server/push/telegram-provider";
import { parseThirdPartyProviderConfig } from "@/server/push/third-party-provider";
import { invalidateSiteSettings } from "@/server/site/public-settings";
import {
  normalizeLegacyProtocolVersion,
  protocolVersionForProvider,
  supplierAccountInputSchema,
  supplierCredentialsSchema,
  supplierSyncSettingsSchema,
} from "@/server/supplier/schema";

const KNOWN_SITE_ERRORS = new Set([
  "SITE_NAME_REQUIRED",
  "SITE_NAME_TOO_LONG",
  "SITE_URL_INVALID",
  "SITE_SUBTITLE_TOO_LONG",
  "SITE_LOGO_URL_INVALID",
  "SITE_FAVICON_URL_INVALID",
  "SITE_NOTICE_TOO_LONG",
  "SITE_SUPPORT_CONTACT_TOO_LONG",
  "SITE_FOOTER_TEXT_TOO_LONG",
  "SITE_ORDER_NOTICE_TOO_LONG",
  "SITE_HEAD_CODE_TOO_LONG",
  "SITE_FOOTER_CODE_TOO_LONG",
  "SITE_HEAD_CODE_UNCLOSED",
  "SITE_HEAD_CODE_INVALID_TAG",
  "SITE_FOOTER_CODE_UNCLOSED",
  "SITE_FOOTER_CODE_FORBIDDEN_TAG",
  "SITE_TIMEZONE_INVALID",
]);

function recordCount(counts: MigrationEntityCounts, action: "create" | "update" | "skip") {
  counts.total += 1;
  counts[action] += 1;
}

function templateVariables(value: string) {
  return [...value.matchAll(/{{\s*([A-Za-z0-9_.-]+)\s*}}/g)].map((match) => match[1]).filter((key): key is string => Boolean(key));
}

function channelLabel(channel: MigrationPushChannelKind) {
  if (channel === "EMAIL") return "电子邮件";
  if (channel === "WECHAT") return "微信三方";
  return "Telegram";
}

function pushChannelMatchKey(channel: MigrationPushChannelKind, provider: string, name: string) {
  return channel === "TELEGRAM" ? "TELEGRAM" : `${channel}::${provider}::${name.trim()}`;
}

function normalizedSupplierOrigin(baseUrl: string) {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") appError("SUPPLIER_URL_INVALID");
    return url.origin;
  } catch {
    appError("SUPPLIER_URL_INVALID");
  }
}

function supplierMatchKey(provider: string, origin: string, protocolVersion: string, name: string) {
  return `${provider}::${origin}::${protocolVersion}::${name.trim()}`;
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

export function parseValidPushChannelRow(row: {
  channel: MigrationPushChannelKind;
  provider: string;
  configJson: string;
}): Record<string, unknown> | null {
  try {
    if (row.channel === "EMAIL") {
      if (row.provider !== "API" && row.provider !== "SMTP" && row.provider !== "CLOUDFLARE") return null;
      return parseEmailProviderConfigForKind(row.provider as EmailProviderKind, row.configJson) as unknown as Record<string, unknown>;
    }
    if (row.channel === "WECHAT") {
      return parseThirdPartyProviderConfig(row.configJson) as unknown as Record<string, unknown>;
    }
    return parseTelegramProviderConfig(row.configJson) as unknown as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseValidPaymentProviderRow(row: {
  provider: string;
  configJson: string;
}): Record<string, unknown> | null {
  try {
    parseProviderConfig(row.provider, row.configJson);
    const parsed: unknown = JSON.parse(row.configJson);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function isValidS3ConfigRow(row: typeof s3Config.$inferSelect | undefined): row is typeof s3Config.$inferSelect {
  if (!row || !row.accessKeyId?.trim() || !row.secretAccessKey?.trim()) return false;
  try {
    parseS3Config(row.configJson);
    return true;
  } catch {
    return false;
  }
}

export function parseValidEmailTemplateRow(row: typeof emailTemplate.$inferSelect): EmailTemplateConfig | null {
  if (!emailTemplateDefinitions.some((def) => def.scene === row.scene)) return null;
  try {
    return parseEmailTemplateConfig(row.templateJson);
  } catch {
    return null;
  }
}

export function parseValidSupplierAccountRow(row: typeof supplierAccount.$inferSelect): MigrationSupplierAccount | null {
  try {
    const protocolVersion = normalizeLegacyProtocolVersion(row.provider, row.protocolVersion);
    const credentials: unknown = JSON.parse(row.credentialsJson);
    const parsedCreds = supplierCredentialsSchema.safeParse({ provider: row.provider, credentials });
    if (!parsedCreds.success) return null;
    return {
      id: row.id,
      provider: row.provider,
      protocolVersion,
      baseUrl: row.baseUrl,
      name: row.name,
      currency: row.currency,
      currencyDecimals: row.currencyDecimals,
      credentials: parsedCreds.data.credentials as Record<string, unknown>,
      reserveBalanceMinor: row.reserveBalanceMinor,
      lowBalanceMinor: row.lowBalanceMinor,
      maxOrderCostMinor: row.maxOrderCostMinor ?? null,
      enabled: row.enabled === true,
    };
  } catch {
    return null;
  }
}

export async function exportSiteSettingsData(db: AppDb): Promise<MigrationSiteSettings | undefined> {
  const [row] = await db.select().from(siteSetting).where(eq(siteSetting.id, 1)).limit(1);
  if (!row) return undefined;
  return {
    siteName: row.siteName,
    siteUrl: row.siteUrl ?? null,
    siteSubtitle: row.siteSubtitle ?? null,
    logo: row.logo ?? null,
    logoIcon: row.logoIcon ?? null,
    notice: row.notice ?? null,
    noticePopupEnabled: row.noticePopupEnabled === true,
    noticePopupAlways: row.noticePopupAlways === true,
    supportContact: row.supportContact ?? null,
    footerText: row.footerText ?? null,
    orderNotice: row.orderNotice ?? null,
    headCode: row.headCode ?? null,
    footerCode: row.footerCode ?? null,
    translations: readContentTranslations(row.translationsJson, SITE_TRANSLATION_FIELDS),
    registrationEnabled: row.registrationEnabled === true,
    checkoutTurnstileEnabled: row.checkoutTurnstileEnabled === true,
    timezone: row.timezone,
    currency: row.currency,
    exchangeRate: row.exchangeRate,
  };
}

export async function exportTemplatesAndPoliciesData(db: AppDb): Promise<MigrationTemplatesAndPolicies> {
  const [templateRows, policyRows] = await Promise.all([
    db.select().from(emailTemplate).orderBy(asc(emailTemplate.id)),
    db.select().from(pushPolicy).orderBy(asc(pushPolicy.id)),
  ]);

  const emailTemplates = templateRows.flatMap((row) => {
    const config = parseValidEmailTemplateRow(row);
    if (!config) return [];
    const translations: Record<string, { subject: string; body: string }> = {};
    if (config.translations) {
      for (const [locale, content] of Object.entries(config.translations)) {
        if (content) translations[locale] = { subject: content.subject, body: content.body };
      }
    }
    return [{
      scene: row.scene,
      name: row.name,
      subject: config.subject,
      body: config.body,
      format: config.format,
      variables: config.variables ?? [],
      translations,
    }];
  });

  const pushPolicies: MigrationPushPolicy[] = policyRows.map((row) => {
    let channels: MigrationPushChannelKind[] = [];
    try {
      const parsed: unknown = JSON.parse(row.channelsJson);
      if (Array.isArray(parsed)) {
        channels = [...new Set(parsed.filter((item): item is MigrationPushChannelKind => item === "EMAIL" || item === "WECHAT" || item === "TELEGRAM"))];
      }
    } catch {
      channels = [];
    }
    return {
      messageType: row.messageType,
      scene: row.scene,
      channels,
      isEnabled: row.isEnabled === true,
    };
  });

  return { emailTemplates, pushPolicies };
}

export async function exportPaymentProvidersData(db: AppDb): Promise<MigrationPaymentProvider[]> {
  const rows = await db.select().from(paymentProvider).orderBy(asc(paymentProvider.sort), asc(paymentProvider.id));
  return rows.flatMap((row) => {
    const config = parseValidPaymentProviderRow(row);
    if (!config) return [];
    return [{
      provider: row.provider as MigrationPaymentProviderKind,
      instanceKey: row.instanceKey,
      name: row.name,
      displayName: row.displayName,
      displayNameTranslations: readContentTranslations(row.displayNameTranslationsJson, ["displayName"]),
      isEnabled: row.isEnabled === true,
      sort: row.sort,
      config,
    }];
  });
}

export async function exportPushChannelsData(db: AppDb): Promise<MigrationPushChannel[]> {
  const rows = await db.select().from(pushChannelConfig).orderBy(asc(pushChannelConfig.id));
  return rows.flatMap((row) => {
    const config = parseValidPushChannelRow(row);
    if (!config) return [];
    return [{
      channel: row.channel,
      provider: row.provider,
      name: row.name,
      isEnabled: row.isEnabled === true,
      config,
    }];
  });
}

export async function exportS3ConfigData(db: AppDb): Promise<MigrationS3Config | undefined> {
  const [row] = await db.select().from(s3Config).where(eq(s3Config.id, 1)).limit(1);
  if (!isValidS3ConfigRow(row)) return undefined;
  const parsed = parseS3Config(row.configJson);
  return {
    endpoint: parsed.endpoint,
    region: parsed.region,
    bucket: parsed.bucket,
    pathPrefix: parsed.pathPrefix,
    cacheControl: parsed.cacheControl,
    forcePathStyle: parsed.forcePathStyle,
    accessKeyId: row.accessKeyId!.trim(),
    secretAccessKey: row.secretAccessKey!.trim(),
  };
}

export async function exportSuppliersData(db: AppDb): Promise<{ accounts: MigrationSupplierAccount[]; syncSettings: MigrationSupplierSyncSettings | null }> {
  const [accountRows, syncRows] = await Promise.all([
    db.select().from(supplierAccount).orderBy(asc(supplierAccount.createdAt), asc(supplierAccount.id)),
    db.select().from(supplierSyncSettings).where(eq(supplierSyncSettings.id, 1)).limit(1),
  ]);
  const accounts = accountRows.flatMap((row) => {
    const mapped = parseValidSupplierAccountRow(row);
    return mapped ? [mapped] : [];
  });
  const syncRow = syncRows[0];
  return {
    accounts,
    syncSettings: syncRow ? { enabled: syncRow.enabled === true, intervalMs: syncRow.intervalMs } : null,
  };
}

export type PlannedPushChannel = {
  action: "create" | "update" | "skip";
  existingId?: number;
  channel: MigrationPushChannelKind;
  provider: string;
  name: string;
  isEnabled: boolean;
  configJson: string;
};

export type PlannedSiteSettings = {
  action: "create" | "update" | "skip";
  siteName: string;
  siteUrl: string | null;
  siteSubtitle: string | null;
  logo: string | null;
  logoIcon: string | null;
  notice: string | null;
  noticePopupEnabled: boolean;
  noticePopupAlways: boolean;
  supportContact: string | null;
  footerText: string | null;
  orderNotice: string | null;
  headCode: string | null;
  footerCode: string | null;
  translationsJson: string | null;
  registrationEnabled: boolean;
  checkoutTurnstileEnabled: boolean;
  timezone: string;
  currency: string;
  exchangeRate: number;
};

export type PlannedEmailTemplate = {
  action: "create" | "update" | "skip";
  existingId?: number;
  scene: typeof emailTemplate.$inferSelect["scene"];
  name: string;
  templateJson: string;
};

export type PlannedPushPolicy = {
  action: "create" | "update" | "skip";
  existingId?: number;
  messageType: "NORMAL" | "ADMIN";
  scene: MigrationPushScene;
  channelsJson: string;
  isEnabled: boolean;
};

export type PlannedS3Config = {
  action: "create" | "update" | "skip";
  configJson: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export type PlannedSupplierAccount = {
  action: "create" | "update" | "skip";
  id: string;
  provider: "acg" | "dujiao_next";
  protocolVersion: string;
  baseUrl: string;
  normalizedApiOrigin: string;
  name: string;
  currency: string;
  currencyDecimals: number;
  credentialsJson: string;
  credentialsChanged: boolean;
  reserveBalanceMinor: string;
  lowBalanceMinor: string;
  maxOrderCostMinor: string | null;
  enabled: boolean;
};

export type PlannedSupplierSyncSettings = {
  action: "create" | "update" | "skip";
  enabled: boolean;
  intervalMs: number;
};

export type PlannedPaymentProvider = {
  action: "create" | "update" | "skip";
  existingId?: number;
  provider: MigrationPaymentProviderKind;
  instanceKey: string;
  name: string;
  displayName: string;
  displayNameTranslationsJson: string | null;
  isEnabled: boolean;
  sort: number;
  configJson: string;
};

export type ConfigMigrationPlan = {
  pushChannels: PlannedPushChannel[];
  disableExistingPushChannels: Set<MigrationPushChannelKind>;
  siteSettings: PlannedSiteSettings | null;
  emailTemplates: PlannedEmailTemplate[];
  pushPolicies: PlannedPushPolicy[];
  s3Config: PlannedS3Config | null;
  supplierAccounts: PlannedSupplierAccount[];
  supplierSyncSettings: PlannedSupplierSyncSettings | null;
  paymentProviders: PlannedPaymentProvider[];
  effectiveSiteUrl: string | null;
  existingPaymentIdByInstanceKey: Map<string, number>;
  availablePaymentInstanceKeys: Set<string>;
};

export async function planConfigMigration(
  db: AppDb,
  data: MigrationPackageData,
  conflictMode: "skip" | "overwrite",
  counts: {
    siteSettings: MigrationEntityCounts;
    emailTemplates: MigrationEntityCounts;
    pushPolicies: MigrationEntityCounts;
    paymentProviders: MigrationEntityCounts;
    pushChannels: MigrationEntityCounts;
    s3Config: MigrationEntityCounts;
    supplierAccounts: MigrationEntityCounts;
    supplierSyncSettings: MigrationEntityCounts;
  },
  warnings: string[],
): Promise<ConfigMigrationPlan> {
  const [
    existingPushRows,
    existingSiteRows,
    existingTemplateRows,
    existingPolicyRows,
    existingS3Rows,
    existingSupplierRows,
    existingSupplierSyncRows,
    existingPaymentRows,
  ] = await Promise.all([
    db.select().from(pushChannelConfig),
    db.select().from(siteSetting).where(eq(siteSetting.id, 1)).limit(1),
    db.select().from(emailTemplate),
    db.select().from(pushPolicy),
    db.select().from(s3Config).where(eq(s3Config.id, 1)).limit(1),
    db.select().from(supplierAccount),
    db.select().from(supplierSyncSettings).where(eq(supplierSyncSettings.id, 1)).limit(1),
    db.select().from(paymentProvider),
  ]);

  // 1. Push channels
  const existingPushByKey = new Map<string, typeof existingPushRows[number]>();
  const existingEnabledByChannel = new Map<MigrationPushChannelKind, number[]>();
  for (const row of existingPushRows) {
    existingPushByKey.set(pushChannelMatchKey(row.channel, row.provider, row.name), row);
    if (row.isEnabled) {
      const list = existingEnabledByChannel.get(row.channel);
      if (list) list.push(row.id);
      else existingEnabledByChannel.set(row.channel, [row.id]);
    }
  }

  const plannedPushChannels: PlannedPushChannel[] = [];
  const seenPushKeys = new Set<string>();
  const chosenEnabledByChannel = new Map<MigrationPushChannelKind, string>();
  const disableExistingPushChannels = new Set<MigrationPushChannelKind>();

  for (const item of data.pushChannels ?? []) {
    const name = item.name.trim();
    if (!name || name.length > 120) appError("MIGRATION_DATA_INVALID");
    let provider = item.provider.trim();
    let configJson: string;

    if (item.channel === "EMAIL") {
      if (provider !== "API" && provider !== "SMTP" && provider !== "CLOUDFLARE") appError("EMAIL_PROVIDER_INVALID");
      const rawJson = JSON.stringify({ ...item.config, schemaVersion: 1 });
      try {
        configJson = JSON.stringify({ schemaVersion: 1, ...parseEmailProviderConfigForKind(provider as EmailProviderKind, rawJson) });
      } catch {
        appError("EMAIL_PROVIDER_INVALID");
      }
    } else if (item.channel === "WECHAT") {
      provider = "HTTP_JSON";
      const rawJson = JSON.stringify({ ...item.config, schemaVersion: 1 });
      try {
        configJson = JSON.stringify(parseThirdPartyProviderConfig(rawJson));
      } catch {
        appError("THIRD_PARTY_CONFIG_INVALID");
      }
    } else {
      provider = "TELEGRAM_BOT";
      const rawJson = JSON.stringify({ ...item.config, schemaVersion: 1 });
      try {
        configJson = JSON.stringify(parseTelegramProviderConfig(rawJson));
      } catch {
        appError("TELEGRAM_CONFIG_INVALID");
      }
    }

    const key = pushChannelMatchKey(item.channel, provider, name);
    if (seenPushKeys.has(key)) appError("MIGRATION_DUPLICATE_KEY");
    seenPushKeys.add(key);

    const existing = existingPushByKey.get(key);
    if (existing && conflictMode === "skip") {
      recordCount(counts.pushChannels, "skip");
      continue;
    }

    let isEnabled = item.isEnabled === true;
    if (isEnabled) {
      const existingEnabled = existingEnabledByChannel.get(item.channel) ?? [];
      const hasOtherExistingEnabled = existingEnabled.some((id) => id !== existing?.id);
      if (chosenEnabledByChannel.has(item.channel)) {
        isEnabled = false;
        warnings.push(`${channelLabel(item.channel)}渠道同一时间仅可启用一条，「${name}」已设为停用。`);
      } else if (conflictMode === "skip" && hasOtherExistingEnabled) {
        isEnabled = false;
        warnings.push(`目标站点已存在启用的${channelLabel(item.channel)}渠道，导入渠道「${name}」已设为停用。`);
      } else {
        chosenEnabledByChannel.set(item.channel, key);
        if (hasOtherExistingEnabled) disableExistingPushChannels.add(item.channel);
      }
    }

    const action: "create" | "update" = existing ? "update" : "create";
    plannedPushChannels.push({
      action,
      ...(existing ? { existingId: existing.id } : {}),
      channel: item.channel,
      provider,
      name,
      isEnabled,
      configJson,
    });
    recordCount(counts.pushChannels, action);
  }

  // Determine whether a valid EMAIL channel will be enabled after this import.
  const finalEmailState = new Map<number, { provider: string; isEnabled: boolean; configJson: string }>();
  for (const row of existingPushRows) {
    if (row.channel !== "EMAIL") continue;
    finalEmailState.set(row.id, {
      provider: row.provider,
      isEnabled: disableExistingPushChannels.has("EMAIL") ? false : row.isEnabled === true,
      configJson: row.configJson,
    });
  }
  let willHaveEnabledEmail = false;
  for (const item of plannedPushChannels) {
    if (item.channel !== "EMAIL") continue;
    if (item.existingId !== undefined) {
      finalEmailState.set(item.existingId, { provider: item.provider, isEnabled: item.isEnabled, configJson: item.configJson });
    } else if (item.isEnabled && isValidEmailProviderConfig(item.provider, item.configJson)) {
      willHaveEnabledEmail = true;
    }
  }
  if (!willHaveEnabledEmail) {
    for (const row of finalEmailState.values()) {
      if (row.isEnabled && isValidEmailProviderConfig(row.provider, row.configJson)) {
        willHaveEnabledEmail = true;
        break;
      }
    }
  }

  // 2. Site settings
  const existingSite = existingSiteRows[0];
  let plannedSiteSettings: PlannedSiteSettings | null = null;
  let effectiveSiteUrl = existingSite?.siteUrl ?? null;

  if (data.siteSettings) {
    const item = data.siteSettings;
    let validated: ReturnType<typeof validateSiteSettingsInput>;
    try {
      validated = validateSiteSettingsInput({
        siteName: item.siteName,
        siteUrl: item.siteUrl,
        siteSubtitle: item.siteSubtitle,
        logo: item.logo,
        logoIcon: item.logoIcon,
        notice: item.notice,
        noticePopupEnabled: item.noticePopupEnabled,
        noticePopupAlways: item.noticePopupAlways,
        supportContact: item.supportContact,
        footerText: item.footerText,
        orderNotice: item.orderNotice,
        headCode: item.headCode,
        footerCode: item.footerCode,
        registrationEnabled: item.registrationEnabled,
        timezone: item.timezone,
      });
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      if (KNOWN_SITE_ERRORS.has(code)) appError(code);
      appError("MIGRATION_DATA_INVALID");
    }

    if (!isCurrencyCode(item.currency)) appError("SITE_CURRENCY_INVALID");
    const currency = item.currency;
    const exchangeRate = currency === BASE_CURRENCY ? 1 : parseExchangeRate(item.exchangeRate);
    if (exchangeRate === null) appError("SITE_EXCHANGE_RATE_INVALID");

    const translationsJson = serializeContentTranslations(normalizeSiteTranslations(item.translations), SITE_TRANSLATION_FIELDS);

    if (existingSite && conflictMode === "skip") {
      recordCount(counts.siteSettings, "skip");
      effectiveSiteUrl = existingSite.siteUrl ?? null;
    } else {
      let registrationEnabled = validated.registrationEnabled;
      if (registrationEnabled && !willHaveEnabledEmail) {
        registrationEnabled = false;
        warnings.push("当前站点未启用邮件渠道，站点配置中的「开放用户注册」已暂设为关闭。");
      }
      if (existingSite && existingSite.siteUrl && existingSite.siteUrl !== validated.siteUrl) {
        warnings.push("已覆盖站点地址（siteUrl），请核对新站域名及支付回调配置。");
      }
      const action: "create" | "update" = existingSite ? "update" : "create";
      plannedSiteSettings = {
        action,
        ...validated,
        registrationEnabled,
        checkoutTurnstileEnabled: item.checkoutTurnstileEnabled === true,
        translationsJson,
        currency,
        exchangeRate,
      };
      effectiveSiteUrl = validated.siteUrl;
      recordCount(counts.siteSettings, action);
    }
  }

  // 3. Email templates and push policies
  const existingTemplateByScene = new Map(existingTemplateRows.map((row) => [row.scene, row]));
  const plannedEmailTemplates: PlannedEmailTemplate[] = [];
  const seenTemplateScenes = new Set<string>();
  const existingPolicyByKey = new Map(existingPolicyRows.map((row) => [`${row.messageType}:${row.scene}`, row]));
  const plannedPushPolicies: PlannedPushPolicy[] = [];
  const seenPolicyKeys = new Set<string>();

  if (data.templatesAndPolicies) {
    for (const item of data.templatesAndPolicies.emailTemplates) {
      if (!emailTemplateDefinitions.some((def) => def.scene === item.scene)) appError("EMAIL_TEMPLATE_NOT_FOUND");
      if (seenTemplateScenes.has(item.scene)) appError("MIGRATION_DUPLICATE_KEY");
      seenTemplateScenes.add(item.scene);

      const scene = item.scene as typeof emailTemplate.$inferSelect["scene"];
      const name = item.name.trim();
      if (!name || name.length > 120) appError("EMAIL_TEMPLATE_NAME_REQUIRED");
      const definition = getEmailTemplateDefinition(scene);
      const allowedVars = new Set(definition.variables.map((v) => v.key));
      const format = item.format === "html" ? "html" : "text";
      const translations = item.translations && Object.keys(item.translations).length > 0 ? item.translations : undefined;

      const templateJson = JSON.stringify({
        subject: item.subject,
        body: item.body,
        format,
        variables: item.variables,
        ...(translations ? { translations } : {}),
      });
      let parsedTemplate: EmailTemplateConfig;
      try {
        parsedTemplate = parseEmailTemplateConfig(templateJson);
      } catch {
        appError("EMAIL_TEMPLATE_INVALID");
      }

      const contents = [{ subject: parsedTemplate.subject, body: parsedTemplate.body }, ...Object.values(parsedTemplate.translations ?? {})];
      const usedVars = contents.flatMap((c) => c ? [...templateVariables(c.subject), ...templateVariables(c.body)] : []);
      if (usedVars.some((v) => !allowedVars.has(v))) appError("EMAIL_TEMPLATE_VARIABLE_INVALID");
      const normalizedJson = JSON.stringify({
        subject: parsedTemplate.subject,
        body: parsedTemplate.body,
        format: parsedTemplate.format,
        variables: [...new Set(usedVars)],
        ...(parsedTemplate.translations ? { translations: parsedTemplate.translations } : {}),
      });

      const existing = existingTemplateByScene.get(scene);
      if (existing && conflictMode === "skip") {
        recordCount(counts.emailTemplates, "skip");
        continue;
      }
      const action: "create" | "update" = existing ? "update" : "create";
      plannedEmailTemplates.push({
        action,
        ...(existing ? { existingId: existing.id } : {}),
        scene,
        name,
        templateJson: normalizedJson,
      });
      recordCount(counts.emailTemplates, action);
    }

    for (const item of data.templatesAndPolicies.pushPolicies) {
      const key = `${item.messageType}:${item.scene}`;
      if (seenPolicyKeys.has(key)) appError("MIGRATION_DUPLICATE_KEY");
      seenPolicyKeys.add(key);

      const channels = [...new Set(item.channels)];
      if (item.messageType === "NORMAL" && channels.some((ch) => ch !== "EMAIL")) {
        appError("PUSH_POLICY_CHANNEL_FORBIDDEN");
      }

      const existing = existingPolicyByKey.get(key);
      if (existing && conflictMode === "skip") {
        recordCount(counts.pushPolicies, "skip");
        continue;
      }
      const action: "create" | "update" = existing ? "update" : "create";
      plannedPushPolicies.push({
        action,
        ...(existing ? { existingId: existing.id } : {}),
        messageType: item.messageType,
        scene: item.scene,
        channelsJson: JSON.stringify(channels),
        isEnabled: item.isEnabled === true,
      });
      recordCount(counts.pushPolicies, action);
    }
  }

  // 4. S3 config
  let plannedS3Config: PlannedS3Config | null = null;
  if (data.s3Config) {
    const item = data.s3Config;
    let configJson: string;
    try {
      const parsed = parseS3Config(JSON.stringify({
        schemaVersion: 2,
        endpoint: item.endpoint,
        region: item.region,
        bucket: item.bucket,
        pathPrefix: item.pathPrefix,
        cacheControl: item.cacheControl,
        forcePathStyle: item.forcePathStyle,
      }));
      configJson = JSON.stringify(parsed);
    } catch {
      appError("S3_CONFIG_INVALID");
    }
    const accessKeyId = item.accessKeyId.trim();
    const secretAccessKey = item.secretAccessKey.trim();
    if (!accessKeyId || !secretAccessKey) appError("S3_CREDENTIALS_UNAVAILABLE");

    const existing = existingS3Rows[0];
    if (existing && conflictMode === "skip") {
      recordCount(counts.s3Config, "skip");
    } else {
      const action: "create" | "update" = existing ? "update" : "create";
      plannedS3Config = { action, configJson, accessKeyId, secretAccessKey };
      recordCount(counts.s3Config, action);
      warnings.push("S3 配置仅迁移连接参数与凭据，不包含存储桶内的媒体文件及媒体库索引记录。");
    }
  }

  // 5. Suppliers
  const existingSupplierByKey = new Map(existingSupplierRows.map((row) => [
    supplierMatchKey(row.provider, row.normalizedApiOrigin, row.protocolVersion, row.name),
    row,
  ]));
  const usedSupplierIds = new Set(existingSupplierRows.map((row) => row.id));
  const plannedSupplierAccounts: PlannedSupplierAccount[] = [];
  let plannedSupplierSyncSettings: PlannedSupplierSyncSettings | null = null;

  if (data.suppliers) {
    const seenSupplierKeys = new Set<string>();
    let hasDujiaoCallbackAccount = false;

    for (const item of data.suppliers.accounts) {
      const parsedInput = supplierAccountInputSchema.safeParse(item);
      if (!parsedInput.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
      const parsedCreds = supplierCredentialsSchema.safeParse({ provider: item.provider, credentials: item.credentials });
      if (!parsedCreds.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");

      let protocolVersion: string;
      try {
        protocolVersion = protocolVersionForProvider(parsedInput.data.provider, parsedInput.data.protocolVersion);
      } catch {
        appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
      }

      const origin = normalizedSupplierOrigin(parsedInput.data.baseUrl);
      const matchKey = supplierMatchKey(parsedInput.data.provider, origin, protocolVersion, parsedInput.data.name);
      if (seenSupplierKeys.has(matchKey)) appError("MIGRATION_DUPLICATE_KEY");
      seenSupplierKeys.add(matchKey);

      const credentialsJson = JSON.stringify(parsedCreds.data.credentials);
      const existing = existingSupplierByKey.get(matchKey);
      if (existing && conflictMode === "skip") {
        recordCount(counts.supplierAccounts, "skip");
        continue;
      }

      let id: string;
      if (existing) {
        id = existing.id;
      } else if (item.id && item.id.trim() && item.id.trim().length <= 128 && !usedSupplierIds.has(item.id.trim())) {
        id = item.id.trim();
        usedSupplierIds.add(id);
      } else {
        id = crypto.randomUUID();
        usedSupplierIds.add(id);
      }

      const action: "create" | "update" = existing ? "update" : "create";
      plannedSupplierAccounts.push({
        action,
        id,
        provider: parsedInput.data.provider,
        protocolVersion,
        baseUrl: parsedInput.data.baseUrl,
        normalizedApiOrigin: origin,
        name: parsedInput.data.name,
        currency: parsedInput.data.currency,
        currencyDecimals: parsedInput.data.currencyDecimals,
        credentialsJson,
        credentialsChanged: existing ? existing.credentialsJson !== credentialsJson : false,
        reserveBalanceMinor: parsedInput.data.reserveBalanceMinor,
        lowBalanceMinor: parsedInput.data.lowBalanceMinor,
        maxOrderCostMinor: parsedInput.data.maxOrderCostMinor,
        enabled: parsedInput.data.enabled,
      });
      if (parsedInput.data.provider === "dujiao_next") hasDujiaoCallbackAccount = true;
      recordCount(counts.supplierAccounts, action);
    }

    if (hasDujiaoCallbackAccount) {
      warnings.push("已导入独角数卡 Next 供应商账号，请在迁移后核对并更新上游后台的回调地址。");
    }

    if (data.suppliers.syncSettings) {
      const parsedSync = supplierSyncSettingsSchema.safeParse(data.suppliers.syncSettings);
      if (!parsedSync.success) appError("MIGRATION_DATA_INVALID");
      const existingSync = existingSupplierSyncRows[0];
      if (existingSync && conflictMode === "skip") {
        recordCount(counts.supplierSyncSettings, "skip");
      } else {
        const action: "create" | "update" = existingSync ? "update" : "create";
        plannedSupplierSyncSettings = { action, enabled: parsedSync.data.enabled, intervalMs: parsedSync.data.intervalMs };
        recordCount(counts.supplierSyncSettings, action);
      }
    }
  }

  // 6. Payment providers
  const existingPaymentByKey = new Map(existingPaymentRows.map((row) => [row.instanceKey, row]));
  const existingPaymentIdByInstanceKey = new Map(existingPaymentRows.map((row) => [row.instanceKey, row.id]));
  const availablePaymentInstanceKeys = new Set(existingPaymentRows.map((row) => row.instanceKey));
  const plannedPaymentProviders: PlannedPaymentProvider[] = [];
  const seenPaymentKeys = new Set<string>();

  for (const item of data.paymentProviders ?? []) {
    const definition = getProviderDefinition(item.provider);
    if (!definition) appError("PAYMENT_PROVIDER_NOT_IMPLEMENTED");
    const instanceKey = item.instanceKey.trim();
    const name = item.name.trim();
    const displayName = item.displayName.trim();
    if (!instanceKey || instanceKey.length > 128 || !name || name.length > 120 || !displayName || displayName.length > 120) {
      appError("PAYMENT_CONFIG_INVALID");
    }
    if (!Number.isSafeInteger(item.sort) || item.sort < 0) appError("PAYMENT_CONFIG_INVALID");
    if (seenPaymentKeys.has(instanceKey)) appError("MIGRATION_DUPLICATE_KEY");
    seenPaymentKeys.add(instanceKey);

    const rawConfig = { ...item.config, schemaVersion: definition.schemaVersion } as Record<string, unknown>;
    if (effectiveSiteUrl) {
      const defaults = getPaymentUrlDefaults(item.provider, effectiveSiteUrl, instanceKey);
      rawConfig.notifyUrl = defaults.notifyUrl;
      rawConfig.returnUrl = rebasePaymentUrl(rawConfig.returnUrl, defaults.returnUrl, effectiveSiteUrl);
    } else {
      const paths = getPaymentUrlPaths(item.provider, instanceKey);
      rawConfig.notifyUrl = paths.notifyUrl;
      rawConfig.returnUrl = typeof rawConfig.returnUrl === "string" && rawConfig.returnUrl.startsWith("/") ? rawConfig.returnUrl : paths.returnUrl;
    }

    const configJson = JSON.stringify(rawConfig);
    try {
      parseProviderConfig(item.provider, configJson);
    } catch {
      appError("PAYMENT_CONFIG_INVALID");
    }

    const displayNameTranslationsJson = serializeContentTranslations(item.displayNameTranslations, ["displayName"]);
    const existing = existingPaymentByKey.get(instanceKey);
    if (existing && conflictMode === "skip") {
      recordCount(counts.paymentProviders, "skip");
      continue;
    }

    const action: "create" | "update" = existing ? "update" : "create";
    plannedPaymentProviders.push({
      action,
      ...(existing ? { existingId: existing.id } : {}),
      provider: item.provider,
      instanceKey,
      name,
      displayName,
      displayNameTranslationsJson,
      isEnabled: item.isEnabled === true,
      sort: item.sort,
      configJson,
    });
    availablePaymentInstanceKeys.add(instanceKey);
    recordCount(counts.paymentProviders, action);
  }

  if (plannedPaymentProviders.length > 0) {
    warnings.push("已导入支付渠道配置并按当前站点地址重算回调路径，请前往「支付配置」核对并在商户后台更新回调地址。");
  }

  return {
    pushChannels: plannedPushChannels,
    disableExistingPushChannels,
    siteSettings: plannedSiteSettings,
    emailTemplates: plannedEmailTemplates,
    pushPolicies: plannedPushPolicies,
    s3Config: plannedS3Config,
    supplierAccounts: plannedSupplierAccounts,
    supplierSyncSettings: plannedSupplierSyncSettings,
    paymentProviders: plannedPaymentProviders,
    effectiveSiteUrl,
    existingPaymentIdByInstanceKey,
    availablePaymentInstanceKeys,
  };
}

export async function applyConfigMigration(
  database: D1Database,
  db: AppDb,
  plan: ConfigMigrationPlan,
  now: Date,
): Promise<Map<string, number>> {
  // 1. Push channels
  for (const channel of plan.disableExistingPushChannels) {
    await db.update(pushChannelConfig).set({ isEnabled: false, updatedAt: now }).where(eq(pushChannelConfig.channel, channel));
  }
  for (const item of plan.pushChannels) {
    if (item.action === "skip") continue;
    if (item.action === "create") {
      await db.insert(pushChannelConfig).values({
        channel: item.channel,
        provider: item.provider,
        name: item.name,
        isEnabled: item.isEnabled,
        configJson: item.configJson,
        createdAt: now,
        updatedAt: now,
      });
    } else if (item.existingId !== undefined) {
      await db.update(pushChannelConfig).set({
        provider: item.provider,
        name: item.name,
        isEnabled: item.isEnabled,
        configJson: item.configJson,
        updatedAt: now,
      }).where(eq(pushChannelConfig.id, item.existingId));
    }
  }

  // 2. Site settings
  if (plan.siteSettings) {
    const s = plan.siteSettings;
    if (s.action === "create") {
      await db.insert(siteSetting).values({
        id: 1,
        siteName: s.siteName,
        siteUrl: s.siteUrl,
        siteSubtitle: s.siteSubtitle,
        logo: s.logo,
        logoIcon: s.logoIcon,
        notice: s.notice,
        noticePopupEnabled: s.noticePopupEnabled,
        noticePopupAlways: s.noticePopupAlways,
        supportContact: s.supportContact,
        footerText: s.footerText,
        orderNotice: s.orderNotice,
        headCode: s.headCode,
        footerCode: s.footerCode,
        translationsJson: s.translationsJson,
        registrationEnabled: s.registrationEnabled,
        checkoutTurnstileEnabled: s.checkoutTurnstileEnabled,
        timezone: s.timezone,
        currency: s.currency,
        exchangeRate: s.exchangeRate,
        currencyUpdatedAt: now,
        createdAt: now,
        updatedAt: now,
      }).onConflictDoUpdate({
        target: siteSetting.id,
        set: {
          siteName: s.siteName,
          siteUrl: s.siteUrl,
          siteSubtitle: s.siteSubtitle,
          logo: s.logo,
          logoIcon: s.logoIcon,
          notice: s.notice,
          noticePopupEnabled: s.noticePopupEnabled,
          noticePopupAlways: s.noticePopupAlways,
          supportContact: s.supportContact,
          footerText: s.footerText,
          orderNotice: s.orderNotice,
          headCode: s.headCode,
          footerCode: s.footerCode,
          translationsJson: s.translationsJson,
          registrationEnabled: s.registrationEnabled,
          checkoutTurnstileEnabled: s.checkoutTurnstileEnabled,
          timezone: s.timezone,
          currency: s.currency,
          exchangeRate: s.exchangeRate,
          updatedAt: now,
        },
      });
    } else if (s.action === "update") {
      await db.update(siteSetting).set({
        siteName: s.siteName,
        siteUrl: s.siteUrl,
        siteSubtitle: s.siteSubtitle,
        logo: s.logo,
        logoIcon: s.logoIcon,
        notice: s.notice,
        noticePopupEnabled: s.noticePopupEnabled,
        noticePopupAlways: s.noticePopupAlways,
        supportContact: s.supportContact,
        footerText: s.footerText,
        orderNotice: s.orderNotice,
        headCode: s.headCode,
        footerCode: s.footerCode,
        translationsJson: s.translationsJson,
        registrationEnabled: s.registrationEnabled,
        checkoutTurnstileEnabled: s.checkoutTurnstileEnabled,
        timezone: s.timezone,
        currency: s.currency,
        exchangeRate: s.exchangeRate,
        updatedAt: now,
      }).where(eq(siteSetting.id, 1));
    }
    invalidateSiteSettings(database);
  }

  // 3. Email templates & push policies
  for (const item of plan.emailTemplates) {
    if (item.action === "skip") continue;
    if (item.action === "create") {
      await db.insert(emailTemplate).values({
        scene: item.scene,
        name: item.name,
        templateJson: item.templateJson,
        createdAt: now,
        updatedAt: now,
      });
    } else if (item.existingId !== undefined) {
      await db.update(emailTemplate).set({
        name: item.name,
        templateJson: item.templateJson,
        updatedAt: now,
      }).where(eq(emailTemplate.id, item.existingId));
    }
  }

  for (const item of plan.pushPolicies) {
    if (item.action === "skip") continue;
    if (item.action === "create") {
      await db.insert(pushPolicy).values({
        messageType: item.messageType,
        scene: item.scene,
        channelsJson: item.channelsJson,
        isEnabled: item.isEnabled,
        createdAt: now,
        updatedAt: now,
      });
    } else if (item.existingId !== undefined) {
      await db.update(pushPolicy).set({
        channelsJson: item.channelsJson,
        isEnabled: item.isEnabled,
        updatedAt: now,
      }).where(eq(pushPolicy.id, item.existingId));
    }
  }

  // 4. S3 config
  if (plan.s3Config) {
    if (plan.s3Config.action === "create") {
      await db.insert(s3Config).values({
        id: 1,
        configJson: plan.s3Config.configJson,
        accessKeyId: plan.s3Config.accessKeyId,
        secretAccessKey: plan.s3Config.secretAccessKey,
        createdAt: now,
        updatedAt: now,
      }).onConflictDoUpdate({
        target: s3Config.id,
        set: {
          configJson: plan.s3Config.configJson,
          accessKeyId: plan.s3Config.accessKeyId,
          secretAccessKey: plan.s3Config.secretAccessKey,
          updatedAt: now,
        },
      });
    } else if (plan.s3Config.action === "update") {
      await db.update(s3Config).set({
        configJson: plan.s3Config.configJson,
        accessKeyId: plan.s3Config.accessKeyId,
        secretAccessKey: plan.s3Config.secretAccessKey,
        updatedAt: now,
      }).where(eq(s3Config.id, 1));
    }
  }

  // 5. Suppliers
  for (const item of plan.supplierAccounts) {
    if (item.action === "skip") continue;
    if (item.action === "create") {
      await db.insert(supplierAccount).values({
        id: item.id,
        provider: item.provider,
        baseUrl: item.baseUrl,
        normalizedApiOrigin: item.normalizedApiOrigin,
        protocolVersion: item.protocolVersion,
        name: item.name,
        currency: item.currency,
        currencyDecimals: item.currencyDecimals,
        credentialsJson: item.credentialsJson,
        credentialsRevision: 1,
        reserveBalanceMinor: item.reserveBalanceMinor,
        lowBalanceMinor: item.lowBalanceMinor,
        maxOrderCostMinor: item.maxOrderCostMinor,
        enabled: item.enabled,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      const [current] = await db.select({ credentialsRevision: supplierAccount.credentialsRevision }).from(supplierAccount).where(eq(supplierAccount.id, item.id)).limit(1);
      await db.update(supplierAccount).set({
        baseUrl: item.baseUrl,
        normalizedApiOrigin: item.normalizedApiOrigin,
        protocolVersion: item.protocolVersion,
        name: item.name,
        currency: item.currency,
        currencyDecimals: item.currencyDecimals,
        credentialsJson: item.credentialsJson,
        credentialsRevision: (current?.credentialsRevision ?? 1) + (item.credentialsChanged ? 1 : 0),
        reserveBalanceMinor: item.reserveBalanceMinor,
        lowBalanceMinor: item.lowBalanceMinor,
        maxOrderCostMinor: item.maxOrderCostMinor,
        enabled: item.enabled,
        updatedAt: now,
      }).where(and(eq(supplierAccount.id, item.id), ne(supplierAccount.id, "")));
    }
  }

  if (plan.supplierSyncSettings) {
    if (plan.supplierSyncSettings.action === "create") {
      await db.insert(supplierSyncSettings).values({
        id: 1,
        enabled: plan.supplierSyncSettings.enabled,
        intervalMs: plan.supplierSyncSettings.intervalMs,
        createdAt: now,
        updatedAt: now,
      }).onConflictDoUpdate({
        target: supplierSyncSettings.id,
        set: {
          enabled: plan.supplierSyncSettings.enabled,
          intervalMs: plan.supplierSyncSettings.intervalMs,
          updatedAt: now,
        },
      });
    } else if (plan.supplierSyncSettings.action === "update") {
      await db.update(supplierSyncSettings).set({
        enabled: plan.supplierSyncSettings.enabled,
        intervalMs: plan.supplierSyncSettings.intervalMs,
        updatedAt: now,
      }).where(eq(supplierSyncSettings.id, 1));
    }
  }

  // 6. Payment providers
  const paymentIdByInstanceKey = new Map(plan.existingPaymentIdByInstanceKey);
  for (const item of plan.paymentProviders) {
    if (item.action === "skip") continue;
    if (item.action === "create") {
      const [inserted] = await db.insert(paymentProvider).values({
        provider: item.provider,
        instanceKey: item.instanceKey,
        name: item.name,
        displayName: item.displayName,
        displayNameTranslationsJson: item.displayNameTranslationsJson,
        isEnabled: item.isEnabled,
        sort: item.sort,
        configJson: item.configJson,
        createdAt: now,
        updatedAt: now,
      }).returning({ id: paymentProvider.id });
      if (inserted) paymentIdByInstanceKey.set(item.instanceKey, inserted.id);
    } else if (item.existingId !== undefined) {
      await db.update(paymentProvider).set({
        provider: item.provider,
        name: item.name,
        displayName: item.displayName,
        displayNameTranslationsJson: item.displayNameTranslationsJson,
        isEnabled: item.isEnabled,
        sort: item.sort,
        configJson: item.configJson,
        updatedAt: now,
      }).where(eq(paymentProvider.id, item.existingId));
      paymentIdByInstanceKey.set(item.instanceKey, item.existingId);
    }
  }

  return paymentIdByInstanceKey;
}
