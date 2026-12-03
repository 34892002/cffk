import { maskDiscountError } from "@/server/discount/service";
import { enforceOrderRequestRateLimit } from "@/server/order/rate-limit";
import { isCheckoutTurnstileRequired, verifyTurnstileToken } from "@/server/security/turnstile";
import { requireDatabase } from "@/server/telefunc-context";
import { telefuncAction } from "@/server/telefunc-action";
import { requirePaymentFlowService } from "./flow-service";
import type { PaymentCreateInput } from "./types";

async function internalOnCreatePayment(input: PaymentCreateInput) {
  const { database, runtime, context } = requireDatabase();
  // Telefunc may run without AsyncLocalStorage (e.g. workerd); resolve the
  // context-backed service before the first await.
  const paymentFlow = requirePaymentFlowService();
  const userId = context.user?.id ?? null;
  if (await isCheckoutTurnstileRequired(database, runtime)) await verifyTurnstileToken(runtime, input.turnstileToken, context.clientIp);
  await enforceOrderRequestRateLimit(database, { action: "CREATE_PAYMENT", userId, clientIp: context.clientIp });
  try {
    return await paymentFlow.create(input, userId, context.locale, context.clientIp);
  } catch (cause) {
    return maskDiscountError(cause);
  }
}

export const onCreatePayment = telefuncAction(internalOnCreatePayment);

export type { PaymentCreateInput };
