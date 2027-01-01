import { createHash } from "node:crypto";
import type { NanoConfig } from "@/lib/config-schemas";
import { currencyDecimals, isCurrencyCode } from "@/lib/money";
import { isRawAmount, NANO_RAW_PER_XNO, parseXnoPrice } from "@/lib/nano";
import type { PaymentAdapter, PaymentQueryResult } from "./types";

// Nano (XNO) payments with no gateway: the buyer pays the merchant's own Nano
// address, and the shop asks a Nano node whether that exact amount has arrived.
// Every order gets its own amount (the price plus a small tag derived from the
// order number), so the amount alone identifies the order.

/** Tags stay below 0.000001 XNO, so the buyer pays at most that much above the price. */
const TAG_SPACE = 10n ** 24n;
/** Unreceived blocks read at once; a full page without the amount is an error, never "unpaid". */
const RECEIVABLE_COUNT = 1000;
const HISTORY_PAGE = 100;
/** History pages read per query (newest first), so a busy account is searched 1,000 blocks deep. */
const HISTORY_PAGES = 10;
const MAX_RESPONSE_BYTES = 1_000_000;

function orderTag(orderNo: string) {
  const digest = createHash("sha256").update(`cffk-nano:${orderNo}`).digest("hex");
  return BigInt(`0x${digest.slice(0, 24)}`) % (TAG_SPACE - 1n) + 1n;
}

/** The exact raw amount an order asks for: the price rounded up to 0.000001 XNO, plus the order's tag. */
export function nanoOrderAmount(amountMinor: number, currency: string, xnoPrice: string, orderNo: string) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error("NANO_AMOUNT_INVALID");
  const code = currency.toUpperCase();
  if (!isCurrencyCode(code)) throw new Error("NANO_CURRENCY_INVALID");
  const price = parseXnoPrice(xnoPrice);
  if (!price) throw new Error("NANO_PRICE_INVALID");
  const numerator = BigInt(amountMinor) * price.scale * NANO_RAW_PER_XNO;
  const denominator = 10n ** BigInt(currencyDecimals(code)) * price.units;
  const exact = (numerator + denominator - 1n) / denominator;
  return (exact + TAG_SPACE - 1n) / TAG_SPACE * TAG_SPACE + orderTag(orderNo);
}

export function nanoPaymentUri(address: string, raw: bigint) {
  return `nano:${address}?amount=${raw}`;
}

async function nodeCall(rpcUrl: string, body: Record<string, string>) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
    redirect: "manual",
  });
  if (!response.ok) throw new Error(`NANO_NODE_HTTP_${response.status}`);
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new Error("NANO_NODE_RESPONSE_TOO_LARGE");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("NANO_NODE_INVALID_RESPONSE"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("NANO_NODE_INVALID_RESPONSE");
  const record = value as Record<string, unknown>;
  // A new account has no history yet; every other error is a node failure.
  if (record.error === "Account not found") return {};
  if (record.error !== undefined) throw new Error("NANO_NODE_ERROR");
  return record;
}

/** Whether a confirmed block of exactly `raw` has been sent to `address`, received or not. */
export async function hasNanoPayment(rpcUrl: string, address: string, raw: bigint) {
  const amount = raw.toString();
  const receivable = await nodeCall(rpcUrl, { action: "receivable", account: address, count: String(RECEIVABLE_COUNT), threshold: amount });
  const blocks = receivable.blocks;
  if (blocks && typeof blocks === "object" && !Array.isArray(blocks)) {
    // With a threshold the node answers { hash: amount }; receivable lists only confirmed blocks by default.
    const amounts = Object.values(blocks as Record<string, unknown>);
    if (amounts.includes(amount)) return true;
    // A full page may hide the payment behind other unreceived blocks: report it instead of leaving the order unpaid.
    if (amounts.length >= RECEIVABLE_COUNT) throw new Error("NANO_RECEIVABLE_PAGE_FULL");
  }
  // Already received: search the account's history, newest first, page by page.
  let head: string | undefined;
  for (let page = 0; page < HISTORY_PAGES; page += 1) {
    const history = await nodeCall(rpcUrl, { action: "account_history", account: address, count: String(HISTORY_PAGE), ...(head ? { head } : {}) });
    if (!Array.isArray(history.history)) return false;
    for (const entry of history.history as Array<Record<string, unknown>>) {
      if (entry?.type === "receive" && entry.amount === amount && entry.confirmed === "true") return true;
    }
    if (typeof history.previous !== "string" || !/^[0-9A-F]{64}$/i.test(history.previous)) return false;
    head = history.previous;
  }
  return false;
}

export function createNanoAdapter(config: NanoConfig): PaymentAdapter {
  const pending = (values: Partial<PaymentQueryResult>): PaymentQueryResult => ({ provider: "NANO", verified: true, status: "PENDING", message: "NANO_PAYMENT_PENDING", ...values });
  return {
    create: async (input) => {
      const raw = nanoOrderAmount(input.amount, config.currency, config.xnoPrice, input.orderNo);
      return { mode: "qr", qrCode: nanoPaymentUri(config.address, raw), paymentOrderNo: raw.toString() };
    },
    // Nano has no payment gateway, so nothing calls back; payments are found by query.
    verify: async () => ({ provider: "NANO", verified: false, status: "FAILED", message: "NANO_CALLBACK_UNSUPPORTED" }),
    query: async ({ orderNo, paymentOrderNo, amount }) => {
      if (!paymentOrderNo || !isRawAmount(paymentOrderNo)) return { provider: "NANO", verified: false, status: "FAILED", orderNo, message: "NANO_PAYMENT_AMOUNT_MISSING" };
      const raw = BigInt(paymentOrderNo);
      if (!(await hasNanoPayment(config.rpcUrl, config.address, raw))) return pending({ orderNo, paymentOrderNo });
      return { provider: "NANO", verified: true, status: "PAID", orderNo, paymentOrderNo, amount, currency: config.currency.toUpperCase(), message: "NANO_PAYMENT_RECEIVED" };
    },
  };
}
