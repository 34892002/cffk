import { env } from "./env";
import { getTurnstileConfig } from "@/lib/turnstile-config";
import type { StorefrontLocale } from "@/lib/i18n/locale";
import type { RuntimeAdapter } from "@universal-middleware/core";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { eq, sql } from "drizzle-orm";
import { captcha, twoFactor } from "better-auth/plugins";
import { getDrizzleDb } from "../database/drizzle";
import { schema } from "../database/drizzle/schema";
import { dispatchPush } from "./push/service";
import { allowPasswordResetRequest } from "./auth/reset-rate-limit";
import { verifyTurnstileToken } from "./security/turnstile";
import { requestEmailChange } from "./auth/email-change";
import { AUTH_SESSION_CONFIG, clearStaleDontRememberOnSignIn } from "./auth/session-policy";
import { allowUnverifiedVerificationEmail, recordPendingUnverifiedEmailChange } from "./auth/verification-rate-limit";
import { getSiteSettings } from "./site/public-settings";

const APP_NAME = "CFFK 发卡";
const VERIFIED_ONLY_AUTH_PATHS = new Set([
  "/update-user",
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
]);

type AuthRuntimeEnv = Record<string, unknown> & { DB?: D1Database };

type AuthConfigOptions = {
  allowSetupRegistration?: boolean;
  locale?: StorefrontLocale;
};

const REGISTRATION_DISABLED_MESSAGE = "本站还未开启注册功能，如需帮助请联系客服。";

export function getAuthConfig(runtime?: RuntimeAdapter, publicOrigin?: string, options: AuthConfigOptions = {}): BetterAuthOptions {
  const runtimeEnv = (runtime && "env" in runtime ? runtime.env : undefined) as AuthRuntimeEnv | undefined;
  const turnstile = getTurnstileConfig(env);
  const requireTurnstileForAuthRequest = async (ctx: { headers?: Headers; request?: Request }) => {
    if (!turnstile.enabled) return;
    const token = ctx.headers?.get("x-captcha-response") ?? ctx.request?.headers.get("x-captcha-response");
    const remoteIp = ctx.headers?.get("cf-connecting-ip") ?? ctx.request?.headers.get("cf-connecting-ip");
    try {
      await verifyTurnstileToken(env, token, remoteIp);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      if (code === "TURNSTILE_REQUIRED") {
        throw new APIError("BAD_REQUEST", { code: "MISSING_RESPONSE", message: "Missing CAPTCHA response." });
      }
      throw new APIError("FORBIDDEN", { code: "VERIFICATION_FAILED", message: "CAPTCHA verification failed." });
    }
  };
  const deliverAuthEmail = async (scene: "EMAIL_VERIFICATION" | "PASSWORD_RESET", recipient: string, actionUrl: string) => {
    const database = runtimeEnv?.DB;
    if (!database) {
      console.error("Better Auth email delivery is unavailable");
      return;
    }

    // Never build auth email links from the request Host. Until the admin saves
    // a site URL there is no trusted origin, so refuse to send (setup has no
    // visitor-facing email link and skips this guard).
    if (!publicOrigin) {
      if (options.allowSetupRegistration) return;
      throw new APIError("SERVICE_UNAVAILABLE", {
        code: "SITE_URL_REQUIRED",
        message: "Set the site URL in system settings before using email authentication.",
      });
    }

    try {
      const [settings] = await getDrizzleDb(runtime)
        .select({ siteName: schema.siteSetting.siteName })
        .from(schema.siteSetting)
        .limit(1);
      const results = await dispatchPush(database, runtimeEnv, {
        scene,
        messageType: "NORMAL",
        variables: { siteName: settings?.siteName || APP_NAME, actionUrl },
        source: `better-auth:${scene.toLowerCase()}:${crypto.randomUUID()}`,
        recipient: { type: "CUSTOMER", address: recipient },
        ...(options.locale ? { locale: options.locale } : {}),
      });
      if (!results.some((result) => result.status === "SUCCESS")) {
        console.error(`Better Auth ${scene.toLowerCase()} email delivery did not succeed`);
      }
    } catch {
      // Do not let uncertain callback error semantics leave setup or sign-up users orphaned.
      console.error(`Better Auth ${scene.toLowerCase()} email delivery failed`);
    }
  };

  return {
    secret: env.BETTER_AUTH_SECRET,
    ...(publicOrigin ? { baseURL: publicOrigin } : {}),
    database: drizzleAdapter(getDrizzleDb(runtime), {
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
      autoSignIn: !options.allowSetupRegistration,
      requireEmailVerification: false,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await deliverAuthEmail("PASSWORD_RESET", user.email, url);
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }, request) => {
        if (request?.headers.get("x-cffk-admin-create-user") === "1") return;
        await deliverAuthEmail("EMAIL_VERIFICATION", user.email, url);
      },
      afterEmailVerification: async (user) => {
        await getDrizzleDb(runtime).update(schema.user)
          .set({
            emailChangeRequestedAt: sql`CASE WHEN ${schema.user.emailChangePendingEmail} = ${user.email} THEN ${Date.now()} ELSE ${schema.user.emailChangeRequestedAt} END`,
            emailChangePendingEmail: null,
          })
          .where(eq(schema.user.id, user.id));
      },
    },
    // Runs after credentials are verified, so anonymous probes cannot use the
    // response to enumerate disabled accounts. Better Auth has already returned
    // the same generic error for unknown emails and wrong passwords by then.
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const [account] = await getDrizzleDb(runtime)
              .select({ disabledAt: schema.user.disabledAt })
              .from(schema.user)
              .where(eq(schema.user.id, session.userId))
              .limit(1);
            if (account?.disabledAt) {
              throw new APIError("FORBIDDEN", { code: "ACCOUNT_DISABLED", message: "Account is disabled." });
            }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const database = runtimeEnv?.DB;
        if (ctx.request?.method === "POST" && ctx.path === "/request-password-reset") {
          const email = typeof ctx.body?.email === "string" ? ctx.body.email.trim().toLowerCase() : "";
          if (email && database && !(await allowPasswordResetRequest(database, email))) {
            // 429 is safe against account enumeration here: the counter is keyed
            // on the submitted address and increments whether or not it exists.
            return Response.json({ code: "PASSWORD_RESET_RATE_LIMITED", message: "Too many password reset requests" }, { status: 429 });
          }
          return;
        }

        if (VERIFIED_ONLY_AUTH_PATHS.has(ctx.path)) {
          const session = await getSessionFromCtx(ctx);
          if (session?.user && !session.user.emailVerified) {
            throw new APIError("FORBIDDEN", { code: "EMAIL_NOT_VERIFIED", message: "Verify your email address first." });
          }
          return;
        }

        if (ctx.path === "/send-verification-email") {
          if (!database) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Verification email settings are unavailable." });

          const session = await getSessionFromCtx(ctx);
          if (session?.user?.id) {
            if (session.user.emailVerified) return;
            const decision = await allowUnverifiedVerificationEmail(database, `user:${session.user.id}`);
            if (!decision.allowed) {
              throw new APIError("TOO_MANY_REQUESTS", {
                code: decision.reason === "COOLDOWN" ? "VERIFICATION_EMAIL_COOLDOWN" : "VERIFICATION_EMAIL_RATE_LIMITED",
                message: decision.reason === "COOLDOWN" ? "Please wait 60 seconds before resending." : "Verification email rate limit exceeded.",
              });
            }
            return;
          }

          await requireTurnstileForAuthRequest(ctx);
          const email = typeof ctx.body?.email === "string" ? ctx.body.email.trim().toLowerCase() : "";
          if (email) {
            const decision = await allowUnverifiedVerificationEmail(database, `email:${email}`);
            if (!decision.allowed) {
              throw new APIError("TOO_MANY_REQUESTS", {
                code: decision.reason === "COOLDOWN" ? "VERIFICATION_EMAIL_COOLDOWN" : "VERIFICATION_EMAIL_RATE_LIMITED",
                message: decision.reason === "COOLDOWN" ? "Please wait 60 seconds before resending." : "Verification email rate limit exceeded.",
              });
            }
          }
          return;
        }

        if (ctx.path === "/change-email") {
          if (!database) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Email change settings are unavailable." });

          const session = await getSessionFromCtx(ctx);
          const userId = session?.user.id;
          const newEmail = typeof ctx.body?.newEmail === "string" ? ctx.body.newEmail.trim().toLowerCase() : "";
          if (!userId) throw new APIError("UNAUTHORIZED", { message: "Authentication is required." });
          if (!newEmail) throw new APIError("BAD_REQUEST", { message: "A new email is required." });
          if (newEmail === session.user.email.toLowerCase()) {
            throw new APIError("BAD_REQUEST", { code: "EMAIL_IS_THE_SAME", message: "Email is the same." });
          }

          if (!session.user.emailVerified) {
            const decision = await allowUnverifiedVerificationEmail(database, `user:${userId}`);
            if (!decision.allowed) {
              throw new APIError("TOO_MANY_REQUESTS", {
                code: decision.reason === "COOLDOWN" ? "VERIFICATION_EMAIL_COOLDOWN" : "VERIFICATION_EMAIL_RATE_LIMITED",
                message: decision.reason === "COOLDOWN" ? "Please wait 60 seconds before resending." : "Verification email rate limit exceeded.",
              });
            }
            await recordPendingUnverifiedEmailChange(database, userId, newEmail);
            return;
          }

          await requireTurnstileForAuthRequest(ctx);
          if (!(await requestEmailChange(database, userId, newEmail))) {
            throw new APIError("TOO_MANY_REQUESTS", { message: "Email change request rate limit exceeded." });
          }
          return;
        }

        if (ctx.path !== "/sign-up/email" || options.allowSetupRegistration) return;
        if (!database) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Registration settings are unavailable." });

        const settings = await getSiteSettings(database);
        if (!settings.registrationEnabled) {
          throw new APIError("FORBIDDEN", { message: REGISTRATION_DISABLED_MESSAGE });
        }
      }),
      after: clearStaleDontRememberOnSignIn,
    },
    user: {
      changeEmail: {
        enabled: true,
        updateEmailWithoutVerification: false,
      },
    },
    appName: APP_NAME,
    plugins: [
      twoFactor({ issuer: "CFFK 发卡" }),
      ...(turnstile.enabled ? [captcha({ provider: "cloudflare-turnstile", secretKey: turnstile.secretKey!, endpoints: ["/sign-in/email", "/sign-up/email", "/request-password-reset"] })] : []),
    ],
  };
}

export function createServerAuth(runtime: RuntimeAdapter, publicOrigin?: string, options?: AuthConfigOptions) {
  return betterAuth(getAuthConfig(runtime, publicOrigin, options));
}
