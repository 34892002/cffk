import { createAuthMiddleware } from "better-auth/api";

export const REMEMBER_ME_SESSION_EXPIRES_IN = 60 * 60 * 24 * 30;
export const SESSION_UPDATE_AGE = 60 * 60 * 24;

export const AUTH_SESSION_CONFIG = {
  expiresIn: REMEMBER_ME_SESSION_EXPIRES_IN,
  updateAge: SESSION_UPDATE_AGE,
  cookieCache: {
    enabled: true,
    maxAge: 60,
  },
} as const;

// Better Auth's setSessionCookie(..., false) leaves a previous login's
// dont_remember cookie intact, which would force 2FA verifyTotp (and later
// refreshes) back into non-persistent mode. Expire it before plugin after-hooks
// run whenever email sign-in does not explicitly opt out of remembering.
export const clearStaleDontRememberOnSignIn = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/sign-in/email" || !ctx.context.newSession) return;
  if ((ctx.body as { rememberMe?: boolean } | undefined)?.rememberMe === false) return;
  const dontRemember = ctx.context.authCookies.dontRememberToken;
  ctx.setCookie(dontRemember.name, "", {
    ...dontRemember.attributes,
    maxAge: 0,
  });
});

export function shouldSkipSessionMiddleware(pathname: string): boolean {
  return pathname === "/api/auth" || pathname.startsWith("/api/auth/");
}

export function extractSetCookies(headers?: Headers): string[] {
  if (!headers) return [];
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

export function appendSessionCookies(response: Response, setCookies: readonly string[]): Response {
  if (setCookies.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const cookie of setCookies) {
    headers.append("Set-Cookie", cookie);
  }
  headers.set("Cache-Control", "private, no-store, max-age=0");
  const vary = headers.get("Vary");
  const varyTokens = vary ? vary.split(",").map((token) => token.trim()).filter(Boolean) : [];
  if (!varyTokens.some((token) => token.toLowerCase() === "cookie")) {
    varyTokens.push("Cookie");
    headers.set("Vary", varyTokens.join(", "));
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
