import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, paymentAttempt } from "@/database/drizzle/schema";
import { reportUnexpectedServerError } from "@/server/error-handling";
import { getEnabledPaymentProvider, getEnabledPaymentProviderById } from "./config";
import { PaymentFlowService } from "./flow-service";
import { PaymentLogService } from "./log-service";
import { getProviderDefinition, type PaymentProviderKind } from "./registry";
import type { PaymentAdapter, PaymentQueryResult } from "./types";

export type PaymentReconciliationResult = {
  scanned: number;
  confirmed: number;
  pending: number;
  failed: number;
  closeableOrderIds: number[];
};

type ReconciliationCandidate = {
  orderId: number;
  orderNo: string;
  amount: number;
  attemptId: number | null;
  paymentOrderNo: string | null;
};

type ReconciliationDependencies = {
  query: NonNullable<PaymentAdapter["query"]>;
  confirm(candidate: ReconciliationCandidate, result: PaymentQueryResult): Promise<void>;
  log(candidate: ReconciliationCandidate, result: PaymentQueryResult, status: "PENDING" | "VERIFIED" | "FAILED", message: string): Promise<void>;
  report(candidate: ReconciliationCandidate, cause: unknown): void;
};

export async function reconcilePaymentCandidates(candidates: ReconciliationCandidate[], dependencies: ReconciliationDependencies): Promise<PaymentReconciliationResult> {
  const summary: PaymentReconciliationResult = { scanned: candidates.length, confirmed: 0, pending: 0, failed: 0, closeableOrderIds: [] };
  for (const candidate of candidates) {
    if (candidate.attemptId === null) {
      summary.pending += 1;
      summary.closeableOrderIds.push(candidate.orderId);
      continue;
    }
    try {
      const result = await dependencies.query({ orderNo: candidate.orderNo, paymentOrderNo: candidate.paymentOrderNo ?? undefined, amount: candidate.amount });
      if (!result.verified || result.orderNo !== candidate.orderNo) {
        summary.failed += 1;
        summary.closeableOrderIds.push(candidate.orderId);
        await dependencies.log(candidate, result, "FAILED", "PAYMENT_QUERY_VERIFY_FAILED");
        continue;
      }
      if (result.status !== "PAID") {
        summary.pending += 1;
        summary.closeableOrderIds.push(candidate.orderId);
        await dependencies.log(candidate, result, "PENDING", "PAYMENT_QUERY_PENDING");
        continue;
      }
      if (result.amount !== candidate.amount) {
        summary.failed += 1;
        summary.closeableOrderIds.push(candidate.orderId);
        await dependencies.log(candidate, result, "FAILED", "PAYMENT_QUERY_AMOUNT_MISMATCH");
        continue;
      }
      await dependencies.confirm(candidate, result);
      summary.confirmed += 1;
      await dependencies.log(candidate, result, "VERIFIED", "PAYMENT_QUERY_CONFIRMED");
    } catch (cause) {
      summary.failed += 1;
      summary.closeableOrderIds.push(candidate.orderId);
      dependencies.report(candidate, cause);
    }
  }
  return summary;
}

/**
 * Providers whose pending orders are queried before they may be closed: Alipay,
 * and Nano, which has no payment callback at all and is confirmed only by query.
 */
export const ACTIVELY_QUERIED_PROVIDERS: readonly PaymentProviderKind[] = ["ALIPAY", "NANO"];

export async function reconcilePendingAlipayPayments(database: D1Database, runtime: Record<string, unknown> = {}, limit = 50): Promise<PaymentReconciliationResult> {
  const db = createDrizzleDb(database);
  const candidates = await db
    .select({ orderId: order.id, orderNo: order.orderNo, amount: order.amount, providerId: order.paymentProviderId, attemptId: paymentAttempt.id, paymentOrderNo: paymentAttempt.paymentOrderNo })
    .from(order)
    .leftJoin(paymentAttempt, and(
      eq(paymentAttempt.orderId, order.id),
      eq(paymentAttempt.provider, order.paymentProvider),
      eq(paymentAttempt.status, "PENDING"),
      sql`${paymentAttempt.id} = (SELECT MAX(pa.id) FROM paymentAttempt AS pa WHERE pa.orderId = ${order.id} AND pa.provider = ${order.paymentProvider} AND pa.status = 'PENDING')`,
    ))
    .where(and(
      eq(order.status, "PENDING"),
      eq(order.paymentStatus, "UNPAID"),
      inArray(order.paymentProvider, [...ACTIVELY_QUERIED_PROVIDERS]),
    ))
    .orderBy(asc(order.createdAt), desc(paymentAttempt.id))
    .limit(Math.max(1, Math.min(limit, 100)));

  const groups = new Map<number | null, typeof candidates>();
  for (const candidate of candidates) {
    const group = groups.get(candidate.providerId) ?? [];
    group.push(candidate);
    groups.set(candidate.providerId, group);
  }

  const summary: PaymentReconciliationResult = { scanned: candidates.length, confirmed: 0, pending: 0, failed: 0, closeableOrderIds: [] };
  const logs = new PaymentLogService(database);
  const flow = new PaymentFlowService(database, runtime);

  for (const [providerId, group] of groups) {
    const provider = providerId === null
      ? await getEnabledPaymentProvider(database, "ALIPAY")
      : await getEnabledPaymentProviderById(database, providerId);
    const definition = provider && getProviderDefinition(provider.provider);
    if (!provider || !definition) continue;
    const adapter = definition.createAdapter(JSON.parse(provider.configJson) as Record<string, unknown>);
    if (!adapter.query) continue;
    const result = await reconcilePaymentCandidates(group, {
      query: adapter.query,
      confirm: async (candidate, result) => {
        await flow.confirm(candidate.orderNo, "SCHEDULED_QUERY", result.amount, candidate.attemptId ?? undefined);
      },
      log: async (candidate, result, verifyStatus, message) => {
        if (verifyStatus === "PENDING") return;
        await logs.writeBestEffort({
          orderId: candidate.orderId,
          provider: provider.provider,
          orderNo: candidate.orderNo,
          paymentOrderNo: result.paymentOrderNo ?? candidate.paymentOrderNo ?? undefined,
          eventType: "QUERY",
          verifyStatus,
          message,
          payload: { status: result.status, verified: result.verified, amount: result.amount, paymentProviderId: providerId },
        });
      },
      report: (candidate, cause) => reportUnexpectedServerError("payment-scheduled-query", cause, { orderId: candidate.orderId, orderNo: candidate.orderNo, provider: provider.provider, paymentProviderId: providerId }),
    });
    summary.confirmed += result.confirmed;
    summary.pending += result.pending;
    summary.failed += result.failed;
    summary.closeableOrderIds.push(...result.closeableOrderIds);
  }

  return summary;
}
