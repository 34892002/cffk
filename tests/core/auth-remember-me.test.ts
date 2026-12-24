// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, expect, test } from "bun:test";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { symmetricDecrypt } from "better-auth/crypto";
import { twoFactor } from "better-auth/plugins";
import { desc, eq } from "drizzle-orm";
import { createDrizzleDb } from "../../database/drizzle";
import { schema } from "../../database/drizzle/schema";
import {
  AUTH_SESSION_CONFIG,
  REMEMBER_ME_SESSION_EXPIRES_IN,
  appendSessionCookies,
  clearStaleDontRememberOnSignIn,
  extractSetCookies,
  shouldSkipSessionMiddleware,
} from "../../server/auth/session-policy";
import { createTestDatabase } from "../helpers/sqlite-d1";

const BASE_URL = "https://shop.example.com";
const TEST_SECRET = "test-secret-9f2c7e1a4b8d0f6e3a5c2b9d7e1f4a6c8b0d2e4f6a8c0e2b4d6f";
const ONE_DAY_MS = 60 * 60 * 24 * 1000;
const THIRTY_DAYS_MS = REMEMBER_ME_SESSION_EXPIRES_IN * 1000;

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  for (const { close } of databases.splice(0)) close();
});

type ParsedCookie = {
  name: string;
  value: string;
  raw: string;
  attributes: Map<string, string | true>;
};

function parseSetCookie(raw: string): ParsedCookie {
  const parts = raw.split(";").map((part) => part.trim());
  const [nameValue = "", ...attrParts] = parts;
  const separatorIndex = nameValue.indexOf("=");
  const name = separatorIndex >= 0 ? nameValue.slice(0, separatorIndex) : nameValue;
  const value = separatorIndex >= 0 ? nameValue.slice(separatorIndex + 1) : "";
  const attributes = new Map<string, string | true>();
  for (const attr of attrParts) {
    const attrEq = attr.indexOf("=");
    if (attrEq >= 0) {
      attributes.set(attr.slice(0, attrEq).toLowerCase(), attr.slice(attrEq + 1));
    } else if (attr) {
      attributes.set(attr.toLowerCase(), true);
    }
  }
  return { name, value, raw, attributes };
}

function createCookieJar() {
  const jar = new Map<string, string>();
  return {
    apply(response: Response): ParsedCookie[] {
      const parsed = extractSetCookies(response.headers).map(parseSetCookie);
      for (const cookie of parsed) {
        const maxAge = cookie.attributes.get("max-age");
        if (maxAge === "0" || Number(maxAge) <= 0) {
          jar.delete(cookie.name);
        } else {
          jar.set(cookie.name, cookie.value);
        }
      }
      return parsed;
    },
    header(): string {
      return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
    },
    has(suffix: string): boolean {
      return [...jar.keys()].some((name) => name.endsWith(suffix));
    },
    delete(suffix: string) {
      for (const name of [...jar.keys()]) {
        if (name.endsWith(suffix)) jar.delete(name);
      }
    },
  };
}

function findCookie(cookies: ParsedCookie[], suffix: string): ParsedCookie | undefined {
  return cookies.findLast((cookie) => cookie.name.endsWith(suffix));
}

function createTestAuth() {
  const testDb = createTestDatabase();
  databases.push(testDb);
  const db = createDrizzleDb(testDb.database);
  const auth = betterAuth({
    secret: TEST_SECRET,
    baseURL: BASE_URL,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: {
        ...schema,
        user: schema.user,
      },
    }),
    session: {
      expiresIn: AUTH_SESSION_CONFIG.expiresIn,
      updateAge: AUTH_SESSION_CONFIG.updateAge,
      cookieCache: { ...AUTH_SESSION_CONFIG.cookieCache },
    },
    emailAndPassword: {
      enabled: true,
      autoSignIn: false,
      requireEmailVerification: false,
    },
    hooks: {
      after: clearStaleDontRememberOnSignIn,
    },
    rateLimit: {
      enabled: false,
    },
    appName: "CFFK Test",
    plugins: [twoFactor({ issuer: "CFFK Test" })],
  });
  return { auth, db };
}

async function postAuth(
  auth: ReturnType<typeof createTestAuth>["auth"],
  path: string,
  body: Record<string, unknown>,
  cookieHeader = "",
) {
  const headers = new Headers({
    "content-type": "application/json",
    origin: BASE_URL,
  });
  if (cookieHeader) headers.set("cookie", cookieHeader);
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

async function createVerifiedUser(
  auth: ReturnType<typeof createTestAuth>["auth"],
  db: ReturnType<typeof createTestAuth>["db"],
  email: string,
  password: string,
) {
  await auth.api.signUpEmail({
    body: { name: "Tester", email, password },
  });
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.email, email));
}

async function latestSession(db: ReturnType<typeof createTestAuth>["db"]) {
  const [row] = await db
    .select()
    .from(schema.session)
    .orderBy(desc(schema.session.createdAt))
    .limit(1);
  return row;
}

async function enableTwoFactorForUser(
  auth: ReturnType<typeof createTestAuth>["auth"],
  db: ReturnType<typeof createTestAuth>["db"],
  email: string,
  password: string,
) {
  const jar = createCookieJar();
  const signInRes = await postAuth(auth, "/sign-in/email", { email, password, rememberMe: true });
  expect(signInRes.status).toBe(200);
  jar.apply(signInRes);

  const enableRes = await postAuth(auth, "/two-factor/enable", { password }, jar.header());
  expect(enableRes.status).toBe(200);
  const [accountUser] = await db.select().from(schema.user).where(eq(schema.user.email, email)).limit(1);
  expect(accountUser).toBeDefined();
  const [row] = await db.select().from(schema.twoFactor).where(eq(schema.twoFactor.userId, accountUser!.id)).limit(1);
  expect(row).toBeDefined();
  const secret = await symmetricDecrypt({ key: TEST_SECRET, data: row!.secret });

  const { code } = await auth.api.generateTOTP({ body: { secret } });
  const verifyRes = await postAuth(
    auth,
    "/two-factor/verify-totp",
    { code, trustDevice: false },
    jar.header(),
  );
  expect(verifyRes.status).toBe(200);
  return secret;
}

describe("remember-me 30-day session policy", () => {
  test("rememberMe: true persists HttpOnly session_token for 30 days and expires dont_remember", async () => {
    const { auth, db } = createTestAuth();
    const email = "persist@example.com";
    const password = "password-1234";
    await createVerifiedUser(auth, db, email, password);

    const before = Date.now();
    const response = await postAuth(auth, "/sign-in/email", { email, password, rememberMe: true });
    expect(response.status).toBe(200);

    const cookies = extractSetCookies(response.headers).map(parseSetCookie);
    const sessionToken = findCookie(cookies, "session_token");
    const dontRemember = findCookie(cookies, "dont_remember");

    expect(sessionToken).toBeDefined();
    expect(sessionToken!.attributes.get("max-age")).toBe(String(REMEMBER_ME_SESSION_EXPIRES_IN));
    expect(sessionToken!.attributes.get("httponly")).toBe(true);
    expect(dontRemember).toBeDefined();
    expect(dontRemember!.attributes.get("max-age")).toBe("0");

    const session = await latestSession(db);
    expect(session).toBeDefined();
    const ttlMs = session!.expiresAt.getTime() - before;
    expect(ttlMs).toBeGreaterThan(THIRTY_DAYS_MS - 60_000);
    expect(ttlMs).toBeLessThanOrEqual(THIRTY_DAYS_MS + 60_000);
  });

  test("rememberMe: false uses a browser-session cookie, sets dont_remember, and expires DB session in 1 day", async () => {
    const { auth, db } = createTestAuth();
    const email = "ephemeral@example.com";
    const password = "password-1234";
    await createVerifiedUser(auth, db, email, password);

    const before = Date.now();
    const response = await postAuth(auth, "/sign-in/email", { email, password, rememberMe: false });
    expect(response.status).toBe(200);

    const cookies = extractSetCookies(response.headers).map(parseSetCookie);
    const sessionToken = findCookie(cookies, "session_token");
    const dontRemember = findCookie(cookies, "dont_remember");

    expect(sessionToken).toBeDefined();
    expect(sessionToken!.attributes.has("max-age")).toBe(false);
    expect(sessionToken!.attributes.has("expires")).toBe(false);
    expect(sessionToken!.attributes.get("httponly")).toBe(true);
    expect(dontRemember).toBeDefined();
    expect(dontRemember!.attributes.get("max-age")).not.toBe("0");

    const session = await latestSession(db);
    expect(session).toBeDefined();
    const ttlMs = session!.expiresAt.getTime() - before;
    expect(ttlMs).toBeGreaterThan(ONE_DAY_MS - 60_000);
    expect(ttlMs).toBeLessThanOrEqual(ONE_DAY_MS + 60_000);
  });

  test("rememberMe: true clears a leftover dont_remember cookie from an earlier non-remembered login", async () => {
    const { auth, db } = createTestAuth();
    const email = "switch@example.com";
    const password = "password-1234";
    await createVerifiedUser(auth, db, email, password);

    const jar = createCookieJar();
    const firstRes = await postAuth(auth, "/sign-in/email", { email, password, rememberMe: false });
    expect(firstRes.status).toBe(200);
    jar.apply(firstRes);
    expect(jar.has("dont_remember")).toBe(true);

    const secondRes = await postAuth(
      auth,
      "/sign-in/email",
      { email, password, rememberMe: true },
      jar.header(),
    );
    expect(secondRes.status).toBe(200);

    const secondCookies = jar.apply(secondRes);
    const sessionToken = findCookie(secondCookies, "session_token");
    const dontRemember = findCookie(secondCookies, "dont_remember");

    expect(sessionToken?.attributes.get("max-age")).toBe(String(REMEMBER_ME_SESSION_EXPIRES_IN));
    expect(dontRemember?.attributes.get("max-age")).toBe("0");
    expect(jar.has("dont_remember")).toBe(false);
  });

  test("2FA sign-in with rememberMe: true clears stale dont_remember and issues a 30-day session after TOTP", async () => {
    const { auth, db } = createTestAuth();
    const email = "2fa-persist@example.com";
    const password = "password-1234";
    await createVerifiedUser(auth, db, email, password);
    const secret = await enableTwoFactorForUser(auth, db, email, password);

    // First obtain a real signed dont_remember cookie from a non-remembered sign-in.
    const jar = createCookieJar();
    const nonRememberRes = await postAuth(auth, "/sign-in/email", { email, password, rememberMe: false });
    expect(nonRememberRes.status).toBe(200);
    jar.apply(nonRememberRes);
    expect(jar.has("dont_remember")).toBe(true);
    jar.delete("two_factor");

    // Sign in again with rememberMe: true while still carrying the stale dont_remember cookie.
    const signInRes = await postAuth(
      auth,
      "/sign-in/email",
      { email, password, rememberMe: true },
      jar.header(),
    );
    expect(signInRes.status).toBe(200);
    expect(((await signInRes.json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true);
    const signInCookies = jar.apply(signInRes);
    expect(findCookie(signInCookies, "dont_remember")?.attributes.get("max-age")).toBe("0");
    expect(jar.has("dont_remember")).toBe(false);

    const before = Date.now();
    const { code } = await auth.api.generateTOTP({ body: { secret } });
    const verifyRes = await postAuth(
      auth,
      "/two-factor/verify-totp",
      { code, trustDevice: false },
      jar.header(),
    );
    expect(verifyRes.status).toBe(200);

    const verifyCookies = jar.apply(verifyRes);
    const sessionToken = findCookie(verifyCookies, "session_token");
    expect(sessionToken).toBeDefined();
    expect(sessionToken!.attributes.get("max-age")).toBe(String(REMEMBER_ME_SESSION_EXPIRES_IN));

    const session = await latestSession(db);
    expect(session).toBeDefined();
    const ttlMs = session!.expiresAt.getTime() - before;
    expect(ttlMs).toBeGreaterThan(THIRTY_DAYS_MS - 60_000);
    expect(ttlMs).toBeLessThanOrEqual(THIRTY_DAYS_MS + 60_000);
  });

  test("2FA sign-in with rememberMe: false issues a session-only cookie and 1-day DB session after TOTP", async () => {
    const { auth, db } = createTestAuth();
    const email = "2fa-ephemeral@example.com";
    const password = "password-1234";
    await createVerifiedUser(auth, db, email, password);
    const secret = await enableTwoFactorForUser(auth, db, email, password);

    const jar = createCookieJar();
    const signInRes = await postAuth(auth, "/sign-in/email", { email, password, rememberMe: false });
    expect(signInRes.status).toBe(200);
    expect(((await signInRes.json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true);
    jar.apply(signInRes);
    expect(jar.has("dont_remember")).toBe(true);

    const before = Date.now();
    const { code } = await auth.api.generateTOTP({ body: { secret } });
    const verifyRes = await postAuth(
      auth,
      "/two-factor/verify-totp",
      { code, trustDevice: false },
      jar.header(),
    );
    expect(verifyRes.status).toBe(200);

    const verifyCookies = jar.apply(verifyRes);
    const sessionToken = findCookie(verifyCookies, "session_token");
    expect(sessionToken).toBeDefined();
    expect(sessionToken!.attributes.has("max-age")).toBe(false);
    expect(sessionToken!.attributes.has("expires")).toBe(false);

    const session = await latestSession(db);
    expect(session).toBeDefined();
    const ttlMs = session!.expiresAt.getTime() - before;
    expect(ttlMs).toBeGreaterThan(ONE_DAY_MS - 60_000);
    expect(ttlMs).toBeLessThanOrEqual(ONE_DAY_MS + 60_000);
  });
});

describe("session middleware helpers", () => {
  test("shouldSkipSessionMiddleware skips only /api/auth endpoints", () => {
    expect(shouldSkipSessionMiddleware("/api/auth")).toBe(true);
    expect(shouldSkipSessionMiddleware("/api/auth/sign-in/email")).toBe(true);
    expect(shouldSkipSessionMiddleware("/api/auth/get-session")).toBe(true);
    expect(shouldSkipSessionMiddleware("/api/authenticated")).toBe(false);
    expect(shouldSkipSessionMiddleware("/login")).toBe(false);
    expect(shouldSkipSessionMiddleware("/account")).toBe(false);
  });

  test("appendSessionCookies preserves status/body, appends Set-Cookie, sets no-store, and deduplicates Vary: Cookie", async () => {
    const base = new Response("hello world", {
      status: 201,
      statusText: "Created",
      headers: {
        "Content-Type": "text/plain",
        Vary: "Accept-Encoding, cookie",
      },
    });
    const cookies = [
      "better-auth.session_token=abc; Max-Age=2592000; HttpOnly; Path=/",
      "better-auth.session_data=xyz; Max-Age=60; HttpOnly; Path=/",
    ];

    const untouched = appendSessionCookies(base, []);
    expect(untouched).toBe(base);

    const updated = appendSessionCookies(base, cookies);
    expect(updated.status).toBe(201);
    expect(updated.statusText).toBe("Created");
    expect(await updated.text()).toBe("hello world");
    expect(updated.headers.get("Content-Type")).toBe("text/plain");
    expect(updated.headers.get("Cache-Control")).toBe("private, no-store, max-age=0");
    expect(updated.headers.get("Vary")).toBe("Accept-Encoding, cookie");
    expect(extractSetCookies(updated.headers)).toEqual(cookies);

    const withoutVary = appendSessionCookies(new Response("ok", { headers: { Vary: "Accept-Language" } }), [cookies[0]]);
    expect(withoutVary.headers.get("Vary")).toBe("Accept-Language, Cookie");

    const noExistingVary = appendSessionCookies(new Response("ok"), [cookies[0]]);
    expect(noExistingVary.headers.get("Vary")).toBe("Cookie");
  });
});
