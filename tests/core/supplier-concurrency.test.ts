// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, describe, expect, test } from "bun:test";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import type { Database } from "bun:sqlite";
import { confirmOrderPayment } from "../../server/order/service";
import { handleDujiaoSupplierCallback } from "../../server/supplier/callback";
import {
  completeSupplierOrderFromCallback,
  processPendingSupplierOrders,
  processSupplierOrder,
  releaseSupplierReservation,
} from "../../server/supplier/process";
import { signDujiaoNextRequest } from "../../server/supplier/providers/signatures";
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
});
