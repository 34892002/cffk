// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { shouldRedirectUnverifiedUser } from "../../server/auth/unverified-guard";

const unverifiedUser = {
  id: "u-1",
  name: "Test",
  email: "test@example.com",
  pendingEmail: null,
};

describe("shouldRedirectUnverifiedUser", () => {
  test("redirects unverified non-admin users from storefront pages", () => {
    for (const urlPathname of [
      "/",
      "/product/demo",
      "/product/demo/",
      "/checkout",
      "/order",
      "/forgot-password",
      "/reset-password",
      "/two-factor",
    ]) {
      expect(shouldRedirectUnverifiedUser({ urlPathname, unverifiedUser, isAdmin: false, adminPath: "admin-secret" })).toBe(true);
    }
  });

  test("exempts verify-email, payment-result, setup, and admin paths", () => {
    for (const urlPathname of [
      "/verify-email",
      "/verify-email/",
      "/payment-result",
      "/payment-result/",
      "/setup",
      "/setup/",
      "/admin-secret",
      "/admin-secret/",
      "/admin-secret/dash",
      "/admin-secret/orders",
    ]) {
      expect(shouldRedirectUnverifiedUser({ urlPathname, unverifiedUser, isAdmin: false, adminPath: "admin-secret" })).toBe(false);
    }
  });

  test("does not redirect admin users even if unverifiedUser is set", () => {
    expect(shouldRedirectUnverifiedUser({ urlPathname: "/", unverifiedUser, isAdmin: true, adminPath: "admin-secret" })).toBe(false);
    expect(shouldRedirectUnverifiedUser({ urlPathname: "/product/demo", unverifiedUser, isAdmin: true, adminPath: "admin-secret" })).toBe(false);
  });

  test("does not redirect guests or verified users", () => {
    for (const value of [null, undefined]) {
      expect(shouldRedirectUnverifiedUser({ urlPathname: "/", unverifiedUser: value, isAdmin: false, adminPath: "admin-secret" })).toBe(false);
      expect(shouldRedirectUnverifiedUser({ urlPathname: "/product/demo", unverifiedUser: value, isAdmin: false, adminPath: "admin-secret" })).toBe(false);
    }
  });
});
