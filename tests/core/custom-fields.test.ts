// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";

import {
  CUSTOM_FIELD_LIMITS,
  buildPublicCustomFields,
  customFieldInputText,
  customFieldsFingerprint,
  formatCustomFieldsText,
  normalizeCustomFieldConfig,
  parseCustomFieldConfig,
  parseCustomFieldSnapshot,
  serializeCustomFieldConfig,
  serializeCustomFieldSnapshot,
  validateCustomFieldValues,
  type CustomFieldConfig,
} from "../../lib/custom-fields.ts";
import { createOrder } from "../../server/order/service.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

function field(id: string, label: string, required = false): CustomFieldConfig {
  return { id, type: "text", label, required };
}

describe("custom field configuration", () => {
  test("normalizes and trims submitted configuration", () => {
    const normalized = normalizeCustomFieldConfig([
      { id: " cf_invite ", label: " 邀请链接 ", placeholder: " https:// ", required: true },
      { id: "cf_account", label: "代充账号" },
    ]);

    expect(normalized).toEqual([
      { id: "cf_invite", type: "text", label: "邀请链接", placeholder: "https://", required: true },
      { id: "cf_account", type: "text", label: "代充账号", required: false },
    ]);
    expect(normalizeCustomFieldConfig(undefined)).toEqual([]);
  });

  test("rejects malformed configuration", () => {
    expect(() => normalizeCustomFieldConfig("bad")).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
    expect(() => normalizeCustomFieldConfig([{ id: "bad id!", label: "x", required: false }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
    expect(() => normalizeCustomFieldConfig([{ id: "cf_a", label: "", required: false }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
    expect(() => normalizeCustomFieldConfig([{ id: "cf_a", label: "重复", required: false }, { id: "cf_a", label: "另一个", required: false }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
    expect(() => normalizeCustomFieldConfig([{ id: "cf_a", label: "重复", required: false }, { id: "cf_b", label: "重复", required: false }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
    expect(() => normalizeCustomFieldConfig([{ id: "cf_a", label: "x".repeat(CUSTOM_FIELD_LIMITS.label + 1), required: false }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
    expect(() => normalizeCustomFieldConfig(Array.from({ length: CUSTOM_FIELD_LIMITS.fields + 1 }, (_, index) => ({ id: `cf_${index}`, label: `字段${index}`, required: false })))).toThrow("PRODUCT_CUSTOM_FIELD_LIMIT_EXCEEDED");
  });

  test("normalizes field translations and rejects oversized translations", () => {
    const normalized = normalizeCustomFieldConfig([{
      id: "cf_a",
      label: "邀请链接",
      required: true,
      translations: {
        "zh-TW": { label: " 邀請連結 ", placeholder: "   " },
        "en-US": { label: "Invite link", placeholder: " https:// " },
        "zh-CN": { label: "ignored" },
        fr: { label: "ignored" },
      },
    }]);

    expect(normalized[0]?.translations).toEqual({
      "zh-TW": { label: "邀請連結" },
      "en-US": { label: "Invite link", placeholder: "https://" },
    });
    expect(() => normalizeCustomFieldConfig([{
      id: "cf_a",
      label: "邀请链接",
      required: false,
      translations: { "en-US": { label: "x".repeat(CUSTOM_FIELD_LIMITS.label + 1) } },
    }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
  });

  test("builds localized public fields", () => {
    const fields = [{
      id: "cf_a",
      label: "邀请链接",
      placeholder: "请输入",
      required: true,
      translations: { "zh-TW": { label: "邀請連結" }, "en-US": { label: "Invite link", placeholder: "Enter here" } },
    }];

    expect(buildPublicCustomFields(fields)).toEqual([{
      id: "cf_a",
      type: "text",
      required: true,
      label: { "zh-CN": "邀请链接", "zh-TW": "邀請連結", "en-US": "Invite link" },
      placeholder: { "zh-CN": "请输入", "zh-TW": "请输入", "en-US": "Enter here" },
      options: [],
    }]);
  });

  test("supports number and select fields", () => {
    const normalized = normalizeCustomFieldConfig([
      { id: "cf_qty", type: "number", label: "数量", required: true },
      {
        id: "cf_region",
        type: "select",
        label: "大区",
        required: true,
        options: [{ id: "opt_cn", label: "国服" }, { id: "opt_hk", label: "港澳台" }],
        translations: { "en-US": { label: "Region", "option.opt_cn": "CN", "option.opt_hk": "HK/MO/TW" } },
      },
    ]);

    expect(normalized[0]?.type).toBe("number");
    expect(normalized[1]?.options).toEqual([{ id: "opt_cn", label: "国服" }, { id: "opt_hk", label: "港澳台" }]);
    expect(normalized[1]?.translations).toEqual({ "en-US": { label: "Region", "option.opt_cn": "CN", "option.opt_hk": "HK/MO/TW" } });
    expect(() => normalizeCustomFieldConfig([{ id: "cf_bad", type: "select", label: "大区", required: true, options: [] }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");
  });

  test("validates and exposes patterns", () => {
    const fields = normalizeCustomFieldConfig([{ id: "cf_code", type: "text", label: "兑换码", required: true, pattern: "^[A-Z0-9]{6}$" }]);
    expect(fields[0]?.pattern).toBe("^[A-Z0-9]{6}$");
    expect(buildPublicCustomFields(fields)[0]?.pattern).toBe("^[A-Z0-9]{6}$");
    expect(() => normalizeCustomFieldConfig([{ id: "cf_code", type: "text", label: "兑换码", required: true, pattern: "(" }])).toThrow("PRODUCT_CUSTOM_FIELD_INVALID");

    const patternVersion = customFieldsFingerprint(fields);
    expect(() => validateCustomFieldValues(fields, [{ id: "cf_code", value: "abc" }], patternVersion)).toThrow("CUSTOM_FIELD_PATTERN_MISMATCH");
    expect(validateCustomFieldValues(fields, [{ id: "cf_code", value: "ABC123" }], patternVersion)).toEqual([
      { id: "cf_code", label: "兑换码", value: "ABC123" },
    ]);
  });

  test("localizes select options", () => {
    const fields = normalizeCustomFieldConfig([{
      id: "cf_region",
      type: "select",
      label: "大区",
      required: true,
      options: [{ id: "opt_cn", label: "国服" }],
      translations: { "en-US": { label: "Region", "option.opt_cn": "CN" } },
    }]);

    expect(buildPublicCustomFields(fields)[0]?.options).toEqual([{
      id: "opt_cn",
      label: { "zh-CN": "国服", "zh-TW": "国服", "en-US": "CN" },
    }]);
  });

  test("round-trips through storage and tolerates corrupt rows", () => {
    const fields = [field("cf_a", "邀请链接", true)];
    const serialized = serializeCustomFieldConfig(fields);

    expect(parseCustomFieldConfig(serialized)).toEqual(fields);
    expect(serializeCustomFieldConfig([])).toBeNull();
    expect(parseCustomFieldConfig("not-json")).toEqual([]);
    expect(parseCustomFieldConfig("[{\"id\":\"bad id\",\"label\":\"x\"}]")).toEqual([]);
  });

  test("fingerprint is stable and changes with configuration", () => {
    const fields = [field("cf_a", "邀请链接", true)];
    const same = [field("cf_a", "邀请链接", true)];

    expect(customFieldsFingerprint(fields)).toBe(customFieldsFingerprint(same));
    expect(customFieldsFingerprint(fields)).not.toBe(customFieldsFingerprint([field("cf_a", "邀请链接", false)]));
    expect(customFieldsFingerprint([])).toBe("");
  });
});

describe("custom field values", () => {
  test("coerces component values into the string order contract", () => {
    expect(customFieldInputText(33)).toBe("33");
    expect(customFieldInputText("33")).toBe("33");
    expect(customFieldInputText(null)).toBe("");
    expect(customFieldInputText(undefined)).toBe("");
  });
  const config = [field("cf_invite", "邀请链接", true), field("cf_account", "代充账号")];
  const version = customFieldsFingerprint(config);

  test("snapshots labels together with trimmed values", () => {
    const snapshot = validateCustomFieldValues(config, [
      { id: "cf_invite", value: "  https://example.com/invite  " },
      { id: "cf_unknown", value: "ignored" },
    ], version);

    expect(snapshot).toEqual([{ id: "cf_invite", label: "邀请链接", value: "https://example.com/invite" }]);
    expect(parseCustomFieldSnapshot(serializeCustomFieldSnapshot(snapshot))).toEqual(snapshot);
  });

  test("snapshots the label the buyer actually saw", () => {
    const localizedConfig = [{ ...field("cf_invite", "邀请链接", true), translations: { "en-US": { label: "Invite link" } } }];

    expect(validateCustomFieldValues(localizedConfig, [{ id: "cf_invite", value: "https://example.com" }], customFieldsFingerprint(localizedConfig), "en-US")).toEqual([{
      id: "cf_invite",
      label: "Invite link",
      value: "https://example.com",
    }]);
  });

  test("returns null when the product has no fields", () => {
    expect(validateCustomFieldValues([], [{ id: "cf_invite", value: "x" }], "anything")).toBeNull();
  });

  test("rejects a stale form version", () => {
    expect(() => validateCustomFieldValues(config, [{ id: "cf_invite", value: "x" }], "stale")).toThrow("PRODUCT_CUSTOM_FIELDS_CHANGED");
    expect(() => validateCustomFieldValues(config, [{ id: "cf_invite", value: "x" }], undefined)).toThrow("PRODUCT_CUSTOM_FIELDS_CHANGED");
  });

  test("requires required values and enforces length limits", () => {
    expect(() => validateCustomFieldValues(config, [{ id: "cf_invite", value: "   " }], version)).toThrow("CUSTOM_FIELD_REQUIRED");
    expect(() => validateCustomFieldValues(config, [{ id: "cf_invite", value: "x".repeat(CUSTOM_FIELD_LIMITS.value + 1) }], version)).toThrow("CUSTOM_FIELD_TOO_LONG");
  });

  test("validates and snapshots select values", () => {
    const selectConfig = normalizeCustomFieldConfig([{
      id: "cf_region",
      type: "select",
      label: "大区",
      required: true,
      options: [{ id: "opt_cn", label: "国服" }, { id: "opt_hk", label: "港澳台" }],
      translations: { "en-US": { "option.opt_hk": "HK/MO/TW" } },
    }]);
    const selectVersion = customFieldsFingerprint(selectConfig);

    expect(validateCustomFieldValues(selectConfig, [{ id: "cf_region", value: "opt_hk" }], selectVersion, "en-US")).toEqual([
      { id: "cf_region", label: "大区", value: "opt_hk", displayValue: "HK/MO/TW" },
    ]);
    expect(() => validateCustomFieldValues(selectConfig, [{ id: "cf_region", value: "opt_missing" }], selectVersion)).toThrow("CUSTOM_FIELD_INVALID_VALUE");
  });

  test("validates number values", () => {
    const numberConfig = normalizeCustomFieldConfig([{ id: "cf_qty", type: "number", label: "数量", required: true }]);
    const numberVersion = customFieldsFingerprint(numberConfig);

    expect(validateCustomFieldValues(numberConfig, [{ id: "cf_qty", value: "12.5" }], numberVersion)).toEqual([
      { id: "cf_qty", label: "数量", value: "12.5" },
    ]);
    expect(() => validateCustomFieldValues(numberConfig, [{ id: "cf_qty", value: "abc" }], numberVersion)).toThrow("CUSTOM_FIELD_INVALID_VALUE");
  });

  test("formats plain text for notifications", () => {
    const snapshot = [
      { id: "cf_invite", label: "邀请链接", value: "https://example.com" },
      { id: "cf_region", label: "大区", value: "opt_hk", displayValue: "港澳台" },
    ];

    expect(formatCustomFieldsText(snapshot, "无", "zh-CN")).toBe("邀请链接：https://example.com\n大区：港澳台");
    expect(formatCustomFieldsText([], "无", "zh-CN")).toBe("无");
  });
});

describe("custom field order integration", () => {
  test("stores a localized snapshot and rejects a stale form version", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO product_v2 (name, slug, status, sort, createdAt, updatedAt) VALUES ('Form product', 'form-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      const product = context.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'form-product'").get() as { id: number };
      context.sqlite.query("INSERT INTO productSku (productId, name, price, status, deliveryType, fixedDeliveryContent, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, 'Default', 100, 'ACTIVE', 'FIXED_CARD', 'FIXED-CONTENT', 1, 1, 0, ?, ?)").run(product.id, now, now);
      const sku = context.sqlite.query("SELECT id FROM productSku WHERE productId = ?").get(product.id) as { id: number };

      const config = normalizeCustomFieldConfig([
        { id: "cf_invite", type: "text", label: "邀请链接", required: true, pattern: "^https?://" },
        { id: "cf_qty", type: "number", label: "充值天数", required: true, pattern: "^\\d+$" },
        {
          id: "cf_region",
          type: "select",
          label: "大区",
          required: true,
          options: [{ id: "opt_cn", label: "国服" }, { id: "opt_hk", label: "港澳台" }],
          translations: { "en-US": { label: "Region", "option.opt_hk": "HK/MO/TW" } },
        },
      ]);
      context.sqlite.query("UPDATE product_v2 SET customFieldsJson = ? WHERE id = ?").run(serializeCustomFieldConfig(config), product.id);
      const version = customFieldsFingerprint(config);
      const input = {
        productId: product.id,
        productSkuId: sku.id,
        quantity: 1,
        paymentProvider: "ALIPAY" as const,
        contactType: "EMAIL" as const,
        contactValue: "buyer@example.com",
        locale: "en-US" as const,
        customFields: [
          { id: "cf_invite", value: "https://example.com" },
          { id: "cf_qty", value: "33" },
          { id: "cf_region", value: "opt_hk" },
        ],
        customFieldsVersion: version,
      };

      const created = await createOrder(context.database, input, null);
      const row = context.sqlite.query("SELECT customFieldsJson FROM `order` WHERE id = ?").get(created.id) as { customFieldsJson: string };
      expect(parseCustomFieldSnapshot(row.customFieldsJson)).toEqual([
        { id: "cf_invite", label: "邀请链接", value: "https://example.com" },
        { id: "cf_qty", label: "充值天数", value: "33" },
        { id: "cf_region", label: "Region", value: "opt_hk", displayValue: "HK/MO/TW" },
      ]);

      await expect(createOrder(context.database, { ...input, customFieldsVersion: "stale" }, null)).rejects.toThrow("PRODUCT_CUSTOM_FIELDS_CHANGED");
    } finally {
      context.close();
    }
  });
});