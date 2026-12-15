import { and, count, desc, eq, isNull, like, lte, notInArray, or } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdmin } from "@/server/telefunc-context";
import { appError } from "@/lib/app-error";
import { supplierAccount, supplierBinding, supplierOrder, order } from "@/database/drizzle/schema";
import { processSupplierOrder, releaseSupplierReservation } from "./process";
import { supplierOrderActionSchema, supplierOrderListQuerySchema } from "./schema";

export const onListSupplierOrders = telefuncAction(async (input: unknown = {}) => {
  const { db } = requireAdmin();
  const parsed = supplierOrderListQuerySchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ORDER_INPUT_INVALID");
  const page = parsed.data.page ?? 1;
  const pageSize = parsed.data.pageSize ?? 20;
  const conditions = [];
  if (parsed.data.query) conditions.push(like(order.orderNo, `%${parsed.data.query}%`));
  if (parsed.data.state) conditions.push(eq(supplierOrder.state, parsed.data.state));
  const where = conditions.length ? and(...conditions) : undefined;
  const [items, totalRows] = await Promise.all([
    db.select({ id: supplierOrder.id, orderId: supplierOrder.orderId, orderNo: order.orderNo, provider: supplierBinding.provider, supplierAccountName: supplierAccount.name, upstreamSkuName: supplierBinding.upstreamSkuName, quantity: supplierOrder.quantity, unitCostMinor: supplierOrder.quotedUnitCostMinor, totalCostMinor: supplierOrder.totalCostMinor, state: supplierOrder.state, selectedAccountId: supplierOrder.selectedAccountId, attemptCount: supplierOrder.attemptCount, selectionCount: supplierOrder.selectionCount, upstreamOrderId: supplierOrder.upstreamOrderId, lastErrorCode: supplierOrder.lastErrorCode, nextRetryAt: supplierOrder.nextRetryAt, createdAt: supplierOrder.createdAt, updatedAt: supplierOrder.updatedAt }).from(supplierOrder).innerJoin(order, eq(order.id, supplierOrder.orderId)).innerJoin(supplierBinding, eq(supplierBinding.id, supplierOrder.supplierBindingId)).leftJoin(supplierAccount, eq(supplierAccount.id, supplierOrder.selectedAccountId)).where(where).orderBy(desc(supplierOrder.createdAt), desc(supplierOrder.id)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ value: count() }).from(supplierOrder).innerJoin(order, eq(order.id, supplierOrder.orderId)).where(where),
  ]);
  return { items, total: totalRows[0]?.value ?? 0, page, pageSize };
});

async function parseAction(input: unknown) {
  const parsed = supplierOrderActionSchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ORDER_INPUT_INVALID");
  return parsed.data;
}

export const onRetrySupplierOrder = telefuncAction(async (input: unknown) => {
  const { id } = await parseAction(input);
  const { database, db, runtime } = requireAdmin();
  const [task] = await db.select({ id: supplierOrder.id, state: supplierOrder.state, leaseUntil: supplierOrder.leaseUntil }).from(supplierOrder).where(eq(supplierOrder.id, id)).limit(1);
  if (!task) appError("SUPPLIER_ORDER_NOT_FOUND");
  if (["supplied", "refunded"].includes(task.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
  if (task.leaseUntil && task.leaseUntil.getTime() > Date.now()) appError("SUPPLIER_ORDER_BUSY");
  const now = new Date();
  const updated = await db.update(supplierOrder)
    .set({ nextRetryAt: now, updatedAt: now })
    .where(and(eq(supplierOrder.id, task.id), notInArray(supplierOrder.state, ["supplied", "refunded"]), or(isNull(supplierOrder.leaseUntil), lte(supplierOrder.leaseUntil, now))))
    .returning({ id: supplierOrder.id });
  if (!updated.length) {
    const [current] = await db.select({ state: supplierOrder.state }).from(supplierOrder).where(eq(supplierOrder.id, task.id)).limit(1);
    if (!current) appError("SUPPLIER_ORDER_NOT_FOUND");
    if (["supplied", "refunded"].includes(current.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
    appError("SUPPLIER_ORDER_BUSY");
  }
  return processSupplierOrder(database, task.id, runtime);
});

export const onReconcileSupplierOrder = telefuncAction(async (input: unknown) => {
  const { id } = await parseAction(input);
  const { database, db, runtime } = requireAdmin();
  const [task] = await db.select({ id: supplierOrder.id, upstreamOrderId: supplierOrder.upstreamOrderId, state: supplierOrder.state, leaseUntil: supplierOrder.leaseUntil }).from(supplierOrder).where(eq(supplierOrder.id, id)).limit(1);
  if (!task) appError("SUPPLIER_ORDER_NOT_FOUND");
  if (["supplied", "refunded"].includes(task.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
  if (!task.upstreamOrderId) appError("SUPPLIER_UPSTREAM_ORDER_MISSING");
  if (task.leaseUntil && task.leaseUntil.getTime() > Date.now()) appError("SUPPLIER_ORDER_BUSY");
  const now = new Date();
  const updated = await db.update(supplierOrder)
    .set({ nextRetryAt: now, state: "uncertain", updatedAt: now })
    .where(and(eq(supplierOrder.id, task.id), notInArray(supplierOrder.state, ["supplied", "refunded"]), or(isNull(supplierOrder.leaseUntil), lte(supplierOrder.leaseUntil, now))))
    .returning({ id: supplierOrder.id });
  if (!updated.length) {
    const [current] = await db.select({ state: supplierOrder.state }).from(supplierOrder).where(eq(supplierOrder.id, task.id)).limit(1);
    if (!current) appError("SUPPLIER_ORDER_NOT_FOUND");
    if (["supplied", "refunded"].includes(current.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
    appError("SUPPLIER_ORDER_BUSY");
  }
  return processSupplierOrder(database, task.id, runtime);
});

export const onReselectSupplierOrderAccount = telefuncAction(async (input: unknown) => {
  const { id } = await parseAction(input);
  const { database, db } = requireAdmin();
  const [task] = await db.select({ id: supplierOrder.id, state: supplierOrder.state, upstreamOrderId: supplierOrder.upstreamOrderId, leaseUntil: supplierOrder.leaseUntil }).from(supplierOrder).where(eq(supplierOrder.id, id)).limit(1);
  if (!task) appError("SUPPLIER_ORDER_NOT_FOUND");
  if (task.upstreamOrderId) appError("SUPPLIER_ACCOUNT_LOCKED");
  if (task.state === "uncertain") appError("SUPPLIER_REQUEST_UNCERTAIN");
  if (["supplied", "refunded"].includes(task.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
  if (task.leaseUntil && task.leaseUntil.getTime() > Date.now()) appError("SUPPLIER_ORDER_BUSY");
  await releaseSupplierReservation(database, task.id);
  const now = new Date();
  const updated = await db.update(supplierOrder)
    .set({ selectedAccountId: null, selectedCredentialsRevision: null, providerRequestNo: null, quotedUnitCostMinor: null, totalCostMinor: null, nextRetryAt: now, state: "pending", updatedAt: now })
    .where(and(
      eq(supplierOrder.id, task.id),
      isNull(supplierOrder.upstreamOrderId),
      isNull(supplierOrder.reservedCostMinor),
      isNull(supplierOrder.accountLockedAt),
      notInArray(supplierOrder.state, ["supplied", "refunded", "uncertain"]),
      or(isNull(supplierOrder.leaseUntil), lte(supplierOrder.leaseUntil, now)),
    ))
    .returning({ id: supplierOrder.id });
  if (!updated.length) {
    const [current] = await db.select({ state: supplierOrder.state, upstreamOrderId: supplierOrder.upstreamOrderId }).from(supplierOrder).where(eq(supplierOrder.id, task.id)).limit(1);
    if (!current) appError("SUPPLIER_ORDER_NOT_FOUND");
    if (current.upstreamOrderId) appError("SUPPLIER_ACCOUNT_LOCKED");
    if (current.state === "uncertain") appError("SUPPLIER_REQUEST_UNCERTAIN");
    if (["supplied", "refunded"].includes(current.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
    appError("SUPPLIER_ORDER_BUSY");
  }
  return { id: task.id, state: "pending" as const };
});
