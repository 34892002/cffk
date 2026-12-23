// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, expect, test } from "bun:test";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { Database } from "bun:sqlite";
import { provideTelefuncContext } from "telefunc";

import {
  STOREFRONT_ALL_CATEGORY_QUERY,
  buildStorefrontCategoryUrl,
  resolveStorefrontCategoryId,
} from "../../lib/category-hierarchy.ts";
import { getPublicProductDetail } from "../../server/catalog/public.ts";
import { onSaveEmailTemplate } from "../../server/email/admin.telefunc.ts";
import { onGetAdminOrderDetail, onGetAdminOrders } from "../../server/order/admin.telefunc.ts";
import { onListAccountOrders } from "../../server/order/public.telefunc.ts";
import { hashRecoveryCode } from "../../server/order/recovery-code.ts";
import { onVerifyGuestOrderRecoveryCode } from "../../server/order/recovery.telefunc.ts";
import { createOrder, getOrderForQuery } from "../../server/order/service.ts";
import { orderPushVariables } from "../../server/push/service.ts";
import { invalidateSiteSettings } from "../../server/site/public-settings.ts";
import { seedProduct, seedSiteSettings } from "../helpers/fixtures.ts";
import { applyMigrationFiles, createTestDatabase, listMigrationFiles } from "../helpers/sqlite-d1.ts";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

function setupDb() {
  const ctx = createTestDatabase();
  databases.push(ctx);
  seedSiteSettings(ctx.sqlite, { siteName: "SKU Shop", currency: "CNY", exchangeRate: 1 });
  invalidateSiteSettings(ctx.database);
  return ctx;
}

describe("order SKU snapshot visibility", () => {
  test("returns skuName across guest query, account list, guest recovery, admin list, and admin detail", async () => {
    const ctx = setupDb();
    const now = Date.now();
    ctx.sqlite
      .query("INSERT INTO user (id, name, email, emailVerified, twoFactorEnabled, createdAt, updatedAt) VALUES ('u1', 'Buyer', 'buyer@example.com', 1, 0, ?, ?)")
      .run(now, now);
    ctx.sqlite
      .query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('游戏', 'games', 'ACTIVE', 0, ?, ?)")
      .run(now, now);
    const catId = (ctx.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number }).id;

    const { productId, skuId } = seedProduct(ctx.sqlite, {
      categoryId: catId,
      name: "会员卡",
      slug: "vip-card",
      description: "<p>详情</p>",
      sku: {
        name: "月卡",
        price: 1500,
        deliveryType: "FIXED_CARD",
        fixedDeliveryContent: "VIP-KEY",
        translationsJson: JSON.stringify({ "en-US": { name: "Monthly" } }),
      },
    });

    const guestOrder = await createOrder(ctx.database, {
      productId,
      productSkuId: skuId,
      quantity: 1,
      paymentProvider: "ALIPAY",
      contactType: "EMAIL",
      contactValue: "guest@example.com",
      locale: "en-US",
    }, null);

    const accountOrder = await createOrder(ctx.database, {
      productId,
      productSkuId: skuId,
      quantity: 1,
      paymentProvider: "ALIPAY",
      contactType: "EMAIL",
      contactValue: "buyer@example.com",
      locale: "zh-CN",
    }, "u1");

    // Legacy order with NULL productSkuNameSnapshot
    ctx.sqlite
      .query(
        `INSERT INTO \`order\` (orderNo, ownerUserId, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, currency, exchangeRate, baseAmount, contactType, contactValue, contactEmailNormalized, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, physicalStockReserved, status, paymentStatus, deliveryStatus, createdAt, updatedAt)
         VALUES ('ORD-LEGACY', NULL, ?, ?, '旧商品', NULL, 100, 1, 100, 'CNY', 1, 100, 'EMAIL', 'guest@example.com', 'guest@example.com', 'ALIPAY', 'LOCAL', 'FIXED_CARD', 0, 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)`,
      )
      .run(productId, skuId, now - 1000, now - 1000);

    // Guest query
    expect((await getOrderForQuery(ctx.database, guestOrder.orderNo, null, "guest@example.com"))?.skuName).toBe("Monthly");
    expect((await getOrderForQuery(ctx.database, "ORD-LEGACY", null, "guest@example.com"))?.skuName).toBeNull();

    // Account order list & query
    provideTelefuncContext({ env: { DB: ctx.database }, user: { id: "u1" }, isAdmin: false });
    const accountList = await onListAccountOrders();
    expect(accountList.orders.find((item) => item.orderNo === accountOrder.orderNo)?.skuName).toBe("月卡");
    expect((await getOrderForQuery(ctx.database, accountOrder.orderNo, "u1"))?.skuName).toBe("月卡");

    // Guest recovery
    const secret = "test-secret";
    const challengeId = "ch-1";
    const code = "123456";
    const codeHash = await hashRecoveryCode(secret, challengeId, code);
    ctx.sqlite
      .query("INSERT INTO guestOrderRecoveryChallenge (id, emailNormalized, codeHash, expiresAt, attemptCount, consumedAt, createdAt) VALUES (?, 'guest@example.com', ?, ?, 0, NULL, ?)")
      .run(challengeId, codeHash, now + 60_000, now);
    provideTelefuncContext({ env: { DB: ctx.database, BETTER_AUTH_SECRET: secret }, user: null, isAdmin: false });
    const recovered = await onVerifyGuestOrderRecoveryCode({ challengeId, email: "guest@example.com", code });
    expect(recovered.orders.find((item) => item.orderNo === guestOrder.orderNo)?.skuName).toBe("Monthly");
    expect(recovered.orders.find((item) => item.orderNo === "ORD-LEGACY")?.skuName).toBeNull();

    // Admin list & detail
    provideTelefuncContext({ env: { DB: ctx.database }, user: { id: "root" }, isAdmin: true });
    const adminList = await onGetAdminOrders({ page: 1, pageSize: 20 });
    expect(adminList.orders.find((item) => item.orderNo === guestOrder.orderNo)?.skuName).toBe("Monthly");
    expect(adminList.orders.find((item) => item.orderNo === accountOrder.orderNo)?.skuName).toBe("月卡");
    expect(adminList.orders.find((item) => item.orderNo === "ORD-LEGACY")?.skuName).toBeNull();

    const adminDetail = await onGetAdminOrderDetail({ orderId: guestOrder.id });
    expect(adminDetail.order.productSkuNameSnapshot).toBe("Monthly");
  });
});

describe("product category trail and storefront category URL helpers", () => {
  test("builds accurate localized categoryTrail for top-level, nested, and default categories", async () => {
    const ctx = setupDb();
    const now = Date.now();
    ctx.sqlite
      .query("INSERT INTO category (name, slug, parentId, status, sort, translationsJson, createdAt, updatedAt) VALUES ('默认分类', 'default', NULL, 'ACTIVE', 0, NULL, ?, ?)")
      .run(now, now);
    ctx.sqlite
      .query("INSERT INTO category (name, slug, parentId, status, sort, translationsJson, createdAt, updatedAt) VALUES ('游戏', 'games', NULL, 'ACTIVE', 1, ?, ?, ?)")
      .run(JSON.stringify({ "en-US": { name: "Games" } }), now, now);
    const defaultId = (ctx.sqlite.query("SELECT id FROM category WHERE slug = 'default'").get() as { id: number }).id;
    const parentId = (ctx.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number }).id;
    ctx.sqlite
      .query("INSERT INTO category (name, slug, parentId, status, sort, translationsJson, createdAt, updatedAt) VALUES ('原神', 'genshin', ?, 'ACTIVE', 0, ?, ?, ?)")
      .run(parentId, JSON.stringify({ "en-US": { name: "Genshin" } }), now, now);
    const childId = (ctx.sqlite.query("SELECT id FROM category WHERE slug = 'genshin'").get() as { id: number }).id;

    seedProduct(ctx.sqlite, { categoryId: defaultId, slug: "p-default", name: "Default Cat", description: "<p>x</p>" });
    seedProduct(ctx.sqlite, { categoryId: parentId, slug: "p-top", name: "Top Cat", description: "<p>x</p>" });
    seedProduct(ctx.sqlite, { categoryId: childId, slug: "p-child", name: "Child Cat", description: "<p>x</p>" });

    expect((await getPublicProductDetail(ctx.database, "p-default"))?.categoryTrail).toEqual([]);
    expect((await getPublicProductDetail(ctx.database, "p-top"))?.categoryTrail).toEqual([
      { id: parentId, slug: "games", name: { "zh-CN": "游戏", "zh-TW": "游戏", "en-US": "Games" } },
    ]);
    expect((await getPublicProductDetail(ctx.database, "p-child"))?.categoryTrail).toEqual([
      { id: parentId, slug: "games", name: { "zh-CN": "游戏", "zh-TW": "游戏", "en-US": "Games" } },
      { id: childId, slug: "genshin", name: { "zh-CN": "原神", "zh-TW": "原神", "en-US": "Genshin" } },
    ]);
  });

  test("resolves and builds storefront category URLs with featured and all handling", () => {
    const withFeatured = [
      { id: 1, slug: "games", featured: true },
      { id: 2, slug: "genshin", featured: false },
    ];
    const withoutFeatured = [
      { id: 1, slug: "games", featured: false },
      { id: 2, slug: "genshin", featured: false },
    ];

    expect(resolveStorefrontCategoryId(withFeatured, undefined)).toBe(1);
    expect(resolveStorefrontCategoryId(withFeatured, "")).toBe(1);
    expect(resolveStorefrontCategoryId(withFeatured, "unknown")).toBe(1);
    expect(resolveStorefrontCategoryId(withFeatured, STOREFRONT_ALL_CATEGORY_QUERY)).toBeNull();
    expect(resolveStorefrontCategoryId(withFeatured, "games")).toBe(1);
    expect(resolveStorefrontCategoryId(withFeatured, "GENSHIN")).toBe(2);

    expect(resolveStorefrontCategoryId(withoutFeatured, undefined)).toBeNull();
    expect(resolveStorefrontCategoryId(withoutFeatured, "unknown")).toBeNull();
    expect(resolveStorefrontCategoryId(withoutFeatured, "genshin")).toBe(2);

    expect(buildStorefrontCategoryUrl(withFeatured, null)).toBe("/?category=all");
    expect(buildStorefrontCategoryUrl(withFeatured, 1)).toBe("/?category=games");
    expect(buildStorefrontCategoryUrl(withFeatured, 2)).toBe("/?category=genshin");
    expect(buildStorefrontCategoryUrl(withoutFeatured, null)).toBe("/");
    expect(buildStorefrontCategoryUrl(withoutFeatured, 2)).toBe("/?category=genshin");
    expect(buildStorefrontCategoryUrl(withoutFeatured, 999)).toBe("/");
  });
});

describe("order push template skuName support", () => {
  test("orderPushVariables returns localized skuName with empty-snapshot fallbacks", async () => {
    const ctx = setupDb();
    const now = Date.now();
    ctx.sqlite
      .query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('游戏', 'games', 'ACTIVE', 0, ?, ?)")
      .run(now, now);
    const catId = (ctx.sqlite.query("SELECT id FROM category WHERE slug = 'games'").get() as { id: number }).id;
    const { productId, skuId } = seedProduct(ctx.sqlite, {
      categoryId: catId,
      name: "会员卡",
      slug: "vip-push",
      description: "<p>详情</p>",
      sku: {
        name: "月卡",
        price: 1500,
        deliveryType: "FIXED_CARD",
        fixedDeliveryContent: "VIP-KEY",
        translationsJson: JSON.stringify({ "en-US": { name: "Monthly" }, "zh-TW": { name: "月卡繁" } }),
      },
    });

    const enOrder = await createOrder(ctx.database, {
      productId, productSkuId: skuId, quantity: 1, paymentProvider: "ALIPAY",
      contactType: "EMAIL", contactValue: "en@example.com", locale: "en-US",
    }, null);
    const cnOrder = await createOrder(ctx.database, {
      productId, productSkuId: skuId, quantity: 1, paymentProvider: "ALIPAY",
      contactType: "EMAIL", contactValue: "cn@example.com", locale: "zh-CN",
    }, null);

    expect((await orderPushVariables(ctx.database, enOrder.id))?.variables.skuName).toBe("Monthly");
    expect((await orderPushVariables(ctx.database, cnOrder.id))?.variables.skuName).toBe("月卡");

    for (const [orderNo, locale, expected] of [
      ["LEG-CN", "zh-CN", "无"],
      ["LEG-TW", "zh-TW", "無"],
      ["LEG-EN", "en-US", "None"],
    ] as const) {
      ctx.sqlite
        .query(
          `INSERT INTO \`order\` (orderNo, ownerUserId, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, currency, exchangeRate, baseAmount, contactType, contactValue, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, physicalStockReserved, status, paymentStatus, deliveryStatus, locale, createdAt, updatedAt)
           VALUES (?, NULL, ?, ?, '旧商品', NULL, 100, 1, 100, 'CNY', 1, 100, 'EMAIL', 'legacy@example.com', 'ALIPAY', 'LOCAL', 'FIXED_CARD', 0, 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?, ?)`,
        )
        .run(orderNo, productId, skuId, locale, now, now);
      const id = (ctx.sqlite.query("SELECT id FROM `order` WHERE orderNo = ?").get(orderNo) as { id: number }).id;
      expect((await orderPushVariables(ctx.database, id))?.variables.skuName).toBe(expected);
    }
  });

  test("onSaveEmailTemplate accepts {{skuName}} across all four order scenes", async () => {
    const ctx = setupDb();
    const now = Date.now();
    const scenes = ["ORDER_PAID", "DELIVERY_SUCCESS", "DELIVERY_FAILED", "PAYMENT_EXCEPTION"] as const;
    for (const scene of scenes) {
      ctx.sqlite
        .query("INSERT INTO emailTemplate (scene, name, templateJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)")
        .run(scene, scene, JSON.stringify({ subject: "S", body: "B", format: "text", variables: [] }), now, now);
    }
    provideTelefuncContext({ env: { DB: ctx.database }, user: { id: "root" }, isAdmin: true });

    for (const scene of scenes) {
      await onSaveEmailTemplate({
        scene,
        name: scene,
        subject: "[{{siteName}}] {{orderNo}}",
        body: "商品：{{productName}}\n规格：{{skuName}}",
        format: "text",
      });
      const row = ctx.sqlite.query("SELECT templateJson FROM emailTemplate WHERE scene = ?").get(scene) as { templateJson: string };
      expect(JSON.parse(row.templateJson).variables).toEqual(["siteName", "orderNo", "productName", "skuName"]);
    }
  });

  test("migration 0009 updates legacy plain-text templates idempotently and skips HTML/custom templates", () => {
    const migrationsBefore0009 = listMigrationFiles().filter((name) => name < "0009");
    const migration0009 = listMigrationFiles().find((name) => name.startsWith("0009"))!;
    const sqlite = new Database(":memory:");
    const now = Date.now();
    try {
      applyMigrationFiles(sqlite, migrationsBefore0009);
      const insert = sqlite.query("INSERT INTO emailTemplate (scene, name, templateJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)");

      insert.run(
        "ORDER_PAID",
        "支付成功",
        JSON.stringify({
          subject: "Paid",
          body: "商品：{{productName}}\n金额：{{amount}}",
          format: "text",
          translations: {
            "zh-TW": { subject: "已付", body: "商品：{{productName}}\n金額：{{amount}}" },
            "en-US": { subject: "Paid", body: "Product: {{productName}}\nAmount: {{amount}}" },
          },
        }),
        now,
        now,
      );
      insert.run(
        "DELIVERY_SUCCESS",
        "HTML 模板",
        JSON.stringify({
          subject: "Delivered",
          body: "<p>商品：{{productName}}</p>",
          format: "html",
          translations: {
            "en-US": { subject: "Delivered", body: "<p>Product: {{productName}}</p>" },
          },
        }),
        now,
        now,
      );
      insert.run(
        "DELIVERY_FAILED",
        "自定义模板",
        JSON.stringify({
          subject: "Failed",
          body: "自定义内容 {{orderNo}}",
          format: "text",
        }),
        now,
        now,
      );
      insert.run(
        "PAYMENT_EXCEPTION",
        "异常通知",
        JSON.stringify({
          subject: "Exception",
          body: "商品：{{productName}}\n异常：{{errorMessage}}",
          format: "text",
        }),
        now,
        now,
      );

      applyMigrationFiles(sqlite, [migration0009]);

      const readTemplate = (scene: string) =>
        JSON.parse((sqlite.query("SELECT templateJson FROM emailTemplate WHERE scene = ?").get(scene) as { templateJson: string }).templateJson);

      const paid = readTemplate("ORDER_PAID");
      expect(paid.body).toBe("商品：{{productName}}\n规格：{{skuName}}\n金额：{{amount}}");
      expect(paid.translations["zh-TW"].body).toBe("商品：{{productName}}\n規格：{{skuName}}\n金額：{{amount}}");
      expect(paid.translations["en-US"].body).toBe("Product: {{productName}}\nOption: {{skuName}}\nAmount: {{amount}}");

      const html = readTemplate("DELIVERY_SUCCESS");
      expect(html.body).toBe("<p>商品：{{productName}}</p>");
      expect(html.translations["en-US"].body).toBe("<p>Product: {{productName}}</p>");

      expect(readTemplate("DELIVERY_FAILED").body).toBe("自定义内容 {{orderNo}}");
      expect(readTemplate("PAYMENT_EXCEPTION").body).toBe("商品：{{productName}}\n规格：{{skuName}}\n异常：{{errorMessage}}");

      // Re-running the UPDATE statements directly must not duplicate {{skuName}}
      const sqlStatements = (sqlite.query("SELECT templateJson FROM emailTemplate WHERE scene = 'ORDER_PAID'").get() as { templateJson: string }).templateJson;
      expect(sqlStatements.match(/\{\{skuName\}\}/g)?.length).toBe(3);
      sqlite.query(
        `UPDATE \`emailTemplate\` SET \`templateJson\` = json_set(\`templateJson\`, '$.body', replace(json_extract(\`templateJson\`, '$.body'), '商品：{{productName}}', '商品：{{productName}}' || char(10) || '规格：{{skuName}}'))
         WHERE \`scene\` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED', 'PAYMENT_EXCEPTION')
           AND json_valid(\`templateJson\`) = 1
           AND (json_extract(\`templateJson\`, '$.format') IS NULL OR json_extract(\`templateJson\`, '$.format') = 'text')
           AND instr(json_extract(\`templateJson\`, '$.body'), '{{skuName}}') = 0
           AND instr(json_extract(\`templateJson\`, '$.body'), '商品：{{productName}}') > 0`,
      ).run();
      expect(readTemplate("ORDER_PAID").body).toBe("商品：{{productName}}\n规格：{{skuName}}\n金额：{{amount}}");
    } finally {
      sqlite.close();
    }
  });
});
