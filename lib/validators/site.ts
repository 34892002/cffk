import { normalizeSiteTimezone } from "@/lib/site-timezone";
import type { ContentTranslations } from "@/lib/content-translations";
import { CUSTOM_CODE_MAX_LENGTH, validateCustomCode, type CustomCodeSlot } from "./custom-code";

const URL_PROTOCOLS = new Set(["http:", "https:"]);

function optionalText(value: unknown, field: string, maxLength: number) {
  if (value === undefined || value === null) return null;
  const normalized = String(value).trim();
  if (!normalized) return null;
  if (normalized.length > maxLength) throw new Error(`${field}_TOO_LONG`);
  return normalized;
}

function optionalUrl(value: unknown, field: string) {
  const normalized = optionalText(value, field, 2_048);
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    if (!URL_PROTOCOLS.has(url.protocol)) throw new Error();
    return url.toString();
  } catch {
    throw new Error(`${field}_INVALID`);
  }
}

export function normalizeSiteImageUrl(value: string) {
  const normalized = value.trim();
  if (normalized.startsWith("/")) {
    // Keep media paths origin-independent without allowing protocol-relative URLs.
    if (normalized.startsWith("//") || normalized.includes("\\") || /\s/.test(normalized)) return null;
    return normalized;
  }

  try {
    const url = new URL(normalized);
    return URL_PROTOCOLS.has(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function optionalImageUrl(value: unknown, field: string) {
  const normalized = optionalText(value, field, 2_048);
  if (!normalized) return null;
  const url = normalizeSiteImageUrl(normalized);
  if (!url) throw new Error(`${field}_INVALID`);
  return url;
}

function optionalCustomCode(value: unknown, slot: CustomCodeSlot) {
  const field = slot === "head" ? "SITE_HEAD_CODE" : "SITE_FOOTER_CODE";
  const normalized = optionalText(value, field, CUSTOM_CODE_MAX_LENGTH);
  if (!normalized) return null;
  const result = validateCustomCode(normalized, slot);
  if (!result.ok) throw new Error(result.code);
  return normalized;
}

export type SiteSettingsInput = {
  siteName: string;
  siteUrl?: string | null;
  siteSubtitle?: string | null;
  logo?: string | null;
  logoIcon?: string | null;
  notice?: string | null;
  noticePopupEnabled?: boolean;
  noticePopupAlways?: boolean;
  supportContact?: string | null;
  footerText?: string | null;
  orderNotice?: string | null;
  headCode?: string | null;
  footerCode?: string | null;
  registrationEnabled?: boolean;
  timezone: string;
  translations?: ContentTranslations;
};

export function validateSiteSettingsInput(input: SiteSettingsInput) {
  const siteName = String(input.siteName ?? "").trim();
  if (!siteName) throw new Error("SITE_NAME_REQUIRED");
  if (siteName.length > 120) throw new Error("SITE_NAME_TOO_LONG");

  let timezone: string;
  try {
    timezone = normalizeSiteTimezone(String(input.timezone ?? ""));
  } catch {
    throw new Error("SITE_TIMEZONE_INVALID");
  }

  return {
    siteName,
    siteUrl: optionalUrl(input.siteUrl, "SITE_URL"),
    siteSubtitle: optionalText(input.siteSubtitle, "SITE_SUBTITLE", 300),
    logo: optionalImageUrl(input.logo, "SITE_LOGO_URL"),
    logoIcon: optionalImageUrl(input.logoIcon, "SITE_FAVICON_URL"),
    notice: optionalText(input.notice, "SITE_NOTICE", 2_000),
    noticePopupEnabled: input.noticePopupEnabled === true,
    noticePopupAlways: input.noticePopupEnabled === true && input.noticePopupAlways === true,
    supportContact: optionalText(input.supportContact, "SITE_SUPPORT_CONTACT", 2_000),
    footerText: optionalText(input.footerText, "SITE_FOOTER_TEXT", 1_000),
    orderNotice: optionalText(input.orderNotice, "SITE_ORDER_NOTICE", 2_000),
    headCode: optionalCustomCode(input.headCode, "head"),
    footerCode: optionalCustomCode(input.footerCode, "footer"),
    registrationEnabled: input.registrationEnabled === true,
    timezone,
  };
}
