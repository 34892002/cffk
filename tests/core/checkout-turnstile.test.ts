// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";

import { isCheckoutTurnstileRequired } from "../../server/security/turnstile.ts";
import { seedSiteSettings } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const configured = { TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" };

describe("checkout Turnstile requirement", () => {
  test("requires a token only when Turnstile is configured and the switch is on", async () => {
    const context = createTestDatabase();
    try {
      seedSiteSettings(context.sqlite, { checkoutTurnstileEnabled: true });
      expect(await isCheckoutTurnstileRequired(context.database, configured)).toBe(true);
      expect(await isCheckoutTurnstileRequired(context.database, {})).toBe(false);
      expect(await isCheckoutTurnstileRequired(context.database, { TURNSTILE_SITE_KEY: "site" })).toBe(false);

      seedSiteSettings(context.sqlite, { checkoutTurnstileEnabled: false });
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