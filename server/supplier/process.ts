import { and, asc, eq, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, siteSetting, supplierAccount, supplierBinding, supplierOrder } from "@/database/drizzle/schema";
import { createSupplierAdapter } from "./providers/factory";
import { enqueueOrderEvent } from "@/server/email/order-events";
import { normalizeLegacyProtocolVersion } from "./schema";
import { isDefinitiveSupplierRejection, isSupplierAccountFailureCode, sanitizeSupplierErrorMessage } from "./error";
import { parseStoredMinorBigInt } from "./money";


const ACCOUNT_COOLDOWN_MS = 5 * 60 * 1000;
const FRESH_BALANCE_WINDOW_MS = 60 * 1000;
const MAX_AUTOMATIC_ATTEMPTS = 5;
const LEASE_MS = 2 * 60 * 1000;
const ALPHANUMERIC_REQUEST_NO_RE = /^[A-Za-z0-9]{1,32}$/;

function nextFailedRetryAt(attemptCount: number) {
  return new Date(Date.now() + (attemptCount <= 1 ? 60_000 : attemptCount === 2 ? 2 * 60_000 : 5 * 60_000));
}

function nextProcessingRetryAt(attemptCount: number) {
  return new Date(Date.now() + (attemptCount <= 3 ? 30_000 : attemptCount <= 6 ? 2 * 60_000 : 5 * 60_000));
}

function nextUncertainRetryAt(attemptCount: number) {
  return new Date(Date.now() + (attemptCount <= 3 ? 60_000 : 5 * 60_000));
}

type Runtime = Record<string, unknown>;
type SupplierOrderRow = typeof supplierOrder.$inferSelect;
type TaskResult =
  | { status: "missing" }
  | { status: "supplied" | "refunded" }
  | { status: "processing" }
  | { status: "uncertain"; errorCode: string }
  | { status: "failed"; errorCode: string };

function errorCode(cause: unknown) {
  return typeof cause === "object" && cause && "code" in cause && typeof cause.code === "string" ? cause.code : cause instanceof Error ? cause.message : "supplier_purchase_failed";
}

function isBusinessQuoteFailure(code: string) {
  return [
    "supplier_stock_insufficient",
    "supplier_binding_cost_limit",
    "supplier_account_cost_limit",
    "supplier_balance_insufficient",
    "supplier_live_quote_exceeds_limit",
  ].includes(code);
}

function isNonNegativeMinor(value: string) {
  return /^(0|[1-9]\d*)$/.test(value);
}

function ownedBy(id: number, token: string) {
  return and(eq(supplierOrder.id, id), eq(supplierOrder.leaseToken, token));
}

function reservedAmount(row: { reservedCostMinor: string | null; accountLockedAt: Date | null; totalCostMinor: string | null }) {
  // `accountLockedAt` covers rows created before reservedCostMinor existed.
  return row.reservedCostMinor ?? (row.accountLockedAt ? row.totalCostMinor : null);
}

async function chooseAccount(db: ReturnType<typeof createDrizzleDb>, binding: typeof supplierBinding.$inferSelect, deprioritizedAccountId?: string | null) {
  const now = new Date();
  const candidates = await db.select().from(supplierAccount).where(and(eq(supplierAccount.provider, binding.provider), eq(supplierAccount.normalizedApiOrigin, binding.normalizedApiOrigin), eq(supplierAccount.enabled, true), or(isNull(supplierAccount.cooldownUntil), lte(supplierAccount.cooldownUntil, now)))).orderBy(asc(supplierAccount.lastSelectedAt), asc(supplierAccount.id)).limit(20);
  const targetProtocol = normalizeLegacyProtocolVersion(binding.provider, binding.protocolVersion);
  const matching = candidates.filter((account) => normalizeLegacyProtocolVersion(account.provider, account.protocolVersion) === targetProtocol);
  if (deprioritizedAccountId) {
    const alternative = matching.find((account) => account.id !== deprioritizedAccountId);
    if (alternative) return alternative;
  }
  return matching[0] ?? null;
}

function quote(binding: typeof supplierBinding.$inferSelect, account: typeof supplierAccount.$inferSelect, quantity: number) {
  const unitCostMinor = BigInt(binding.referenceCostMinor);
  const totalCostMinor = unitCostMinor * BigInt(quantity);
  if (binding.remoteStatus !== "active" || binding.stockQuantity < quantity) throw new Error("supplier_stock_insufficient");
  if (unitCostMinor > BigInt(binding.maxCostMinor)) throw new Error("supplier_binding_cost_limit");
  if (account.maxOrderCostMinor !== null && totalCostMinor > BigInt(account.maxOrderCostMinor)) throw new Error("supplier_account_cost_limit");
  if (account.balanceMinor === null || BigInt(account.balanceMinor) - parseStoredMinorBigInt(account.reserveBalanceMinor) < totalCostMinor) throw new Error("supplier_balance_insufficient");
  return { unitCostMinor: unitCostMinor.toString(), totalCostMinor: totalCostMinor.toString() };
}

async function markAccountSuccess(db: ReturnType<typeof createDrizzleDb>, accountId: string) {
  await db.update(supplierAccount).set({ healthStatus: "healthy", consecutiveFailures: 0, lastErrorCode: null, lastErrorAt: null, cooldownUntil: null, lastSelectedAt: new Date(), updatedAt: new Date() }).where(eq(supplierAccount.id, accountId));
}

async function markAccountFailure(db: ReturnType<typeof createDrizzleDb>, accountId: string, code: string) {
  if (!isSupplierAccountFailureCode(code)) return;
  const now = new Date();
  await db.update(supplierAccount).set({ healthStatus: "degraded", consecutiveFailures: sql`${supplierAccount.consecutiveFailures} + 1`, lastErrorCode: code, lastErrorAt: now, cooldownUntil: new Date(now.getTime() + ACCOUNT_COOLDOWN_MS), updatedAt: now }).where(eq(supplierAccount.id, accountId));
}

type ReserveAndBeginSubmitInput = {
  taskId: number;
  accountId: string;
  credentialsRevision: number;
  requestNo: string;
  unitCostMinor: string;
  totalCostMinor: string;
  selectionCount: number;
  leaseToken: string;
};

async function reserveAndBeginSubmit(database: D1Database, input: ReserveAndBeginSubmitInput): Promise<"ok" | "balance_insufficient" | "conflict"> {
  const amount = BigInt(input.totalCostMinor);
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("supplier_cost_invalid");
  const amountText = amount.toString();
  const now = Date.now();
  try {
    await database.batch([
      database.prepare("UPDATE supplierAccount SET reserveBalanceMinor = CAST(CAST(reserveBalanceMinor AS INTEGER) + CAST(? AS INTEGER) AS TEXT), updatedAt = ? WHERE id = ? AND enabled = 1 AND balanceMinor IS NOT NULL AND CAST(balanceMinor AS INTEGER) >= CAST(reserveBalanceMinor AS INTEGER) + CAST(? AS INTEGER)").bind(amountText, now, input.accountId, amountText),
      database.prepare("INSERT INTO transactionGuard (id, value) VALUES (1, changes()) ON CONFLICT(id) DO UPDATE SET value = excluded.value"),
      database.prepare("UPDATE supplierOrder SET selectedAccountId = ?, selectedCredentialsRevision = ?, providerRequestNo = ?, quotedUnitCostMinor = ?, totalCostMinor = ?, accountLockedAt = ?, reservedCostMinor = ?, state = 'submitting', attemptCount = attemptCount + 1, selectionCount = ?, submittedAt = ?, updatedAt = ? WHERE id = ? AND leaseToken = ? AND state IN ('pending', 'failed') AND upstreamOrderId IS NULL AND accountLockedAt IS NULL AND reservedCostMinor IS NULL").bind(input.accountId, input.credentialsRevision, input.requestNo, input.unitCostMinor, amountText, now, amountText, input.selectionCount, now, now, input.taskId, input.leaseToken),
      database.prepare("INSERT INTO transactionGuard (id, value) VALUES (1, changes()) ON CONFLICT(id) DO UPDATE SET value = excluded.value"),
    ]);
    return "ok";
  } catch (cause) {
    if (String(cause).includes("transactionGuard_value_check")) {
      const db = createDrizzleDb(database);
      const [current] = await db.select({ state: supplierOrder.state, leaseToken: supplierOrder.leaseToken, upstreamOrderId: supplierOrder.upstreamOrderId, accountLockedAt: supplierOrder.accountLockedAt, reservedCostMinor: supplierOrder.reservedCostMinor }).from(supplierOrder).where(eq(supplierOrder.id, input.taskId)).limit(1);
      if (!current || current.leaseToken !== input.leaseToken || !["pending", "failed"].includes(current.state) || current.upstreamOrderId !== null || current.accountLockedAt !== null || current.reservedCostMinor !== null) {
        return "conflict";
      }
      return "balance_insufficient";
    }
    throw cause;
  }
}

async function releaseReservedFunds(database: D1Database, taskId: number, leaseToken: string, clearSelection: boolean) {
  const db = createDrizzleDb(database);
  const [row] = await db.select({ reservedCostMinor: supplierOrder.reservedCostMinor, totalCostMinor: supplierOrder.totalCostMinor, accountLockedAt: supplierOrder.accountLockedAt, selectedAccountId: supplierOrder.selectedAccountId }).from(supplierOrder).where(eq(supplierOrder.id, taskId)).limit(1);
  if (!row) return false;
  if (!row.selectedAccountId && !row.accountLockedAt && !row.reservedCostMinor) return false;
  const amount = reservedAmount(row);
  const now = Date.now();
  const selectionReset = clearSelection ? ", selectedAccountId = NULL, selectedCredentialsRevision = NULL, providerRequestNo = NULL, quotedUnitCostMinor = NULL, totalCostMinor = NULL" : "";
  const statements = [
    database.prepare(`UPDATE supplierOrder SET reservedCostMinor = NULL, accountLockedAt = NULL${selectionReset}, updatedAt = ? WHERE id = ? AND leaseToken = ? AND state NOT IN ('supplied', 'refunded')`).bind(now, taskId, leaseToken),
  ];
  if (amount && row.selectedAccountId) statements.push(database.prepare("UPDATE supplierAccount SET reserveBalanceMinor = CAST(MAX(0, CAST(reserveBalanceMinor AS INTEGER) - CAST(? AS INTEGER)) AS TEXT), updatedAt = ? WHERE id = ? AND (SELECT changes()) = 1").bind(amount, now, row.selectedAccountId));
  const results = await database.batch(statements);
  return results[0]?.meta.changes === 1;
}

/**
 * Releases a task's reservation for admin actions that detach the account.
 * Callers must ensure no active lease is held.
 */
export async function releaseSupplierReservation(database: D1Database, taskId: number) {
  const db = createDrizzleDb(database);
  const [row] = await db.select({ reservedCostMinor: supplierOrder.reservedCostMinor, totalCostMinor: supplierOrder.totalCostMinor, accountLockedAt: supplierOrder.accountLockedAt, selectedAccountId: supplierOrder.selectedAccountId, upstreamOrderId: supplierOrder.upstreamOrderId, state: supplierOrder.state }).from(supplierOrder).where(eq(supplierOrder.id, taskId)).limit(1);
  if (!row?.selectedAccountId || row.upstreamOrderId || ["supplied", "refunded", "uncertain"].includes(row.state)) return false;
  const amount = reservedAmount(row);
  const now = Date.now();
  const statements = [
    database.prepare("UPDATE supplierOrder SET reservedCostMinor = NULL, selectedAccountId = NULL, selectedCredentialsRevision = NULL, accountLockedAt = NULL, providerRequestNo = NULL, quotedUnitCostMinor = NULL, totalCostMinor = NULL, updatedAt = ? WHERE id = ? AND selectedAccountId = ? AND upstreamOrderId IS NULL AND (reservedCostMinor IS NOT NULL OR accountLockedAt IS NOT NULL) AND state NOT IN ('supplied', 'refunded', 'uncertain') AND (leaseUntil IS NULL OR leaseUntil <= ?)").bind(now, taskId, row.selectedAccountId, now),
  ];
  if (amount) statements.push(database.prepare("UPDATE supplierAccount SET reserveBalanceMinor = CAST(MAX(0, CAST(reserveBalanceMinor AS INTEGER) - CAST(? AS INTEGER)) AS TEXT), updatedAt = ? WHERE id = ? AND (SELECT changes()) = 1").bind(amount, now, row.selectedAccountId));
  const results = await database.batch(statements);
  return results[0]?.meta.changes === 1;
}

async function currentStatus(db: ReturnType<typeof createDrizzleDb>, id: number): Promise<TaskResult> {
  const [row] = await db.select({ state: supplierOrder.state, lastErrorCode: supplierOrder.lastErrorCode, leaseUntil: supplierOrder.leaseUntil }).from(supplierOrder).where(eq(supplierOrder.id, id)).limit(1);
  if (!row) return { status: "missing" };
  if (row.state === "supplied" || row.state === "refunded") return { status: row.state };
  if (row.leaseUntil && row.leaseUntil.getTime() > Date.now()) return { status: "processing" };
  if (row.state === "failed") return { status: "failed", errorCode: row.lastErrorCode ?? "supplier_purchase_failed" };
  if (row.state === "uncertain") return { status: "uncertain", errorCode: row.lastErrorCode ?? "supplier_request_uncertain" };
  return { status: "processing" };
}

async function claimSupplierOrder(database: D1Database, id: number) {
  const db = createDrizzleDb(database);
  const now = new Date();
  const token = crypto.randomUUID();
  const claimed = await db.update(supplierOrder)
    .set({ leaseToken: token, leaseUntil: new Date(now.getTime() + LEASE_MS), updatedAt: now })
    .where(and(
      eq(supplierOrder.id, id),
      inArray(supplierOrder.state, ["pending", "processing", "uncertain", "failed"]),
      or(isNull(supplierOrder.leaseUntil), lte(supplierOrder.leaseUntil, now)),
      or(isNull(supplierOrder.nextRetryAt), lte(supplierOrder.nextRetryAt, now)),
    ))
    .returning();
  if (claimed[0]) return { claimed: true as const, task: claimed[0], token };
  return { claimed: false as const, result: await currentStatus(db, id) };
}

async function releaseLease(database: D1Database, id: number, token: string) {
  await database.prepare("UPDATE supplierOrder SET leaseToken = NULL, leaseUntil = NULL WHERE id = ? AND leaseToken = ?").bind(id, token).run();
}

async function failTask(
  db: ReturnType<typeof createDrizzleDb>,
  id: number,
  token: string,
  code: string,
  exhausted = false,
  attemptCount = 1,
  cause?: unknown,
): Promise<TaskResult> {
  const message = sanitizeSupplierErrorMessage(cause, code);
  const updated = await db.update(supplierOrder)
    .set({ state: "failed", nextRetryAt: exhausted ? null : nextFailedRetryAt(attemptCount), lastErrorCode: code, lastErrorMessage: message, updatedAt: new Date() })
    .where(and(ownedBy(id, token), notInArray(supplierOrder.state, ["supplied", "refunded"])))
    .returning({ id: supplierOrder.id });
  return updated.length ? { status: "failed", errorCode: code } : currentStatus(db, id);
}

async function uncertainTask(
  db: ReturnType<typeof createDrizzleDb>,
  id: number,
  token: string,
  code: string,
  scheduleRetry = true,
  attemptCount = 1,
  cause?: unknown,
): Promise<TaskResult> {
  const message = sanitizeSupplierErrorMessage(cause, code);
  const updated = await db.update(supplierOrder)
    .set({ state: "uncertain", nextRetryAt: scheduleRetry ? nextUncertainRetryAt(attemptCount) : null, lastErrorCode: code, lastErrorMessage: message, updatedAt: new Date() })
    .where(and(ownedBy(id, token), notInArray(supplierOrder.state, ["supplied", "refunded"])))
    .returning({ id: supplierOrder.id });
  return updated.length ? { status: "uncertain", errorCode: code } : currentStatus(db, id);
}

async function fulfillSupplierOrder(database: D1Database, task: SupplierOrderRow, cards: string[], leaseToken: string) {
  const now = Date.now();
  const content = JSON.stringify(cards);
  const amount = reservedAmount(task);
  const statements = [
    database.prepare("INSERT INTO orderDelivery (orderId, deliveryType, attemptToken, contentSnapshot, errorCode, status, createdAt) SELECT id, 'SUPPLIER', ?, ?, NULL, 'SUCCESS', ? FROM `order` WHERE id = ? AND fulfillmentSourceSnapshot = 'SUPPLIER' AND EXISTS (SELECT 1 FROM supplierOrder WHERE id = ? AND leaseToken = ? AND state IN ('submitting', 'processing', 'uncertain')) AND NOT EXISTS (SELECT 1 FROM orderDelivery WHERE attemptToken = ?)").bind(`supplier:${task.id}`, content, now, task.orderId, task.id, leaseToken, `supplier:${task.id}`),
    database.prepare("UPDATE supplierOrder SET deliveryRecordId = (SELECT id FROM orderDelivery WHERE attemptToken = ?), state = 'supplied', suppliedAt = ?, reservedCostMinor = NULL, lastErrorCode = NULL, lastErrorMessage = NULL, leaseToken = NULL, leaseUntil = NULL, updatedAt = ? WHERE id = ? AND leaseToken = ? AND state IN ('submitting', 'processing', 'uncertain')").bind(`supplier:${task.id}`, now, now, task.id, leaseToken),
  ];
  if (amount && task.selectedAccountId) statements.push(database.prepare("UPDATE supplierAccount SET reserveBalanceMinor = CAST(MAX(0, CAST(reserveBalanceMinor AS INTEGER) - CAST(? AS INTEGER)) AS TEXT), updatedAt = ? WHERE id = ? AND (SELECT changes()) = 1").bind(amount, now, task.selectedAccountId));
  statements.push(database.prepare("UPDATE `order` SET status = 'DELIVERED', deliveryStatus = 'DELIVERED', deliveredAt = ?, updatedAt = ? WHERE id = ? AND paymentStatus = 'PAID' AND fulfillmentSourceSnapshot = 'SUPPLIER' AND deliveryStatus != 'DELIVERED' AND EXISTS (SELECT 1 FROM supplierOrder WHERE id = ? AND state = 'supplied')").bind(now, now, task.orderId, task.id));
  const results = await database.batch(statements);
  if (results[1]?.meta.changes !== 1) return false;
  await enqueueOrderEvent(database, { eventKey: `delivery-success:supplier:${task.id}`, orderId: task.orderId, scene: "DELIVERY_SUCCESS" });
  return true;
}

export async function completeSupplierOrderFromCallback(database: D1Database, supplierOrderId: number, upstreamOrderId: string, cards: string[]) {
  const db = createDrizzleDb(database);
  const [target] = await db.select({ state: supplierOrder.state, fulfillmentSource: order.fulfillmentSourceSnapshot }).from(supplierOrder).innerJoin(order, eq(order.id, supplierOrder.orderId)).where(eq(supplierOrder.id, supplierOrderId)).limit(1);
  if (!target) throw new Error("supplier_order_not_found");
  if (target.fulfillmentSource !== "SUPPLIER") throw new Error("supplier_order_fulfillment_invalid");
  if (target.state === "supplied") return { status: "supplied" as const, duplicate: true };
  if (!["submitting", "processing", "uncertain"].includes(target.state)) throw new Error("supplier_order_callback_state_invalid");

  const token = crypto.randomUUID();
  const now = new Date();
  const taken = await db.update(supplierOrder)
    .set({ leaseToken: token, leaseUntil: new Date(now.getTime() + LEASE_MS), upstreamOrderId, updatedAt: now })
    .where(and(eq(supplierOrder.id, supplierOrderId), inArray(supplierOrder.state, ["submitting", "processing", "uncertain"])))
    .returning();
  if (!taken[0]) {
    const [current] = await db.select({ state: supplierOrder.state }).from(supplierOrder).where(eq(supplierOrder.id, supplierOrderId)).limit(1);
    if (current?.state === "supplied") return { status: "supplied" as const, duplicate: true };
    throw new Error("supplier_order_callback_state_invalid");
  }
  try {
    const fulfilled = await fulfillSupplierOrder(database, taken[0], cards, token);
    return { status: "supplied" as const, duplicate: !fulfilled };
  } finally {
    await releaseLease(database, supplierOrderId, token);
  }
}

async function processClaimedSupplierOrder(database: D1Database, task: SupplierOrderRow, token: string): Promise<TaskResult> {
  let currentTask = task;
  const db = createDrizzleDb(database);
  const [target] = await db.select({ fulfillmentSource: order.fulfillmentSourceSnapshot }).from(order).where(eq(order.id, currentTask.orderId)).limit(1);
  if (!target) return { status: "missing" };
  if (target.fulfillmentSource !== "SUPPLIER") return failTask(db, currentTask.id, token, "supplier_order_fulfillment_invalid", true, currentTask.attemptCount);
  if (currentTask.state === "uncertain" && !currentTask.upstreamOrderId) {
    if (!currentTask.selectedAccountId || !currentTask.providerRequestNo) {
      return { status: "uncertain", errorCode: currentTask.lastErrorCode ?? "supplier_request_uncertain" };
    }
    const [reconcileAccount] = await db.select().from(supplierAccount).where(eq(supplierAccount.id, currentTask.selectedAccountId)).limit(1);
    if (!reconcileAccount) {
      return { status: "uncertain", errorCode: currentTask.lastErrorCode ?? "supplier_reconcile_account_unavailable" };
    }
    const protocolVersion = normalizeLegacyProtocolVersion(reconcileAccount.provider, reconcileAccount.protocolVersion);
    if (reconcileAccount.provider === "acg" && protocolVersion === "acg_v3.1.2_plus") {
      let purchaseContext;
      try {
        const parsed = JSON.parse(currentTask.bindingSnapshotJson) as unknown;
        if (!parsed || typeof parsed !== "object" || typeof (parsed as { upstreamSkuId?: unknown }).upstreamSkuId !== "string") throw new Error("supplier_binding_snapshot_invalid");
        const snapshot = parsed as { purchaseContextJson?: string | null };
        if (snapshot.purchaseContextJson) purchaseContext = JSON.parse(snapshot.purchaseContextJson);
      } catch (cause) {
        return failTask(db, currentTask.id, token, "supplier_binding_snapshot_invalid", true, currentTask.attemptCount, cause);
      }
      let reconcileAdapter;
      try {
        reconcileAdapter = createSupplierAdapter({ provider: reconcileAccount.provider, protocolVersion, baseUrl: reconcileAccount.baseUrl, credentials: JSON.parse(reconcileAccount.credentialsJson), currency: reconcileAccount.currency, currencyDecimals: reconcileAccount.currencyDecimals });
      } catch (cause) {
        return failTask(db, currentTask.id, token, errorCode(cause), true, currentTask.attemptCount, cause);
      }
      if (!reconcileAdapter.queryByRequestNo) {
        return { status: "uncertain", errorCode: currentTask.lastErrorCode ?? "supplier_request_uncertain" };
      }
      const nextAttemptCount = currentTask.attemptCount + 1;
      const bumped = await db.update(supplierOrder).set({ attemptCount: nextAttemptCount, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
      if (!bumped.length) return currentStatus(db, currentTask.id);
      try {
        const lookup = await reconcileAdapter.queryByRequestNo({ requestNo: currentTask.providerRequestNo, purchaseContext });
        if (lookup.status === "supplied") {
          await markAccountSuccess(db, reconcileAccount.id);
          const marked = await db.update(supplierOrder).set({ upstreamOrderId: lookup.upstreamOrderId, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
          if (!marked.length) return currentStatus(db, currentTask.id);
          const [latest] = await db.select().from(supplierOrder).where(eq(supplierOrder.id, currentTask.id)).limit(1);
          if (!latest) return { status: "missing" };
          const fulfilled = await fulfillSupplierOrder(database, latest, lookup.cards, token);
          return fulfilled ? { status: "supplied" } : currentStatus(db, currentTask.id);
        }
        if (lookup.status === "processing") {
          await markAccountSuccess(db, reconcileAccount.id);
          const updated = await db.update(supplierOrder).set({ upstreamOrderId: lookup.upstreamOrderId, state: "processing", nextRetryAt: nextProcessingRetryAt(nextAttemptCount), lastErrorCode: null, lastErrorMessage: null, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
          return updated.length ? { status: "processing" } : currentStatus(db, currentTask.id);
        }
        if (lookup.status === "not_found") {
          await releaseReservedFunds(database, currentTask.id, token, true);
          return failTask(db, currentTask.id, token, "supplier_order_not_found_on_reconcile", nextAttemptCount >= MAX_AUTOMATIC_ATTEMPTS, nextAttemptCount);
        }
        await db.update(supplierOrder).set({ nextRetryAt: null, updatedAt: new Date() }).where(ownedBy(currentTask.id, token));
        return { status: "uncertain", errorCode: currentTask.lastErrorCode ?? "supplier_request_uncertain" };
      } catch (cause) {
        const code = errorCode(cause);
        await markAccountFailure(db, reconcileAccount.id, code);
        return uncertainTask(db, currentTask.id, token, code, nextAttemptCount < MAX_AUTOMATIC_ATTEMPTS, nextAttemptCount, cause);
      }
    }
    if (reconcileAccount.provider === "dujiao_next" && protocolVersion === "dujiao_next_v1") {
      if (currentTask.nextRetryAt === null) {
        return { status: "uncertain", errorCode: currentTask.lastErrorCode ?? "supplier_request_uncertain" };
      }
      if (currentTask.selectedCredentialsRevision !== null && reconcileAccount.credentialsRevision !== currentTask.selectedCredentialsRevision) {
        await db.update(supplierOrder).set({ nextRetryAt: null, updatedAt: new Date() }).where(ownedBy(currentTask.id, token));
        return { status: "uncertain", errorCode: currentTask.lastErrorCode ?? "supplier_reconcile_account_unavailable" };
      }
      let snapshot: { upstreamSkuId: string; purchaseContextJson?: string | null };
      try {
        const parsed = JSON.parse(currentTask.bindingSnapshotJson) as unknown;
        if (!parsed || typeof parsed !== "object" || typeof (parsed as { upstreamSkuId?: unknown }).upstreamSkuId !== "string") throw new Error("supplier_binding_snapshot_invalid");
        snapshot = parsed as { upstreamSkuId: string; purchaseContextJson?: string | null };
      } catch (cause) {
        return failTask(db, currentTask.id, token, "supplier_binding_snapshot_invalid", true, currentTask.attemptCount, cause);
      }
      let purchaseContext;
      if (snapshot.purchaseContextJson) {
        try { purchaseContext = JSON.parse(snapshot.purchaseContextJson); } catch (cause) { return failTask(db, currentTask.id, token, "supplier_purchase_context_invalid", true, currentTask.attemptCount, cause); }
      }
      let reconcileAdapter;
      try {
        reconcileAdapter = createSupplierAdapter({ provider: reconcileAccount.provider, protocolVersion, baseUrl: reconcileAccount.baseUrl, credentials: JSON.parse(reconcileAccount.credentialsJson), currency: reconcileAccount.currency, currencyDecimals: reconcileAccount.currencyDecimals });
      } catch (cause) {
        return failTask(db, currentTask.id, token, errorCode(cause), true, currentTask.attemptCount, cause);
      }
      const callbackUrl = await supplierCallbackUrl(db, reconcileAccount.id);
      const nextAttemptCount = currentTask.attemptCount + 1;
      const bumped = await db.update(supplierOrder).set({ attemptCount: nextAttemptCount, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
      if (!bumped.length) return currentStatus(db, currentTask.id);
      try {
        // Dujiao Next enforces idempotency on POST /orders by (credential_id, downstream_order_no),
        // so replay strictly on the original account & requestNo without re-reserving funds.
        const result = await reconcileAdapter.submitOrder({ skuId: snapshot.upstreamSkuId, quantity: currentTask.quantity, requestNo: currentTask.providerRequestNo, callbackUrl, traceId: `supplier-order-${currentTask.id}`, purchaseContext });
        if (result.status === "supplied") {
          await markAccountSuccess(db, reconcileAccount.id);
          const marked = await db.update(supplierOrder).set({ upstreamOrderId: result.upstreamOrderId, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
          if (!marked.length) return currentStatus(db, currentTask.id);
          const [latest] = await db.select().from(supplierOrder).where(eq(supplierOrder.id, currentTask.id)).limit(1);
          if (!latest) return { status: "missing" };
          const fulfilled = await fulfillSupplierOrder(database, latest, result.cards, token);
          return fulfilled ? { status: "supplied" } : currentStatus(db, currentTask.id);
        }
        if (result.status === "processing") {
          await markAccountSuccess(db, reconcileAccount.id);
          const updated = await db.update(supplierOrder).set({ upstreamOrderId: result.upstreamOrderId, state: "processing", nextRetryAt: nextProcessingRetryAt(nextAttemptCount), lastErrorCode: null, lastErrorMessage: null, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
          return updated.length ? { status: "processing" } : currentStatus(db, currentTask.id);
        }
        if (result.status === "uncertain") {
          const errorMessage = sanitizeSupplierErrorMessage(result.errorCode, result.errorCode);
          const scheduleRetry = Boolean(result.upstreamOrderId) || nextAttemptCount < MAX_AUTOMATIC_ATTEMPTS;
          const updated = await db.update(supplierOrder).set(result.upstreamOrderId
            ? { upstreamOrderId: result.upstreamOrderId, state: "uncertain" as const, nextRetryAt: scheduleRetry ? nextUncertainRetryAt(nextAttemptCount) : null, lastErrorCode: result.errorCode, lastErrorMessage: errorMessage, updatedAt: new Date() }
            : { state: "uncertain" as const, nextRetryAt: scheduleRetry ? nextUncertainRetryAt(nextAttemptCount) : null, lastErrorCode: result.errorCode, lastErrorMessage: errorMessage, updatedAt: new Date() })
            .where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
          return updated.length ? { status: "uncertain", errorCode: result.errorCode } : currentStatus(db, currentTask.id);
        }
        await releaseReservedFunds(database, currentTask.id, token, true);
        await markAccountFailure(db, reconcileAccount.id, result.errorCode);
        return failTask(db, currentTask.id, token, result.errorCode, nextAttemptCount >= MAX_AUTOMATIC_ATTEMPTS, nextAttemptCount);
      } catch (cause) {
        const code = errorCode(cause);
        if (isDefinitiveSupplierRejection(cause)) {
          await releaseReservedFunds(database, currentTask.id, token, true);
          await markAccountFailure(db, reconcileAccount.id, code);
          return failTask(db, currentTask.id, token, code, nextAttemptCount >= MAX_AUTOMATIC_ATTEMPTS, nextAttemptCount, cause);
        }
        await markAccountFailure(db, reconcileAccount.id, code);
        return uncertainTask(db, currentTask.id, token, code, nextAttemptCount < MAX_AUTOMATIC_ATTEMPTS, nextAttemptCount, cause);
      }
    }
    return { status: "uncertain", errorCode: currentTask.lastErrorCode ?? "supplier_request_uncertain" };
  }
  if (currentTask.attemptCount >= MAX_AUTOMATIC_ATTEMPTS && ["pending", "failed"].includes(currentTask.state)) return failTask(db, currentTask.id, token, "supplier_retry_exhausted", true, currentTask.attemptCount);
  const [binding] = await db.select().from(supplierBinding).where(eq(supplierBinding.id, currentTask.supplierBindingId)).limit(1);
  if (!binding) return failTask(db, currentTask.id, token, "supplier_binding_missing", false, currentTask.attemptCount);
  let snapshot: { upstreamProductId?: string; upstreamSkuId: string; purchaseContextJson?: string | null };
  try {
    const parsed = JSON.parse(currentTask.bindingSnapshotJson) as unknown;
    if (!parsed || typeof parsed !== "object" || typeof (parsed as { upstreamSkuId?: unknown }).upstreamSkuId !== "string") throw new Error("supplier_binding_snapshot_invalid");
    snapshot = parsed as { upstreamProductId?: string; upstreamSkuId: string; purchaseContextJson?: string | null };
  } catch (cause) {
    return failTask(db, currentTask.id, token, "supplier_binding_snapshot_invalid", true, currentTask.attemptCount, cause);
  }
  let purchaseContext;
  if (snapshot.purchaseContextJson) {
    try { purchaseContext = JSON.parse(snapshot.purchaseContextJson); } catch (cause) { return failTask(db, currentTask.id, token, "supplier_purchase_context_invalid", true, currentTask.attemptCount, cause); }
  }
  let deprioritizedAccountId: string | null = null;
  if (!currentTask.upstreamOrderId && ["pending", "failed"].includes(currentTask.state) && (currentTask.accountLockedAt !== null || currentTask.reservedCostMinor !== null)) {
    deprioritizedAccountId = currentTask.selectedAccountId;
    const released = await releaseReservedFunds(database, currentTask.id, token, true);
    if (!released) return currentStatus(db, currentTask.id);
    currentTask = {
      ...currentTask,
      selectedAccountId: null,
      selectedCredentialsRevision: null,
      providerRequestNo: null,
      quotedUnitCostMinor: null,
      totalCostMinor: null,
      reservedCostMinor: null,
      accountLockedAt: null,
    };
  }
  const requestNo = currentTask.providerRequestNo ?? `cffk${currentTask.id}o${currentTask.orderId}`;
  const account = currentTask.upstreamOrderId
    ? (await db.select().from(supplierAccount).where(eq(supplierAccount.id, currentTask.selectedAccountId ?? "")).limit(1))[0] ?? null
    : await chooseAccount(db, binding, deprioritizedAccountId);
  if (!account) return failTask(db, currentTask.id, token, currentTask.upstreamOrderId ? "supplier_reconcile_account_unavailable" : "supplier_account_unavailable", false, currentTask.attemptCount);
  const callbackUrl = await supplierCallbackUrl(db, account.id);
  let adapter;
  try {
    adapter = createSupplierAdapter({ provider: account.provider, protocolVersion: normalizeLegacyProtocolVersion(account.provider, account.protocolVersion), baseUrl: account.baseUrl, credentials: JSON.parse(account.credentialsJson), currency: account.currency, currencyDecimals: account.currencyDecimals });
  } catch (cause) {
    return failTask(db, currentTask.id, token, errorCode(cause), true, currentTask.attemptCount, cause);
  }
  let quoteResult: { unitCostMinor: string; totalCostMinor: string };
  if (currentTask.upstreamOrderId) {
    quoteResult = { unitCostMinor: currentTask.quotedUnitCostMinor ?? binding.referenceCostMinor, totalCostMinor: currentTask.totalCostMinor ?? (BigInt(binding.referenceCostMinor) * BigInt(currentTask.quantity)).toString() };
  } else {
    try {
      const hasFreshBalance = account.balanceMinor !== null
        && account.balanceSyncedAt !== null
        && Date.now() - account.balanceSyncedAt.getTime() < FRESH_BALANCE_WINDOW_MS;
      let liveAccount = account;
      let remoteSku;
      if (hasFreshBalance) {
        remoteSku = await adapter.getSku(snapshot.upstreamProductId ?? snapshot.upstreamSkuId, snapshot.upstreamSkuId);
      } else {
        const [connection, sku] = await Promise.all([
          adapter.testConnection(),
          adapter.getSku(snapshot.upstreamProductId ?? snapshot.upstreamSkuId, snapshot.upstreamSkuId),
        ]);
        remoteSku = sku;
        const syncedAt = new Date();
        await db.update(supplierAccount).set({ balanceMinor: connection.balance.amountMinor, balanceSyncedAt: syncedAt, healthStatus: "healthy", consecutiveFailures: 0, lastErrorCode: null, lastErrorAt: null, updatedAt: syncedAt }).where(eq(supplierAccount.id, account.id));
        liveAccount = { ...account, balanceMinor: connection.balance.amountMinor, balanceSyncedAt: syncedAt };
      }
      if (!remoteSku.active || remoteSku.stockQuantity < currentTask.quantity) throw new Error("supplier_stock_insufficient");
      if (BigInt(remoteSku.costMinor) > BigInt(binding.maxCostMinor)) throw new Error("supplier_live_quote_exceeds_limit");
      const quotedBinding = {
        ...binding,
        referenceCostMinor: remoteSku.costMinor,
        stockQuantity: remoteSku.stockQuantity,
        remoteStatus: remoteSku.active ? "active" as const : "inactive" as const,
      };
      try {
        quoteResult = quote(quotedBinding, liveAccount, currentTask.quantity);
      } catch (cause) {
        if (hasFreshBalance && errorCode(cause) === "supplier_balance_insufficient") {
          const connection = await adapter.testConnection();
          const syncedAt = new Date();
          await db.update(supplierAccount).set({ balanceMinor: connection.balance.amountMinor, balanceSyncedAt: syncedAt, healthStatus: "healthy", consecutiveFailures: 0, lastErrorCode: null, lastErrorAt: null, updatedAt: syncedAt }).where(eq(supplierAccount.id, account.id));
          liveAccount = { ...account, balanceMinor: connection.balance.amountMinor, balanceSyncedAt: syncedAt };
          quoteResult = quote(quotedBinding, liveAccount, currentTask.quantity);
        } else {
          throw cause;
        }
      }
      if (adapter.quote) {
        try {
          const liveQuote = await adapter.quote({ skuId: snapshot.upstreamSkuId, quantity: currentTask.quantity, purchaseContext });
          if (!isNonNegativeMinor(liveQuote.unitCostMinor) || !isNonNegativeMinor(liveQuote.totalCostMinor)) throw new Error("supplier_live_quote_invalid");
          if (BigInt(liveQuote.unitCostMinor) > BigInt(binding.maxCostMinor)) throw new Error("supplier_live_quote_exceeds_limit");
          if (BigInt(liveQuote.totalCostMinor) > BigInt(account.maxOrderCostMinor ?? liveQuote.totalCostMinor)) throw new Error("supplier_account_cost_limit");
          if (liveAccount.balanceMinor === null || BigInt(liveAccount.balanceMinor) - parseStoredMinorBigInt(liveAccount.reserveBalanceMinor) < BigInt(liveQuote.totalCostMinor)) {
            if (hasFreshBalance) {
              const connection = await adapter.testConnection();
              const syncedAt = new Date();
              await db.update(supplierAccount).set({ balanceMinor: connection.balance.amountMinor, balanceSyncedAt: syncedAt, healthStatus: "healthy", consecutiveFailures: 0, lastErrorCode: null, lastErrorAt: null, updatedAt: syncedAt }).where(eq(supplierAccount.id, account.id));
              liveAccount = { ...account, balanceMinor: connection.balance.amountMinor, balanceSyncedAt: syncedAt };
            }
            if (liveAccount.balanceMinor === null || BigInt(liveAccount.balanceMinor) - parseStoredMinorBigInt(liveAccount.reserveBalanceMinor) < BigInt(liveQuote.totalCostMinor)) {
              throw new Error("supplier_balance_insufficient");
            }
          }
          quoteResult = liveQuote;
        } catch (cause) {
          const code = errorCode(cause);
          if (!isBusinessQuoteFailure(code)) await markAccountFailure(db, account.id, code);
          return failTask(db, currentTask.id, token, code, false, currentTask.attemptCount, cause);
        }
      }
    } catch (cause) {
      const code = errorCode(cause);
      if (code !== "supplier_stock_insufficient" && code !== "supplier_live_quote_exceeds_limit" && code !== "supplier_balance_insufficient" && code !== "supplier_account_cost_limit") await markAccountFailure(db, account.id, code);
      return failTask(db, currentTask.id, token, code, false, currentTask.attemptCount, cause);
    }
  }
  const nextAttemptCount = currentTask.attemptCount + 1;
  if (!currentTask.upstreamOrderId) {
    const nextSelectionCount = currentTask.selectionCount + (currentTask.selectedAccountId === account.id ? 0 : 1);
    const reserved = await reserveAndBeginSubmit(database, {
      taskId: currentTask.id,
      accountId: account.id,
      credentialsRevision: account.credentialsRevision,
      requestNo,
      unitCostMinor: quoteResult.unitCostMinor,
      totalCostMinor: quoteResult.totalCostMinor,
      selectionCount: nextSelectionCount,
      leaseToken: token,
    });
    if (reserved === "conflict") return currentStatus(db, currentTask.id);
    if (reserved === "balance_insufficient") return failTask(db, currentTask.id, token, "supplier_balance_insufficient", false, currentTask.attemptCount);
  } else {
    const submitting = await db.update(supplierOrder).set({ state: "processing", attemptCount: nextAttemptCount, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
    if (!submitting.length) return currentStatus(db, currentTask.id);
  }
  try {
    const result = currentTask.upstreamOrderId
      ? await adapter.reconcileOrder({ upstreamOrderId: currentTask.upstreamOrderId, skuId: snapshot.upstreamSkuId, quantity: currentTask.quantity, requestNo, callbackUrl, traceId: `supplier-order-${currentTask.id}`, purchaseContext })
      : await adapter.submitOrder({ skuId: snapshot.upstreamSkuId, quantity: currentTask.quantity, requestNo, callbackUrl, traceId: `supplier-order-${currentTask.id}`, purchaseContext });
    if (result.status === "supplied") {
      await markAccountSuccess(db, account.id);
      const marked = await db.update(supplierOrder).set({ upstreamOrderId: result.upstreamOrderId, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
      if (!marked.length) return currentStatus(db, currentTask.id);
      const [latest] = await db.select().from(supplierOrder).where(eq(supplierOrder.id, currentTask.id)).limit(1);
      if (!latest) return { status: "missing" };
      const fulfilled = await fulfillSupplierOrder(database, latest, result.cards, token);
      return fulfilled ? { status: "supplied" } : currentStatus(db, currentTask.id);
    }
    if (result.status === "processing") {
      await markAccountSuccess(db, account.id);
      const updated = await db.update(supplierOrder).set({ upstreamOrderId: result.upstreamOrderId, state: "processing", nextRetryAt: nextProcessingRetryAt(nextAttemptCount), lastErrorCode: null, lastErrorMessage: null, updatedAt: new Date() }).where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
      return updated.length ? { status: "processing" } : currentStatus(db, currentTask.id);
    }
    if (result.status === "uncertain") {
      const errorMessage = sanitizeSupplierErrorMessage(result.errorCode, result.errorCode);
      const updated = await db.update(supplierOrder).set(result.upstreamOrderId
        ? { upstreamOrderId: result.upstreamOrderId, state: "uncertain" as const, nextRetryAt: nextUncertainRetryAt(nextAttemptCount), lastErrorCode: result.errorCode, lastErrorMessage: errorMessage, updatedAt: new Date() }
        : { state: "uncertain" as const, nextRetryAt: null, lastErrorCode: result.errorCode, lastErrorMessage: errorMessage, updatedAt: new Date() })
        .where(ownedBy(currentTask.id, token)).returning({ id: supplierOrder.id });
      return updated.length ? { status: "uncertain", errorCode: result.errorCode } : currentStatus(db, currentTask.id);
    }
    await releaseReservedFunds(database, currentTask.id, token, !currentTask.upstreamOrderId);
    await markAccountFailure(db, account.id, result.errorCode);
    return failTask(db, currentTask.id, token, result.errorCode, false, nextAttemptCount);
  } catch (cause) {
    const code = errorCode(cause);
    console.error("[supplier][process] supplier fulfillment failed", {
      supplierOrderId: currentTask.id,
      orderId: currentTask.orderId,
      accountId: account.id,
      upstreamOrderId: currentTask.upstreamOrderId,
      code,
      error: cause,
    });
    if (!currentTask.upstreamOrderId && isDefinitiveSupplierRejection(cause)) {
      await releaseReservedFunds(database, currentTask.id, token, true);
      await markAccountFailure(db, account.id, code);
      return failTask(db, currentTask.id, token, code, false, nextAttemptCount, cause);
    }
    await markAccountFailure(db, account.id, code);
    if (currentTask.upstreamOrderId) return uncertainTask(db, currentTask.id, token, code, true, nextAttemptCount, cause);
    const canAutoRecoverByRequestNo = Boolean(adapter.queryByRequestNo) && ALPHANUMERIC_REQUEST_NO_RE.test(requestNo);
    const canAutoRecoverIdempotentDujiao = account.provider === "dujiao_next" && normalizeLegacyProtocolVersion(account.provider, account.protocolVersion) === "dujiao_next_v1";
    const canAutoRecover = (canAutoRecoverByRequestNo || canAutoRecoverIdempotentDujiao) && nextAttemptCount < MAX_AUTOMATIC_ATTEMPTS;
    return uncertainTask(db, currentTask.id, token, code, canAutoRecover, nextAttemptCount, cause);
  }
}

export async function processSupplierOrder(database: D1Database, supplierOrderId: number, _runtime: Runtime = {}): Promise<TaskResult> {
  const claim = await claimSupplierOrder(database, supplierOrderId);
  if (!claim.claimed) return claim.result;
  try {
    return await processClaimedSupplierOrder(database, claim.task, claim.token);
  } finally {
    await releaseLease(database, supplierOrderId, claim.token);
  }
}

async function supplierCallbackUrl(db: ReturnType<typeof createDrizzleDb>, accountId: string) {
  const [settings] = await db.select({ siteUrl: siteSetting.siteUrl }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1);
  if (!settings?.siteUrl) return "";
  try {
    const siteUrl = new URL(settings.siteUrl);
    return `${siteUrl.origin}/api/suppliers/dujiao-next/callback/${encodeURIComponent(accountId)}`;
  } catch {
    return "";
  }
}

async function recoverExpiredSubmittingTasks(database: D1Database, db: ReturnType<typeof createDrizzleDb>, now: Date) {
  const nowMs = now.getTime();
  // ACG v3.1.2+ supports queryByRequest, so expired submitting tasks can be safely
  // reconciled immediately on the next cron pass instead of halting indefinitely.
  await database.prepare("UPDATE supplierOrder SET state = 'uncertain', nextRetryAt = ?, lastErrorCode = 'supplier_submit_lease_expired', lastErrorMessage = 'supplier_submit_lease_expired', leaseToken = NULL, leaseUntil = NULL, updatedAt = ? WHERE state = 'submitting' AND upstreamOrderId IS NULL AND (leaseUntil IS NULL OR leaseUntil <= ?) AND selectedAccountId IS NOT NULL AND providerRequestNo IS NOT NULL AND EXISTS (SELECT 1 FROM supplierAccount WHERE id = supplierOrder.selectedAccountId AND provider = 'acg' AND protocolVersion IN ('acg_v3.1.2_plus', '3.5.5-v4'))").bind(nowMs, nowMs, nowMs).run();
  const expiredLease = or(isNull(supplierOrder.leaseUntil), lte(supplierOrder.leaseUntil, now));
  // Recover tasks left in `submitting` after a worker crash: never auto-resubmit
  // when no upstreamOrderId was persisted, and resume reconciliation when one exists.
  await db.update(supplierOrder).set({
    state: "uncertain",
    nextRetryAt: null,
    lastErrorCode: "supplier_submit_lease_expired",
    lastErrorMessage: "supplier_submit_lease_expired",
    leaseToken: null,
    leaseUntil: null,
    updatedAt: now,
  }).where(and(eq(supplierOrder.state, "submitting"), isNull(supplierOrder.upstreamOrderId), expiredLease));
  await db.update(supplierOrder).set({
    state: "processing",
    nextRetryAt: now,
    leaseToken: null,
    leaseUntil: null,
    updatedAt: now,
  }).where(and(eq(supplierOrder.state, "submitting"), isNotNull(supplierOrder.upstreamOrderId), expiredLease));
}

export async function processPendingSupplierOrders(database: D1Database, _runtime: Runtime = {}, limit = 20) {
  const now = new Date();
  const db = createDrizzleDb(database);
  await recoverExpiredSubmittingTasks(database, db, now);
  const tasks = await db.select({ id: supplierOrder.id }).from(supplierOrder).where(and(
    or(eq(supplierOrder.state, "pending"), eq(supplierOrder.state, "processing"), eq(supplierOrder.state, "uncertain"), eq(supplierOrder.state, "failed")),
    or(isNull(supplierOrder.leaseUntil), lte(supplierOrder.leaseUntil, now)),
    or(isNull(supplierOrder.nextRetryAt), lte(supplierOrder.nextRetryAt, now)),
  )).orderBy(asc(supplierOrder.id)).limit(limit);
  const results = [];
  for (const task of tasks) results.push(await processSupplierOrder(database, task.id));
  return { attempted: results.length, supplied: results.filter((item) => item.status === "supplied").length, failed: results.filter((item) => item.status === "failed").length };
}
