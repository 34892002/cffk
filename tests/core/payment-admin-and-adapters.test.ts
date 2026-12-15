import assert from "node:assert/strict";
import { createHash, createHmac, createVerify, generateKeyPairSync, sign as signData } from "node:crypto";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { canonicalizeAlipayParameters } from "../../lib/payment-utils";
import { mergePaymentProviderConfig, mergePaymentUrls, rebasePaymentUrl } from "../../server/payment/admin.telefunc";
import { parseEpayConfig, parseHashpayConfig } from "../../lib/config-schemas";
import { createProviderAdapter } from "../../server/payment/providers";
import { normalizePaymentCallbackPayload } from "../../server/payment/callback-payload";
import { paymentCallbackResponse } from "../../server/payment/callback-service";
import { PaymentFlowService } from "../../server/payment/flow-service";
import { getPaymentUrlDefaults, parseProviderConfig, resolvePaymentUrls } from "../../server/payment/registry";
import { captureErrorCode } from "../helpers/assertions.ts";
import { seedProduct, seedSiteSettings } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const testKeyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const testPrivateKey = testKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const testPublicKey = testKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();

function rawPemBody(pem: string) {
  return pem.replace(/-----BEGIN [^-]+-----/g, "").replace(/-----END [^-]+-----/g, "").replace(/\s+/g, "");
}

async function encryptHashpayCallback(value: unknown) {
  const publicKey = await crypto.subtle.importKey(
    "spki",
    Buffer.from(rawPemBody(testPublicKey), "base64"),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  );
  const aesKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const aesRaw = await crypto.subtle.exportKey("raw", aesKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, new TextEncoder().encode(JSON.stringify(value)));
  const key = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, aesRaw);
  return JSON.stringify({ key: Buffer.from(key).toString("base64"), iv: Buffer.from(iv).toString("base64"), data: Buffer.from(data).toString("base64") });
}

const epayConfig = {
  schemaVersion: 1,
  baseUrl: "https://epay.example",
  pid: "1000",
  key: "old-secret",
  epayChannels: ["alipay", "wxpay"],
  notifyUrl: "https://shop.example/payments/epay",
  returnUrl: "https://shop.example/payment-result",
};

test("payment URL defaults use the configured site origin and fixed provider paths", () => {
  assert.deepEqual(getPaymentUrlDefaults("EPAY", "https://shop.example.com/store/"), {
    notifyUrl: "https://shop.example.com/api/payments/epay/notify",
    returnUrl: "https://shop.example.com/payment-result",
  });
  assert.deepEqual(getPaymentUrlDefaults("HASHPAY", null), { notifyUrl: "", returnUrl: "" });
});

test("Stripe callback payloads retain nested JSON and the exact raw body", () => {
  const rawBody = '{"id":"evt_1","data":{"object":{"metadata":{"orderNo":"ORD-1"},"amount_total":1234}}}';
  assert.deepEqual(
    normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", rawBody, "STRIPE"),
    { id: "evt_1", __raw_body: rawBody },
  );
});

test("payment callback payloads retain GET query data and raw JSON bodies", () => {
  assert.deepEqual(
    normalizePaymentCallbackPayload("GET", "https://shop.example/api/payments/epay/notify?out_trade_no=ORD-1&sign=signature", ""),
    { out_trade_no: "ORD-1", sign: "signature" },
  );
  assert.deepEqual(
    normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", '{"id":"evt_1"}', "STRIPE"),
    { id: "evt_1", __raw_body: '{"id":"evt_1"}' },
  );
});

test("payment callback payloads reject ambiguous and oversized input", () => {
  assert.throws(
    () => normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/epay/notify", "order=ORD-1&order=ORD-2"),
    /PAYMENT_CALLBACK_PAYLOAD_INVALID/,
  );
  assert.throws(
    () => normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", '{"data":{"nested":"value"}}'),
    /PAYMENT_CALLBACK_PAYLOAD_INVALID/,
  );
  assert.throws(
    () => normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", "x".repeat(64 * 1024 + 1)),
    /PAYMENT_CALLBACK_PAYLOAD_INVALID/,
  );
});

test("rebases stored payment URLs after the site domain changes", () => {
  assert.equal(
    rebasePaymentUrl("https://old.example/payment-result?orderNo=1#done", "https://new.example/payment-result", "https://new.example"),
    "https://new.example/payment-result?orderNo=1#done",
  );
  assert.equal(rebasePaymentUrl("", "https://new.example/payment-result", "https://new.example"), "https://new.example/payment-result");
});

test("payment URLs use the current site origin for legacy and path values", () => {
  assert.deepEqual(resolvePaymentUrls("EPAY", "https://new.example.com", { notifyUrl: "https://old.example.com/api/payments/epay/notify", returnUrl: "https://old.example.com/payment-result" }), {
    notifyUrl: "https://new.example.com/api/payments/epay/notify",
    returnUrl: "https://new.example.com/payment-result",
  });
  assert.deepEqual(resolvePaymentUrls("EPAY", "https://new.example.com", { returnUrl: "/payment-result" }), {
    notifyUrl: "https://new.example.com/api/payments/epay/notify",
    returnUrl: "https://new.example.com/payment-result",
  });
});

test("payment URL validation identifies the invalid field", () => {
  assert.equal(captureErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/alipay/notify",
    returnUrl: "https://shop.example/payment-result",
  })), "PAYMENT_NOTIFY_URL_INVALID");
  assert.equal(captureErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/epay/notify/unused",
    returnUrl: "https://shop.example/payment-result",
  })), "PAYMENT_NOTIFY_URL_INVALID");
  assert.equal(captureErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/epay/notify?test=1",
    returnUrl: "https://shop.example/payment-result",
  })), "PAYMENT_NOTIFY_URL_INVALID");
  assert.equal(captureErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/epay/notify",
    returnUrl: "https://other.example/payment-result",
  })), "PAYMENT_RETURN_URL_INVALID");
});

test("payment provider config preserves, replaces, and clears sensitive values", () => {
  const preserved = JSON.parse(mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { pid: "2000", baseUrl: epayConfig.baseUrl, epayChannels: ["wxpay"], notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  }));
  assert.equal(preserved.key, "old-secret");
  assert.equal(preserved.pid, "2000");

  const replaced = JSON.parse(mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { pid: epayConfig.pid, baseUrl: epayConfig.baseUrl, key: "new-secret", epayChannels: epayConfig.epayChannels, notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  }));
  assert.equal(replaced.key, "new-secret");

  const repaired = JSON.parse(mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify({ ...epayConfig, unknown: "stale" }),
    values: { pid: epayConfig.pid, baseUrl: epayConfig.baseUrl, key: "replacement-secret", epayChannels: epayConfig.epayChannels, notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  }));
  assert.equal(repaired.key, "replacement-secret");
  assert.equal("unknown" in repaired, false);

  assert.equal(captureErrorCode(() => mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { pid: epayConfig.pid, baseUrl: epayConfig.baseUrl, key: null, epayChannels: epayConfig.epayChannels, notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  })), "PAYMENT_CONFIG_INVALID");
});

test("payment provider config rejects unknown fields", () => {
  assert.equal(captureErrorCode(() => mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { ...epayConfig, unknown: "unexpected" },
  })), "PAYMENT_CONFIG_INVALID");

});

const epayRsaConfig = {
  schemaVersion: 1,
  baseUrl: "https://epay.example",
  pid: "1000",
  signType: "RSA",
  merchantPrivateKey: testPrivateKey,
  platformPublicKey: testPublicKey,
  epayChannels: ["alipay", "wxpay"],
  notifyUrl: "https://shop.example/api/payments/epay/notify",
  returnUrl: "https://shop.example/payment-result",
};

function epaySignContent(values: Record<string, string | number>) {
  return Object.keys(values)
    .filter((key) => key !== "sign" && key !== "sign_type" && key !== "__raw_body")
    .filter((key) => String(values[key]).trim() !== "")
    .sort()
    .map((key) => `${key}=${values[key]}`)
    .join("&");
}

function epaySign(values: Record<string, string | number>, privateKey = testPrivateKey) {
  return signData("RSA-SHA256", Buffer.from(epaySignContent(values)), privateKey).toString("base64");
}

function epayJsonResponse(values: Record<string, string | number>) {
  return new Response(JSON.stringify({ ...values, sign_type: "RSA", sign: epaySign(values) }), { status: 200, headers: { "content-type": "application/json" } });
}

test("Epay V2 create posts an RSA-signed jump request and verifies the response", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | undefined;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return epayJsonResponse({ code: 0, trade_no: "TRADE-9", pay_type: "jump", pay_info: "https://cashier.example/pay/9", timestamp: "1721206072" });
  };
  try {
    const adapter = createProviderAdapter("EPAY", epayRsaConfig);
    const payment = await adapter.create({ orderNo: "ORD-EP-2", amount: 1234, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.9" });
    assert.deepEqual(payment, { mode: "redirect", url: "https://cashier.example/pay/9", paymentOrderNo: "TRADE-9" });
    assert.equal(request!.url, "https://epay.example/api/pay/create");
    assert.equal(request!.method, "POST");
    const body = new URLSearchParams(await request!.text());
    assert.equal(body.get("method"), "jump");
    assert.equal(body.get("type"), "alipay");
    assert.equal(body.get("clientip"), "203.0.113.9");
    assert.equal(body.get("money"), "12.34");
    assert.equal(body.get("sign_type"), "RSA");
    assert.ok(/^\d{10}$/.test(body.get("timestamp") ?? ""));
    const unsigned = Object.fromEntries([...body].filter(([key]) => key !== "sign"));
    assert.equal(body.get("sign"), epaySign(unsigned));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay V2 create requires a client IP and validates every failure shape", async () => {
  const originalFetch = globalThis.fetch;
  const responses = [
    new Response(JSON.stringify({ code: -3, msg: "RSA签名校验失败" }), { status: 200 }),
    new Response("error code: 525 ", { status: 525, headers: { "content-type": "text/plain" } }),
    new Response("<html>not json</html>", { status: 200 }),
    epayJsonResponse({ code: -4, msg: "缺少参数" }),
  ];
  try {
    const adapter = createProviderAdapter("EPAY", epayRsaConfig);
    await assert.rejects(() => adapter.create({ orderNo: "ORD-EP-3", amount: 100, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl }), /EPAY_CLIENT_IP_REQUIRED/);
    const expected = [/EPAY_CREATE_SIGNATURE_REJECTED/, /EPAY_CREATE_HTTP_525/, /EPAY_CREATE_INVALID_RESPONSE/, /EPAY_CREATE_PARAMS_REJECTED/];
    for (let index = 0; index < responses.length; index += 1) {
      globalThis.fetch = async () => responses[index]!;
      await assert.rejects(() => adapter.create({ orderNo: "ORD-EP-3", amount: 100, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.9" }), expected[index]!);
    }
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, trade_no: "1", pay_type: "jump", pay_info: "https://cashier.example/pay/1", timestamp: "1721206072", sign_type: "RSA", sign: "forged" }), { status: 200 });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-EP-3", amount: 100, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.9" }), /EPAY_RESPONSE_SIGNATURE_INVALID/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay V2 verifies RSA callback signatures over every received parameter", async () => {
  const adapter = createProviderAdapter("EPAY", epayRsaConfig);
  const payload: Record<string, string> = { pid: "1000", trade_no: "TRADE-9", out_trade_no: "ORD-EP-4", type: "alipay", name: "Order", money: "12.34", trade_status: "TRADE_SUCCESS", timestamp: "1721206072", sign_type: "RSA" };
  const verified = await adapter.verify({ payload: { ...payload, sign: epaySign(payload) } });
  assert.deepEqual(verified, { provider: "EPAY", verified: true, orderNo: "ORD-EP-4", paymentOrderNo: "TRADE-9", amount: 1234, status: "PAID", message: "EPAY_CALLBACK" });

  const tampered = await adapter.verify({ payload: { ...payload, money: "0.01", sign: epaySign(payload) } });
  assert.equal(tampered.verified, false);
  assert.equal(tampered.status, "FAILED");
  assert.equal(tampered.message, "EPAY_CALLBACK_VERIFY_FAILED");

  const wrongPid = await adapter.verify({ payload: { ...payload, pid: "9999", sign: epaySign({ ...payload, pid: "9999" }) } });
  assert.equal(wrongPid.verified, false);
  assert.equal(wrongPid.message, "EPAY_CALLBACK_PID_MISMATCH");
});

test("Epay V2 only treats TRADE_SUCCESS as a paid callback status", async () => {
  const adapter = createProviderAdapter("EPAY", epayRsaConfig);
  for (const tradeStatus of ["TRADE_SUCCESS", "TRADE_FINISHED", "success", "SUCCESS"]) {
    const payload: Record<string, string> = { pid: "1000", out_trade_no: "ORD-STATUS", trade_no: "TRADE-STATUS", money: "1.00", trade_status: tradeStatus, status: "success", sign_type: "RSA" };
    const result = await adapter.verify({ payload: { ...payload, sign: epaySign(payload) } });
    assert.equal(result.verified, true);
    assert.equal(result.status, tradeStatus === "TRADE_SUCCESS" ? "PAID" : "FAILED");
  }
});

test("Epay RSA callbacks cannot downgrade to MD5 even with a retained legacy key", async () => {
  for (const key of ["", "retained-secret"]) {
    const adapter = createProviderAdapter("EPAY", { ...epayRsaConfig, key });
    for (const signType of [undefined, "", "MD5", "md5", "SHA256"]) {
      const payload: Record<string, string> = { pid: "1000", out_trade_no: "ORD-DOWNGRADE", trade_no: "FORGED", money: "12.34", trade_status: "TRADE_SUCCESS" };
      const content = Object.entries(payload).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => `${name}=${value}`).join("&");
      payload.sign = createHash("md5").update(content + key).digest("hex");
      if (signType !== undefined) payload.sign_type = signType;
      const result = await adapter.verify({ payload });
      assert.equal(result.verified, false);
      assert.equal(result.status, "FAILED");
    }
  }
});

test("Epay V2 signatures include extension fields beginning with underscores", async () => {
  const adapter = createProviderAdapter("EPAY", epayRsaConfig);
  const payload = { pid: "1000", out_trade_no: "ORD-EXT", money: "1", trade_status: "TRADE_SUCCESS", sign_type: "RSA", __meta: "platform-data", zero: "0", blank: " " };
  const sign = epaySign(payload);
  assert.equal((await adapter.verify({ payload: { ...payload, sign } })).verified, true);
  assert.equal((await adapter.verify({ payload: { ...payload, __meta: "tampered", sign } })).verified, false);
});

test("Epay V2 create rejects signed success responses without a valid platform trade number", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const adapter = createProviderAdapter("EPAY", epayRsaConfig);
    for (const tradeNo of [undefined, "", "  ", 123]) {
      const body: Record<string, string | number> = { code: 0, pay_type: "jump", pay_info: "https://cashier.example/pay", timestamp: "1721206072" };
      if (tradeNo !== undefined) body.trade_no = tradeNo;
      globalThis.fetch = async () => epayJsonResponse(body);
      await assert.rejects(() => adapter.create({ orderNo: "ORD-NO-TRADE", amount: 100, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.9" }), /EPAY_CREATE_INVALID_RESPONSE/);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay V2 active query confirms paid orders through the signed response", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return epayJsonResponse({ code: 0, trade_no: "TRADE-9", out_trade_no: "ORD-EP-5", status: 1, money: "12.34", timestamp: "1721206072" });
  };
  try {
    const adapter = createProviderAdapter("EPAY", epayRsaConfig);
    const result = await adapter.query!({ orderNo: "ORD-EP-5", paymentOrderNo: "TRADE-9", amount: 1234 });
    assert.deepEqual(result, { provider: "EPAY", verified: true, orderNo: "ORD-EP-5", paymentOrderNo: "TRADE-9", amount: 1234, status: "PAID", message: "EPAY_QUERY" });
    const body = new URLSearchParams(await requests[0]!.text());
    assert.equal(requests[0]!.url, "https://epay.example/api/pay/query");
    assert.equal(body.get("out_trade_no"), "ORD-EP-5");
    assert.ok(body.get("sign"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay V2 rejects unsigned query responses and legacy MD5 keeps no query support", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const adapter = createProviderAdapter("EPAY", epayRsaConfig);
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, trade_no: "TRADE-9", out_trade_no: "ORD-EP-5", status: 1, money: "12.34", timestamp: "1721206072", sign_type: "RSA", sign: "forged" }), { status: 200 });
    const result = await adapter.query!({ orderNo: "ORD-EP-5", amount: 1234 });
    assert.deepEqual(result, { provider: "EPAY", verified: false, orderNo: "ORD-EP-5", paymentOrderNo: undefined, status: "PENDING", message: "EPAY_QUERY_FAILED" });

    const legacy = createProviderAdapter("EPAY", epayConfig);
    assert.equal(legacy.query, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay configuration defaults to legacy MD5 and requires the matching secrets", () => {
  assert.equal(parseEpayConfig(JSON.stringify(epayConfig)).signType, "MD5");
  assert.equal((parseProviderConfig("EPAY", JSON.stringify(epayConfig)) as { signType?: string }).signType, "MD5");
  assert.equal(parseEpayConfig(JSON.stringify(epayRsaConfig)).signType, "RSA");
  assert.throws(() => parseEpayConfig(JSON.stringify({ ...epayConfig, key: "" })), /key/);
  assert.throws(() => parseEpayConfig(JSON.stringify({ ...epayRsaConfig, merchantPrivateKey: "" })), /merchantPrivateKey/);
  assert.throws(() => parseEpayConfig(JSON.stringify({ ...epayRsaConfig, platformPublicKey: "" })), /platformPublicKey/);
  assert.throws(() => parseEpayConfig(JSON.stringify({ ...epayConfig, signType: "SHA1" })), /signType/);
});

test("Epay V2 supports PKCS#1 PEM, bare Base64 keys, BOM/zero-width chars, and literal newlines", async () => {
  const originalFetch = globalThis.fetch;
  const pkcs1PrivatePem = testKeyPair.privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const pkcs1PublicPem = testKeyPair.publicKey.export({ type: "pkcs1", format: "pem" }).toString();
  const dirtyPrivatePem = `\uFEFF${pkcs1PrivatePem.replace(/\r?\n/g, "\\n")}\u200B`;
  const dirtyPublicPem = `\u200B${pkcs1PublicPem.replace(/\r?\n/g, "\\n")}\uFEFF`;
  let capturedRequest: Request | undefined;
  globalThis.fetch = async (input, init) => {
    capturedRequest = new Request(input, init);
    return epayJsonResponse({ code: 0, trade_no: "TRADE-PKCS1", pay_type: "jump", pay_info: "https://cashier.example/pay/pkcs1", timestamp: "1721206072" });
  };
  try {
    const pemAdapter = createProviderAdapter("EPAY", { ...epayRsaConfig, merchantPrivateKey: dirtyPrivatePem, platformPublicKey: dirtyPublicPem });
    const pemPayment = await pemAdapter.create({ orderNo: "ORD-EP-PKCS1", amount: 500, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.10" });
    assert.deepEqual(pemPayment, { mode: "redirect", url: "https://cashier.example/pay/pkcs1", paymentOrderNo: "TRADE-PKCS1" });
    const body = new URLSearchParams(await capturedRequest!.text());
    const unsigned = Object.fromEntries([...body].filter(([key]) => key !== "sign"));
    assert.equal(body.get("sign"), epaySign(unsigned));

    const bareAdapter = createProviderAdapter("EPAY", { ...epayRsaConfig, merchantPrivateKey: rawPemBody(pkcs1PrivatePem), platformPublicKey: rawPemBody(pkcs1PublicPem) });
    const barePayment = await bareAdapter.create({ orderNo: "ORD-EP-BARE", amount: 500, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.10" });
    assert.equal(barePayment.paymentOrderNo, "TRADE-PKCS1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay V2 verifies PHP responses that omit code=0 from signature and handle booleans", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/api/pay/create")) {
      const signedFields = { trade_no: "TRADE-PHP", pay_type: "jump", pay_info: "https://cashier.example/pay/php", timestamp: "1721206072", ok: 1 };
      return new Response(JSON.stringify({ code: 0, ...signedFields, ok: true, sign_type: "RSA", sign: epaySign(signedFields) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const querySigned = { trade_no: "TRADE-PHP", out_trade_no: "ORD-EP-PHP", status: 1, money: "12.34", timestamp: "1721206072" };
    return new Response(JSON.stringify({ code: 0, ...querySigned, sign_type: "RSA", sign: epaySign(querySigned) }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createProviderAdapter("EPAY", epayRsaConfig);
    const created = await adapter.create({ orderNo: "ORD-EP-PHP", amount: 1234, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.10" });
    assert.equal(created.paymentOrderNo, "TRADE-PHP");

    const queried = await adapter.query!({ orderNo: "ORD-EP-PHP", paymentOrderNo: "TRADE-PHP", amount: 1234 });
    assert.deepEqual(queried, { provider: "EPAY", verified: true, orderNo: "ORD-EP-PHP", paymentOrderNo: "TRADE-PHP", amount: 1234, status: "PAID", message: "EPAY_QUERY" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay V2 verify tolerates GET callbacks where plus became space", async () => {
  const adapter = createProviderAdapter("EPAY", epayRsaConfig);
  let baseFields: Record<string, string> = {};
  let validSign = "";
  for (let attempt = 0; attempt < 100; attempt += 1) {
    baseFields = {
      pid: "1000",
      trade_no: `TRADE-${attempt}`,
      out_trade_no: `ORD-EP-GET-${attempt}`,
      type: "alipay",
      name: "Order",
      money: "12.34",
      trade_status: "TRADE_SUCCESS",
      timestamp: "1721206072",
    };
    validSign = epaySign(baseFields);
    if (validSign.includes("+")) break;
  }
  assert.ok(validSign.includes("+"));
  const verified = await adapter.verify({
    payload: {
      ...baseFields,
      sign_type: "RSA",
      sign: validSign.replace(/\+/g, " "),
    },
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.status, "PAID");
  assert.equal(verified.orderNo, baseFields.out_trade_no);
});

test("Epay V2 create preserves error codes while attaching sanitized gateway details", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ code: -3, msg: "商户签名错误 https://internal.example/secret abcdefghijklmnopqrstuvwxyz0123456" }), { status: 200 });
    const adapter = createProviderAdapter("EPAY", epayRsaConfig);
    let caught: (Error & { detail?: string }) | undefined;
    try {
      await adapter.create({ orderNo: "ORD-ERR-1", amount: 100, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.10" });
    } catch (error) {
      caught = error as Error & { detail?: string };
    }
    assert.equal(caught?.message, "EPAY_CREATE_SIGNATURE_REJECTED");
    assert.equal(caught?.detail, "商户签名错误 [url] [token]");

    globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, trade_no: "TRADE-NOSIGN", pay_type: "jump", pay_info: "https://cashier.example/pay/nosign" }), { status: 200 });
    let missingSignError: (Error & { detail?: string }) | undefined;
    try {
      await adapter.create({ orderNo: "ORD-ERR-2", amount: 100, subject: "Order", notifyUrl: epayRsaConfig.notifyUrl, returnUrl: epayRsaConfig.returnUrl, clientIp: "203.0.113.10" });
    } catch (error) {
      missingSignError = error as Error & { detail?: string };
    }
    assert.equal(missingSignError?.message, "EPAY_RESPONSE_SIGNATURE_INVALID");
    assert.equal(missingSignError?.detail, "missing_sign");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PaymentFlowService records sanitized Epay gateway detail in CREATE_FAILED logs", async () => {
  const originalFetch = globalThis.fetch;
  const context = createTestDatabase();
  globalThis.fetch = async () => new Response(JSON.stringify({ code: -3, msg: "签名验证失败 https://leak.example/debug secret_token_1234567890123456789012" }), { status: 200 });
  try {
    const now = Date.now();
    seedSiteSettings(context.sqlite, { siteUrl: "https://shop.example" });
    context.sqlite.query("INSERT INTO paymentProvider (provider, instanceKey, name, displayName, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('EPAY', 'epay_rsa', 'Epay RSA', 'Epay RSA', 1, 10, ?, ?, ?)").run(JSON.stringify(epayRsaConfig), now, now);
    const providerRow = context.sqlite.query("SELECT id FROM paymentProvider WHERE instanceKey = 'epay_rsa'").get() as { id: number };
    const { productId, skuId } = seedProduct(context.sqlite, { name: "Epay Test", slug: "epay-test", paymentProviderIdsJson: JSON.stringify([providerRow.id]), sku: { price: 1000, fixedDeliveryContent: "CODE-1" } });

    await assert.rejects(() => new PaymentFlowService(context.database).create({
      productId,
      productSkuId: skuId,
      quantity: 1,
      paymentProviderId: providerRow.id,
      paymentChannel: "alipay",
      contactType: "EMAIL",
      contactValue: "buyer@example.com",
    }, null, "zh-CN", "203.0.113.10"), /PAYMENT_CREATE_FAILED/);

    const log = context.sqlite.query("SELECT message, rawPayload FROM paymentLog WHERE eventType = 'CREATE_FAILED' ORDER BY id DESC LIMIT 1").get() as { message: string; rawPayload: string };
    assert.equal(log.message, "EPAY_CREATE_SIGNATURE_REJECTED: 签名验证失败 [url] [token]");
    assert.deepEqual(JSON.parse(log.rawPayload), {
      error: "EPAY_CREATE_SIGNATURE_REJECTED",
      detail: "签名验证失败 [url] [token]",
    });
  } finally {
    globalThis.fetch = originalFetch;
    context.close();
  }
});

test("Epay adapter creates a signed redirect URL", async () => {
  const adapter = createProviderAdapter("EPAY", epayConfig);
  const payment = await adapter.create({ orderNo: "ORD-1", amount: 1234, subject: "Order", channel: "wxpay", notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl });
  assert.equal(payment.mode, "redirect");
  const url = new URL(payment.url!);
  assert.equal(url.pathname, "/submit.php");
  assert.equal(url.searchParams.get("pid"), "1000");
  assert.equal(url.searchParams.get("type"), "wxpay");
  assert.equal(url.searchParams.get("money"), "12.34");
  assert.equal(url.searchParams.get("sign_type"), "MD5");
  assert.ok(url.searchParams.get("sign"));
});

test("Epay V1 redirect matches the original URL and signature without a client IP", async () => {
  for (const signType of [undefined, "MD5"]) {
    const config = signType === undefined ? epayConfig : { ...epayConfig, signType };
    const adapter = createProviderAdapter("EPAY", config);
    for (const channel of [undefined, "alipay", "wxpay"] as const) {
      for (const subject of ["Order 中文 & =", " "]) {
        const values = { pid: config.pid, type: channel === "wxpay" ? "wxpay" : "alipay", out_trade_no: "ORD-V1", notify_url: config.notifyUrl, return_url: config.returnUrl, name: subject, money: "12.34" };
        const sign = createHash("md5").update(Object.entries(values).filter(([, value]) => value !== "").sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("&") + config.key).digest("hex");
        const payment = await adapter.create({ orderNo: "ORD-V1", amount: 1234, subject, channel, notifyUrl: config.notifyUrl, returnUrl: config.returnUrl });
        assert.deepEqual(payment, { mode: "redirect", url: `${config.baseUrl}/submit.php?${new URLSearchParams({ ...values, sign, sign_type: "MD5" })}`, paymentOrderNo: "ORD-V1" });
        assert.equal(adapter.query, undefined);
      }
    }
  }
});

test("Epay V1 callbacks retain original sorting, whitespace and extension signing rules", async () => {
  const adapter = createProviderAdapter("EPAY", epayConfig);
  for (const signType of [undefined, "", "MD5"]) {
    const values = { pid: "1000", out_trade_no: "ORD-V1", trade_no: "TRADE-V1", money: "12.34", trade_status: "TRADE_SUCCESS", name: " ", __meta: "extension", A: "upper", a: "lower", empty: "" };
    const sign = createHash("md5").update(Object.entries(values).filter(([, value]) => value !== "").sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("&") + epayConfig.key).digest("hex");
    const parameters = new URLSearchParams({ ...values, sign });
    if (signType !== undefined) parameters.set("sign_type", signType);
    for (const method of ["GET", "POST"]) {
      const payload = normalizePaymentCallbackPayload(method, `https://shop.example/notify?${parameters}`, method === "POST" ? parameters.toString() : "", "EPAY");
      const verified = await adapter.verify({ payload });
      assert.equal(verified.verified, true);
      assert.equal(verified.status, "PAID");
      assert.equal(verified.amount, 1234);
      assert.equal((await adapter.verify({ payload: { ...payload, __meta: "tampered" } })).verified, false);
      assert.equal((await adapter.verify({ payload: { ...payload, sign_type: "RSA" } })).verified, false);
    }
  }
});

test("BEpusdt and Stripe adapters create provider requests and surface failures", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.includes("bepusdt")) return new Response(`\uFEFF${JSON.stringify({ status_code: 200, data: { payment_url: "https://cashier.example/pay", trade_id: "TRADE-1" } })}`, { status: 200 });
    return new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.example/session" }), { status: 200 });
  };
  try {
    const bepusdt = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const bepPayment = await bepusdt.create({ orderNo: "ORD-2", amount: 200, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    assert.deepEqual(bepPayment, { mode: "redirect", url: "https://cashier.example/pay", paymentOrderNo: "TRADE-1" });

    const stripe = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    const stripePayment = await stripe.create({ orderNo: "ORD-3", amount: 1234, subject: "Order", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    assert.equal(stripePayment.paymentOrderNo, "cs_1");
    assert.equal(requests.length, 2);
    assert.equal(JSON.parse(await requests[0]!.text()).signature.length, 32);
    const stripePayload = new URLSearchParams(await requests[1]!.text());
    assert.equal(stripePayload.has("payment_method_types[]"), false);
    assert.equal(stripePayload.get("line_items[0][price_data][unit_amount]"), "1234");
    assert.equal(stripePayload.get("metadata[orderNo]"), "ORD-3");
    assert.equal(stripePayload.get("payment_intent_data[metadata][orderNo]"), "ORD-3");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay accepts raw Base64 keys and preserves a complete sandbox gateway URL", async () => {
  const adapter = createProviderAdapter("ALIPAY", {
    schemaVersion: 1,
    modes: ["web"],
    baseUrl: "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
    appId: "app-1",
    sellerId: "seller-1",
    privateKey: rawPemBody(testPrivateKey),
    alipayPublicKey: rawPemBody(testPublicKey),
    notifyUrl: "https://shop.example/notify",
    returnUrl: "https://shop.example/result",
  });

  const payment = await adapter.create({ orderNo: "ORD-raw-key", amount: 1234, subject: "Order", channel: "web", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
  const url = new URL(payment.url!);
  assert.equal(url.pathname, "/gateway.do");
  assert.equal(url.searchParams.get("method"), "alipay.trade.page.pay");
  assert.ok(url.searchParams.get("sign"));
});

test("Alipay treats a missing provider trade as verified pending", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    alipay_trade_query_response: {
      code: "40004",
      sub_code: "ACQ.TRADE_NOT_EXIST",
      sub_msg: "交易不存在",
    },
  }), { status: 200 });
  try {
    const adapter = createProviderAdapter("ALIPAY", {
      schemaVersion: 1,
      modes: ["web"],
      baseUrl: "https://openapi.alipay.example",
      appId: "app-1",
      sellerId: "seller-1",
      privateKey: testPrivateKey,
      alipayPublicKey: "unused-for-query",
      notifyUrl: "https://shop.example/notify",
      returnUrl: "https://shop.example/result",
    });
    const result = await adapter.query!({ orderNo: "ORD-missing", amount: 1234 });
    assert.deepEqual(result, {
      provider: "ALIPAY",
      verified: true,
      orderNo: "ORD-missing",
      paymentOrderNo: "ORD-missing",
      amount: undefined,
      status: "PENDING",
      message: "ALIPAY_TRADE_NOT_EXIST",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay keeps other query errors unverified", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    alipay_trade_query_response: {
      code: "40002",
      sub_code: "isv.invalid-signature",
    },
  }), { status: 200 });
  try {
    const adapter = createProviderAdapter("ALIPAY", {
      schemaVersion: 1,
      modes: ["web"],
      baseUrl: "https://openapi.alipay.example",
      appId: "app-1",
      sellerId: "seller-1",
      privateKey: testPrivateKey,
      alipayPublicKey: "unused-for-query",
      notifyUrl: "https://shop.example/notify",
      returnUrl: "https://shop.example/result",
    });
    const result = await adapter.query!({ orderNo: "ORD-failed", amount: 1234 });
    assert.equal(result.verified, false);
    assert.equal(result.status, "PENDING");
    assert.equal(result.message, "ALIPAY_QUERY_FAILED");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay web and face-to-face modes create signed provider requests", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return new Response(JSON.stringify({ alipay_trade_precreate_response: { code: "10000", out_trade_no: "ORD-5", qr_code: "https://qr.example/code" } }), { status: 200 });
  };
  try {
    const adapter = createProviderAdapter("ALIPAY", { schemaVersion: 1, modes: ["web", "face_to_face"], baseUrl: "https://openapi.alipay.example", appId: "app-1", sellerId: "seller-1", privateKey: testPrivateKey, alipayPublicKey: "unused-for-create", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const web = await adapter.create({ orderNo: "ORD-5", amount: 1234, subject: "Order", channel: "web", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    assert.equal(web.mode, "redirect");
    const webUrl = new URL(web.url!);
    assert.equal(webUrl.searchParams.get("method"), "alipay.trade.page.pay");
    assert.ok(webUrl.searchParams.get("sign"));

    const wap = await adapter.create({ orderNo: "ORD-5", amount: 1234, subject: "Order", channel: "wap", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const wapPayload = new URL(wap.url!).searchParams;
    assert.equal(wapPayload.get("method"), "alipay.trade.wap.pay");
    assert.equal(JSON.parse(wapPayload.get("biz_content")!).product_code, "QUICK_WAP_WAY");

    const faceToFace = await adapter.create({ orderNo: "ORD-5", amount: 1234, subject: "Order", channel: "face_to_face", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    assert.deepEqual(faceToFace, { mode: "qr", qrCode: "https://qr.example/code", paymentOrderNo: "ORD-5" });
    assert.equal(requests.length, 1);
    const faceUrl = new URL(requests[0]!.url);
    assert.equal(faceUrl.searchParams.get("method"), "alipay.trade.precreate");
    assert.equal(JSON.parse(faceUrl.searchParams.get("biz_content")!).product_code, "QR_CODE_OFFLINE");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay callbacks require the configured application and seller IDs", async () => {
  const adapter = createProviderAdapter("ALIPAY", { schemaVersion: 1, modes: ["web"], baseUrl: "https://openapi.alipay.example", appId: "expected-app", sellerId: "seller-1", privateKey: testPrivateKey, alipayPublicKey: testPublicKey, notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
  for (const identity of [{ app_id: "other-app", seller_id: "seller-1" }, { app_id: "expected-app", seller_id: "other-seller" }]) {
    const payload = { ...identity, out_trade_no: "ORD-5", trade_no: "TRADE-5", total_amount: "12.34", trade_status: "TRADE_SUCCESS", sign_type: "RSA2" };
    const sign = signData("RSA-SHA256", Buffer.from(canonicalizeAlipayParameters(payload, true)), testPrivateKey).toString("base64");
    const result = await adapter.verify({ payload: { ...payload, sign } });
    assert.equal(result.verified, false);
  }
});

test("Alipay active query rejects a response for another merchant order", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ alipay_trade_query_response: { code: "10000", out_trade_no: "ORD-other", trade_no: "TRADE-5", total_amount: "12.34", trade_status: "TRADE_SUCCESS" } }), { status: 200 });
  try {
    const adapter = createProviderAdapter("ALIPAY", { schemaVersion: 1, modes: ["web"], baseUrl: "https://openapi.alipay.example", appId: "app-1", sellerId: "seller-1", privateKey: testPrivateKey, alipayPublicKey: testPublicKey, notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const result = await adapter.query!({ orderNo: "ORD-5", amount: 1234 });
    assert.deepEqual(result, { provider: "ALIPAY", verified: false, orderNo: "ORD-5", paymentOrderNo: "TRADE-5", amount: 1234, status: "PENDING", message: "ALIPAY_QUERY_FAILED" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay adapter creates a signed provider request", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | undefined;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return new Response(JSON.stringify({ checkoutUrl: "https://hashpay.example/checkout", order: { id: "HP-1" } }), { status: 200 });
  };
  try {
    const adapter = createProviderAdapter("HASHPAY", { schemaVersion: 1, baseUrl: "https://hashpay.example", merchantId: "merchant-1", privateKey: testPrivateKey, currency: "USD", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
    const payment = await adapter.create({ orderNo: "ORD-6", amount: 999, subject: "Order", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
    assert.deepEqual(payment, { mode: "redirect", url: "https://hashpay.example/checkout", paymentOrderNo: "HP-1" });
    assert.equal(request!.headers.get("X-Merchant-Id"), "merchant-1");
    assert.equal(request!.redirect, "manual");
    assert.ok(request!.headers.get("X-Signature"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay callbacks reject invalid decrypted business fields", async () => {
  const adapter = createProviderAdapter("HASHPAY", { schemaVersion: 1, baseUrl: "https://hashpay.example", merchantId: "merchant-1", privateKey: testPrivateKey, currency: "USD", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
  const timestamp = Math.floor(Date.now() / 1000);
  for (const payload of [
    { merchantNo: "", amount: 1, status: "paid" },
    { merchantNo: "ORD-HP-1", amount: 0, status: "paid" },
    { merchantNo: "ORD-HP-1", amount: "invalid", status: "paid" },
  ]) {
    const result = await adapter.verify({ payload: {}, rawBody: await encryptHashpayCallback({ timestamp, payload }) });
    assert.equal(result.verified, false);
    assert.equal(result.message, "HASHPAY_CALLBACK_INVALID");
  }
  const invalidTimestamp = await adapter.verify({ payload: {}, rawBody: await encryptHashpayCallback({ timestamp: "not-an-integer", payload: { merchantNo: "ORD-HP-1", amount: 1 } }) });
  assert.equal(invalidTimestamp.verified, false);
});

const hashpayConfig = {
  schemaVersion: 1,
  baseUrl: "https://hashpay.example",
  merchantId: "merchant-1",
  privateKey: testPrivateKey,
  currency: "USD",
  notifyUrl: "https://shop.example/api/payments/hashpay/notify",
  returnUrl: "https://shop.example/result",
};

function hashpayAdapter() {
  return createProviderAdapter("HASHPAY", hashpayConfig);
}

function hashpayCallback(payload: Record<string, unknown>, timestamp = Math.floor(Date.now() / 1000)) {
  return encryptHashpayCallback({ timestamp, payload });
}

test("HashPay configuration requires an HTTPS origin and allows loopback HTTP", () => {
  const base = {
    schemaVersion: 1,
    merchantId: "merchant-1",
    privateKey: "private-key",
    currency: "USD",
    notifyUrl: "",
    returnUrl: "",
  };
  assert.equal(parseHashpayConfig(JSON.stringify({ ...base, baseUrl: "https://hashpay.example" })).baseUrl, "https://hashpay.example");
  assert.equal(parseHashpayConfig(JSON.stringify({ ...base, baseUrl: "http://localhost:8787" })).baseUrl, "http://localhost:8787");
  assert.throws(() => parseHashpayConfig(JSON.stringify({ ...base, baseUrl: "http://hashpay.example" })), /HTTPS/);
  assert.throws(() => parseHashpayConfig(JSON.stringify({ ...base, baseUrl: "https://hashpay.example/prefix" })), /origin/);
  assert.throws(() => parseHashpayConfig(JSON.stringify({ ...base, baseUrl: "https://user:pass@hashpay.example" })), /origin/);
});

test("HashPay rejects an oversized gateway order id without querying", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "x".repeat(200), amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.message, "HASHPAY_CALLBACK_INVALID");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay callbacks never query the gateway without a gateway order id", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.message, "HASHPAY_CALLBACK_INVALID");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay callbacks cannot confirm an order the gateway still reports pending", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return new Response(JSON.stringify({
      id: "HP-ORDER-1",
      merchantId: "merchant-1",
      merchantNo: "ORD-HP-1",
      amount: 9.99,
      currency: "USD",
      status: "pending",
      paidAt: null,
    }), { status: 200 });
  };
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "HP-ORDER-1", amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.status, "PENDING");
    assert.equal(result.message, "HASHPAY_QUERY_MISMATCH");
    assert.equal(result.orderNo, "ORD-HP-1");
    assert.equal(result.paymentOrderNo, "HP-ORDER-1");
    assert.equal(requests.length, 1);
    const request = requests[0]!;
    assert.equal(request.method, "GET");
    assert.equal(request.redirect, "manual");
    assert.equal(new URL(request.url).pathname, "/api/order/HP-ORDER-1");
    assert.equal(request.headers.get("X-Merchant-Id"), "merchant-1");
    const timestamp = request.headers.get("X-Timestamp")!;
    const signature = request.headers.get("X-Signature")!;
    assert.match(timestamp, /^\d+$/);
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`GET\n/api/order/HP-ORDER-1\n${timestamp}\n`);
    assert.equal(verifier.verify(testPublicKey, signature, "base64"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay confirms an order only when the gateway reports it paid and matching", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: "HP-ORDER-1",
    merchantId: "merchant-1",
    merchantNo: "ORD-HP-1",
    amount: 9.99,
    currency: "USD",
    status: "paid",
    paidAt: 1_800_000_123,
  }), { status: 200 });
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "HP-ORDER-1", amount: 9.99, status: "paid" }),
    });
    assert.deepEqual(result, {
      provider: "HASHPAY",
      verified: true,
      orderNo: "ORD-HP-1",
      paymentOrderNo: "HP-ORDER-1",
      amount: 999,
      currency: "USD",
      status: "PAID",
      message: "HASHPAY_QUERY_VERIFIED",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay rejects a gateway-paid order whose merchant order number differs", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: "HP-ORDER-1",
    merchantId: "merchant-1",
    merchantNo: "ORD-HP-OTHER",
    amount: 9.99,
    currency: "USD",
    status: "paid",
    paidAt: 1_800_000_123,
  }), { status: 200 });
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "HP-ORDER-1", amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.status, "PENDING");
    assert.equal(result.message, "HASHPAY_QUERY_MISMATCH");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay rejects a paid order reported for another merchant id", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: "HP-ORDER-1",
    merchantId: "other-merchant",
    merchantNo: "ORD-HP-1",
    amount: 9.99,
    currency: "USD",
    status: "paid",
    paidAt: 1_800_000_123,
  }), { status: 200 });
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "HP-ORDER-1", amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.message, "HASHPAY_QUERY_MISMATCH");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay rejects a paid gateway order whose amount differs from the callback", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: "HP-ORDER-1",
    merchantId: "merchant-1",
    merchantNo: "ORD-HP-1",
    amount: 1,
    currency: "USD",
    status: "paid",
    paidAt: 1_800_000_123,
  }), { status: 200 });
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "HP-ORDER-1", amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.message, "HASHPAY_QUERY_MISMATCH");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay treats an unavailable order query as retryable, not verified", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("not found", { status: 404 });
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "HP-ORDER-1", amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.status, "PENDING");
    assert.equal(result.message, "HASHPAY_QUERY_FAILED");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay rejects a forged paid callback when the gateway reports the order expired", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: "HP-ORDER-1",
    merchantId: "merchant-1",
    merchantNo: "ORD-HP-1",
    amount: 9.99,
    currency: "USD",
    status: "expired",
    paidAt: null,
  }), { status: 200 });
  try {
    const result = await hashpayAdapter().verify({
      payload: {},
      rawBody: await hashpayCallback({ merchantNo: "ORD-HP-1", orderId: "HP-ORDER-1", amount: 9.99, status: "paid" }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.status, "FAILED");
    assert.equal(result.message, "HASHPAY_QUERY_MISMATCH");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Epay and BEpusdt callbacks enforce signed provider status", async () => {
  const epay = createProviderAdapter("EPAY", epayConfig);
  const epayResult = await epay.verify({ payload: { pid: "1000", out_trade_no: "ORD-7", money: "1.00", trade_status: "TRADE_CLOSED", status: "success", sign: "invalid", sign_type: "MD5" } });
  assert.equal(epayResult.verified, false);
  assert.equal(epayResult.status, "FAILED");

  const bepusdt = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
  const payload = { order_id: "ORD-7", trade_id: "TRADE-7", amount: "1.00", status: "2", optional: "" };
  const canonical = Object.entries(payload).filter(([, value]) => value !== "").sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join("&");
  const signature = createHash("md5").update(`${canonical}secret`).digest("hex");
  const rawBody = JSON.stringify({ ...payload, signature });
  const normalized = normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/bepusdt/notify", rawBody, "BEPUSDT");
  const bepusdtResult = await bepusdt.verify({ payload: normalized, rawBody });
  assert.equal(bepusdtResult.verified, true);
  assert.equal(bepusdtResult.status, "PAID");
});

test("BEpusdt create rejects incomplete or non-success gateway responses", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ status_code: 200, data: {} }), { status: 200 });
  try {
    const adapter = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-8", amount: 100, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" }), /BEPUSDT_CREATE_FAILED/);
    globalThis.fetch = async () => new Response(JSON.stringify({ status_code: 400, data: { payment_url: "https://cashier.example/pay" } }), { status: 200 });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-9", amount: 100, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" }), /BEPUSDT_CREATE_FAILED/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider creates reject successful responses without third-party order IDs", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const bepusdt = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    globalThis.fetch = async () => new Response(JSON.stringify({ status_code: 200, data: { payment_url: "https://cashier.example/pay" } }), { status: 200 });
    await assert.rejects(() => bepusdt.create({ orderNo: "ORD-ID-1", amount: 100, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" }), /BEPUSDT_CREATE_FAILED/);

    const stripe = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    globalThis.fetch = async () => new Response(JSON.stringify({ url: "https://checkout.stripe.example/session" }), { status: 200 });
    await assert.rejects(() => stripe.create({ orderNo: "ORD-ID-2", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" }), /STRIPE_CREATE_FAILED/);

    const hashpay = createProviderAdapter("HASHPAY", { schemaVersion: 1, baseUrl: "https://hashpay.example", merchantId: "merchant-1", privateKey: testPrivateKey, currency: "USD", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
    globalThis.fetch = async () => new Response(JSON.stringify({ checkoutUrl: "https://hashpay.example/checkout", order: {} }), { status: 200 });
    await assert.rejects(() => hashpay.create({ orderNo: "ORD-ID-3", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" }), /HASHPAY_CREATE_FAILED/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Stripe create and query handle non-JSON edge errors without JSON syntax failures", async () => {
  const originalFetch = globalThis.fetch;
  const config = { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" };
  try {
    const adapter = createProviderAdapter("STRIPE", config);
    globalThis.fetch = async () => new Response("error code: 525 ", { status: 525, headers: { "content-type": "text/plain" } });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-525", amount: 100, subject: "Order", notifyUrl: config.notifyUrl, returnUrl: config.returnUrl }), (cause: Error) => cause.message === "STRIPE_CREATE_HTTP_525");

    globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "api_key_expired" } }), { status: 401, headers: { "content-type": "application/json" } });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-401", amount: 100, subject: "Order", notifyUrl: config.notifyUrl, returnUrl: config.returnUrl }), (cause: Error) => cause.message === "STRIPE_CREATE_HTTP_401_API_KEY_EXPIRED");

    globalThis.fetch = async () => new Response("error code: 525 ", { status: 525, headers: { "content-type": "text/plain" } });
    const queried = await adapter.query!({ orderNo: "ORD-525", paymentOrderNo: "cs_1", amount: 100 });
    assert.deepEqual(queried, { provider: "STRIPE", verified: false, orderNo: "ORD-525", paymentOrderNo: "cs_1", status: "PENDING", message: "STRIPE_QUERY_FAILED" });
  } finally { globalThis.fetch = originalFetch; }
});

test("Stripe completed callbacks require a paid Checkout Session", async () => {
  const adapter = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
  const rawBody = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_1", metadata: { orderNo: "ORD-3" }, amount_total: 1234, currency: "usd", payment_status: "unpaid" } } });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = createHmac("sha256", "whsec_test").update(`${timestamp}.${rawBody}`).digest("hex");
  const result = await adapter.verify({ payload: {}, rawBody, headers: new Headers({ "Stripe-Signature": `t=${timestamp},v1=${signature}` }) });
  assert.equal(result.verified, true);
  assert.equal(result.status, "PENDING");
});

test("payment callbacks use provider-compatible text responses", () => {
  assert.deepEqual(paymentCallbackResponse(true), { body: "success", contentType: "text/plain", status: 200 });
  assert.deepEqual(paymentCallbackResponse(false), { body: "fail", contentType: "text/plain", status: 400 });
});

test("Stripe active query verifies order ownership before confirming payment", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ id: "cs_1", metadata: { orderNo: "ORD-4" }, amount_total: 100, currency: "usd", payment_status: "paid" }), { status: 200 });
  try {
    const adapter = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    const result = await adapter.query!({ orderNo: "ORD-4", paymentOrderNo: "cs_1", amount: 100 });
    assert.deepEqual(result, { provider: "STRIPE", verified: true, orderNo: "ORD-4", paymentOrderNo: "cs_1", amount: 100, currency: "usd", status: "PAID", message: "STRIPE_QUERY" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Stripe active query rejects a session owned by another order", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ id: "cs_1", metadata: { orderNo: "ORD-other" }, amount_total: 100, currency: "usd", payment_status: "paid" }), { status: 200 });
  try {
    const adapter = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    const result = await adapter.query!({ orderNo: "ORD-4", paymentOrderNo: "cs_1", amount: 100 });
    assert.deepEqual(result, { provider: "STRIPE", verified: false, orderNo: "ORD-4", paymentOrderNo: "cs_1", status: "PENDING", message: "STRIPE_QUERY_FAILED" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PerPay adapter signs create requests and validates checkout response", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | undefined;
  let createRequest: Request | undefined;
  const token = "pct1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    if (request.url.endsWith("/api/v1/orders")) { createRequest = request; return new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440000", merchant_order_no: "ORD-PP-1", currency: "CNY", checkout: { token, checkout_url: `https://perpay.example/checkout/${token}` } } }), { status: 200, headers: { "content-type": "application/json" } }); }
    return new Response(JSON.stringify({ data: { merchant_order_no: "ORD-PP-1", requested_amount_cents: 1234, currency: "CNY", payment_instructions: { payable_amount_cents: 1235, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code" }, checkout: { status: "OPEN" }, payment: { status: "UNPAID" } } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    const payment = await adapter.create({ orderNo: "ORD-PP-1", amount: 1234, subject: "Order", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    assert.equal(payment.mode, "qr");
    assert.equal(payment.paymentOrderNo, "550e8400-e29b-41d4-a716-446655440000");
    assert.equal(payment.payableAmount, 1235);
    assert.equal(createRequest!.method, "POST");
    assert.equal(createRequest!.headers.get("X-PerPay-Client-Id"), "default");
    assert.match(createRequest!.headers.get("X-PerPay-Signature") ?? "", /^[0-9a-f]{64}$/);
    assert.equal(JSON.parse(await createRequest!.text()).amount_cents, 1234);
    assert.equal(request!.method, "GET");
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay adapter returns the order-bound collection QR and payable amount", async () => {
  const originalFetch = globalThis.fetch;
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const token = "pct1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.endsWith("/api/v1/orders")) {
      return new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440010", merchant_order_no: "ORD-PP-QR", currency: "CNY", checkout: { token, checkout_url: `https://perpay.example/checkout/${token}` } } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ data: { merchant_order_no: "ORD-PP-QR", requested_amount_cents: 1234, currency: "CNY", payment_instructions: { payable_amount_cents: 1235, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code" }, checkout: { status: "OPEN" }, payment: { status: "UNPAID" } } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    const payment = await adapter.create({ orderNo: "ORD-PP-QR", amount: 1234, subject: "Order", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    assert.deepEqual(payment, { mode: "qr", qrCode: "https://qr.alipay.com/fixed-code", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440010", payableAmount: 1235 });
    assert.equal(requests.length, 2);
    assert.equal(new URL(requests[1]!.url).pathname, `/api/public/v1/checkouts/${token}`);
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay adapter rejects checkout state that cannot render a trusted QR", async () => {
  const originalFetch = globalThis.fetch;
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const token = "pct1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const states = [
    { payment_instructions: { payable_amount_cents: 1235, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code with-space" } },
    { payment_instructions: { payable_amount_cents: 1234, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code" } },
    { payment_instructions: null },
  ];
  try {
    for (const state of states) {
      let requestCount = 0;
      globalThis.fetch = async (input, init) => {
        requestCount += 1;
        const request = new Request(input, init);
        if (request.url.endsWith("/api/v1/orders")) return new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440011", merchant_order_no: "ORD-PP-INVALID", currency: "CNY", checkout: { token, checkout_url: `https://perpay.example/checkout/${token}` } } }), { status: 200, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ data: { merchant_order_no: "ORD-PP-INVALID", requested_amount_cents: 1234, currency: "CNY", ...state, checkout: { status: "OPEN" }, payment: { status: "UNPAID" } } }), { status: 200, headers: { "content-type": "application/json" } });
      };
      const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });
      await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-INVALID", amount: 1234, subject: "Order", notifyUrl: "", returnUrl: "" }), /PERPAY_CREATE_CHECKOUT_STATE_INVALID/);
      assert.equal(requestCount, 2);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay webhook verifies raw bytes and maps confirmed events", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440001", event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440002", merchant_order_no: "ORD-PP-2", currency: "CNY", payment_status: "CONFIRMED", requested_amount_cents: 500, payable_amount_cents: 501, received_amount_cents: 501 });
  const digest = createHash("sha256").update(rawBody).digest("hex");
  const keyId = "550e8400-e29b-41d4-a716-446655440003";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440004";
  const eventId = "550e8400-e29b-41d4-a716-446655440001";
  const timestamp = String(Date.now());
  const attempt = "1";
  const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, eventId, attempt, digest].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
  const result = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  assert.deepEqual(result, { provider: "PERPAY", verified: true, orderNo: "ORD-PP-2", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440002", amount: 500, currency: "CNY", status: "PAID", message: "PERPAY_WEBHOOK" });
});

test("PerPay webhook accepts any positive manual settlement amount", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const keyId = "550e8400-e29b-41d4-a716-446655440043";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440044";
  const timestamp = String(Date.now());
  const attempt = "1";
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });

  const verify = async (paymentBasis: "MANUAL" | "INFERRED", receivedAmount: number, eventId: string) => {
    const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: eventId, event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440042", merchant_order_no: "ORD-PP-MANUAL", currency: "CNY", payment_status: "CONFIRMED", payment_basis: paymentBasis, requested_amount_cents: 10_000, payable_amount_cents: 10_005, received_amount_cents: receivedAmount });
    const digest = createHash("sha256").update(rawBody).digest("hex");
    const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, eventId, attempt, digest].join("\n")).digest("hex")}`;
    return adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  };

  const expected = { provider: "PERPAY", verified: true, orderNo: "ORD-PP-MANUAL", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440042", amount: 10_000, currency: "CNY", status: "PAID", message: "PERPAY_WEBHOOK" };
  assert.deepEqual(await verify("MANUAL", 10_001, "550e8400-e29b-41d4-a716-446655440041"), expected);
  assert.deepEqual(await verify("MANUAL", 9_999, "550e8400-e29b-41d4-a716-446655440046"), expected);
  const inferred = await verify("INFERRED", 10_001, "550e8400-e29b-41d4-a716-446655440045");
  assert.equal(inferred.verified, false);
  assert.equal(inferred.message, "PERPAY_WEBHOOK_AMOUNT_INVALID");
  for (const [receivedAmount, eventId] of [[0, "550e8400-e29b-41d4-a716-446655440047"], [-1, "550e8400-e29b-41d4-a716-446655440048"]] as const) {
    const invalid = await verify("MANUAL", receivedAmount, eventId);
    assert.equal(invalid.verified, false);
    assert.equal(invalid.message, "PERPAY_WEBHOOK_AMOUNT_INVALID");
  }
});

test("PerPay refund webhook is acknowledged without payment amount matching", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440011", event_type: "REFUND_UPDATED", order_id: "550e8400-e29b-41d4-a716-446655440012", merchant_order_no: "ORD-PP-REFUND", currency: "CNY", refund_status: "PARTIAL" });
  const digest = createHash("sha256").update(rawBody).digest("hex");
  const keyId = "550e8400-e29b-41d4-a716-446655440013";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440014";
  const eventId = "550e8400-e29b-41d4-a716-446655440011";
  const timestamp = String(Date.now());
  const attempt = "1";
  const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, eventId, attempt, digest].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
  const result = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  assert.deepEqual(result, { provider: "PERPAY", verified: true, orderNo: "ORD-PP-REFUND", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440012", currency: "CNY", status: "PENDING", message: "PERPAY_REFUND_UPDATED" });
});

test("PerPay query does not mark a confirmed order paid without received amount", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440020", merchant_order_no: "ORD-PP-Q1", currency: "CNY", requested_amount_cents: 100, payable_amount_cents: 101, received_amount_cents: null, payment: { status: "CONFIRMED" } } }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", webhookSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", notifyUrl: "", returnUrl: "" });
    const result = await adapter.query!({ orderNo: "ORD-PP-Q1", amount: 100 });
    assert.deepEqual(result, { provider: "PERPAY", verified: false, orderNo: "ORD-PP-Q1", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440020", status: "PENDING", message: "PERPAY_QUERY_FAILED" });
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay rejects string amounts in signed callbacks", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440021", event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440022", merchant_order_no: "ORD-PP-TYPE", currency: "CNY", payment_status: "CONFIRMED", requested_amount_cents: "100", payable_amount_cents: "101", received_amount_cents: "101" });
  const keyId = "550e8400-e29b-41d4-a716-446655440023";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440024";
  const timestamp = String(Date.now());
  const attempt = "1";
  const digest = createHash("sha256").update(rawBody).digest("hex");
  const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, "550e8400-e29b-41d4-a716-446655440021", attempt, digest].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });
  const result = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": "550e8400-e29b-41d4-a716-446655440021", "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  assert.equal(result.verified, false);
  assert.equal(result.message, "PERPAY_WEBHOOK_AMOUNT_INVALID");
});

test("PerPay rejects tampered, stale, and malformed webhook requests", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const event = { schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440031", event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440032", merchant_order_no: "ORD-PP-SIG", currency: "CNY", payment_status: "CONFIRMED", requested_amount_cents: 100, payable_amount_cents: 101, received_amount_cents: 101 };
  const rawBody = JSON.stringify(event);
  const keyId = "550e8400-e29b-41d4-a716-446655440033";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440034";
  const eventId = event.event_id;
  const attempt = "1";
  const sign = (body: string, ts: string) => `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, ts, deliveryId, eventId, attempt, createHash("sha256").update(body).digest("hex")].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });
  const validHeaders = (timestamp: string, signature: string) => new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature });
  const now = String(Date.now());
  const tampered = await adapter.verify({ payload: {}, rawBody: rawBody + " ", rawBodyBytes: new TextEncoder().encode(rawBody + " "), headers: validHeaders(now, sign(rawBody, now)) });
  assert.equal(tampered.verified, false);
  const staleTimestamp = String(Date.now() - 301_000);
  const stale = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: validHeaders(staleTimestamp, sign(rawBody, staleTimestamp)) });
  assert.equal(stale.message, "PERPAY_WEBHOOK_INVALID");
  const malformed = await adapter.verify({ payload: {}, rawBody: "{", rawBodyBytes: new TextEncoder().encode("{"), headers: validHeaders(now, sign("{", now)) });
  assert.equal(malformed.message, "PERPAY_WEBHOOK_INVALID");
});

test("PerPay create rejects redirects and non-JSON responses", async () => {
  const originalFetch = globalThis.fetch;
  const config = { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", webhookSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", notifyUrl: "", returnUrl: "" };
  try {
    const adapter = createProviderAdapter("PERPAY", config);
    globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: "https://evil.example" } });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-HTTP", amount: 100, subject: "Order", notifyUrl: "", returnUrl: "" }), /PERPAY_REDIRECT_REJECTED/);
    globalThis.fetch = async () => new Response("not-json", { status: 200, headers: { "content-type": "text/plain" } });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-HTTP", amount: 100, subject: "Order", notifyUrl: "", returnUrl: "" }), /PERPAY_INVALID_RESPONSE/);
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay create surfaces a redacted provider error code", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "return_url_not_allowed", message: "sensitive details omitted" } }), { status: 422, headers: { "content-type": "application/json" } });
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", webhookSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-ERR", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" }), /PERPAY_API_422_RETURN_URL_NOT_ALLOWED/);
  } finally { globalThis.fetch = originalFetch; }
});
