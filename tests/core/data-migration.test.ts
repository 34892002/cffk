// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { hashPassword } from "better-auth/crypto";
import { provideTelefuncContext } from "telefunc";

import {
  MAX_MIGRATION_JSON_BYTES,
  MIGRATION_FORMAT,
  MIGRATION_FORMAT_VERSION,
  type MigrationScopeSelection,
} from "../../lib/migration-schema.ts";
import {
  onExportMigrationData,
  onGetMigrationSummary,
  onImportMigrationData,
  onPreviewMigrationImport,
} from "../../server/migration/admin.telefunc.ts";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { seedProduct } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const ROOT_USER_ID = "root";
const ROOT_PASSWORD = "AdminPassword!123";

const allScopes: MigrationScopeSelection = {
  siteSettings: true,
  templatesAndPolicies: true,
  categories: true,
  products: true,
  discountCodes: true,
  paymentProviders: true,
  pushChannels: true,
  s3Config: true,
  suppliers: true,
  cards: true,
};

function emptyScopes(): MigrationScopeSelection {
  return {
    siteSettings: false,
    templatesAndPolicies: false,
    categories: false,
    products: false,
    discountCodes: false,
    paymentProviders: false,
    pushChannels: false,
    s3Config: false,
    suppliers: false,
    cards: false,
  };
}

function setAdminContext(database: D1Database) {
  provideTelefuncContext({ env: { DB: database }, user: { id: ROOT_USER_ID }, isAdmin: true });
}

async function seedRootAccount(sqlite: ReturnType<typeof createTestDatabase>["sqlite"], password = ROOT_PASSWORD) {
  const now = Date.now();
  const passwordHash = await hashPassword(password);
  sqlite.query(
    "INSERT OR IGNORE INTO user (id, name, email, emailVerified, twoFactorEnabled, createdAt, updatedAt) VALUES (?, 'Root', 'root@example.com', 1, 0, ?, ?)",
  ).run(ROOT_USER_ID, now, now);
  sqlite.query(
    "INSERT OR REPLACE INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('acc-root', ?, 'credential', ?, ?, ?, ?)",
  ).run(ROOT_USER_ID, ROOT_USER_ID, passwordHash, now, now);
}

describe("data migration authorization and export password verification", () => {
  test("rejects guest and non-admin callers on all endpoints", async () => {
    const context = createTestDatabase();
    try {
      const sampleJson = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.0.0",
        exportedAt: new Date().toISOString(),
        scopes: { ...emptyScopes(), categories: true },
        data: { categories: [{ name: "Cat", slug: "cat", parentSlug: null, description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false }] },
      });

      provideTelefuncContext({ env: { DB: context.database }, user: null, isAdmin: false });
      expect(await captureRejectionCode(() => onGetMigrationSummary())).toBe("AUTH_REQUIRED");
      expect(await captureRejectionCode(() => onExportMigrationData({ scopes: { ...emptyScopes(), categories: true }, password: ROOT_PASSWORD }))).toBe("AUTH_REQUIRED");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: sampleJson, conflictMode: "skip" }))).toBe("AUTH_REQUIRED");
      expect(await captureRejectionCode(() => onImportMigrationData({ json: sampleJson, conflictMode: "skip" }))).toBe("AUTH_REQUIRED");

      provideTelefuncContext({ env: { DB: context.database }, user: { id: "user-1" }, isAdmin: false });
      expect(await captureRejectionCode(() => onGetMigrationSummary())).toBe("ADMIN_ACCESS_REQUIRED");
      expect(await captureRejectionCode(() => onExportMigrationData({ scopes: { ...emptyScopes(), categories: true }, password: ROOT_PASSWORD }))).toBe("ADMIN_ACCESS_REQUIRED");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: sampleJson, conflictMode: "skip" }))).toBe("ADMIN_ACCESS_REQUIRED");
      expect(await captureRejectionCode(() => onImportMigrationData({ json: sampleJson, conflictMode: "skip" }))).toBe("ADMIN_ACCESS_REQUIRED");

      setAdminContext(context.database);
      expect(await onGetMigrationSummary()).toEqual({
        siteSettings: 0,
        emailTemplates: 0,
        pushPolicies: 0,
        categories: 0,
        products: 0,
        supplierProductsExcluded: 0,
        skus: 0,
        discountCodes: 0,
        paymentProviders: 0,
        pushChannels: 0,
        s3Config: 0,
        supplierAccounts: 0,
        supplierSyncSettings: 0,
        cards: 0,
      });
    } finally {
      context.close();
    }
  });

  test("requires valid administrator password for every export including non-sensitive scopes", async () => {
    const context = createTestDatabase();
    try {
      await seedRootAccount(context.sqlite);
      const now = Date.now();
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('游戏', 'games', 'ACTIVE', 0, ?, ?)").run(now, now);

      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onExportMigrationData({ scopes: { ...emptyScopes(), categories: true }, password: "" }))).toBe("MIGRATION_PASSWORD_REQUIRED");
      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onExportMigrationData({ scopes: { ...emptyScopes(), categories: true }, password: "wrong-password" }))).toBe("MIGRATION_PASSWORD_INVALID");

      setAdminContext(context.database);
      const ok = await onExportMigrationData({ scopes: { ...emptyScopes(), categories: true }, password: ROOT_PASSWORD });
      expect(ok.counts.categories).toBe(1);
    } finally {
      context.close();
    }
  });
});

describe("data migration full 10-module round-trip", () => {
  test("validates scope selection and empty export after password verification", async () => {
    const context = createTestDatabase();
    try {
      await seedRootAccount(context.sqlite);
      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onExportMigrationData({ scopes: emptyScopes(), password: ROOT_PASSWORD }))).toBe("MIGRATION_SCOPE_REQUIRED");
      setAdminContext(context.database);
      expect(await captureRejectionCode(() => onExportMigrationData({ scopes: allScopes, password: ROOT_PASSWORD }))).toBe("MIGRATION_NOTHING_TO_EXPORT");
    } finally {
      context.close();
    }
  });

  test("exports and imports all 10 modules cleanly into an empty database", async () => {
    const source = createTestDatabase();
    const target = createTestDatabase();
    try {
      await seedRootAccount(source.sqlite);
      const now = Date.now();

      // Site settings
      source.sqlite.query(
        `INSERT INTO siteSetting (id, siteName, siteUrl, siteSubtitle, notice, supportContact, footerText, translationsJson, registrationEnabled, checkoutTurnstileEnabled, timezone, currency, exchangeRate, createdAt, updatedAt)
         VALUES (1, '源站点', 'https://old.example.com', '副标题', '公告', 'TG|https://t.me/test', '页脚', ?, 1, 1, 'Asia/Shanghai', 'USD', 0.14, ?, ?)`,
      ).run(JSON.stringify({ "en-US": { subtitle: "Subtitle" } }), now, now);

      // Push channels: valid SMTP, valid WECHAT, valid TELEGRAM + seed placeholder row (must be skipped)
      source.sqlite.query(
        "INSERT INTO pushChannelConfig (channel, provider, name, isEnabled, configJson, createdAt, updatedAt) VALUES ('EMAIL', 'API', 'Brevo Placeholder', 0, ?, ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 1, kind: "api", apiProvider: "BREVO", endpoint: "https://api.brevo.com/v3/smtp/email", apiKey: { secret: "BREVO_API_KEY" }, from: "orders@example.com" }), now, now);
      source.sqlite.query(
        "INSERT INTO pushChannelConfig (channel, provider, name, isEnabled, configJson, createdAt, updatedAt) VALUES ('EMAIL', 'SMTP', 'QQ SMTP', 1, ?, ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 1, kind: "smtp", host: "smtp.qq.com", port: 465, secure: true, username: "bot@qq.com", password: "smtp-secret-password", authType: "login", from: "bot@qq.com" }), now, now);
      source.sqlite.query(
        "INSERT INTO pushChannelConfig (channel, provider, name, isEnabled, configJson, createdAt, updatedAt) VALUES ('WECHAT', 'HTTP_JSON', 'ServerChan', 1, ?, ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 1, endpoint: "https://sctapi.ftqq.com/SCT123.send", method: "POST", headers: { "content-type": "application/json" }, body: { title: "{{title}}", desp: "{{content}}" }, success: { field: "code", value: 0 }, timeoutMs: 10000 }), now, now);
      source.sqlite.query(
        "INSERT INTO pushChannelConfig (channel, provider, name, isEnabled, configJson, createdAt, updatedAt) VALUES ('TELEGRAM', 'TELEGRAM_BOT', 'TG Bot', 1, ?, ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 1, botToken: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11", chatId: "123456789" }), now, now);

      // Email templates & push policies
      source.sqlite.query(
        "INSERT INTO emailTemplate (scene, name, templateJson, createdAt, updatedAt) VALUES ('ORDER_PAID', '支付成功通知', ?, ?, ?)",
      ).run(JSON.stringify({ subject: "[{{siteName}}] {{orderNo}}", body: "Paid {{amount}}", format: "text", variables: ["siteName", "orderNo", "amount"], translations: { "en-US": { subject: "Paid {{orderNo}}", body: "Amount {{amount}}" } } }), now, now);
      source.sqlite.query(
        "INSERT INTO pushPolicy (messageType, scene, channelsJson, isEnabled, createdAt, updatedAt) VALUES ('ADMIN', 'ORDER_PAID', ?, 1, ?, ?)",
      ).run(JSON.stringify(["EMAIL", "TELEGRAM"]), now, now);

      // S3 config
      source.sqlite.query(
        "INSERT INTO s3Config (id, configJson, accessKeyId, secretAccessKey, createdAt, updatedAt) VALUES (1, ?, 'AKIA_TEST_KEY', 'SECRET_TEST_KEY', ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 2, endpoint: "https://s3.example.com", region: "auto", bucket: "cffk-media", pathPrefix: "media", cacheControl: "public, max-age=31536000", forcePathStyle: true }), now, now);

      // Payment providers (Stripe + Epay)
      source.sqlite.query(
        "INSERT INTO paymentProvider (provider, instanceKey, name, displayName, displayNameTranslationsJson, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('EPAY', 'epay_main', '易支付主通道', '在线支付', ?, 1, 0, ?, ?, ?)",
      ).run(JSON.stringify({ "en-US": { displayName: "Online Pay" } }), JSON.stringify({ schemaVersion: 1, baseUrl: "https://pay.example.com", pid: "1001", signType: "MD5", key: "epay-secret-md5", merchantPrivateKey: "", platformPublicKey: "", epayChannels: ["alipay", "wxpay"], notifyUrl: "https://old.example.com/api/payments/epay/notify/epay_main", returnUrl: "https://old.example.com/payment-result" }), now, now);
      const epayRow = source.sqlite.query("SELECT id FROM paymentProvider WHERE instanceKey = 'epay_main'").get() as { id: number };

      // Suppliers (acg + dujiao_next + sync settings)
      source.sqlite.query(
        "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, currency, currencyDecimals, credentialsJson, credentialsRevision, reserveBalanceMinor, lowBalanceMinor, maxOrderCostMinor, enabled, createdAt, updatedAt) VALUES ('sup-acg-1', 'acg', 'https://acg.example.com', 'https://acg.example.com', 'acg_v3.1.2_plus', 'ACG 主站', 'CNY', 2, ?, 1, '100', '500', '5000', 1, ?, ?)",
      ).run(JSON.stringify({ apiId: "acg-id", appKey: "acg-key" }), now, now);
      source.sqlite.query(
        "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, currency, currencyDecimals, credentialsJson, credentialsRevision, reserveBalanceMinor, lowBalanceMinor, maxOrderCostMinor, enabled, createdAt, updatedAt) VALUES ('sup-dj-1', 'dujiao_next', 'https://dj.example.com', 'https://dj.example.com', 'dujiao_next_v1', '独角主站', 'CNY', 2, ?, 1, '0', '0', NULL, 1, ?, ?)",
      ).run(JSON.stringify({ apiKey: "dj-key", apiSecret: "dj-secret" }), now, now);
      source.sqlite.query(
        "INSERT INTO supplierSyncSettings (id, enabled, intervalMs, createdAt, updatedAt) VALUES (1, 1, 1800000, ?, ?)",
      ).run(now, now);

      // Categories (2-level + featured + default excluded)
      source.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('默认分类', 'default', 'ACTIVE', 0, ?, ?)").run(now, now);
      source.sqlite.query(
        "INSERT INTO category (name, slug, parentId, description, translationsJson, sort, status, isFeatured, createdAt, updatedAt) VALUES ('游戏', 'games', NULL, '游戏分类', ?, 1, 'ACTIVE', 1, ?, ?)",
      ).run(JSON.stringify({ "en-US": { name: "Games" } }), now, now);
      const parent = source.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number };
      source.sqlite.query(
        "INSERT INTO category (name, slug, parentId, description, sort, status, isFeatured, createdAt, updatedAt) VALUES ('原神', 'genshin', ?, '原神子分类', 0, 'ACTIVE', 0, ?, ?)",
      ).run(parent.id, now, now);
      const child = source.sqlite.query("SELECT id FROM category WHERE slug = 'genshin'").get() as { id: number };

      // Local CARD_AUTO product linked to epay_main + supplier product (excluded)
      const localCard = seedProduct(source.sqlite, {
        categoryId: child.id,
        slug: "auto-card-item",
        name: "自动发卡商品",
        description: "<p>详情</p><script>alert(1)</script>",
        paymentProviderIdsJson: JSON.stringify([epayRow.id]),
        sku: { name: "月卡", price: 1990, deliveryType: "CARD_AUTO", fixedDeliveryContent: null },
      });
      seedProduct(source.sqlite, {
        categoryId: child.id,
        slug: "supplier-only-item",
        name: "供应商商品",
        description: "<p>上游</p>",
        sku: { name: "上游规格", price: 500, fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", fixedDeliveryContent: null },
      });

      // Cards: 2 UNUSED (exported), 1 SOLD (excluded), 1 DISABLED (excluded)
      source.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, batchNo, createdAt, updatedAt) VALUES (?, ?, 'UNUSED-KEY-1', 'UNUSED', 'B1', ?, ?)").run(localCard.productId, localCard.skuId, now, now);
      source.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, batchNo, createdAt, updatedAt) VALUES (?, ?, 'UNUSED-KEY-2', 'UNUSED', 'B1', ?, ?)").run(localCard.productId, localCard.skuId, now, now);
      source.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, batchNo, createdAt, updatedAt) VALUES (?, ?, 'SOLD-KEY-1', 'SOLD', 'B0', ?, ?)").run(localCard.productId, localCard.skuId, now, now);
      source.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, batchNo, createdAt, updatedAt) VALUES (?, ?, 'DISABLED-KEY-1', 'DISABLED', 'B0', ?, ?)").run(localCard.productId, localCard.skuId, now, now);

      // Discount code
      source.sqlite.query(
        "INSERT INTO discountCode (code, type, value, minAmount, maxUses, usedCount, reservedCount, productIds, isActive, createdAt, updatedAt) VALUES ('SAVE10', 'FIXED', 500, 1000, 50, 9, 2, ?, 1, ?, ?)",
      ).run(String(localCard.productId), now, now);

      setAdminContext(source.database);
      expect(await onGetMigrationSummary()).toEqual({
        siteSettings: 1,
        emailTemplates: 1,
        pushPolicies: 1,
        categories: 2,
        products: 1,
        supplierProductsExcluded: 1,
        skus: 1,
        discountCodes: 1,
        paymentProviders: 1,
        pushChannels: 3, // placeholder skipped
        s3Config: 1,
        supplierAccounts: 2,
        supplierSyncSettings: 1,
        cards: 2, // only UNUSED
      });

      const exported = await onExportMigrationData({ scopes: allScopes, password: ROOT_PASSWORD });
      expect(exported.counts.pushChannels).toBe(3);
      expect(exported.counts.cards).toBe(2);
      expect(exported.excludedSupplierProducts).toBe(1);

      const parsed = JSON.parse(exported.json);
      expect(parsed.format).toBe(MIGRATION_FORMAT);
      expect(parsed.data.products[0].paymentProviderInstanceKeys).toEqual(["epay_main"]);
      expect(parsed.data.cards.map((c: { content: string }) => c.content)).toEqual(["UNUSED-KEY-1", "UNUSED-KEY-2"]);

      // Import into empty target database (with a pre-existing offset paymentProvider row so target ID differs).
      target.sqlite.query(
        "INSERT INTO paymentProvider (provider, instanceKey, name, displayName, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('STRIPE', 'stripe_dummy', 'Dummy', 'Dummy', 0, 0, ?, ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 1, secretKey: "sk_dummy", webhookSecret: "whsec_dummy", currency: "usd", notifyUrl: "/api/payments/stripe/notify/stripe_dummy", returnUrl: "/payment-result" }), now, now);

      setAdminContext(target.database);
      const preview = await onPreviewMigrationImport({ json: exported.json, conflictMode: "skip" });
      expect(preview.hasChanges).toBe(true);
      expect(preview.summary.siteSettings).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(preview.summary.emailTemplates).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(preview.summary.pushPolicies).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(preview.summary.paymentProviders).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(preview.summary.pushChannels).toEqual({ total: 3, create: 3, update: 0, skip: 0 });
      expect(preview.summary.s3Config).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(preview.summary.supplierAccounts).toEqual({ total: 2, create: 2, update: 0, skip: 0 });
      expect(preview.summary.supplierSyncSettings).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(preview.summary.categories).toEqual({ total: 2, create: 2, update: 0, skip: 0 });
      expect(preview.summary.products).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(preview.summary.cards).toEqual({ total: 2, create: 2, update: 0, skip: 0 });
      expect(preview.summary.discountCodes).toEqual({ total: 1, create: 1, update: 0, skip: 0 });

      const imported = await onImportMigrationData({ json: exported.json, conflictMode: "skip" });
      expect(imported.summary).toEqual(preview.summary);

      // Verify siteSetting (SMTP imported enabled so registrationEnabled stays 1)
      const tSite = target.sqlite.query("SELECT * FROM siteSetting WHERE id = 1").get() as Record<string, unknown>;
      expect(tSite.siteName).toBe("源站点");
      expect(tSite.registrationEnabled).toBe(1);
      expect(tSite.currency).toBe("USD");
      expect(tSite.exchangeRate).toBe(0.14);

      // Verify paymentProvider ID remapped onto product_v2.paymentProviderIdsJson and URLs rebased
      const tEpay = target.sqlite.query("SELECT id, configJson FROM paymentProvider WHERE instanceKey = 'epay_main'").get() as { id: number; configJson: string };
      expect(tEpay.id).not.toBe(epayRow.id);
      const tEpayConfig = JSON.parse(tEpay.configJson);
      expect(tEpayConfig.key).toBe("epay-secret-md5");
      expect(tEpayConfig.notifyUrl).toBe("https://old.example.com/api/payments/epay/notify/epay_main");

      const tProduct = target.sqlite.query("SELECT * FROM product_v2 WHERE slug = 'auto-card-item'").get() as Record<string, unknown>;
      expect(tProduct.description).toBe("<p>详情</p>");
      expect(JSON.parse(String(tProduct.paymentProviderIdsJson))).toEqual([tEpay.id]);

      // Verify S3, suppliers, templates, policies, cards, discountCode
      const tS3 = target.sqlite.query("SELECT accessKeyId, secretAccessKey FROM s3Config WHERE id = 1").get() as { accessKeyId: string; secretAccessKey: string };
      expect(tS3).toEqual({ accessKeyId: "AKIA_TEST_KEY", secretAccessKey: "SECRET_TEST_KEY" });

      const tSuppliers = target.sqlite.query("SELECT id, provider, credentialsJson FROM supplierAccount ORDER BY provider").all() as Array<{ id: string; provider: string; credentialsJson: string }>;
      expect(tSuppliers).toHaveLength(2);
      expect(tSuppliers[0]!.id).toBe("sup-acg-1");
      expect(tSuppliers[1]!.id).toBe("sup-dj-1");

      const tCards = target.sqlite.query("SELECT content, status, batchNo FROM card ORDER BY content").all() as Array<{ content: string; status: string; batchNo: string }>;
      expect(tCards).toEqual([
        { content: "UNUSED-KEY-1", status: "UNUSED", batchNo: "B1" },
        { content: "UNUSED-KEY-2", status: "UNUSED", batchNo: "B1" },
      ]);

      const tDiscount = target.sqlite.query("SELECT productIds, usedCount, reservedCount FROM discountCode WHERE code = 'SAVE10'").get() as { productIds: string; usedCount: number; reservedCount: number };
      expect(tDiscount).toEqual({ productIds: String(tProduct.id), usedCount: 0, reservedCount: 0 });
    } finally {
      source.close();
      target.close();
    }
  });
});

describe("data migration conflict modes and safety guards", () => {
  test("handles push channel mutual exclusion, enabled email channel registration preservation, supplier credential revision bump, and card dedup", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      // Existing enabled API email channel (no SMTP enabled)
      context.sqlite.query(
        "INSERT INTO pushChannelConfig (channel, provider, name, isEnabled, configJson, createdAt, updatedAt) VALUES ('EMAIL', 'API', 'Existing API', 1, ?, ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 1, kind: "api", apiProvider: "RESEND", endpoint: "https://api.resend.com", apiKey: "re_existing", from: "a@example.com" }), now, now);

      // Existing supplier account
      context.sqlite.query(
        "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, currency, currencyDecimals, credentialsJson, credentialsRevision, reserveBalanceMinor, lowBalanceMinor, enabled, createdAt, updatedAt) VALUES ('sup-1', 'acg', 'https://acg.example.com', 'https://acg.example.com', 'acg_v3.1.2_plus', 'ACG', 'CNY', 2, ?, 1, '0', '0', 1, ?, ?)",
      ).run(JSON.stringify({ apiId: "old", appKey: "old-key" }), now, now);

      // Existing product with one SOLD card
      const prod = seedProduct(context.sqlite, {
        slug: "card-prod",
        name: "卡密商品",
        description: "<p>详情</p>",
        sku: { name: "默认", price: 1000, deliveryType: "CARD_AUTO", fixedDeliveryContent: null },
      });
      context.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, createdAt, updatedAt) VALUES (?, ?, 'DUP-SOLD', 'SOLD', ?, ?)").run(prod.productId, prod.skuId, now, now);

      const payload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date(now).toISOString(),
        scopes: { ...emptyScopes(), siteSettings: true, pushChannels: true, suppliers: true, cards: true },
        data: {
          siteSettings: {
            siteName: "新站",
            siteUrl: "https://new.example.com",
            registrationEnabled: true,
            timezone: "Asia/Shanghai",
            currency: "CNY",
            exchangeRate: 1,
          },
          pushChannels: [{
            channel: "EMAIL",
            provider: "SMTP",
            name: "Imported SMTP",
            isEnabled: true,
            config: { kind: "smtp", host: "smtp.example.com", port: 465, secure: true, username: "u", password: "p", authType: "login", from: "u@example.com" },
          }],
          suppliers: {
            accounts: [{
              provider: "acg",
              protocolVersion: "acg_v3.1.2_plus",
              baseUrl: "https://acg.example.com",
              name: "ACG",
              currency: "CNY",
              currencyDecimals: 2,
              credentials: { apiId: "new", appKey: "new-key" },
              reserveBalanceMinor: "0",
              lowBalanceMinor: "0",
              maxOrderCostMinor: null,
              enabled: true,
            }],
            syncSettings: null,
          },
          cards: [
            { productSlug: "card-prod", skuName: "默认", content: "DUP-SOLD", batchNo: null },
            { productSlug: "card-prod", skuName: "默认", content: "FRESH-1", batchNo: "B2" },
            { productSlug: "card-prod", skuName: "默认", content: "FRESH-1", batchNo: "B2" },
            { productSlug: "missing-prod", skuName: "默认", content: "ORPHAN-1", batchNo: null },
          ],
        },
      });

      setAdminContext(context.database);
      // Skip mode: Imported SMTP is forced disabled because Existing API is already enabled, while registrationEnabled stays enabled.
      const skipPreview = await onPreviewMigrationImport({ json: payload, conflictMode: "skip" });
      expect(skipPreview.summary.pushChannels).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(skipPreview.summary.cards).toEqual({ total: 4, create: 1, update: 0, skip: 3 });
      expect(skipPreview.warnings.some((w) => w.includes("开放用户注册"))).toBe(false);
      expect(skipPreview.warnings.some((w) => w.includes("已设为停用"))).toBe(true);
      expect(skipPreview.warnings.some((w) => w.includes("未匹配到"))).toBe(true);
      expect(skipPreview.warnings.some((w) => w.includes("自动去重跳过"))).toBe(true);

      // Overwrite mode: Imported SMTP takes over enabled slot -> registrationEnabled stays true & supplier credentialsRevision bumps to 2.
      const overwriteResult = await onImportMigrationData({ json: payload, conflictMode: "overwrite" });
      expect(overwriteResult.summary.pushChannels).toEqual({ total: 1, create: 1, update: 0, skip: 0 });
      expect(overwriteResult.summary.supplierAccounts).toEqual({ total: 1, create: 0, update: 1, skip: 0 });
      expect(overwriteResult.summary.cards).toEqual({ total: 4, create: 1, update: 0, skip: 3 });

      const apiChannel = context.sqlite.query("SELECT isEnabled FROM pushChannelConfig WHERE name = 'Existing API'").get() as { isEnabled: number };
      const smtpChannel = context.sqlite.query("SELECT isEnabled FROM pushChannelConfig WHERE name = 'Imported SMTP'").get() as { isEnabled: number };
      expect(apiChannel.isEnabled).toBe(0);
      expect(smtpChannel.isEnabled).toBe(1);

      const site = context.sqlite.query("SELECT registrationEnabled FROM siteSetting WHERE id = 1").get() as { registrationEnabled: number };
      expect(site.registrationEnabled).toBe(1);

      const supplier = context.sqlite.query("SELECT credentialsRevision, credentialsJson FROM supplierAccount WHERE id = 'sup-1'").get() as { credentialsRevision: number; credentialsJson: string };
      expect(supplier.credentialsRevision).toBe(2);
      expect(JSON.parse(supplier.credentialsJson)).toEqual({ apiId: "new", appKey: "new-key" });

      const cards = context.sqlite.query("SELECT content, status FROM card ORDER BY content").all() as Array<{ content: string; status: string }>;
      expect(cards).toEqual([
        { content: "DUP-SOLD", status: "SOLD" },
        { content: "FRESH-1", status: "UNUSED" },
      ]);
    } finally {
      context.close();
    }
  });

  test("downgrades registrationEnabled without any enabled email channel and preserves it with enabled Cloudflare email", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query(
        "INSERT INTO pushChannelConfig (channel, provider, name, isEnabled, configJson, createdAt, updatedAt) VALUES ('EMAIL', 'SMTP', 'Disabled SMTP', 0, ?, ?, ?)",
      ).run(JSON.stringify({ schemaVersion: 1, kind: "smtp", host: "smtp.example.com", port: 465, secure: true, username: "u", password: "p", authType: "login", from: "u@example.com" }), now, now);

      setAdminContext(context.database);
      const withoutEnabledEmail = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date(now).toISOString(),
        scopes: { ...emptyScopes(), siteSettings: true },
        data: {
          siteSettings: {
            siteName: "无邮件站点",
            siteUrl: "https://no-email.example.com",
            registrationEnabled: true,
            timezone: "Asia/Shanghai",
            currency: "CNY",
            exchangeRate: 1,
          },
        },
      });
      const downgradeResult = await onImportMigrationData({ json: withoutEnabledEmail, conflictMode: "overwrite" });
      expect(downgradeResult.warnings.some((w) => w.includes("开放用户注册"))).toBe(true);
      const downgradedSite = context.sqlite.query("SELECT registrationEnabled FROM siteSetting WHERE id = 1").get() as { registrationEnabled: number };
      expect(downgradedSite.registrationEnabled).toBe(0);

      const withCloudflareEmail = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date(now).toISOString(),
        scopes: { ...emptyScopes(), siteSettings: true, pushChannels: true },
        data: {
          siteSettings: {
            siteName: "CF 邮件站点",
            siteUrl: "https://cf-email.example.com",
            registrationEnabled: true,
            timezone: "Asia/Shanghai",
            currency: "CNY",
            exchangeRate: 1,
          },
          pushChannels: [{
            channel: "EMAIL",
            provider: "CLOUDFLARE",
            name: "Cloudflare Mail",
            isEnabled: true,
            config: { kind: "cloudflare", from: "noreply@example.com" },
          }],
        },
      });
      const cfPreview = await onPreviewMigrationImport({ json: withCloudflareEmail, conflictMode: "overwrite" });
      expect(cfPreview.warnings.some((w) => w.includes("开放用户注册"))).toBe(false);
      await onImportMigrationData({ json: withCloudflareEmail, conflictMode: "overwrite" });
      const cfSite = context.sqlite.query("SELECT registrationEnabled FROM siteSetting WHERE id = 1").get() as { registrationEnabled: number };
      expect(cfSite.registrationEnabled).toBe(1);
    } finally {
      context.close();
    }
  });

  test("preserves existing product FK protection, category hierarchy guards, orphan discount skip, and payload validation", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('旧分类', 'games', 'ACTIVE', 0, ?, ?)").run(now, now);
      const gamesCat = context.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number };

      const existingLocal = seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "local-keep",
        name: "旧商品名",
        description: "<p>旧详情</p>",
        paymentProviderIdsJson: "[5,6]",
        sku: { name: "标准版", price: 1000, deliveryType: "CARD_AUTO", fixedDeliveryContent: null },
      });
      context.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, createdAt, updatedAt) VALUES (?, ?, 'C-1', 'UNUSED', ?, ?)").run(existingLocal.productId, existingLocal.skuId, now, now);

      const existingMismatch = seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "type-mismatch",
        name: "发货冲突商品",
        description: "<p>已有卡密</p>",
        sku: { name: "卡密", price: 1000, deliveryType: "CARD_AUTO", fixedDeliveryContent: null },
      });
      context.sqlite.query("INSERT INTO card (productId, productSkuId, content, status, createdAt, updatedAt) VALUES (?, ?, 'C-2', 'UNUSED', ?, ?)").run(existingMismatch.productId, existingMismatch.skuId, now, now);

      seedProduct(context.sqlite, {
        categoryId: gamesCat.id,
        slug: "supplier-guard",
        name: "供应商商品",
        description: "<p>供应商</p>",
        sku: { name: "上游", price: 500, fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", fixedDeliveryContent: null },
      });

      context.sqlite.query(
        "INSERT INTO discountCode (code, type, value, usedCount, reservedCount, productIds, isActive, createdAt, updatedAt) VALUES ('KEEP5', 'FIXED', 200, 7, 1, ?, 1, ?, ?)",
      ).run(String(existingLocal.productId), now, now);

      const payload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date(now).toISOString(),
        scopes: { ...emptyScopes(), categories: true, products: true, discountCodes: true },
        data: {
          categories: [{ name: "新分类名", slug: "games", parentSlug: null, description: "新说明", translations: {}, sort: 2, status: "ACTIVE", isFeatured: false }],
          products: [
            {
              name: "新商品名",
              slug: "local-keep",
              categorySlug: "games",
              subtitle: null,
              description: "<p>新详情</p>",
              coverImage: null,
              translations: {},
              status: "ACTIVE",
              manualDeliveryHint: null,
              purchaseNote: null,
              sort: 0,
              customFields: [],
              skus: [{ name: "标准版", price: "25.00", status: "ACTIVE", deliveryType: "CARD_AUTO", fixedDeliveryContent: null, physicalStock: null, minBuy: 1, maxBuy: 5, sort: 0, translations: {} }],
            },
            {
              name: "尝试改发货方式",
              slug: "type-mismatch",
              categorySlug: "games",
              subtitle: null,
              description: "<p>改为固定卡</p>",
              coverImage: null,
              translations: {},
              status: "ACTIVE",
              manualDeliveryHint: null,
              purchaseNote: null,
              sort: 1,
              customFields: [],
              skus: [{ name: "卡密", price: "10.00", status: "ACTIVE", deliveryType: "FIXED_CARD", fixedDeliveryContent: "X", physicalStock: null, minBuy: 1, maxBuy: 1, sort: 0, translations: {} }],
            },
            {
              name: "尝试覆盖供应商",
              slug: "supplier-guard",
              categorySlug: "games",
              subtitle: null,
              description: "<p>覆盖</p>",
              coverImage: null,
              translations: {},
              status: "ACTIVE",
              manualDeliveryHint: null,
              purchaseNote: null,
              sort: 2,
              customFields: [],
              skus: [{ name: "本地", price: "10.00", status: "ACTIVE", deliveryType: "FIXED_CARD", fixedDeliveryContent: "Y", physicalStock: null, minBuy: 1, maxBuy: 1, sort: 0, translations: {} }],
            },
          ],
          discountCodes: [
            { code: "KEEP5", type: "FIXED", value: "8.00", minAmount: null, maxUses: 100, productSlugs: ["local-keep"], expiresAt: null, isActive: true },
            { code: "ORPHAN1", type: "PERCENT", value: "15", minAmount: null, maxUses: null, productSlugs: ["no-such-product"], expiresAt: null, isActive: true },
          ],
        },
      });

      setAdminContext(context.database);
      const overwriteResult = await onImportMigrationData({ json: payload, conflictMode: "overwrite" });
      expect(overwriteResult.summary.categories).toEqual({ total: 1, create: 0, update: 1, skip: 0 });
      expect(overwriteResult.summary.products).toEqual({ total: 3, create: 0, update: 1, skip: 2 });
      expect(overwriteResult.summary.discountCodes).toEqual({ total: 2, create: 0, update: 1, skip: 1 });

      // Omitting paymentProviderInstanceKeys on overwrite preserves existing bindings.
      const updatedProduct = context.sqlite.query("SELECT paymentProviderIdsJson FROM product_v2 WHERE slug = 'local-keep'").get() as { paymentProviderIdsJson: string | null };
      expect(updatedProduct.paymentProviderIdsJson).toBe("[5,6]");
      expect(context.sqlite.query("SELECT id FROM discountCode WHERE code = 'ORPHAN1'").get()).toBeNull();

      // Payload validation errors
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: "{bad json", conflictMode: "skip" }))).toBe("MIGRATION_JSON_INVALID");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: JSON.stringify({ format: "cffk-catalog-migration", version: 1, data: {} }), conflictMode: "skip" }))).toBe("MIGRATION_FORMAT_UNSUPPORTED");
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: "a".repeat(MAX_MIGRATION_JSON_BYTES + 1), conflictMode: "skip" }))).toBe("MIGRATION_FILE_TOO_LARGE");

      const deepCatPayload = JSON.stringify({
        format: MIGRATION_FORMAT,
        version: MIGRATION_FORMAT_VERSION,
        appVersion: "1.5.3",
        exportedAt: new Date().toISOString(),
        scopes: { ...emptyScopes(), categories: true },
        data: {
          categories: [
            { name: "一级", slug: "l1", parentSlug: null, description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
            { name: "二级", slug: "l2", parentSlug: "l1", description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
            { name: "三级", slug: "l3", parentSlug: "l2", description: null, translations: {}, sort: 0, status: "ACTIVE", isFeatured: false },
          ],
        },
      });
      expect(await captureRejectionCode(() => onPreviewMigrationImport({ json: deepCatPayload, conflictMode: "skip" }))).toBe("MIGRATION_CATEGORY_HIERARCHY_INVALID");
    } finally {
      context.close();
    }
  });
});
