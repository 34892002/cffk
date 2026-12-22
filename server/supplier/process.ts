import { and, asc, eq, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, siteSetting, supplierAccount, supplierBinding, supplierOrder } from "@/database/drizzle/schema";
import { createSupplierAdapter } from "./providers/factory";
import { enqueueOrderEvent } from "@/server/email/order-events";
import { normalizeLegacyProtocolVersion } from "./schema";
import { isSupplierAccountFailureCode } from "./error";
import { parseStoredMinorBigInt } from "./money";


const RETRY_DELAY_MS = 5 * 60 * 1000;
const MAX_AUTOMATIC_ATTEMPTS = 5;
const LEASE_MS = 10 * 60 * 1000;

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

async function chooseAccount(db: ReturnType<typeof createDrizzleDb>, binding: typeof supplierBinding.$inferSelect, excludedAccountId?: string | null) {
  const now = new Date();
  const candidates = await db.select().from(supplierAccount).where(and(eq(supplierAccount.provider, binding.provider), eq(supplierAccount.normalizedApiOrigin, binding.normalizedApiOrigin), eq(supplierAccount.enabled, true), or(isNull(supplierAccount.cooldownUntil), lte(supplierAccount.cooldownUntil, now)))).orderBy(asc(supplierAccount.lastSelectedAt), asc(supplierAccount.id)).limit(20);
  return candidates.find((account) => account.id !== excludedAccountId && normalizeLegacyProtocolVersion(account.provider, account.protocolVersion) === normalizeLegacyProtocolVersion(binding.provider, binding.protocolVersion)) ?? null;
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
  await db.update(supplierAccount).set({ healthStatus: "degraded", consecutiveFailures: sql`${supplierAccount.consecutiveFailures} + 1`, lastErrorCode: code, lastErrorAt: now, cooldownUntil: new Date(now.getTime() + RETRY_DELAY_MS), updatedAt: now }).where(eq(supplierAccount.id, accountId));
}

async function reserveSupplierFunds(database: D1Database, taskId: number, accountId: string, totalCostMinor: string, leaseToken: string) {
  const amount = BigInt(totalCostMinor);
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("supplier_cost_invalid");
  const amountText = amount.toString();
  const now = Date.now();
  const reserved = await database.prepare("UPDATE supplierAccount SET reserveBalanceMinor = CAST(CAST(reserveBalanceMinor AS INTEGER) + CAST(? AS INTEGER) AS TEXT), updatedAt = ? WHERE id = ? AND enabled = 1 AND balanceMinor IS NOT NULL AND CAST(balanceMinor AS INTEGER) >= CAST(reserveBalanceMinor AS INTEGER) + CAST(? AS INTEGER)").bind(amountText, now, accountId, amountText).run();
  if (Number(reserved.meta.changes) !== 1) throw new Error("supplier_balance_insufficient");
  const claimed = await database.prepare("UPDATE supplierOrder SET accountLockedAt = ?, reservedCostMinor = ?, updatedAt = ? WHERE id = ? AND selectedAccountId = ? AND accountLockedAt IS NULL AND state IN ('pending', 'failed') AND upstreamOrderId IS NULL AND leaseToken = ?").bind(now, amountText, now, taskId, accountId, leaseToken).run();
  if (Number(claimed.meta.changes) !== 1) {
    await releaseSupplierFunds(database, accountId, amountText);
    throw new Error("supplier_order_claim_conflict");
  }
}

async function releaseSupplierFunds(database: D1Database, accountId: string | null, totalCostMinor: string | null) {
  if (!accountId || !totalCostMinor) return;
  await database.prepare("UPDATE supplierAccount SET reserveBalanceMinor = CAST(MAX(0, CAST(reserveBalanceMinor AS INTEGER) - CAST(? AS INTEGER)) AS TEXT), updatedAt = ? WHERE id = ?").bind(totalCostMinor, Date.now(), accountId).run();
}

async function releaseReservedFunds(database: D1Database, taskId: number, leaseToken: string, clearSelection: boolean) {
  const db = createDrizzleDb(database);
  const [row] = await db.select({ reservedCostMinor: supplierOrder.reservedCostMinor, totalCostMinor: supplierOrder.totalCostMinor, accountLockedAt: supplierOrder.accountLockedAt, selectedAccountId: supplierOrder.selectedAccountId }).from(supplierOrder).where(eq(supplierOrder.id, taskId)).limit(1);
  if (!row?.selectedAccountId) return false;
  const amount = reservedAmount(row);
  const now = Date.now();
  const selectionReset = clearSelection ? ", selectedAccountId = NULL, selectedCredentialsRevision = NULL, providerRequestNo = NULL, quotedUnitCostMinor = NULL, totalCostMinor = NULL" : "";
  const statements = [
    database.prepare(`UPDATE supplierOrder SET reservedCostMinor = NULL, accountLockedAt = NULL${selectionReset}, updatedAt = ? WHERE id = ? AND leaseToken = ? AND state NOT IN ('supplied', 'refunded')`).bind(now, taskId, leaseToken),
  ];
  if (amount) statements.push(database.prepare("UPDATE supplierAccount SET reserveBalanceMinor = CAST(MAX(0, CAST(reserveBalanceMinor AS INTEGER) - CAST(? AS INTEGER)) AS TEXT), updatedAt = ? WHERE id = ? AND (SELECT changes()) = 1").bind(amount, now, row.selectedAccountId));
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

async function failTask(db: ReturnType<typeof createDrizzleDb>, id: number, token: string, code: string, exhausted = false): Promise<TaskResult> {
  const updated = await db.update(supplierOrder)
    .set({ state: "failed", nextRetryAt: exhausted ? null : new Date(Date.now() + RETRY_DELAY_MS), lastErrorCode: code, lastErrorMessage: code, updatedAt: new Date() })
    .where(and(ownedBy(id, token), notInArray(supplierOrder.state, ["supplied", "refunded"])))
    .returning({ id: supplierOrder.id });
  return updated.length ? { status: "failed", errorCode: code } : currentStatus(db, id);
}

async function uncertainTask(db: ReturnType<typeof createDrizzleDb>, id: number, token: string, code: string): Promise<TaskResult> {
  const updated = await db.update(supplierOrder)
    .set({ state: "uncertain", nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS), lastErrorCode: code, lastErrorMessage: code, updatedAt: new Date() })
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
  const db = createDrizzleDb(database);
  const [target] = await db.select({ fulfillmentSource: order.fulfillmentSourceSnapshot }).from(order).where(eq(order.id, task.orderId)).limit(1);
  if (!target) return { status: "missing" };
  if (target.fulfillmentSource !== "SUPPLIER") return failTask(db, task.id, token, "supplier_order_fulfillment_invalid", true);
  if (task.state === "uncertain" && !task.upstreamOrderId) return { status: "uncertain", errorCode: task.lastErrorCode ?? "supplier_request_uncertain" };
  if (task.attemptCount >= MAX_AUTOMATIC_ATTEMPTS && ["pending", "failed"].includes(task.state)) return failTask(db, task.id, token, "supplier_retry_exhausted", true);
  const [binding] = await db.select().from(supplierBinding).where(eq(supplierBinding.id, task.supplierBindingId)).limit(1);
  if (!binding) return failTask(db, task.id, token, "supplier_binding_missing");
  let snapshot: { upstreamProductId?: string; upstreamSkuId: string; purchaseContextJson?: string | null };
  try {
    const parsed = JSON.parse(task.bindingSnapshotJson) as unknown;
    if (!parsed || typeof parsed !== "object" || typeof (parsed as { upstreamSkuId?: unknown }).upstreamSkuId !== "string") throw new Error("supplier_binding_snapshot_invalid");
    snapshot = parsed as { upstreamProductId?: string; upstreamSkuId: string; purchaseContextJson?: string | null };
  } catch {
    return failTask(db, task.id, token, "supplier_binding_snapshot_invalid", true);
  }
  let purchaseContext;
  if (snapshot.purchaseContextJson) {
    try { purchaseContext = JSON.parse(snapshot.purchaseContextJson); } catch { return failTask(db, task.id, token, "supplier_purchase_context_invalid", true); }
  }
  const requestNo = task.providerRequestNo ?? `cffk-${task.id}-${task.orderId}`;
  const account = task.upstreamOrderId
    ? (await db.select().from(supplierAccount).where(eq(supplierAccount.id, task.selectedAccountId ?? "")).limit(1))[0] ?? null
    : await chooseAccount(db, binding, task.accountLockedAt ? task.selectedAccountId : null);
  if (!account) return failTask(db, task.id, token, task.upstreamOrderId ? "supplier_reconcile_account_unavailable" : "supplier_account_unavailable");
  const callbackUrl = await supplierCallbackUrl(db, account.id);
  let adapter;
  try {
    adapter = createSupplierAdapter({ provider: account.provider, protocolVersion: normalizeLegacyProtocolVersion(account.provider, account.protocolVersion), baseUrl: account.baseUrl, credentials: JSON.parse(account.credentialsJson), currency: account.currency, currencyDecimals: account.currencyDecimals });
  } catch (cause) {
    return failTask(db, task.id, token, errorCode(cause), true);
  }
  let quoteResult: { unitCostMinor: string; totalCostMinor: string };
  if (task.upstreamOrderId) {
    quoteResult = { unitCostMinor: task.quotedUnitCostMinor ?? binding.referenceCostMinor, totalCostMinor: task.totalCostMinor ?? (BigInt(binding.referenceCostMinor) * BigInt(task.quantity)).toString() };
  } else {
    try {
      const [connection, remoteSku] = await Promise.all([
        adapter.testConnection(),
        adapter.getSku(snapshot.upstreamProductId ?? snapshot.upstreamSkuId, snapshot.upstreamSkuId),
      ]);
      await db.update(supplierAccount).set({ balanceMinor: connection.balance.amountMinor, balanceSyncedAt: new Date(), healthStatus: "healthy", consecutiveFailures: 0, lastErrorCode: null, lastErrorAt: null, updatedAt: new Date() }).where(eq(supplierAccount.id, account.id));
      const liveAccount = { ...account, balanceMinor: connection.balance.amountMinor };
      if (!remoteSku.active || remoteSku.stockQuantity < task.quantity) throw new Error("supplier_stock_insufficient");
      if (BigInt(remoteSku.costMinor) > BigInt(binding.maxCostMinor)) throw new Error("supplier_live_quote_exceeds_limit");
      quoteResult = quote(
        {
          ...binding,
          referenceCostMinor: remoteSku.costMinor,
          stockQuantity: remoteSku.stockQuantity,
          remoteStatus: remoteSku.active ? "active" : "inactive",
        },
        liveAccount,
        task.quantity,
      );
      if (adapter.quote) {
        try {
          const liveQuote = await adapter.quote({ skuId: snapshot.upstreamSkuId, quantity: task.quantity, purchaseContext });
          if (!isNonNegativeMinor(liveQuote.unitCostMinor) || !isNonNegativeMinor(liveQuote.totalCostMinor)) throw new Error("supplier_live_quote_invalid");
          if (BigInt(liveQuote.unitCostMinor) > BigInt(binding.maxCostMinor)) throw new Error("supplier_live_quote_exceeds_limit");
          if (BigInt(liveQuote.totalCostMinor) > BigInt(account.maxOrderCostMinor ?? liveQuote.totalCostMinor)) throw new Error("supplier_account_cost_limit");
          if (BigInt(connection.balance.amountMinor) - parseStoredMinorBigInt(account.reserveBalanceMinor) < BigInt(liveQuote.totalCostMinor)) throw new Error("supplier_balance_insufficient");
          quoteResult = liveQuote;
        } catch (cause) {
          const code = errorCode(cause);
          if (!isBusinessQuoteFailure(code)) await markAccountFailure(db, account.id, code);
          return failTask(db, task.id, token, code);
        }
      }
    } catch (cause) {
      const code = errorCode(cause);
      if (code !== "supplier_stock_insufficient" && code !== "supplier_live_quote_exceeds_limit" && code !== "supplier_balance_insufficient" && code !== "supplier_account_cost_limit") await markAccountFailure(db, account.id, code);
      return failTask(db, task.id, token, code);
    }
  }
  if (!task.upstreamOrderId) {
    const prepared = await db.update(supplierOrder).set({ selectedAccountId: account.id, selectedCredentialsRevision: account.credentialsRevision, providerRequestNo: requestNo, quotedUnitCostMinor: quoteResult.unitCostMinor, totalCostMinor: quoteResult.totalCostMinor, state: "pending", selectionCount: task.selectionCount + (task.selectedAccountId === account.id ? 0 : 1), updatedAt: new Date() }).where(ownedBy(task.id, token)).returning({ id: supplierOrder.id });
    if (!prepared.length) return currentStatus(db, task.id);
    try {
      await reserveSupplierFunds(database, task.id, account.id, quoteResult.totalCostMinor, token);
    } catch (cause) {
      const code = errorCode(cause);
      await db.update(supplierOrder).set({ selectedAccountId: null, selectedCredentialsRevision: null, providerRequestNo: null, quotedUnitCostMinor: null, totalCostMinor: null, updatedAt: new Date() }).where(and(ownedBy(task.id, token), isNull(supplierOrder.upstreamOrderId), isNull(supplierOrder.accountLockedAt), isNull(supplierOrder.reservedCostMinor)));
      await markAccountFailure(db, account.id, code);
      return failTask(db, task.id, token, code);
    }
  }
  const submitting = await db.update(supplierOrder).set({ selectedAccountId: account.id, selectedCredentialsRevision: account.credentialsRevision, providerRequestNo: requestNo, quotedUnitCostMinor: quoteResult.unitCostMinor, totalCostMinor: quoteResult.totalCostMinor, state: task.upstreamOrderId ? "processing" : "submitting", attemptCount: sql`${supplierOrder.attemptCount} + 1`, selectionCount: task.selectionCount + (task.selectedAccountId === account.id ? 0 : 1), submittedAt: task.upstreamOrderId ? undefined : new Date(), updatedAt: new Date() }).where(ownedBy(task.id, token)).returning({ id: supplierOrder.id });
  if (!submitting.length) return currentStatus(db, task.id);
  try {
    const result = task.upstreamOrderId
      ? await adapter.reconcileOrder({ upstreamOrderId: task.upstreamOrderId, skuId: snapshot.upstreamSkuId, quantity: task.quantity, requestNo, callbackUrl, traceId: `supplier-order-${task.id}`, purchaseContext })
      : await adapter.submitOrder({ skuId: snapshot.upstreamSkuId, quantity: task.quantity, requestNo, callbackUrl, traceId: `supplier-order-${task.id}`, purchaseContext });
    if (result.status === "supplied") {
      await markAccountSuccess(db, account.id);
      const marked = await db.update(supplierOrder).set({ upstreamOrderId: result.upstreamOrderId, updatedAt: new Date() }).where(ownedBy(task.id, token)).returning({ id: supplierOrder.id });
      if (!marked.length) return currentStatus(db, task.id);
      const [latest] = await db.select().from(supplierOrder).where(eq(supplierOrder.id, task.id)).limit(1);
      if (!latest) return { status: "missing" };
      const fulfilled = await fulfillSupplierOrder(database, latest, result.cards, token);
      return fulfilled ? { status: "supplied" } : currentStatus(db, task.id);
    }
    if (result.status === "processing") {
      await markAccountSuccess(db, account.id);
      const updated = await db.update(supplierOrder).set({ upstreamOrderId: result.upstreamOrderId, state: "processing", nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS), lastErrorCode: null, updatedAt: new Date() }).where(ownedBy(task.id, token)).returning({ id: supplierOrder.id });
      return updated.length ? { status: "processing" } : currentStatus(db, task.id);
    }
    if (result.status === "uncertain") {
      const updated = await db.update(supplierOrder).set(result.upstreamOrderId
        ? { upstreamOrderId: result.upstreamOrderId, state: "uncertain" as const, nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS), lastErrorCode: result.errorCode, lastErrorMessage: result.errorCode, updatedAt: new Date() }
        : { state: "uncertain" as const, nextRetryAt: null, lastErrorCode: result.errorCode, lastErrorMessage: result.errorCode, updatedAt: new Date() })
        .where(ownedBy(task.id, token)).returning({ id: supplierOrder.id });
      return updated.length ? { status: "uncertain", errorCode: result.errorCode } : currentStatus(db, task.id);
    }
    await releaseReservedFunds(database, task.id, token, !task.upstreamOrderId);
    await markAccountFailure(db, account.id, result.errorCode);
    return failTask(db, task.id, token, result.errorCode);
  } catch (cause) {
    const code = errorCode(cause);
    console.error("[supplier][process] supplier fulfillment failed", {
      supplierOrderId: task.id,
      orderId: task.orderId,
      accountId: account.id,
      upstreamOrderId: task.upstreamOrderId,
      code,
      error: cause,
    });
    if (!task.upstreamOrderId) await releaseReservedFunds(database, task.id, token, true);
    await markAccountFailure(db, account.id, code);
    if (task.upstreamOrderId) return uncertainTask(db, task.id, token, code);
    return failTask(db, task.id, token, code);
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

async function recoverExpiredSubmittingTasks(db: ReturnType<typeof createDrizzleDb>, now: Date) {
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
  await recoverExpiredSubmittingTasks(db, now);
  const tasks = await db.select({ id: supplierOrder.id }).from(supplierOrder).where(and(
    or(eq(supplierOrder.state, "pending"), eq(supplierOrder.state, "processing"), eq(supplierOrder.state, "uncertain"), eq(supplierOrder.state, "failed")),
    or(isNull(supplierOrder.leaseUntil), lte(supplierOrder.leaseUntil, now)),
    or(isNull(supplierOrder.nextRetryAt), lte(supplierOrder.nextRetryAt, now)),
  )).orderBy(asc(supplierOrder.id)).limit(limit);
  const results = [];
  for (const task of tasks) results.push(await processSupplierOrder(database, task.id));
  return { attempted: results.length, supplied: results.filter((item) => item.status === "supplied").length, failed: results.filter((item) => item.status === "failed").length };
}
