// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";
import { validateSiteSettingsInput } from "../../lib/validators/site";
import { proxyUrl } from "../../server/media/storage-client";
import { onSaveSiteSettings } from "../../server/site/admin.telefunc";
import { toPublicSiteSettings } from "../../server/site/public-settings";
import { captureRejectionCode } from "../helpers/assertions";
import { createTestDatabase } from "../helpers/sqlite-d1";

const baseInput = { siteName: "Shop", timezone: "Asia/Shanghai" };
const mediaUrl = proxyUrl("media/2026-10-25/d55ab2cb-8c79-42fe-8b8d-11284843050d.webp");

describe("site branding image URLs", () => {
  for (const [field, errorPrefix] of [["logo", "SITE_LOGO_URL"], ["logoIcon", "SITE_FAVICON_URL"]] as const) {
    test(`${field} accepts the media picker proxy URL without adding an origin`, () => {
      expect(validateSiteSettingsInput({ ...baseInput, [field]: mediaUrl })[field]).toBe(mediaUrl);
    });

    test(`${field} accepts encoded media keys and root-relative image paths`, () => {
      for (const url of [proxyUrl("media/brand icon #1.png"), "/assets/brand.svg", `${mediaUrl}?v=2`]) {
        expect(validateSiteSettingsInput({ ...baseInput, [field]: `  ${url}  ` })[field]).toBe(url);
      }
    });

    test(`${field} preserves external HTTP and HTTPS URLs`, () => {
      for (const url of ["http://cdn.example/logo.png", "https://cdn.example/api/direct/image-id"]) {
        expect(validateSiteSettingsInput({ ...baseInput, [field]: `  ${url}  ` })[field]).toBe(url);
      }
    });

    test(`${field} allows clearing an image`, () => {
      for (const value of [undefined, null, "", "  "]) {
        expect(validateSiteSettingsInput({ ...baseInput, [field]: value })[field]).toBeNull();
      }
    });

    test(`${field} rejects unsafe protocols and ambiguous relative URLs`, () => {
      for (const url of ["javascript:alert(1)", "data:image/png;base64,AAAA", "ftp://cdn.example/logo.png", "//cdn.example/logo.png", "/\\cdn.example/logo.png", "/\n/cdn.example/logo.png", "media/logo.png", "not a URL"]) {
        expect(() => validateSiteSettingsInput({ ...baseInput, [field]: url })).toThrow(`${errorPrefix}_INVALID`);
      }
    });

    test(`${field} keeps the existing URL length limit`, () => {
      expect(() => validateSiteSettingsInput({ ...baseInput, [field]: `/${"a".repeat(2_048)}` })).toThrow(`${errorPrefix}_TOO_LONG`);
    });
  }

  test("the site URL still requires an absolute HTTP or HTTPS URL", () => {
    for (const siteUrl of [mediaUrl, "/", "//shop.example"]) {
      expect(() => validateSiteSettingsInput({ ...baseInput, siteUrl })).toThrow("SITE_URL_INVALID");
    }
    expect(validateSiteSettingsInput({ ...baseInput, siteUrl: "https://shop.example" }).siteUrl).toBe("https://shop.example/");
  });

  test("public settings preserve separate logo and favicon media paths and the fallback", () => {
    const faviconUrl = proxyUrl("media/favicon.png");
    const record = {
      ...validateSiteSettingsInput({ ...baseInput, logo: mediaUrl, logoIcon: faviconUrl }),
      id: 1,
      currency: "CNY" as const,
      exchangeRate: 1,
      currencyUpdatedAt: null,
      checkoutTurnstileEnabled: false,
      translationsJson: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    expect(toPublicSiteSettings(record)).toMatchObject({ logo: mediaUrl, logoIcon: faviconUrl });
    expect(toPublicSiteSettings({ ...record, logoIcon: null })).toMatchObject({ logo: mediaUrl, logoIcon: mediaUrl });
  });

  test("notice popup mode maps from the enabled and always flags", () => {
    const record = {
      ...validateSiteSettingsInput({ ...baseInput, notice: "公告" }),
      id: 1,
      currency: "CNY" as const,
      exchangeRate: 1,
      currencyUpdatedAt: null,
      checkoutTurnstileEnabled: false,
      translationsJson: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    expect(toPublicSiteSettings(record).noticePopupMode).toBe("off");
    expect(toPublicSiteSettings({ ...record, noticePopupEnabled: true }).noticePopupMode).toBe("once");
    expect(toPublicSiteSettings({ ...record, noticePopupEnabled: true, noticePopupAlways: true }).noticePopupMode).toBe("always");
  });

  test("strong notice popup cannot stay on when the popup is disabled", () => {
    const result = validateSiteSettingsInput({ ...baseInput, noticePopupEnabled: false, noticePopupAlways: true });
    expect(result.noticePopupEnabled).toBe(false);
    expect(result.noticePopupAlways).toBe(false);
  });
});

function setAdminContext(database: D1Database) {
  provideTelefuncContext({ env: { DB: database }, user: { id: "root" }, isAdmin: true });
}

function insertEmailChannel(
  sqlite: ReturnType<typeof createTestDatabase>["sqlite"],
  provider: "API" | "SMTP" | "CLOUDFLARE",
  name: string,
  isEnabled: boolean,
  config: Record<string, unknown>,
) {
  const now = Date.now();
  sqlite.query(
    "INSERT INTO pushChannelConfig (channel, provider, name, isEnabled, configJson, createdAt, updatedAt) VALUES ('EMAIL', ?, ?, ?, ?, ?, ?)",
  ).run(provider, name, isEnabled ? 1 : 0, JSON.stringify(config), now, now);
}

describe("registration email channel requirement", () => {
  test("rejects enabling registration when no email channel exists", async () => {
    const context = createTestDatabase();
    try {
      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onSaveSiteSettings({ ...baseInput, registrationEnabled: true }))).toBe("REGISTRATION_EMAIL_REQUIRED");
    } finally {
      context.close();
    }
  });

  test("rejects enabling registration when email channels exist but are all disabled", async () => {
    const context = createTestDatabase();
    try {
      insertEmailChannel(context.sqlite, "CLOUDFLARE", "CF", false, { schemaVersion: 1, kind: "cloudflare", from: "noreply@example.com" });
      insertEmailChannel(context.sqlite, "API", "Resend", false, { schemaVersion: 1, kind: "api", apiProvider: "RESEND", endpoint: "https://api.resend.com", apiKey: "re_test", from: "noreply@example.com" });
      insertEmailChannel(context.sqlite, "SMTP", "SMTP", false, { schemaVersion: 1, kind: "smtp", host: "smtp.example.com", port: 465, secure: true, username: "u", password: "p", authType: "login", from: "u@example.com" });
      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onSaveSiteSettings({ ...baseInput, registrationEnabled: true }))).toBe("REGISTRATION_EMAIL_REQUIRED");
    } finally {
      context.close();
    }
  });

  test("rejects enabling registration when the enabled email channel has invalid or incomplete config", async () => {
    const context = createTestDatabase();
    try {
      insertEmailChannel(context.sqlite, "API", "Broken API", true, { schemaVersion: 1, kind: "api", apiProvider: "BREVO", endpoint: "https://api.brevo.com/v3/smtp/email", apiKey: { secret: "BREVO_API_KEY" }, from: "orders@example.com" });
      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onSaveSiteSettings({ ...baseInput, registrationEnabled: true }))).toBe("REGISTRATION_EMAIL_REQUIRED");

      context.sqlite.query("DELETE FROM pushChannelConfig").run();
      insertEmailChannel(context.sqlite, "CLOUDFLARE", "Broken CF", true, { schemaVersion: 1, kind: "cloudflare" });
      expect(await captureRejectionCode(() => onSaveSiteSettings({ ...baseInput, registrationEnabled: true }))).toBe("REGISTRATION_EMAIL_REQUIRED");
    } finally {
      context.close();
    }
  });

  for (const [provider, config] of [
    ["CLOUDFLARE", { schemaVersion: 1, kind: "cloudflare", from: "noreply@example.com" }],
    ["API", { schemaVersion: 1, kind: "api", apiProvider: "RESEND", endpoint: "https://api.resend.com", apiKey: "re_test", from: "noreply@example.com" }],
    ["SMTP", { schemaVersion: 1, kind: "smtp", host: "smtp.example.com", port: 465, secure: true, username: "u", password: "p", authType: "login", from: "u@example.com" }],
  ] as const) {
    test(`allows enabling registration when a valid ${provider} email channel is enabled`, async () => {
      const context = createTestDatabase();
      try {
        insertEmailChannel(context.sqlite, provider, `${provider} Mail`, true, config);
        setAdminContext(context.database);
        const saved = await onSaveSiteSettings({ ...baseInput, registrationEnabled: true });
        expect(saved.registrationEnabled).toBe(true);
      } finally {
        context.close();
      }
    });
  }

  test("allows saving registrationEnabled as false without any email channel", async () => {
    const context = createTestDatabase();
    try {
      setAdminContext(context.database);
      const saved = await onSaveSiteSettings({ ...baseInput, registrationEnabled: false });
      expect(saved.registrationEnabled).toBe(false);
    } finally {
      context.close();
    }
  });
});
