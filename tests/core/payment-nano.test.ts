import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { parseNanoConfig, type NanoConfig } from "../../lib/config-schemas";
import { parseNanoPaymentUri, rawToXno } from "../../lib/nano";
import { isNanoAddress } from "../../lib/nano-address";
import { closeExpiredPendingOrders } from "../../server/order/service";
import { PaymentFlowService } from "../../server/payment/flow-service";
import { nanoOrderAmount } from "../../server/payment/nano";
import { createProviderAdapter } from "../../server/payment/providers";
import { reconcilePendingAlipayPayments } from "../../server/payment/reconciliation-service";
import { parseProviderConfig } from "../../server/payment/registry";
import { seedProduct, seedSiteSettings } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

// A real, checksum-valid mainnet address (the node returns it for its own history).
const ADDRESS = "nano_1ipx847tk8o46pwxt5qjdbncjqcbwcc1rrmqnkztrfjy5k7z4imsrata9est";
const OTHER_ADDRESS = "nano_3jrwstf4qqaxps36py6ripnhqpjbjrfu14apdedk37uj51oic4g94qcabf1i";
const RPC = "https://node.example/api";
const TAG_SPACE = 10n ** 24n;

function config(overrides: Record<string, unknown> = {}) {
  return { schemaVersion: 1, address: ADDRESS, rpcUrl: RPC, currency: "CNY", xnoPrice: "5", notifyUrl: "", returnUrl: "https://shop.example.com/payment-result", ...overrides };
}

type NodeReply = Record<string, unknown> | Error | ((body: Record<string, string>) => Record<string, unknown>);

/** Replaces fetch with a fake Nano node; `receivable` and `account_history` answer from the given replies. */
async function withNode<T>(replies: { receivable?: NodeReply; history?: NodeReply }, run: (calls: Array<Record<string, string>>) => Promise<T>) {
  const originalFetch = globalThis.fetch;
  const calls: Array<Record<string, string>> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, RPC);
    const body = JSON.parse(await request.text()) as Record<string, string>;
    calls.push(body);
    const given = body.action === "receivable" ? replies.receivable ?? { blocks: "" } : replies.history ?? { history: "" };
    if (given instanceof Error) throw given;
    const reply = typeof given === "function" ? given(body) : given;
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("Nano addresses are checked by shape and Blake2b checksum", () => {
  assert.equal(isNanoAddress(ADDRESS), true);
  assert.equal(isNanoAddress(OTHER_ADDRESS), true);
  assert.equal(isNanoAddress(ADDRESS.replace("nano_", "xrb_")), true);
  assert.equal(isNanoAddress(`${ADDRESS.slice(0, -1)}u`), false);
  assert.equal(isNanoAddress(ADDRESS.replace("nano_1", "nano_2")), false);
  assert.equal(isNanoAddress(ADDRESS.slice(0, -1)), false);
  assert.equal(isNanoAddress("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"), false);
});

test("Nano configuration requires a valid address, an HTTPS node, a supported currency and a positive price", () => {
  const parsed = parseNanoConfig(JSON.stringify(config({ currency: "usd", xnoPrice: "0.85" })));
  assert.equal(parsed.currency, "USD");
  assert.equal(parsed.address, ADDRESS);
  assert.equal((parseProviderConfig("NANO", JSON.stringify(config())) as NanoConfig).xnoPrice, "5");
  assert.throws(() => parseNanoConfig(JSON.stringify(config({ address: `${ADDRESS.slice(0, -1)}u` }))), /valid Nano address/);
  assert.throws(() => parseNanoConfig(JSON.stringify(config({ rpcUrl: "http://node.example/api" }))), /HTTPS/);
  assert.doesNotThrow(() => parseNanoConfig(JSON.stringify(config({ rpcUrl: "http://127.0.0.1:7076" }))));
  assert.throws(() => parseNanoConfig(JSON.stringify(config({ currency: "BTC" }))), /currency/);
  for (const xnoPrice of ["0", "-1", "abc", "1e3", "1.", "0.0000000000001"]) {
    assert.throws(() => parseNanoConfig(JSON.stringify(config({ xnoPrice }))), /xnoPrice/, xnoPrice);
  }
  assert.throws(() => parseProviderConfig("NANO", JSON.stringify({ ...config(), seed: "x" })), /PAYMENT_CONFIG_INVALID/);
});

test("each order asks for the price in XNO plus its own tag below 0.000001 XNO", () => {
  // 10.00 CNY at 5 CNY per XNO is exactly 2 XNO.
  const first = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  assert.ok(first > 2n * 10n ** 30n && first < 2n * 10n ** 30n + TAG_SPACE, first.toString());
  assert.equal(nanoOrderAmount(1000, "CNY", "5", "ORD-1"), first, "the same order always asks for the same amount");
  const second = nanoOrderAmount(1000, "CNY", "5", "ORD-2");
  assert.notEqual(second, first, "two orders at the same price never ask for the same amount");
  // A price that does not divide evenly is rounded up to the next 0.000001 XNO before the tag.
  const uneven = nanoOrderAmount(1000, "CNY", "3", "ORD-1");
  assert.ok(uneven >= 3333334n * TAG_SPACE && uneven < 3333335n * TAG_SPACE, uneven.toString());
  // JPY has no minor unit: 1000 JPY at 250 JPY per XNO is 4 XNO.
  const yen = nanoOrderAmount(1000, "JPY", "250", "ORD-1");
  assert.ok(yen > 4n * 10n ** 30n && yen < 4n * 10n ** 30n + TAG_SPACE, yen.toString());
  assert.throws(() => nanoOrderAmount(0, "CNY", "5", "ORD-1"), /NANO_AMOUNT_INVALID/);
  assert.throws(() => nanoOrderAmount(100, "XYZ", "5", "ORD-1"), /NANO_CURRENCY_INVALID/);
});

test("create returns a nano: payment URI the checkout page can read back", async () => {
  const adapter = createProviderAdapter("NANO", config());
  const payment = await adapter.create({ orderNo: "ORD-1", amount: 1000, subject: "Order", notifyUrl: "", returnUrl: "https://shop.example.com/payment-result" });
  const raw = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  assert.deepEqual(payment, { mode: "qr", qrCode: `nano:${ADDRESS}?amount=${raw}`, paymentOrderNo: raw.toString() });
  assert.deepEqual(parseNanoPaymentUri(payment.qrCode!), { address: ADDRESS, raw: raw.toString(), xno: rawToXno(raw) });
  assert.equal(rawToXno(2n * 10n ** 30n + 5n), "2.000000000000000000000000000005");
  assert.equal(rawToXno("1000000000000000000000000000000"), "1");
  assert.equal(parseNanoPaymentUri(`nano:${ADDRESS}?amount=1.5`), null);
  assert.equal(parseNanoPaymentUri("bitcoin:bc1q?amount=1"), null);
  const verified = await adapter.verify({ payload: {} });
  assert.equal(verified.verified, false);
});

test("query finds the exact amount among confirmed receivable blocks", async () => {
  const adapter = createProviderAdapter("NANO", config());
  const raw = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  await withNode({ receivable: { blocks: { HASH1: (raw + 1n).toString(), HASH2: raw.toString() } } }, async (calls) => {
    const result = await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 });
    assert.equal(result.status, "PAID");
    assert.equal(result.verified, true);
    assert.equal(result.amount, 1000, "the order amount is confirmed in the store currency");
    assert.equal(result.orderNo, "ORD-1");
    assert.deepEqual(calls[0], { action: "receivable", account: ADDRESS, count: "1000", threshold: raw.toString() });
  });
});

test("query finds a payment the merchant's wallet already received, only when confirmed", async () => {
  const adapter = createProviderAdapter("NANO", config());
  const raw = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  const entry = { type: "receive", account: OTHER_ADDRESS, amount: raw.toString(), hash: "HASH", confirmed: "true" };
  await withNode({ history: { history: [{ ...entry, type: "send" }, entry] } }, async () => {
    assert.equal((await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 })).status, "PAID");
  });
  await withNode({ history: { history: [{ ...entry, confirmed: "false" }] } }, async () => {
    const result = await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 });
    assert.equal(result.status, "PENDING");
    assert.equal(result.verified, true);
  });
});

test("query leaves the order pending for a different amount, another order's payment or a new account", async () => {
  const adapter = createProviderAdapter("NANO", config());
  const raw = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  const otherOrder = nanoOrderAmount(1000, "CNY", "5", "ORD-2");
  const history = { history: [{ type: "receive", amount: otherOrder.toString(), confirmed: "true" }, { type: "receive", amount: (raw - 1n).toString(), confirmed: "true" }] };
  await withNode({ receivable: { blocks: { HASH: otherOrder.toString() } }, history }, async () => {
    assert.equal((await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 })).status, "PENDING");
  });
  await withNode({ receivable: { error: "Account not found" }, history: { error: "Account not found" } }, async () => {
    assert.equal((await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 })).status, "PENDING");
  });
});

test("query surfaces node failures and refuses a missing amount without calling the node", async () => {
  const adapter = createProviderAdapter("NANO", config());
  const raw = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  await withNode({ receivable: { error: "Internal error" } }, async () => {
    await assert.rejects(adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 }), /NANO_NODE_ERROR/);
  });
  await withNode({ receivable: new Error("network down") }, async () => {
    await assert.rejects(adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 }), /network down/);
  });
  await withNode({}, async (calls) => {
    const result = await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: undefined, amount: 1000 });
    assert.equal(result.verified, false);
    assert.equal(calls.length, 0);
  });
});

test("a full page of unreceived blocks without the amount is a node error, not an unpaid order", async () => {
  const adapter = createProviderAdapter("NANO", config());
  const raw = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  const blocks = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`HASH${index}`, (raw + BigInt(index + 1)).toString()]));
  await withNode({ receivable: { blocks } }, async () => {
    await assert.rejects(adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 }), /NANO_RECEIVABLE_PAGE_FULL/);
  });
  await withNode({ receivable: { blocks: { ...blocks, HASHX: raw.toString() } } }, async () => {
    assert.equal((await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 })).status, "PAID");
  });
});

test("a received payment is found on an older history page, and the search stops at the account's first block", async () => {
  const adapter = createProviderAdapter("NANO", config());
  const raw = nanoOrderAmount(1000, "CNY", "5", "ORD-1");
  const PAGE2 = "A".repeat(64);
  const filler = Array.from({ length: 100 }, () => ({ type: "receive", amount: "1", confirmed: "true" }));
  await withNode({
    history: (body) => body.head === PAGE2
      ? { history: [{ type: "receive", amount: raw.toString(), confirmed: "true" }] }
      : { history: filler, previous: PAGE2 },
  }, async (calls) => {
    assert.equal((await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 })).status, "PAID");
    assert.deepEqual(calls.slice(1).map((call) => call.head), [undefined, PAGE2]);
  });
  await withNode({ history: (body) => body.head === PAGE2 ? { history: filler } : { history: filler, previous: PAGE2 } }, async (calls) => {
    assert.equal((await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 })).status, "PENDING");
    assert.equal(calls.length, 3, "receivable, then two history pages");
  });
  await withNode({ history: () => ({ history: filler, previous: PAGE2 }) }, async (calls) => {
    assert.equal((await adapter.query!({ orderNo: "ORD-1", paymentOrderNo: raw.toString(), amount: 1000 })).status, "PENDING");
    assert.equal(calls.length, 11, "at most ten history pages per query");
  });
});

function nanoShop() {
  const context = createTestDatabase();
  const now = Date.now();
  seedSiteSettings(context.sqlite, { siteUrl: "https://shop.example.com" });
  context.sqlite.query("INSERT INTO paymentProvider (provider, instanceKey, name, displayName, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('NANO', 'nano', 'Nano', 'Nano (XNO)', 1, 10, ?, ?, ?)").run(JSON.stringify(config()), now, now);
  const provider = context.sqlite.query("SELECT id FROM paymentProvider WHERE instanceKey = 'nano'").get() as { id: number };
  const { productId, skuId } = seedProduct(context.sqlite, { name: "Product", slug: "product", paymentProviderIdsJson: JSON.stringify([provider.id]), sku: { price: 1000, fixedDeliveryContent: "LICENSE-1" } });
  return { context, providerId: provider.id, productId, skuId };
}

async function placeOrder(shop: ReturnType<typeof nanoShop>) {
  return new PaymentFlowService(shop.context.database).create({
    productId: shop.productId,
    productSkuId: shop.skuId,
    quantity: 1,
    paymentProviderId: shop.providerId,
    contactType: "EMAIL",
    contactValue: "buyer@example.com",
  }, null, "zh-CN");
}

test("a Nano order is confirmed by the scheduled query once the exact amount arrives", async () => {
  const shop = nanoShop();
  try {
    const created = await placeOrder(shop);
    assert.equal(created.payment?.mode, "qr");
    const uri = parseNanoPaymentUri(created.payment!.qrCode!);
    assert.equal(uri?.address, ADDRESS);

    await withNode({}, async () => {
      const summary = await reconcilePendingAlipayPayments(shop.context.database);
      assert.equal(summary.scanned, 1);
      assert.equal(summary.confirmed, 0);
    });
    await withNode({ receivable: { blocks: { HASH: uri!.raw } } }, async () => {
      const summary = await reconcilePendingAlipayPayments(shop.context.database);
      assert.equal(summary.confirmed, 1);
    });
    const stored = shop.context.sqlite.query("SELECT paymentStatus FROM `order` WHERE orderNo = ?").get(created.orderNo) as { paymentStatus: string };
    assert.equal(stored.paymentStatus, "PAID");
  } finally {
    shop.context.close();
  }
});

test("an expired Nano order closes only after its last query found no payment", async () => {
  const shop = nanoShop();
  try {
    const created = await placeOrder(shop);
    const future = new Date(Date.now() + 60_000);
    assert.equal((await closeExpiredPendingOrders(shop.context.database, future, 100, [])).closed, 0);
    const row = shop.context.sqlite.query("SELECT id FROM `order` WHERE orderNo = ?").get(created.orderNo) as { id: number };
    assert.equal((await closeExpiredPendingOrders(shop.context.database, future, 100, [row.id])).closed, 1);
  } finally {
    shop.context.close();
  }
});
