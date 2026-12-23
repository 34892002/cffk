import { betterAuthHandler, betterAuthSessionMiddleware } from "./better-auth-handler";
import { PaymentCallbackService } from "./payment/callback-service";
import { MAX_PAYMENT_CALLBACK_BYTES, normalizePaymentCallbackPayload } from "./payment/callback-payload";
import { reportUnexpectedRequestError } from "./error-handling";
import { registerMediaRoutes } from "./media/routes";
import { telefuncHandler } from "./telefunc-handler";
import vike from "@vikejs/hono";
import { Hono, type Context } from "hono";
import type { PaymentProviderKind } from "./payment/registry";
import { PaymentLogService } from "./payment/log-service";
import { getTurnstileConfig } from "@/lib/turnstile-config";
import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { siteSetting } from "@/database/drizzle/schema";
import { env } from "./env";
import { handleDujiaoSupplierCallback } from "./supplier/callback";

function getWaitUntil(context: Context): ((promise: Promise<unknown>) => void) | undefined {
  try {
    const executionCtx = context.executionCtx;
    return (promise) => executionCtx.waitUntil(promise);
  } catch {
    return undefined;
  }
}

function getApp() {
  const app = new Hono<{ Bindings: Record<string, unknown> & { DB: D1Database } }>();
  app.onError(async (error, context) => {
    await reportUnexpectedRequestError("hono", error, context.req.raw);
    if (context.req.path.startsWith("/api/payments/")) return context.text("failure", 500);
    if (context.req.path.startsWith("/api/")) return context.json({ code: "INTERNAL_ERROR", message: "接口异常，请稍后重试。", data: null }, 500);
    return context.text("Internal Server Error", 500);
  });
  for (const [provider, path] of [["ALIPAY", "/api/payments/alipay/notify"], ["EPAY", "/api/payments/epay/notify"], ["BEPUSDT", "/api/payments/bepusdt/notify"], ["STRIPE", "/api/payments/stripe/notify"], ["HASHPAY", "/api/payments/hashpay/notify"], ["PERPAY", "/api/payments/perpay/notify"]] as const) {
    const createPaymentCallbackHandler = (useInstance: boolean) => async (context: Context<{ Bindings: Record<string, unknown> & { DB: D1Database } }>) => {
      const contentLength = Number(context.req.header("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_PAYMENT_CALLBACK_BYTES) {
        await new PaymentLogService(context.env.DB).writeBestEffort({ provider, eventType: "NOTIFY", verifyStatus: "FAILED", message: "PAYMENT_CALLBACK_TOO_LARGE" });
        return context.text("failure", 400);
      }
      const rawBodyBytes = provider === "PERPAY" ? new Uint8Array(await context.req.raw.arrayBuffer()) : undefined;
      const rawBody = rawBodyBytes ? new TextDecoder().decode(rawBodyBytes) : await context.req.text();
      let payload: Record<string, string>;
      try {
        payload = normalizePaymentCallbackPayload(context.req.method, context.req.url, rawBody, provider);
      } catch (cause) {
        await new PaymentLogService(context.env.DB).writeBestEffort({ provider, eventType: "NOTIFY", verifyStatus: "FAILED", message: "PAYMENT_CALLBACK_PAYLOAD_INVALID" });
        throw cause;
      }
      const instanceKey = useInstance ? context.req.param("instanceKey") : undefined;
      const result = await new PaymentCallbackService(context.env.DB, context.env, getWaitUntil(context)).handle(provider as PaymentProviderKind, { payload, rawBody, rawBodyBytes, headers: context.req.raw.headers }, instanceKey);
      return context.body(result.body, result.status as 200 | 400, { "content-type": result.contentType });
    };
    if (provider === "ALIPAY" || provider === "EPAY") {
      app.on(["GET", "POST"], path, createPaymentCallbackHandler(false));
      app.on(["GET", "POST"], `${path}/:instanceKey`, createPaymentCallbackHandler(true));
    } else {
      app.post(path, createPaymentCallbackHandler(false));
      app.post(`${path}/:instanceKey`, createPaymentCallbackHandler(true));
    }
  }
  app.post("/api/suppliers/dujiao-next/callback/:accountId", async (context) => handleDujiaoSupplierCallback(context.env.DB, context.req.param("accountId"), context.req.raw));
  registerMediaRoutes(app);
  app.get("/api/security/turnstile", async (context) => {
    const config = getTurnstileConfig(env);
    if (!config.enabled) return context.json({ enabled: false, siteKey: null, checkoutEnabled: false });
    const [record] = await createDrizzleDb(context.env.DB)
      .select({ checkoutEnabled: siteSetting.checkoutTurnstileEnabled })
      .from(siteSetting)
      .where(eq(siteSetting.id, 1))
      .limit(1);
    return context.json({ enabled: true, siteKey: config.siteKey, checkoutEnabled: record?.checkoutEnabled === true });
  });
  vike(app, [betterAuthSessionMiddleware, betterAuthHandler, telefuncHandler]);
  return app;
}
export const app = getApp();
