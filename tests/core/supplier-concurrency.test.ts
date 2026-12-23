// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, expect, test } from "bun:test";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import type { Database } from "bun:sqlite";
import { provideTelefuncContext } from "telefunc";
import { createDrizzleDb } from "../../database/drizzle";
import { confirmOrderPayment } from "../../server/order/service";
import { onTestSupplierAccount } from "../../server/supplier/admin.telefunc";
import { handleDujiaoSupplierCallback } from "../../server/supplier/callback";
import { assertSupplierSkuOrderable, assertSupplierSkuPublishable } from "../../server/supplier/eligibility";
import { SupplierDomainError } from "../../server/supplier/error";
import { normalizeStoredMinorInteger, parseStoredMinorBigInt } from "../../server/supplier/money";
import {
  completeSupplierOrderFromCallback,
  processPendingSupplierOrders,
  processSupplierOrder,
  releaseSupplierReservation,
} from "../../server/supplier/process";
import { signDujiaoNextRequest } from "../../server/supplier/providers/signatures";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { seedProduct } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  while (databases.length) databases.pop()!.close();
});

type SeedOptions = {
  id?: number;
  orderId?: number;
  orderNo?: string;
  state: string;
  upstreamOrderId?: string | null;
  leaseToken?: string | null;
  leaseUntil?: number | null;
  reservedCostMinor?: string | null;
  accountLockedAt?: number | null;
  totalCostMinor?: string | null;
  lastErrorCode?: string | null;
  nextRetryAt?: number | null;
  credentialsJson?: string;
  skipAccountAndOrder?: boolean;
};

function seed(sqlite: Database, task: SeedOptions) {
  const now = Date.now();
  const id = task.id ?? 1;
  const orderId = task.orderId ?? id;
  const orderNo = task.orderNo ?? `ORDER-${orderId}`;
  if (!task.skipAccountAndOrder) {
    seedProduct(sqlite, {
      productId: 1,
      name: "Supplier product",
      slug: "supplier-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 100,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    sqlite
      .query(
        "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-1', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', '1.3.1-upstream-v1', 'Account', ?, '100', '20', 1, ?, ?)",
      )
      .run(task.credentialsJson ?? "{}", now, now);
    sqlite
      .query(
        "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'dujiao_next', 'https://supplier.example', '1.3.1-upstream-v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '10', '20', 'active', ?, ?)",
      )
      .run(now, now);
  }
  sqlite
    .query(
      "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (?, ?, 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)",
    )
    .run(orderId, orderNo, now, now);
  sqlite
    .query(
      "INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, providerRequestNo, upstreamOrderId, quantity, totalCostMinor, reservedCostMinor, accountLockedAt, leaseToken, leaseUntil, nextRetryAt, lastErrorCode, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (?, ?, 1, 1, 'account-1', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, '{\"upstreamSkuId\":\"sku-1\"}', ?, ?, ?)",
    )
    .run(
      id,
      orderId,
      `request-${id}`,
      task.upstreamOrderId ?? null,
      task.totalCostMinor === undefined ? "10" : task.totalCostMinor,
      task.reservedCostMinor ?? null,
      task.accountLockedAt === undefined ? now : task.accountLockedAt,
      task.leaseToken ?? null,
      task.leaseUntil ?? null,
      task.nextRetryAt ?? null,
      task.lastErrorCode ?? null,
      task.state,
      now,
      now,
    );
}

function reserveBalance(sqlite: Database) {
  return Number(
    (
      sqlite
        .query("SELECT reserveBalanceMinor AS reserve FROM supplierAccount WHERE id = 'account-1'")
        .get() as { reserve: string | number }
    ).reserve,
  );
}

function rawReserveBalance(sqlite: Database, accountId = "account-1") {
  return sqlite
    .query("SELECT reserveBalanceMinor, typeof(reserveBalanceMinor) AS tp FROM supplierAccount WHERE id = ?")
    .get(accountId) as { reserveBalanceMinor: string; tp: string };
}

function rewriteSupplierAccountRealBinds(sql: string, values: unknown[]): string {
  if (!/^UPDATE supplierAccount\b/i.test(sql.trimStart())) return sql;
  let paramIndex = 0;
  let inSingleQuote = false;
  let rewritten = "";
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i]!;
    if (ch === "'") {
      rewritten += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        rewritten += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (!inSingleQuote && ch === "?") {
      const value = values[paramIndex++];
      rewritten += typeof value === "number" ? "CAST(? AS REAL)" : "?";
      continue;
    }
    rewritten += ch;
  }
  return rewritten;
}

function wrapD1WithRealSupplierAccountNumbers(database: D1Database): D1Database {
  const underlying = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const wrapStatement = (sql: string, values: unknown[] = []): D1PreparedStatement => {
    const raw = database.prepare(rewriteSupplierAccountRealBinds(sql, values)).bind(...values);
    const wrapped: D1PreparedStatement = {
      bind(...nextValues: unknown[]) {
        return wrapStatement(sql, nextValues);
      },
      first(...args: unknown[]) {
        return (raw.first as (...innerArgs: unknown[]) => Promise<unknown>)(...args);
      },
      run(...args: unknown[]) {
        return (raw.run as (...innerArgs: unknown[]) => Promise<unknown>)(...args);
      },
      all(...args: unknown[]) {
        return (raw.all as (...innerArgs: unknown[]) => Promise<unknown>)(...args);
      },
      raw(...args: unknown[]) {
        return (raw.raw as (...innerArgs: unknown[]) => Promise<unknown>)(...args);
      },
    } as D1PreparedStatement;
    underlying.set(wrapped, raw);
    return wrapped;
  };
  return {
    prepare(sql: string) {
      return wrapStatement(sql);
    },
    batch(statements: D1PreparedStatement[]) {
      return database.batch(statements.map((statement) => underlying.get(statement) ?? statement));
    },
    exec(sql: string) {
      return database.exec(sql);
    },
    dump() {
      return database.dump();
    },
  } as D1Database;
}

describe("supplier order processing ownership", () => {
  test("concurrent callbacks release the reservation exactly once", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, { state: "processing", reservedCostMinor: "10" });

    const results = await Promise.all([
      completeSupplierOrderFromCallback(context.database, 1, "upstream-1", ["CARD-1"]),
      completeSupplierOrderFromCallback(context.database, 1, "upstream-1", ["CARD-1"]),
    ]);

    expect(reserveBalance(context.sqlite)).toBe(10);
    expect(results.filter((result) => result.status === "supplied")).toHaveLength(2);
    expect(context.sqlite.query("SELECT state, leaseToken FROM supplierOrder WHERE id = 1").get()).toEqual({
      state: "supplied",
      leaseToken: null,
    });
    expect(context.sqlite.query("SELECT COUNT(*) AS count FROM orderDelivery").get()).toEqual({ count: 1 });
  });

  test("a callback takes over an in-flight lease and releases once while preserving totalCostMinor", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      state: "processing",
      reservedCostMinor: "10",
      leaseToken: "worker",
      leaseUntil: Date.now() + 60_000,
    });

    const result = await completeSupplierOrderFromCallback(context.database, 1, "upstream-1", ["CARD-1"]);

    expect(result).toEqual({ status: "supplied", duplicate: false });
    expect(reserveBalance(context.sqlite)).toBe(10);
    expect(
      context.sqlite
        .query("SELECT leaseToken, state, reservedCostMinor, totalCostMinor FROM supplierOrder WHERE id = 1")
        .get(),
    ).toEqual({ leaseToken: null, state: "supplied", reservedCostMinor: null, totalCostMinor: "10" });
  });

  test("does not process a task while another worker holds a live lease", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const leaseUntil = Date.now() + 60_000;
    seed(context.sqlite, {
      state: "processing",
      reservedCostMinor: "10",
      leaseToken: "worker",
      leaseUntil,
    });

    const result = await processSupplierOrder(context.database, 1);

    expect(result).toEqual({ status: "processing" });
    expect(
      context.sqlite
        .query("SELECT state, leaseToken, reservedCostMinor FROM supplierOrder WHERE id = 1")
        .get(),
    ).toEqual({ state: "processing", leaseToken: "worker", reservedCostMinor: "10" });
    expect(reserveBalance(context.sqlite)).toBe(20);
  });

  test("reclaims a task whose lease has expired", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      state: "uncertain",
      leaseToken: "dead-worker",
      leaseUntil: Date.now() - 60_000,
    });

    const result = await processSupplierOrder(context.database, 1);

    expect(result).toEqual({ status: "uncertain", errorCode: "supplier_request_uncertain" });
    expect(context.sqlite.query("SELECT state, leaseToken FROM supplierOrder WHERE id = 1").get()).toEqual({
      state: "uncertain",
      leaseToken: null,
    });
  });

  test("admin reservation release runs at most once", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, { state: "pending", reservedCostMinor: "10" });

    expect(await releaseSupplierReservation(context.database, 1)).toBe(true);
    expect(reserveBalance(context.sqlite)).toBe(10);
    expect(
      context.sqlite
        .query("SELECT selectedAccountId, reservedCostMinor, accountLockedAt FROM supplierOrder WHERE id = 1")
        .get(),
    ).toEqual({ selectedAccountId: null, reservedCostMinor: null, accountLockedAt: null });

    expect(await releaseSupplierReservation(context.database, 1)).toBe(false);
    expect(reserveBalance(context.sqlite)).toBe(10);
  });

  test("a failed task held by a live lease reports processing instead of failed", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      state: "failed",
      leaseToken: "worker",
      leaseUntil: Date.now() + 60_000,
      lastErrorCode: "supplier_network_error",
    });

    const result = await processSupplierOrder(context.database, 1);

    expect(result).toEqual({ status: "processing" });
    expect(reserveBalance(context.sqlite)).toBe(20);
  });

  test("releaseSupplierReservation refuses to detach tasks with upstreamOrderId or uncertain/supplied state", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      id: 1,
      orderId: 1,
      state: "processing",
      upstreamOrderId: "upstream-1",
      reservedCostMinor: "10",
    });
    seed(context.sqlite, {
      id: 2,
      orderId: 2,
      state: "uncertain",
      reservedCostMinor: "10",
      skipAccountAndOrder: true,
    });
    seed(context.sqlite, {
      id: 3,
      orderId: 3,
      state: "supplied",
      reservedCostMinor: "10",
      skipAccountAndOrder: true,
    });

    expect(await releaseSupplierReservation(context.database, 1)).toBe(false);
    expect(await releaseSupplierReservation(context.database, 2)).toBe(false);
    expect(await releaseSupplierReservation(context.database, 3)).toBe(false);
    expect(reserveBalance(context.sqlite)).toBe(20);
  });

  test("processPendingSupplierOrders skips tasks with active live leases", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      id: 1,
      orderId: 1,
      state: "pending",
      leaseToken: "worker",
      leaseUntil: Date.now() + 60_000,
    });
    seed(context.sqlite, {
      id: 2,
      orderId: 2,
      state: "uncertain",
      lastErrorCode: "supplier_request_uncertain",
      skipAccountAndOrder: true,
    });

    const summary = await processPendingSupplierOrders(context.database, {}, 1);

    expect(summary).toEqual({ attempted: 1, supplied: 0, failed: 0 });
    expect(context.sqlite.query("SELECT leaseToken FROM supplierOrder WHERE id = 1").get()).toEqual({
      leaseToken: "worker",
    });
  });

  test("reconcile completion on a released reservation preserves totalCostMinor and does not double-decrement reserveBalanceMinor", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      state: "uncertain",
      upstreamOrderId: "1001",
      reservedCostMinor: null,
      accountLockedAt: null,
      totalCostMinor: "10",
      credentialsJson: JSON.stringify({ apiKey: "key", apiSecret: "secret" }),
    });
    globalThis.fetch = (async () =>
      Response.json({
        ok: true,
        order_id: 1001,
        status: "delivered",
        fulfillment: { status: "delivered", payload: "CARD-RECONCILED" },
      })) as unknown as typeof fetch;

    const result = await processSupplierOrder(context.database, 1);

    expect(result).toEqual({ status: "supplied" });
    expect(reserveBalance(context.sqlite)).toBe(20);
    expect(
      context.sqlite
        .query("SELECT state, totalCostMinor, reservedCostMinor, accountLockedAt FROM supplierOrder WHERE id = 1")
        .get(),
    ).toEqual({ state: "supplied", totalCostMinor: "10", reservedCostMinor: null, accountLockedAt: null });
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 1").get()).toEqual({
      deliveryStatus: "DELIVERED",
    });
  });

  test("callback on a refunded task rejects and inserts no delivery", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, { state: "refunded", reservedCostMinor: null, accountLockedAt: null });

    await expect(completeSupplierOrderFromCallback(context.database, 1, "upstream-1", ["CARD-1"])).rejects.toThrow(
      "supplier_order_callback_state_invalid",
    );
    expect(context.sqlite.query("SELECT COUNT(*) AS count FROM orderDelivery").get()).toEqual({ count: 0 });
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 1").get()).toEqual({
      deliveryStatus: "NOT_DELIVERED",
    });
  });

  test("processes live SKU stock and active status even when local binding metadata is stale", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      state: "pending",
      reservedCostMinor: null,
      accountLockedAt: null,
      credentialsJson: JSON.stringify({ apiKey: "key", apiSecret: "secret" }),
    });
    context.sqlite.query("UPDATE supplierBinding SET upstreamProductId = '10', upstreamSkuId = '1', stockQuantity = 0, remoteStatus = 'inactive' WHERE id = 1").run();
    context.sqlite.query("UPDATE supplierOrder SET bindingSnapshotJson = '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}' WHERE id = 1").run();

    globalThis.fetch = (async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/ping")) return Response.json({ ok: true, site_name: "Upstream", balance: "100.00", currency: "CNY" });
      if (path.endsWith("/products/10")) {
        return Response.json({
          ok: true,
          product: {
            id: 10,
            title: { "zh-CN": "Supplier product" },
            description: null,
            images: [],
            tags: [],
            category_id: 0,
            is_active: true,
            skus: [{ id: 1, sku_code: "SKU", spec_values: null, price_amount: "0.10", member_price: null, stock_quantity: 5, is_active: true }],
          },
        });
      }
      if (path.endsWith("/orders")) return Response.json({ ok: true, order_id: 2001, status: "paid", currency: "CNY" });
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    const result = await processSupplierOrder(context.database, 1);
    expect(result).toEqual({ status: "processing" });
    expect(context.sqlite.query("SELECT state, upstreamOrderId FROM supplierOrder WHERE id = 1").get()).toEqual({
      state: "processing",
      upstreamOrderId: "2001",
    });
  });

  test("processPendingSupplierOrders recovers expired submitting tasks safely", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    seed(context.sqlite, {
      id: 1,
      orderId: 1,
      state: "submitting",
      upstreamOrderId: null,
      leaseToken: "dead-1",
      leaseUntil: now - 10_000,
      reservedCostMinor: "10",
      credentialsJson: JSON.stringify({ apiKey: "key", apiSecret: "secret" }),
    });
    seed(context.sqlite, {
      id: 2,
      orderId: 2,
      state: "submitting",
      upstreamOrderId: "3001",
      leaseToken: "dead-2",
      leaseUntil: now - 10_000,
      reservedCostMinor: "10",
      skipAccountAndOrder: true,
    });
    seed(context.sqlite, {
      id: 3,
      orderId: 3,
      state: "submitting",
      upstreamOrderId: null,
      leaseToken: "live-3",
      leaseUntil: now + 60_000,
      reservedCostMinor: "10",
      skipAccountAndOrder: true,
    });

    const paths: string[] = [];
    globalThis.fetch = (async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(`${request.method} ${path}`);
      if (request.method === "GET" && path.endsWith("/orders/3001")) {
        return Response.json({
          ok: true,
          order_id: 3001,
          status: "delivered",
          fulfillment: { status: "delivered", payload: "CARD-3001" },
        });
      }
      throw new Error(`unexpected request: ${request.method} ${path}`);
    }) as unknown as typeof fetch;

    const summary = await processPendingSupplierOrders(context.database, {}, 10);
    expect(summary).toEqual({ attempted: 2, supplied: 1, failed: 0 });
    expect(paths).toEqual(["GET /api/v1/upstream/orders/3001"]);
    expect(context.sqlite.query("SELECT state, lastErrorCode, leaseToken, reservedCostMinor FROM supplierOrder WHERE id = 1").get()).toEqual({
      state: "uncertain",
      lastErrorCode: "supplier_submit_lease_expired",
      leaseToken: null,
      reservedCostMinor: "10",
    });
    expect(context.sqlite.query("SELECT state, upstreamOrderId FROM supplierOrder WHERE id = 2").get()).toEqual({
      state: "supplied",
      upstreamOrderId: "3001",
    });
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 2").get()).toEqual({
      deliveryStatus: "DELIVERED",
    });
    expect(context.sqlite.query("SELECT state, leaseToken FROM supplierOrder WHERE id = 3").get()).toEqual({
      state: "submitting",
      leaseToken: "live-3",
    });
  });

  test("confirmOrderPayment marks paid supplier orders PAID even when supplier account is disabled", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    seedProduct(context.sqlite, {
      productId: 1,
      name: "Supplier product",
      slug: "supplier-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 1000,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-disabled', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', '1.3.1-upstream-v1', 'Account', '{}', '1000', '0', 0, ?, ?)",
    ).run(now, now);
    context.sqlite.query(
      "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'dujiao_next', 'https://supplier.example', 'dujiao_next_v1', '10', '1', 'Supplier product', 'SKU', '100', '200', 'active', ?, ?)",
    ).run(now, now);
    context.sqlite.query(
      "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-PAID-1', 1, 1, 'Supplier product', 'SKU', 1000, 1, 1000, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)",
    ).run(now, now);

    const outcome = await confirmOrderPayment(context.database, 1);
    expect(outcome).toEqual({ outcome: "DELIVERY_FAILED", deliveryError: "supplier_account_unavailable" });
    expect(context.sqlite.query("SELECT status, paymentStatus FROM `order` WHERE id = 1").get()).toEqual({
      status: "PAID",
      paymentStatus: "PAID",
    });
    expect(context.sqlite.query("SELECT state, currency FROM supplierOrder WHERE orderId = 1").get()).toEqual({
      state: "failed",
      currency: "CNY",
    });
  });

  test("handleDujiaoSupplierCallback accepts 180s timestamp skew and legacy protocolVersion", async () => {
    const context = createTestDatabase();
    databases.push(context);
    seed(context.sqlite, {
      state: "processing",
      upstreamOrderId: "4001",
      reservedCostMinor: "10",
      credentialsJson: JSON.stringify({ apiKey: "key-1", apiSecret: "secret-1" }),
    });

    const now = Date.now();
    const timestamp = String(Math.floor(now / 1000) - 180);
    const body = JSON.stringify({
      event: "order.delivered",
      order_id: 4001,
      downstream_order_no: "request-1",
      status: "completed",
      fulfillment: { status: "delivered", payload: "CARD-SKEW" },
    });
    const signature = signDujiaoNextRequest({
      method: "POST",
      path: "/api/v1/upstream/callback",
      timestamp,
      rawBody: body,
      apiSecret: "secret-1",
    });

    const response = await handleDujiaoSupplierCallback(
      context.database,
      "account-1",
      new Request("https://shop.example/api/suppliers/dujiao-next/callback/account-1", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Dujiao-Next-Timestamp": timestamp,
          "Dujiao-Next-Api-Key": "key-1",
          "Dujiao-Next-Signature": signature,
        },
        body,
      }),
      now,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, message: "received" });
    expect(context.sqlite.query("SELECT state FROM supplierOrder WHERE id = 1").get()).toEqual({ state: "supplied" });
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 1").get()).toEqual({ deliveryStatus: "DELIVERED" });
  });

  test("normalizeStoredMinorInteger and parseStoredMinorBigInt accept integer-valued .0 strings and reject invalid values", () => {
    expect(normalizeStoredMinorInteger("0")).toBe("0");
    expect(normalizeStoredMinorInteger("1890")).toBe("1890");
    expect(normalizeStoredMinorInteger("1890.0")).toBe("1890");
    expect(normalizeStoredMinorInteger(" 0.00 ")).toBe("0");
    expect(parseStoredMinorBigInt("0")).toBe(0n);
    expect(parseStoredMinorBigInt("1890")).toBe(1890n);
    expect(parseStoredMinorBigInt("1890.0")).toBe(1890n);
    expect(parseStoredMinorBigInt(" 0.00 ")).toBe(0n);

    for (const invalid of ["1890.5", "-1", "", "abc"]) {
      let caught: unknown;
      try {
        normalizeStoredMinorInteger(invalid);
      } catch (cause) {
        caught = cause;
      }
      expect(caught).toBeInstanceOf(SupplierDomainError);
      expect((caught as SupplierDomainError).code).toBe("invalid_supplier_money");

      let caughtBigInt: unknown;
      try {
        parseStoredMinorBigInt(invalid);
      } catch (cause) {
        caughtBigInt = cause;
      }
      expect(caughtBigInt).toBeInstanceOf(SupplierDomainError);
      expect((caughtBigInt as SupplierDomainError).code).toBe("invalid_supplier_money");
    }
  });

  test("reserve and release keep reserveBalanceMinor as integer text under D1 REAL number binding", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const wrappedDb = wrapD1WithRealSupplierAccountNumbers(context.database);
    const now = Date.now();
    seedProduct(context.sqlite, {
      productId: 1,
      name: "Supplier product",
      slug: "supplier-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 2500,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-1', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', 'dujiao_next_v1', 'Account', ?, '10000', '0', 1, ?, ?)",
    ).run(JSON.stringify({ apiKey: "key", apiSecret: "secret" }), now, now);
    context.sqlite.query(
      "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, stockQuantity, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'dujiao_next', 'https://supplier.example', 'dujiao_next_v1', '10', '1', 'Supplier product', 'SKU', '1890', '2000', 5, 'active', ?, ?)",
    ).run(now, now);
    for (const id of [1, 2]) {
      context.sqlite.query(
        "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (?, ?, 1, 1, 'Supplier product', 'SKU', 2500, 1, 2500, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)",
      ).run(id, `ORDER-REAL-${id}`, now, now);
      context.sqlite.query(
        "INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, quantity, reservedCostMinor, accountLockedAt, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (?, ?, 1, 1, NULL, 1, NULL, NULL, '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}', 'pending', ?, ?)",
      ).run(id, id, now, now);
    }

    let orderSeq = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/ping")) return Response.json({ ok: true, site_name: "Upstream", balance: "100.00", currency: "CNY" });
      if (path.endsWith("/products/10")) {
        return Response.json({
          ok: true,
          product: {
            id: 10,
            title: { "zh-CN": "Supplier product" },
            description: null,
            images: [],
            tags: [],
            category_id: 0,
            is_active: true,
            skus: [{ id: 1, sku_code: "SKU", spec_values: null, price_amount: "18.90", member_price: null, stock_quantity: 5, is_active: true }],
          },
        });
      }
      if (path.endsWith("/orders")) {
        orderSeq += 1;
        return Response.json({ ok: true, order_id: 2000 + orderSeq, status: "paid", currency: "CNY" });
      }
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    expect(await processSupplierOrder(wrappedDb, 1)).toEqual({ status: "processing" });
    expect(rawReserveBalance(context.sqlite)).toEqual({ reserveBalanceMinor: "1890", tp: "text" });

    expect(await processSupplierOrder(wrappedDb, 2)).toEqual({ status: "processing" });
    expect(rawReserveBalance(context.sqlite)).toEqual({ reserveBalanceMinor: "3780", tp: "text" });

    expect(await completeSupplierOrderFromCallback(wrappedDb, 1, "2001", ["CARD-1"])).toEqual({ status: "supplied", duplicate: false });
    expect(rawReserveBalance(context.sqlite)).toEqual({ reserveBalanceMinor: "1890", tp: "text" });

    expect(await completeSupplierOrderFromCallback(wrappedDb, 2, "2002", ["CARD-2"])).toEqual({ status: "supplied", duplicate: false });
    expect(rawReserveBalance(context.sqlite)).toEqual({ reserveBalanceMinor: "0", tp: "text" });
  });

  test("legacy 1890.0 reserveBalanceMinor is parsed accurately in checks and self-healed on write", async () => {
    const acgContext = createTestDatabase();
    databases.push(acgContext);
    const now = Date.now();
    seedProduct(acgContext.sqlite, {
      productId: 1,
      name: "ACG product",
      slug: "acg-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 500,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    acgContext.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-1', 'acg', 'https://supplier.example', 'https://supplier.example', 'acg_v3.1.2_plus', 'Account', ?, '2000', '1890.0', 1, ?, ?)",
    ).run(JSON.stringify({ apiId: "api-id", appKey: "app-key" }), now, now);
    acgContext.sqlite.query(
      "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, stockQuantity, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'acg', 'https://supplier.example', 'acg_v3.1.2_plus', 'sku-acg', 'sku-acg', 'ACG product', 'SKU', '200', '300', 5, 'active', ?, ?)",
    ).run(now, now);

    let acgBalance = "20.00";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      const data = path.endsWith("/authentication/connect")
        ? { username: "ACG", balance: acgBalance }
        : path.endsWith("/commodity/item")
          ? { code: "sku-acg", name: "ACG SKU", price: "2.00", user_price: "2.00", factory_price: "2.00", stock: 5, status: 1 }
          : path.endsWith("/commodity/valuation")
            ? { price: "2.00" }
            : { stock: 5 };
      return Response.json({ code: 200, data });
    }) as unknown as typeof fetch;

    expect(await captureRejectionCode(() => assertSupplierSkuOrderable(acgContext.database, 1, 1))).toBe("SUPPLIER_BALANCE_INSUFFICIENT");
    expect(await captureRejectionCode(() => assertSupplierSkuPublishable(createDrizzleDb(acgContext.database), 1, 1))).toBe("SUPPLIER_BALANCE_INSUFFICIENT");

    acgBalance = "100.00";
    await expect(assertSupplierSkuOrderable(acgContext.database, 1, 1)).resolves.toMatchObject({ binding: { id: 1 }, account: { id: "account-1" } });
    await expect(assertSupplierSkuPublishable(createDrizzleDb(acgContext.database), 1, 1)).resolves.toMatchObject({ binding: { id: 1 }, account: { id: "account-1" } });

    const dujiaoContext = createTestDatabase();
    databases.push(dujiaoContext);
    const wrappedDb = wrapD1WithRealSupplierAccountNumbers(dujiaoContext.database);
    seedProduct(dujiaoContext.sqlite, {
      productId: 1,
      name: "Supplier product",
      slug: "supplier-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 500,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    dujiaoContext.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-1', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', 'dujiao_next_v1', 'Account', ?, '10000', '1890.0', 1, ?, ?)",
    ).run(JSON.stringify({ apiKey: "key", apiSecret: "secret" }), now, now);
    dujiaoContext.sqlite.query(
      "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, stockQuantity, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'dujiao_next', 'https://supplier.example', 'dujiao_next_v1', '10', '1', 'Supplier product', 'SKU', '100', '200', 5, 'active', ?, ?)",
    ).run(now, now);
    dujiaoContext.sqlite.query(
      "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-HEAL-1', 1, 1, 'Supplier product', 'SKU', 500, 1, 500, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)",
    ).run(now, now);
    dujiaoContext.sqlite.query(
      "INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, quantity, reservedCostMinor, accountLockedAt, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, NULL, 1, NULL, NULL, '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}', 'pending', ?, ?)",
    ).run(now, now);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/ping")) return Response.json({ ok: true, site_name: "Upstream", balance: "100.00", currency: "CNY" });
      if (path.endsWith("/products/10")) {
        return Response.json({
          ok: true,
          product: {
            id: 10,
            title: { "zh-CN": "Supplier product" },
            description: null,
            images: [],
            tags: [],
            category_id: 0,
            is_active: true,
            skus: [{ id: 1, sku_code: "SKU", spec_values: null, price_amount: "1.00", member_price: null, stock_quantity: 5, is_active: true }],
          },
        });
      }
      if (path.endsWith("/orders")) return Response.json({ ok: true, order_id: 3001, status: "paid", currency: "CNY" });
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    expect(await processSupplierOrder(wrappedDb, 1)).toEqual({ status: "processing" });
    expect(rawReserveBalance(dujiaoContext.sqlite)).toEqual({ reserveBalanceMinor: "1990", tp: "text" });
  });

  test("onTestSupplierAccount atomically heals integer .0 reserveBalanceMinor without clobbering concurrent updates or non-integer values", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    const creds = JSON.stringify({ apiKey: "key", apiSecret: "secret" });
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-1', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', 'dujiao_next_v1', 'Account 1', ?, '0', '1890.0', 1, ?, ?)",
    ).run(creds, now, now);
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-2', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', 'dujiao_next_v1', 'Account 2', ?, '0', '0', 1, ?, ?)",
    ).run(creds, now, now);
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-3', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', 'dujiao_next_v1', 'Account 3', ?, '0', '1890.5', 1, ?, ?)",
    ).run(creds, now, now);

    provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });

    let mutateDuringPing = false;
    globalThis.fetch = (async () => {
      if (mutateDuringPing) {
        context.sqlite.query("UPDATE supplierAccount SET reserveBalanceMinor = '500' WHERE id = 'account-2'").run();
      }
      return Response.json({ ok: true, site_name: "Upstream", balance: "100.00", currency: "CNY" });
    }) as unknown as typeof fetch;

    await onTestSupplierAccount({ id: "account-1" });
    expect(context.sqlite.query("SELECT balanceMinor, reserveBalanceMinor FROM supplierAccount WHERE id = 'account-1'").get()).toEqual({
      balanceMinor: "10000",
      reserveBalanceMinor: "1890",
    });

    mutateDuringPing = true;
    await onTestSupplierAccount({ id: "account-2" });
    expect(rawReserveBalance(context.sqlite, "account-2")).toEqual({
      reserveBalanceMinor: "500",
      tp: "text",
    });

    mutateDuringPing = false;
    await onTestSupplierAccount({ id: "account-3" });
    expect(rawReserveBalance(context.sqlite, "account-3")).toEqual({
      reserveBalanceMinor: "1890.5",
      tp: "text",
    });
  });

  test("confirmOrderPayment schedules paid supplier fulfillment in background while keeping zero-amount orders synchronous", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    seedProduct(context.sqlite, {
      productId: 1,
      name: "Supplier product",
      slug: "supplier-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 500,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, balanceSyncedAt, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-1', 'acg', 'https://supplier.example', 'https://supplier.example', 'acg_v3.1.2_plus', 'ACG', ?, '10000', ?, '0', 1, ?, ?)",
    ).run(JSON.stringify({ apiId: "api-id", appKey: "app-key" }), now, now, now);
    context.sqlite.query(
      "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, stockQuantity, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'acg', 'https://supplier.example', 'acg_v3.1.2_plus', 'CODE1', 'CODE1', 'Supplier product', 'SKU', '100', '200', 5, 'active', ?, ?)",
    ).run(now, now);
    context.sqlite.query(
      "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-BG-1', 1, 1, 'Supplier product', 'SKU', 500, 1, 500, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)",
    ).run(now, now);

    let releaseUpstream!: () => void;
    const upstreamGate = new Promise<void>((resolve) => { releaseUpstream = resolve; });
    let tradeCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/commodity/item")) return Response.json({ code: 200, data: { code: "CODE1", name: "ACG SKU", price: "1.00", user_price: "1.00", stock: 5, status: 1, delivery_way: 1 } });
      if (path.endsWith("/commodity/stock")) return Response.json({ code: 200, data: { stock: 5 } });
      if (path.endsWith("/commodity/valuation")) return Response.json({ code: 200, data: { price: "1.00" } });
      if (path.endsWith("/commodity/trade")) {
        tradeCalls += 1;
        await upstreamGate;
        return Response.json({ code: 200, data: { tradeNo: "T-BG-1", secret: "CARD-BG-1", delivery_status: 1 } });
      }
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    const scheduled: Promise<unknown>[] = [];
    const first = await confirmOrderPayment(context.database, 1, { scheduleBackground: (promise) => scheduled.push(promise) });
    expect(first).toEqual({ outcome: "DELIVERY_PENDING" });
    expect(scheduled).toHaveLength(1);
    expect(context.sqlite.query("SELECT status, paymentStatus, deliveryStatus FROM `order` WHERE id = 1").get()).toEqual({
      status: "PAID",
      paymentStatus: "PAID",
      deliveryStatus: "NOT_DELIVERED",
    });

    // Duplicate callback while first background task is in flight returns ALREADY_PAID without a second trade call.
    const dup = await confirmOrderPayment(context.database, 1, { scheduleBackground: (promise) => scheduled.push(promise) });
    expect(dup).toEqual({ outcome: "ALREADY_PAID" });

    releaseUpstream();
    await Promise.all(scheduled);
    expect(tradeCalls).toBe(1);
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 1").get()).toEqual({ deliveryStatus: "DELIVERED" });
    expect(context.sqlite.query("SELECT state, providerRequestNo FROM supplierOrder WHERE orderId = 1").get()).toEqual({
      state: "supplied",
      providerRequestNo: "cffk1o1",
    });

    // Zero-amount supplier order still executes synchronously and rolls back on failure even when scheduleBackground is supplied.
    context.sqlite.query(
      "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (2, 'ORDER-ZERO-1', 1, 1, 'Supplier product', 'SKU', 0, 1, 0, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)",
    ).run(now, now);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/commodity/item")) return Response.json({ code: 200, data: { code: "CODE1", name: "ACG SKU", price: "1.00", user_price: "1.00", stock: 0, status: 1, delivery_way: 1 } });
      if (path.endsWith("/commodity/stock")) return Response.json({ code: 200, data: { stock: 0 } });
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    const zeroScheduled: Promise<unknown>[] = [];
    const zeroResult = await confirmOrderPayment(context.database, 2, { scheduleBackground: (promise) => zeroScheduled.push(promise) });
    expect(zeroScheduled).toHaveLength(0);
    expect(zeroResult).toEqual({ outcome: "DELIVERY_FAILED", deliveryError: "supplier_stock_insufficient" });
    expect(context.sqlite.query("SELECT status, paymentStatus FROM `order` WHERE id = 2").get()).toEqual({
      status: "PENDING",
      paymentStatus: "UNPAID",
    });
    expect(context.sqlite.query("SELECT COUNT(*) AS count FROM supplierOrder WHERE orderId = 2").get()).toEqual({ count: 0 });
  });

  test("single-account supplier with stale accountLockedAt releases reservation and re-selects the sole account", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    seed(context.sqlite, {
      state: "failed",
      upstreamOrderId: null,
      reservedCostMinor: "10",
      accountLockedAt: now - 60_000,
      totalCostMinor: "10",
      credentialsJson: JSON.stringify({ apiKey: "key", apiSecret: "secret" }),
    });
    context.sqlite.query("UPDATE supplierAccount SET balanceMinor = '1000', reserveBalanceMinor = '10', balanceSyncedAt = ? WHERE id = 'account-1'").run(now);
    context.sqlite.query("UPDATE supplierBinding SET upstreamProductId = '10', upstreamSkuId = '1', stockQuantity = 5 WHERE id = 1").run();
    context.sqlite.query("UPDATE supplierOrder SET bindingSnapshotJson = '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}' WHERE id = 1").run();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/products/10")) {
        return Response.json({
          ok: true,
          product: {
            id: 10,
            title: { "zh-CN": "Supplier product" },
            description: null,
            images: [],
            tags: [],
            category_id: 0,
            is_active: true,
            skus: [{ id: 1, sku_code: "SKU", spec_values: null, price_amount: "0.10", member_price: null, stock_quantity: 5, is_active: true }],
          },
        });
      }
      if (path.endsWith("/orders")) return Response.json({ ok: true, order_id: 5001, status: "paid", currency: "CNY" });
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    const before = Date.now();
    const result = await processSupplierOrder(context.database, 1);
    expect(result).toEqual({ status: "processing" });
    expect(reserveBalance(context.sqlite)).toBe(10);
    const task = context.sqlite.query("SELECT state, selectedAccountId, upstreamOrderId, reservedCostMinor, nextRetryAt FROM supplierOrder WHERE id = 1").get() as {
      state: string;
      selectedAccountId: string;
      upstreamOrderId: string;
      reservedCostMinor: string;
      nextRetryAt: number;
    };
    expect(task.state).toBe("processing");
    expect(task.selectedAccountId).toBe("account-1");
    expect(task.upstreamOrderId).toBe("5001");
    expect(task.reservedCostMinor).toBe("10");
    expect(task.nextRetryAt - before).toBeLessThan(60_000);
  });

  test("multi-account supplier releases stale reservation on account A and prefers account B", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    const creds = JSON.stringify({ apiKey: "key", apiSecret: "secret" });
    seed(context.sqlite, {
      state: "failed",
      upstreamOrderId: null,
      reservedCostMinor: "10",
      accountLockedAt: now - 60_000,
      totalCostMinor: "10",
      credentialsJson: creds,
    });
    context.sqlite.query("UPDATE supplierAccount SET balanceMinor = '1000', reserveBalanceMinor = '10', balanceSyncedAt = ? WHERE id = 'account-1'").run(now);
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, balanceSyncedAt, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-2', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', 'dujiao_next_v1', 'Account 2', ?, '1000', ?, '0', 1, ?, ?)",
    ).run(creds, now, now, now);
    context.sqlite.query("UPDATE supplierBinding SET upstreamProductId = '10', upstreamSkuId = '1', stockQuantity = 5 WHERE id = 1").run();
    context.sqlite.query("UPDATE supplierOrder SET bindingSnapshotJson = '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}' WHERE id = 1").run();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/products/10")) {
        return Response.json({
          ok: true,
          product: {
            id: 10,
            title: { "zh-CN": "Supplier product" },
            description: null,
            images: [],
            tags: [],
            category_id: 0,
            is_active: true,
            skus: [{ id: 1, sku_code: "SKU", spec_values: null, price_amount: "0.10", member_price: null, stock_quantity: 5, is_active: true }],
          },
        });
      }
      if (path.endsWith("/orders")) return Response.json({ ok: true, order_id: 5002, status: "paid", currency: "CNY" });
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    expect(await processSupplierOrder(context.database, 1)).toEqual({ status: "processing" });
    expect(rawReserveBalance(context.sqlite, "account-1").reserveBalanceMinor).toBe("0");
    expect(rawReserveBalance(context.sqlite, "account-2").reserveBalanceMinor).toBe("10");
    expect(context.sqlite.query("SELECT selectedAccountId, upstreamOrderId FROM supplierOrder WHERE id = 1").get()).toEqual({
      selectedAccountId: "account-2",
      upstreamOrderId: "5002",
    });
  });

  test("dujiao_next HTTP 502 on submitOrder moves to uncertain without releasing selection and callback still fulfills; HTTP 400 fails retryably", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    const creds = JSON.stringify({ apiKey: "key-1", apiSecret: "secret-1" });
    seed(context.sqlite, {
      id: 1,
      orderId: 1,
      state: "pending",
      upstreamOrderId: null,
      reservedCostMinor: null,
      accountLockedAt: null,
      credentialsJson: creds,
    });
    seed(context.sqlite, {
      id: 2,
      orderId: 2,
      state: "pending",
      upstreamOrderId: null,
      reservedCostMinor: null,
      accountLockedAt: null,
      skipAccountAndOrder: true,
    });
    context.sqlite.query("UPDATE supplierAccount SET balanceMinor = '1000', reserveBalanceMinor = '0', balanceSyncedAt = ? WHERE id = 'account-1'").run(now);
    context.sqlite.query("UPDATE supplierBinding SET upstreamProductId = '10', upstreamSkuId = '1', stockQuantity = 5 WHERE id = 1").run();
    context.sqlite.query("UPDATE supplierOrder SET selectedAccountId = NULL, providerRequestNo = NULL, bindingSnapshotJson = '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}' WHERE id IN (1, 2)").run();

    let orderStatus = 502;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/products/10")) {
        return Response.json({
          ok: true,
          product: {
            id: 10,
            title: { "zh-CN": "Supplier product" },
            description: null,
            images: [],
            tags: [],
            category_id: 0,
            is_active: true,
            skus: [{ id: 1, sku_code: "SKU", spec_values: null, price_amount: "0.10", member_price: null, stock_quantity: 5, is_active: true }],
          },
        });
      }
      if (path.endsWith("/orders")) {
        if (orderStatus === 502) return Response.json({ msg: "bad gateway" }, { status: 502 });
        return Response.json({ error_code: "insufficient_stock", error_message: "out of stock" }, { status: 400 });
      }
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    expect(await processSupplierOrder(context.database, 1)).toEqual({ status: "uncertain", errorCode: "supplier_status_502" });
    const uncertainRow = context.sqlite.query("SELECT state, selectedAccountId, providerRequestNo, reservedCostMinor, nextRetryAt FROM supplierOrder WHERE id = 1").get() as {
      state: string;
      selectedAccountId: string;
      providerRequestNo: string;
      reservedCostMinor: string;
      nextRetryAt: number | null;
    };
    expect(uncertainRow.state).toBe("uncertain");
    expect(uncertainRow.selectedAccountId).toBe("account-1");
    expect(uncertainRow.providerRequestNo).toBe("cffk1o1");
    expect(uncertainRow.reservedCostMinor).toBe("10");
    expect(uncertainRow.nextRetryAt).not.toBeNull();
    expect(rawReserveBalance(context.sqlite).reserveBalanceMinor).toBe("10");

    // Late callback from Dujiao Next still matches the preserved requestNo and fulfills once.
    const timestamp = String(Math.floor(now / 1000));
    const body = JSON.stringify({
      event: "order.delivered",
      order_id: 7777,
      downstream_order_no: "cffk1o1",
      status: "completed",
      fulfillment: { status: "delivered", payload: "CARD-LATE-CB" },
    });
    const signature = signDujiaoNextRequest({ method: "POST", path: "/api/v1/upstream/callback", timestamp, rawBody: body, apiSecret: "secret-1" });
    const response = await handleDujiaoSupplierCallback(
      context.database,
      "account-1",
      new Request("https://shop.example/api/suppliers/dujiao-next/callback/account-1", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Dujiao-Next-Timestamp": timestamp,
          "Dujiao-Next-Api-Key": "key-1",
          "Dujiao-Next-Signature": signature,
        },
        body,
      }),
      now,
    );
    expect(response.status).toBe(200);
    expect(context.sqlite.query("SELECT state, reservedCostMinor FROM supplierOrder WHERE id = 1").get()).toEqual({ state: "supplied", reservedCostMinor: null });
    expect(rawReserveBalance(context.sqlite).reserveBalanceMinor).toBe("0");

    // HTTP 400 rejection releases reservation, clears selection, and schedules a retry.
    orderStatus = 400;
    expect(await processSupplierOrder(context.database, 2)).toEqual({ status: "failed", errorCode: "insufficient_stock" });
    const failed = context.sqlite.query("SELECT state, selectedAccountId, providerRequestNo, reservedCostMinor, nextRetryAt FROM supplierOrder WHERE id = 2").get() as {
      state: string;
      selectedAccountId: string | null;
      providerRequestNo: string | null;
      reservedCostMinor: string | null;
      nextRetryAt: number | null;
    };
    expect(failed.state).toBe("failed");
    expect(failed.selectedAccountId).toBeNull();
    expect(failed.providerRequestNo).toBeNull();
    expect(failed.reservedCostMinor).toBeNull();
    expect(failed.nextRetryAt).not.toBeNull();
    expect(rawReserveBalance(context.sqlite).reserveBalanceMinor).toBe("0");
  });

  test("ACG timeout enters uncertain with auto-recovery via queryByRequestNo for found, not_found, and unsupported", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    seedProduct(context.sqlite, {
      productId: 1,
      name: "ACG product",
      slug: "acg-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 500,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, balanceSyncedAt, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-acg', 'acg', 'https://supplier.example', 'https://supplier.example', 'acg_v3.1.2_plus', 'ACG', ?, '10000', ?, '0', 1, ?, ?)",
    ).run(JSON.stringify({ apiId: "api-id", appKey: "app-key" }), now, now, now);
    context.sqlite.query(
      "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, stockQuantity, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'acg', 'https://supplier.example', 'acg_v3.1.2_plus', 'CODE1', 'CODE1', 'ACG product', 'SKU', '100', '200', 5, 'active', ?, ?)",
    ).run(now, now);
    for (const id of [1, 2, 3, 4]) {
      context.sqlite.query(
        "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (?, ?, 1, 1, 'ACG product', 'SKU', 500, 1, 500, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)",
      ).run(id, `ORDER-ACG-${id}`, now, now);
      context.sqlite.query(
        "INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, quantity, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (?, ?, 1, 1, 1, '{\"upstreamProductId\":\"CODE1\",\"upstreamSkuId\":\"CODE1\"}', 'pending', ?, ?)",
      ).run(id, id, now, now);
    }

    let lookupMode: "found" | "not_found" | "unsupported" = "found";
    let tradeBehavior: "timeout" | "duplicate" | "success" = "timeout";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/commodity/item")) return Response.json({ code: 200, data: { code: "CODE1", name: "ACG SKU", price: "1.00", user_price: "1.00", stock: 5, status: 1, delivery_way: 1 } });
      if (path.endsWith("/commodity/stock")) return Response.json({ code: 200, data: { stock: 5 } });
      if (path.endsWith("/commodity/valuation")) return Response.json({ code: 200, data: { price: "1.00" } });
      if (path.endsWith("/commodity/trade")) {
        if (tradeBehavior === "timeout") throw new Error("network timeout");
        if (tradeBehavior === "duplicate") return Response.json({ code: 0, msg: "The request ID already exists" });
        return Response.json({ code: 200, data: { tradeNo: "ACG-RETRY-OK", secret: "CARD-RETRY-OK", delivery_status: 1 } });
      }
      if (path.endsWith("/commodity/queryByRequest")) {
        if (lookupMode === "found") return Response.json({ code: 200, data: { found: true, status: 1, trade_no: "ACG-FOUND-1", secret: "CARD-ACG-FOUND", delivery_status: 1 } });
        if (lookupMode === "not_found") return Response.json({ code: 200, data: { found: false } });
        return new Response("<html>404</html>", { status: 404, headers: { "content-type": "text/html" } });
      }
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    // Case 1: timeout -> uncertain (scheduled) -> queryByRequest finds it -> delivered.
    expect(await processSupplierOrder(context.database, 1)).toEqual({ status: "uncertain", errorCode: "supplier_request_uncertain" });
    const row1 = context.sqlite.query("SELECT state, selectedAccountId, providerRequestNo, reservedCostMinor, nextRetryAt FROM supplierOrder WHERE id = 1").get() as { state: string; selectedAccountId: string; providerRequestNo: string; reservedCostMinor: string; nextRetryAt: number | null };
    expect(row1.state).toBe("uncertain");
    expect(row1.selectedAccountId).toBe("account-acg");
    expect(row1.providerRequestNo).toBe("cffk1o1");
    expect(row1.reservedCostMinor).toBe("100");
    expect(row1.nextRetryAt).not.toBeNull();
    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 1").run(Date.now() - 1000);
    lookupMode = "found";
    expect(await processSupplierOrder(context.database, 1)).toEqual({ status: "supplied" });
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 1").get()).toEqual({ deliveryStatus: "DELIVERED" });

    // Case 2: timeout -> queryByRequest returns not_found -> releases & fails retryably -> retries and succeeds.
    expect(await processSupplierOrder(context.database, 2)).toEqual({ status: "uncertain", errorCode: "supplier_request_uncertain" });
    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 2").run(Date.now() - 1000);
    lookupMode = "not_found";
    expect(await processSupplierOrder(context.database, 2)).toEqual({ status: "failed", errorCode: "supplier_order_not_found_on_reconcile" });
    expect(context.sqlite.query("SELECT selectedAccountId, reservedCostMinor FROM supplierOrder WHERE id = 2").get()).toEqual({ selectedAccountId: null, reservedCostMinor: null });
    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 2").run(Date.now() - 1000);
    tradeBehavior = "success";
    expect(await processSupplierOrder(context.database, 2)).toEqual({ status: "supplied" });

    // Case 3: timeout -> queryByRequest returns HTML 404 -> stops auto-polling safely in uncertain.
    tradeBehavior = "timeout";
    expect(await processSupplierOrder(context.database, 3)).toEqual({ status: "uncertain", errorCode: "supplier_request_uncertain" });
    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 3").run(Date.now() - 1000);
    lookupMode = "unsupported";
    expect(await processSupplierOrder(context.database, 3)).toEqual({ status: "uncertain", errorCode: "supplier_request_uncertain" });
    expect(context.sqlite.query("SELECT state, nextRetryAt FROM supplierOrder WHERE id = 3").get()).toEqual({ state: "uncertain", nextRetryAt: null });

    // Case 4: duplicate request error on submitOrder recovers immediately via queryByRequest.
    tradeBehavior = "duplicate";
    lookupMode = "found";
    expect(await processSupplierOrder(context.database, 4)).toEqual({ status: "supplied" });
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 4").get()).toEqual({ deliveryStatus: "DELIVERED" });
  });

  test("processPendingSupplierOrders auto-recovers expired ACG v3.1.2+ submitting task via queryByRequestNo", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    seedProduct(context.sqlite, {
      productId: 1,
      name: "ACG product",
      slug: "acg-product",
      sku: {
        id: 1,
        name: "SKU",
        price: 500,
        fulfillmentSource: "SUPPLIER",
        deliveryType: "SUPPLIER",
        fixedDeliveryContent: null,
        maxBuy: 10,
      },
    });
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, reserveBalanceMinor, enabled, createdAt, updatedAt) VALUES ('account-acg', 'acg', 'https://supplier.example', 'https://supplier.example', 'acg_v3.1.2_plus', 'ACG', ?, '10000', '100', 1, ?, ?)",
    ).run(JSON.stringify({ apiId: "api-id", appKey: "app-key" }), now, now);
    context.sqlite.query(
      "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, stockQuantity, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'acg', 'https://supplier.example', 'acg_v3.1.2_plus', 'CODE1', 'CODE1', 'ACG product', 'SKU', '100', '200', 5, 'active', ?, ?)",
    ).run(now, now);
    context.sqlite.query(
      "INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-ACG-EXPIRED', 1, 1, 'ACG product', 'SKU', 500, 1, 500, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)",
    ).run(now, now);
    context.sqlite.query(
      "INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, providerRequestNo, upstreamOrderId, quantity, reservedCostMinor, accountLockedAt, leaseToken, leaseUntil, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, 'account-acg', 'cffk1o1', NULL, 1, '100', ?, 'dead', ?, '{\"upstreamProductId\":\"CODE1\",\"upstreamSkuId\":\"CODE1\"}', 'submitting', ?, ?)",
    ).run(now - 20_000, now - 10_000, now - 20_000, now - 20_000);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path.endsWith("/commodity/queryByRequest")) {
        return Response.json({ code: 200, data: { found: true, status: 1, trade_no: "ACG-EXP-1", secret: "CARD-EXPIRED-OK", delivery_status: 1 } });
      }
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    const summary = await processPendingSupplierOrders(context.database, {}, 10);
    expect(summary).toEqual({ attempted: 1, supplied: 1, failed: 0 });
    expect(context.sqlite.query("SELECT state, upstreamOrderId, reservedCostMinor FROM supplierOrder WHERE id = 1").get()).toEqual({
      state: "supplied",
      upstreamOrderId: "ACG-EXP-1",
      reservedCostMinor: null,
    });
    expect(context.sqlite.query("SELECT deliveryStatus FROM `order` WHERE id = 1").get()).toEqual({ deliveryStatus: "DELIVERED" });
    expect(rawReserveBalance(context.sqlite, "account-acg").reserveBalanceMinor).toBe("0");
  });

  test("dujiao_next uncertain tasks recover idempotently on original account and requestNo, handle 409 order_in_progress, payment_failed, and rotated credentials", async () => {
    const context = createTestDatabase();
    databases.push(context);
    const now = Date.now();
    const credsA = JSON.stringify({ apiKey: "key-a", apiSecret: "secret-a" });
    const credsB = JSON.stringify({ apiKey: "key-b", apiSecret: "secret-b" });
    seed(context.sqlite, {
      id: 1,
      orderId: 1,
      state: "pending",
      upstreamOrderId: null,
      reservedCostMinor: null,
      accountLockedAt: null,
      credentialsJson: credsA,
    });
    context.sqlite.query("UPDATE supplierAccount SET balanceMinor = '1000', reserveBalanceMinor = '0', balanceSyncedAt = ?, lastSelectedAt = ? WHERE id = 'account-1'").run(now, now);
    context.sqlite.query(
      "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, balanceMinor, balanceSyncedAt, reserveBalanceMinor, enabled, lastSelectedAt, createdAt, updatedAt) VALUES ('account-2', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', 'dujiao_next_v1', 'Account B', ?, '1000', ?, '0', 1, ?, ?, ?)",
    ).run(credsB, now, now + 1000, now, now);
    context.sqlite.query("UPDATE supplierBinding SET upstreamProductId = '10', upstreamSkuId = '1', stockQuantity = 5 WHERE id = 1").run();
    context.sqlite.query("UPDATE supplierOrder SET selectedAccountId = NULL, providerRequestNo = NULL, bindingSnapshotJson = '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}' WHERE id = 1").run();

    for (const id of [2, 3]) {
      seed(context.sqlite, {
        id,
        orderId: id,
        state: "pending",
        upstreamOrderId: null,
        reservedCostMinor: null,
        accountLockedAt: null,
        skipAccountAndOrder: true,
      });
      context.sqlite.query("UPDATE supplierOrder SET selectedAccountId = NULL, providerRequestNo = NULL, bindingSnapshotJson = '{\"upstreamProductId\":\"10\",\"upstreamSkuId\":\"1\"}' WHERE id = ?").run(id);
    }

    const orderCalls: Array<{ apiKey: string | null; downstreamOrderNo: string }> = [];
    let orderBehavior: "502" | "in_progress" | "ok" | "payment_failed" = "502";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith("/products/10")) {
        return Response.json({
          ok: true,
          product: {
            id: 10,
            title: { "zh-CN": "Supplier product" },
            description: null,
            images: [],
            tags: [],
            category_id: 0,
            is_active: true,
            skus: [{ id: 1, sku_code: "SKU", spec_values: null, price_amount: "0.10", member_price: null, stock_quantity: 5, is_active: true }],
          },
        });
      }
      if (path.endsWith("/orders")) {
        const payload = await request.json() as { downstream_order_no: string };
        orderCalls.push({ apiKey: request.headers.get("Dujiao-Next-Api-Key"), downstreamOrderNo: payload.downstream_order_no });
        if (orderBehavior === "502") return Response.json({ msg: "bad gateway" }, { status: 502 });
        if (orderBehavior === "in_progress") return Response.json({ error_code: "order_in_progress", error_message: "in progress" }, { status: 409 });
        if (orderBehavior === "payment_failed") return Response.json({ ok: false, error_code: "payment_failed", error_message: "wallet balance insufficient" });
        return Response.json({ ok: true, order_id: 8888, status: "paid", currency: "CNY" });
      }
      throw new Error(`unexpected path: ${path}`);
    }) as unknown as typeof fetch;

    // Case 1: 502 -> 409 order_in_progress -> ok, strictly locked to account-1 & cffk1o1 with no double reservation.
    expect(await processSupplierOrder(context.database, 1)).toEqual({ status: "uncertain", errorCode: "supplier_status_502" });
    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 1").run(Date.now() - 1000);
    orderBehavior = "in_progress";
    expect(await processSupplierOrder(context.database, 1)).toEqual({ status: "uncertain", errorCode: "order_in_progress" });
    expect(context.sqlite.query("SELECT state, selectedAccountId, providerRequestNo, reservedCostMinor FROM supplierOrder WHERE id = 1").get()).toEqual({
      state: "uncertain",
      selectedAccountId: "account-1",
      providerRequestNo: "cffk1o1",
      reservedCostMinor: "10",
    });
    expect(rawReserveBalance(context.sqlite, "account-1").reserveBalanceMinor).toBe("10");
    expect(rawReserveBalance(context.sqlite, "account-2").reserveBalanceMinor).toBe("0");

    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 1").run(Date.now() - 1000);
    orderBehavior = "ok";
    expect(await processSupplierOrder(context.database, 1)).toEqual({ status: "processing" });
    expect(context.sqlite.query("SELECT state, selectedAccountId, upstreamOrderId, reservedCostMinor FROM supplierOrder WHERE id = 1").get()).toEqual({
      state: "processing",
      selectedAccountId: "account-1",
      upstreamOrderId: "8888",
      reservedCostMinor: "10",
    });
    expect(rawReserveBalance(context.sqlite, "account-1").reserveBalanceMinor).toBe("10");
    expect(rawReserveBalance(context.sqlite, "account-2").reserveBalanceMinor).toBe("0");
    expect(orderCalls).toEqual([
      { apiKey: "key-a", downstreamOrderNo: "cffk1o1" },
      { apiKey: "key-a", downstreamOrderNo: "cffk1o1" },
      { apiKey: "key-a", downstreamOrderNo: "cffk1o1" },
    ]);

    // Case 2: 502 -> idempotent replay returns ok:false payment_failed -> releases reservation and clears selection.
    orderBehavior = "502";
    expect(await processSupplierOrder(context.database, 2)).toEqual({ status: "uncertain", errorCode: "supplier_status_502" });
    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 2").run(Date.now() - 1000);
    orderBehavior = "payment_failed";
    expect(await processSupplierOrder(context.database, 2)).toEqual({ status: "failed", errorCode: "payment_failed" });
    expect(context.sqlite.query("SELECT state, selectedAccountId, providerRequestNo, reservedCostMinor FROM supplierOrder WHERE id = 2").get()).toEqual({
      state: "failed",
      selectedAccountId: null,
      providerRequestNo: null,
      reservedCostMinor: null,
    });
    expect(rawReserveBalance(context.sqlite, "account-1").reserveBalanceMinor).toBe("10");

    // Case 3: credentials revision rotated while uncertain -> halts auto-retry without calling POST /orders.
    orderBehavior = "502";
    expect(await processSupplierOrder(context.database, 3)).toEqual({ status: "uncertain", errorCode: "supplier_status_502" });
    const callsBeforeRotation = orderCalls.length;
    context.sqlite.query("UPDATE supplierAccount SET credentialsRevision = credentialsRevision + 1 WHERE id = 'account-1'").run();
    context.sqlite.query("UPDATE supplierOrder SET nextRetryAt = ? WHERE id = 3").run(Date.now() - 1000);
    expect(await processSupplierOrder(context.database, 3)).toEqual({ status: "uncertain", errorCode: "supplier_status_502" });
    expect(context.sqlite.query("SELECT state, nextRetryAt FROM supplierOrder WHERE id = 3").get()).toEqual({ state: "uncertain", nextRetryAt: null });
    expect(orderCalls).toHaveLength(callsBeforeRotation);
  });
});
