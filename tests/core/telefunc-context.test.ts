import { describe, expect, test } from "bun:test";
import { assertAdminAccess } from "../../server/telefunc-context";
import { captureErrorCode } from "../helpers/assertions.ts";

describe("admin Telefunc authorization boundary", () => {
  test("guest requests are rejected before admin access", () => {
    expect(captureErrorCode(() => assertAdminAccess(null, false))).toBe("AUTH_REQUIRED");
  });

  test("authenticated non-admin users are rejected", () => {
    expect(captureErrorCode(() => assertAdminAccess({ id: "user-1" }, false))).toBe("ADMIN_ACCESS_REQUIRED");
  });

  test("root admin access returns the authenticated user", () => {
    const user = { id: "root-1" };
    expect(assertAdminAccess(user, true)).toBe(user);
  });
});
