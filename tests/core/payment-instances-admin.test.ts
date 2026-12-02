// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";

import {
  onCreatePaymentProvider,
  onDeletePaymentProvider,
  onDuplicatePaymentProvider,
  onGetPaymentProviderDefinitions,
  onGetPaymentProviderForm,
  onGetPaymentProviders,
  onSetPaymentProviderEnabled,
  onUpdatePaymentProvider,
} from "../../server/payment/admin.telefunc.ts";
import { getEnabledPaymentProviders } from "../../server/payment/config.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

describe("payment instance admin service", () => {
  test("creates, duplicates, toggles and deletes instances", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO siteSetting (id, siteName, siteUrl, registrationEnabled, timezone, createdAt, updatedAt) VALUES (1, 'Shop', 'https://shop.example.com', 0, 'Asia/Shanghai', ?, ?)").run(now, now);
      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });

      const definitions = await onGetPaymentProviderDefinitions();
      const epay = definitions.find((definition) => definition.provider === "EPAY");
      expect(epay?.fields.some((field) => field.key === "notifyUrl" || field.key === "returnUrl")).toBe(false);

      const created = await onCreatePaymentProvider({
        provider: "EPAY",
        name: "易支付-微信通道",
        displayName: "微信支付-通道A",
        displayNameTranslations: { "en-US": { displayName: "WeChat Pay - A" } },
        isEnabled: true,
        values: {
          baseUrl: "https://epay.example.com",
          pid: "1001",
          signType: "MD5",
          key: "secret",
          epayChannels: ["wxpay"],
        },
      });
      expect(created.instanceKey).toContain("epay_");

      let list = await onGetPaymentProviders();
      expect(list.providers).toHaveLength(1);
      expect(list.providers[0]).toMatchObject({
        id: created.id,
        provider: "EPAY",
        name: "易支付-微信通道",
        displayName: "微信支付-通道A",
        isEnabled: true,
        channels: ["wxpay"],
        providerTitle: "易支付",
      });
      expect(list.providers[0]?.notifyUrl).toBe(`https://shop.example.com/api/payments/epay/notify/${created.instanceKey}`);
      const publicProviders = await getEnabledPaymentProviders(context.database);
      expect(publicProviders[0]?.displayName).toEqual({ "zh-CN": "微信支付-通道A", "zh-TW": "微信支付-通道A", "en-US": "WeChat Pay - A" });

      const duplicate = await onDuplicatePaymentProvider({ id: created.id });
      const copiedRow = context.sqlite.query("SELECT displayNameTranslationsJson FROM paymentProvider WHERE id = ?").get(duplicate.id) as { displayNameTranslationsJson: string };
      expect(JSON.parse(copiedRow.displayNameTranslationsJson)).toEqual({ "en-US": { displayName: "WeChat Pay - A-副本" } });
      list = await onGetPaymentProviders();
      expect(list.providers).toHaveLength(2);
      const copied = list.providers.find((provider) => provider.id === duplicate.id);
      expect(copied).toMatchObject({ name: "易支付-微信通道-副本", displayName: "微信支付-通道A-副本", isEnabled: false });
      expect(copied?.notifyUrl).toContain(duplicate.instanceKey);

      await onSetPaymentProviderEnabled({ id: duplicate.id, isEnabled: true });
      list = await onGetPaymentProviders();
      expect(list.providers.find((provider) => provider.id === duplicate.id)?.isEnabled).toBe(true);

      const form = await onGetPaymentProviderForm({ id: created.id });
      expect(form).toMatchObject({ id: created.id, provider: "EPAY", providerTitle: "易支付", name: "易支付-微信通道" });
      expect(form.configuredSecrets).toContain("key");
      expect(form.values.key).toBeUndefined();
      await onUpdatePaymentProvider({
        id: created.id,
        name: "易支付-微信通道-已改名",
        displayName: "微信支付-通道A",
        displayNameTranslations: { "en-US": { displayName: "WeChat Pay - A" }, "zh-TW": { displayName: "微信支付-通道A-繁" } },
        isEnabled: true,
        values: { baseUrl: "https://epay.example.com", pid: "2002", signType: "MD5", epayChannels: ["alipay"] },
      });
      const updated = context.sqlite.query("SELECT provider, instanceKey, name, displayName, configJson FROM paymentProvider WHERE id = ?").get(created.id) as { provider: string; instanceKey: string; name: string; displayName: string; configJson: string };
      expect(updated).toMatchObject({ provider: "EPAY", instanceKey: created.instanceKey, name: "易支付-微信通道-已改名", displayName: "微信支付-通道A" });
      const updatedConfig = JSON.parse(updated.configJson) as { key: string; pid: string };
      expect(updatedConfig.key).toBe("secret");
      expect(updatedConfig.pid).toBe("2002");

      await onDeletePaymentProvider({ id: duplicate.id });
      list = await onGetPaymentProviders();
      expect(list.providers.map((provider) => provider.id)).toEqual([created.id]);
    } finally {
      context.close();
    }
  });
});