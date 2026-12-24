import {
  enhance,
  type RuntimeAdapter,
  type UniversalHandler,
  type UniversalMiddleware,
} from "@universal-middleware/core";
import { betterAuth } from "better-auth";
import { getAuthConfig } from "./better-auth";
import { resolveRequestLocale, type StorefrontLocale } from "@/lib/i18n/locale";
import { resolveAuthOrigin, rewriteRequestOrigin, withAuthNoStore } from "./auth-origin";
import { appendSessionCookies, extractSetCookies, shouldSkipSessionMiddleware } from "./auth/session-policy";
import { eq } from "drizzle-orm";
import { schema } from "../database/drizzle/schema";
import { getDrizzleDb } from "../database/drizzle";
import { hasRoot } from "./admin";

const EMAIL_LINK_PATHS = ["/sign-up/email", "/request-password-reset", "/send-verification-email", "/change-email"];

export type UnverifiedUser = {
  id: string;
  name: string;
  email: string;
  pendingEmail: string | null;
};

// On Cloudflare the D1 binding is request-scoped (fresh instance per request); elsewhere it's memoized.
function getAuth(runtime: RuntimeAdapter, publicOrigin?: string, locale?: StorefrontLocale) {
  return betterAuth(getAuthConfig(runtime, publicOrigin, locale ? { locale } : {}));
}

// Note: You can directly define a server middleware instead of defining a Universal Middleware. (You can remove @universal-middleware/* — Vike's scaffolder uses it only to simplify its internal logic, see https://github.com/vikejs/vike/discussions/3116)
/**
 * Add the Better Auth user to the context.
 * @link {@see https://better-auth.com/docs/concepts/session-management}
 */
async function getRequestSessionWithHeaders(request: Request, runtime: RuntimeAdapter) {
  // Without a configured site URL there is no trusted public origin to rewrite
  // to; keep the request untouched instead of trusting the incoming Host.
  const publicOrigin = await resolveAuthOrigin(runtime);
  const authRequest = publicOrigin ? rewriteRequestOrigin(request, publicOrigin) : request;
  const result = await getAuth(runtime, publicOrigin ?? undefined).api.getSession({
    headers: authRequest.headers,
    returnHeaders: true,
  });
  return {
    data: result.response,
    setCookies: extractSetCookies(result.headers),
  };
}

export async function getRequestSession(request: Request, runtime: RuntimeAdapter) {
  return (await getRequestSessionWithHeaders(request, runtime)).data;
}

export const betterAuthSessionMiddleware: UniversalMiddleware = enhance(
  // The context we add here is automatically merged into pageContext
  async (request, context, runtime) => {
    if (shouldSkipSessionMiddleware(new URL(request.url).pathname) || !request.headers.get("cookie")) {
      return {
        ...context,
        user: null,
        isAdmin: false,
        unverifiedUser: null,
      };
    }

    try {
      const { data, setCookies } = await getRequestSessionWithHeaders(request, runtime);
      const userId = data?.user?.id;
      const [account] = userId
        ? await getDrizzleDb(runtime)
            .select({
              disabledAt: schema.user.disabledAt,
              emailVerified: schema.user.emailVerified,
              emailChangePendingEmail: schema.user.emailChangePendingEmail,
              rootUserId: schema.adminBootstrap.userId,
            })
            .from(schema.user)
            .leftJoin(schema.adminBootstrap, eq(schema.adminBootstrap.userId, schema.user.id))
            .where(eq(schema.user.id, userId))
            .limit(1)
        : [];
      const isDisabled = Boolean(account?.disabledAt);
      const isRootAdmin = Boolean(userId && account?.rootUserId === userId);
      const isVerified = Boolean(account?.emailVerified);
      const verifiedUser = !isDisabled && isVerified && data?.user
        ? { ...data.user, emailVerified: true }
        : null;
      const unverifiedUser: UnverifiedUser | null = !isDisabled && !isVerified && !isRootAdmin && data?.user
        ? {
            id: data.user.id,
            name: data.user.name,
            email: data.user.email,
            pendingEmail: account?.emailChangePendingEmail ?? null,
          }
        : null;
      const sessionContext = {
        ...context,
        // Disabled or unverified accounts are excluded from business user context.
        user: verifiedUser,
        isAdmin: Boolean(verifiedUser) && isRootAdmin,
        unverifiedUser,
      };
      if (!isDisabled && setCookies.length > 0) {
        Object.assign(context, sessionContext);
        return (response: Response) => (response ? appendSessionCookies(response, setCookies) : response);
      }
      return sessionContext;
    } catch (error) {
      console.debug("betterAuthSessionMiddleware:", error);
      return {
        ...context,
        user: null,
        isAdmin: false,
        unverifiedUser: null,
      };
    }
  },
  {
    name: "my-app:better-auth-middleware",
    immutable: false,
  },
);

// Note: You can directly define a server middleware instead of defining a Universal Middleware. (You can remove @universal-middleware/* — Vike's scaffolder uses it only to simplify its internal logic, see https://github.com/vikejs/vike/discussions/3116)
/**
 * Better Auth route
 * @link {@see https://better-auth.com/docs/installation}
 **/
export const betterAuthHandler = enhance(
  async (request, _context, runtime) => {
    const publicOrigin = await resolveAuthOrigin(runtime);
    const authRequest = publicOrigin ? rewriteRequestOrigin(request, publicOrigin) : request;
    const locale = resolveRequestLocale({
      cookie: request.headers.get("cookie"),
      acceptLanguage: request.headers.get("accept-language"),
    });
    const authPath = new URL(authRequest.url).pathname;
    const isEmailSignUp = authRequest.method === "POST" && authPath.endsWith("/sign-up/email");

    if (isEmailSignUp && !(await hasRoot(runtime))) {
      return withAuthNoStore(Response.json(
        { code: "SIGN_UP_UNAVAILABLE", message: "Sign-up is currently unavailable." },
        { status: 503 },
      ));
    }

    // These endpoints put a link in an outgoing email. They must only use the
    // administrator-configured site URL, so fail fast rather than letting
    // Better Auth derive a link base from the request Host.
    if (!publicOrigin && authRequest.method === "POST" && EMAIL_LINK_PATHS.some((suffix) => authPath.endsWith(suffix))) {
      return withAuthNoStore(Response.json(
        { code: "SITE_URL_REQUIRED", message: "Set the site URL in system settings before using email authentication." },
        { status: 503 },
      ));
    }

    return withAuthNoStore(await getAuth(runtime, publicOrigin ?? undefined, locale).handler(authRequest));
  },
  {
    name: "my-app:better-auth-handler",
    path: "/api/auth/**",
    method: ["GET", "POST"],
    immutable: false,
  },
) satisfies UniversalHandler;
