// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";

import { isCheckoutTurnstileRequired } from "../../server/security/turnstile.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const configured = { TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" };

function setCheckoutFlag(context: ReturnType<typeof createTestDatabase>, enabled: boolean) {
  const now = Date.now();
  context.sqlite
    .query("INSERT INTO siteSetting (id, siteName, registrationEnabled, checkoutTurnstileEnabled, timezone, currency, exchangeRate, createdAt, updatedAt) VALUES (1, 'Shop', 0, ?, 'Asia/Shanghai', 'CNY', 1, ?, ?) ON CONFLICT(id) DO UPDATE SET checkoutTurnstileEnabled = excluded.checkoutTurnstileEnabled")
    .run(enabled ? 1 : 0, now, now);
}

describe("checkout Turnstile requirement", () => {
  test("requires a token only when Turnstile is configured and the switch is on", async () => {
    const context = createTestDatabase();
    try {
      setCheckoutFlag(context, true);
      expect(await isCheckoutTurnstileRequired(context.database, configured)).toBe(true);
      expect(await isCheckoutTurnstileRequired(context.database, {})).toBe(false);
      expect(await isCheckoutTurnstileRequired(context.database, { TURNSTILE_SITE_KEY: "site" })).toBe(false);

      setCheckoutFlag(context, false);
      expect(await isCheckoutTurnstileRequired(context.database, configured)).toBe(false);
    } finally {
      context.close();
    }
  });

  test("defaults to off when the settings row is missing", async () => {
    const context = createTestDatabase();
    try {
      expect(await isCheckoutTurnstileRequired(context.database, configured)).toBe(false);
    } finally {
      context.close();
    }
  });
});