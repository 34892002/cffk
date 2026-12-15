import { createHash } from "node:crypto";
import type { EpayConfig } from "@/lib/config-schemas";
import type { PaymentAdapter, PaymentNotifyResult, PaymentQueryResult, PaymentResult } from "./types";

type Values = Record<string, string>;

const encoder = new TextEncoder();

function md5(value: string) {
  return createHash("md5").update(value).digest("hex");
}

// Keep V1's original ordering and empty-value rules independent of V2.
function legacySign(values: Values, key: string) {
  return md5(Object.entries(values).filter(([, value]) => value !== "").sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => `${name}=${value}`).join("&") + key);
}

/**
 * V2 uses PHP `ksort`, skipping whitespace-only values and signature fields.
 * Only the callback normalizer's raw-body helper is excluded; extension fields
 * participate with their original, untrimmed values.
 */
function canonical(values: Values) {
  return Object.keys(values)
    .filter((key) => key !== "sign" && key !== "sign_type" && key !== "__raw_body")
    .filter((key) => {
      const value = values[key];
      return typeof value === "string" && value.trim() !== "";
    })
    .sort()
    .map((key) => `${key}=${values[key]}`)
    .join("&");
}

function scalarValues(value: Record<string, unknown>, options: { omitZero?: boolean } = {}) {
  const values: Values = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      if (options.omitZero && item === "0") continue;
      values[key] = item;
    } else if (typeof item === "number" && Number.isFinite(item)) {
      if (options.omitZero && item === 0) continue;
      values[key] = String(item);
    } else if (typeof item === "boolean" && item) {
      // PHP string conversion turns true into "1" and false into "".
      values[key] = "1";
    }
  }
  return values;
}

function hasZeroScalar(value: Record<string, unknown>) {
  return Object.entries(value).some(([key, item]) => key !== "sign" && key !== "sign_type" && (item === 0 || item === "0"));
}

function timingSafeStringEqual(left: string, right: string) {
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  if (leftBytes.length !== rightBytes.length) return false;
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) difference |= leftBytes[index]! ^ rightBytes[index]!;
  return difference === 0;
}

function amount(value: string | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : undefined;
}

function base64Bytes(value: string) {
  const normalized = value.replace(/\s+/g, "");
  try {
    return Uint8Array.from(atob(normalized), (character) => character.charCodeAt(0));
  } catch {
    throw new Error("EPAY_KEY_INVALID");
  }
}

function base64(value: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(value)));
}

type ParsedKeyKind = "pkcs8" | "pkcs1-private" | "spki" | "pkcs1-public" | "raw";

function derLength(length: number) {
  if (length < 0x80) return Uint8Array.from([length]);
  if (length < 0x100) return Uint8Array.from([0x81, length]);
  if (length < 0x10000) return Uint8Array.from([0x82, length >> 8, length & 0xff]);
  return Uint8Array.from([0x83, length >> 16, (length >> 8) & 0xff, length & 0xff]);
}

function concatBytes(...parts: Uint8Array[]) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function derTlv(tag: number, ...parts: Uint8Array[]) {
  const payload = concatBytes(...parts);
  return concatBytes(Uint8Array.from([tag]), derLength(payload.length), payload);
}

// RSA encryption OID 1.2.840.113549.1.1.1 + NULL parameters.
const RSA_ALGORITHM_IDENTIFIER = Uint8Array.from([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);

function wrapPkcs1PrivateKey(pkcs1Der: Uint8Array) {
  return derTlv(0x30, Uint8Array.from([0x02, 0x01, 0x00]), RSA_ALGORITHM_IDENTIFIER, derTlv(0x04, pkcs1Der));
}

function wrapPkcs1PublicKey(pkcs1Der: Uint8Array) {
  return derTlv(0x30, RSA_ALGORITHM_IDENTIFIER, derTlv(0x03, Uint8Array.from([0x00]), pkcs1Der));
}

function parseKey(value: string): { kind: ParsedKeyKind; bytes: Uint8Array } {
  const normalized = value.replace(/[\uFEFF\u200B-\u200D\u2060]/g, "").replace(/\\n/g, "\n").trim();
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,ENCRYPTED/i.test(normalized)) {
    throw new Error("EPAY_KEY_ENCRYPTED");
  }
  let kind: ParsedKeyKind = "raw";
  if (/-----BEGIN RSA PRIVATE KEY-----/.test(normalized)) kind = "pkcs1-private";
  else if (/-----BEGIN PRIVATE KEY-----/.test(normalized)) kind = "pkcs8";
  else if (/-----BEGIN RSA PUBLIC KEY-----/.test(normalized)) kind = "pkcs1-public";
  else if (/-----BEGIN PUBLIC KEY-----/.test(normalized)) kind = "spki";
  const body = normalized.replace(/-----BEGIN [^-]+-----/g, "").replace(/-----END [^-]+-----/g, "").replace(/\s+/g, "");
  if (!body || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) throw new Error("EPAY_KEY_INVALID");
  return { kind, bytes: base64Bytes(body) };
}

const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

async function importPrivateKey(privateKey: string) {
  const parsed = parseKey(privateKey);
  try {
    if (parsed.kind === "pkcs1-private") {
      return await crypto.subtle.importKey("pkcs8", wrapPkcs1PrivateKey(parsed.bytes), rsa, false, ["sign"]);
    }
    try {
      return await crypto.subtle.importKey("pkcs8", parsed.bytes, rsa, false, ["sign"]);
    } catch {
      if (parsed.kind !== "raw") throw new Error("EPAY_PRIVATE_KEY_INVALID");
      // Bare Base64 keys without PEM headers may still be unencrypted PKCS#1 DER.
      return await crypto.subtle.importKey("pkcs8", wrapPkcs1PrivateKey(parsed.bytes), rsa, false, ["sign"]);
    }
  } catch {
    throw new Error("EPAY_PRIVATE_KEY_INVALID");
  }
}

async function importVerifyKey(publicKey: string) {
  const parsed = parseKey(publicKey);
  if (parsed.kind === "pkcs1-public") {
    return await crypto.subtle.importKey("spki", wrapPkcs1PublicKey(parsed.bytes), rsa, false, ["verify"]);
  }
  try {
    return await crypto.subtle.importKey("spki", parsed.bytes, rsa, false, ["verify"]);
  } catch {
    if (parsed.kind !== "raw") throw new Error("EPAY_KEY_INVALID");
    return await crypto.subtle.importKey("spki", wrapPkcs1PublicKey(parsed.bytes), rsa, false, ["verify"]);
  }
}

async function rsaSign(text: string, privateKey: string) {
  const key = await importPrivateKey(privateKey);
  return base64(await crypto.subtle.sign(rsa, key, encoder.encode(text)));
}

async function verifyWithSignature(key: CryptoKey, signature: string, data: Uint8Array) {
  try {
    return await crypto.subtle.verify(rsa, key, base64Bytes(signature), data);
  } catch {
    return false;
  }
}

async function rsaVerify(text: string, signature: string, publicKey: string) {
  if (!signature) return false;
  try {
    const key = await importVerifyKey(publicKey);
    const data = encoder.encode(text);
    if (await verifyWithSignature(key, signature, data)) return true;
    // Query-string callbacks sometimes turn unencoded "+" characters into spaces.
    if (signature.includes(" ")) return await verifyWithSignature(key, signature.replace(/ /g, "+"), data);
    return false;
  } catch {
    return false;
  }
}

async function verifyResponseSignature(body: Record<string, unknown>, publicKey: string) {
  const signature = typeof body.sign === "string" ? body.sign : "";
  if (!signature) return false;
  if (await rsaVerify(canonical(scalarValues(body)), signature, publicKey)) return true;
  // PHP 7.x Epay V2 servers often omit 0/"0" (e.g. code=0) via `$v != ''` when signing.
  if (hasZeroScalar(body) && await rsaVerify(canonical(scalarValues(body, { omitZero: true })), signature, publicKey)) return true;
  return false;
}

async function readObject(response: Response) {
  const text = await response.text();
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function isSuccessCode(code: unknown) {
  return code === 0 || code === "0";
}

function codeDetail(code: unknown) {
  if (typeof code === "number" && Number.isInteger(code)) return String(code);
  if (typeof code === "string" && /^-?\d{1,6}$/.test(code)) return code;
  return "UNKNOWN";
}

function sanitizeDetail(detail: unknown) {
  if (typeof detail !== "string") return undefined;
  const cleaned = detail.replace(/https?:\/\/[^\s]+/gi, "[url]").replace(/[A-Za-z0-9+/=_-]{32,}/g, "[token]").replace(/\s+/g, " ").trim().slice(0, 120);
  return cleaned || undefined;
}

function epayError(code: string, detail?: unknown) {
  const error = new Error(code) as Error & { detail?: string };
  const cleaned = sanitizeDetail(detail);
  if (cleaned) error.detail = cleaned;
  return error;
}

function createFailure(prefix: string, code: unknown) {
  // -3 is signature rejection, -4 missing parameters: both point at the merchant
  // configuration, so keep them distinguishable from generic channel failures.
  if (code === -3 || code === "-3") return `${prefix}_SIGNATURE_REJECTED`;
  if (code === -4 || code === "-4") return `${prefix}_PARAMS_REJECTED`;
  return `${prefix}_CODE_${codeDetail(code)}`;
}

function endpoint(config: EpayConfig, path: string) {
  return `${config.baseUrl.replace(/\/+$/, "")}${path}`;
}

function result(provider: "EPAY", values: Omit<PaymentNotifyResult, "provider">): PaymentNotifyResult {
  return { provider, ...values };
}

function epayType(channel?: string) {
  return channel === "wxpay" ? "wxpay" : channel === "qqpay" ? "qqpay" : "alipay";
}

function legacyCreate(config: EpayConfig, input: { orderNo: string; amount: number; subject: string; notifyUrl: string; returnUrl: string; channel?: string }): PaymentResult {
  const values = { pid: config.pid, type: epayType(input.channel), out_trade_no: input.orderNo, notify_url: input.notifyUrl, return_url: input.returnUrl, name: input.subject, money: (input.amount / 100).toFixed(2) };
  const signature = legacySign(values, config.key);
  return { mode: "redirect", url: `${endpoint(config, "/submit.php")}?${new URLSearchParams({ ...values, sign: signature, sign_type: "MD5" })}`, paymentOrderNo: input.orderNo };
}

async function createRsa(config: EpayConfig, input: { orderNo: string; amount: number; subject: string; notifyUrl: string; returnUrl: string; channel?: string; clientIp?: string }) {
  const clientIp = input.clientIp?.trim();
  if (!clientIp) throw new Error("EPAY_CLIENT_IP_REQUIRED");
  const values: Values = {
    pid: config.pid,
    method: "jump",
    type: epayType(input.channel),
    out_trade_no: input.orderNo,
    notify_url: input.notifyUrl,
    return_url: input.returnUrl,
    name: input.subject,
    money: (input.amount / 100).toFixed(2),
    clientip: clientIp,
    timestamp: String(Math.floor(Date.now() / 1000)),
    sign_type: "RSA",
  };
  values.sign = await rsaSign(canonical(values), config.merchantPrivateKey);
  const response = await fetch(endpoint(config, "/api/pay/create"), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(values).toString(),
  });
  const body = await readObject(response);
  if (!response.ok) throw new Error(`EPAY_CREATE_HTTP_${response.status}`);
  if (!body) throw new Error("EPAY_CREATE_INVALID_RESPONSE");
  if (!isSuccessCode(body.code)) throw epayError(createFailure("EPAY_CREATE", body.code), body.msg);
  if (typeof body.sign !== "string" || !body.sign) throw epayError("EPAY_RESPONSE_SIGNATURE_INVALID", "missing_sign");
  if (!await verifyResponseSignature(body, config.platformPublicKey)) throw new Error("EPAY_RESPONSE_SIGNATURE_INVALID");
  if (body.pay_type !== "jump" || typeof body.pay_info !== "string" || !body.pay_info) throw epayError("EPAY_CREATE_FAILED", `pay_type=${String(body.pay_type ?? "")}`);
  let url: URL;
  try { url = new URL(body.pay_info); } catch { throw new Error("EPAY_CREATE_FAILED"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("EPAY_CREATE_FAILED");
  if (typeof body.trade_no !== "string" || !body.trade_no.trim()) throw new Error("EPAY_CREATE_INVALID_RESPONSE");
    const paymentOrderNo = body.trade_no;
  return { mode: "redirect", url: url.toString(), paymentOrderNo } satisfies PaymentResult;
}

async function verifyNotification(config: EpayConfig, payload: Values): Promise<PaymentNotifyResult> {
  const orderNo = payload.out_trade_no;
  const paymentOrderNo = payload.trade_no;
  if (!timingSafeStringEqual(payload.pid ?? "", config.pid)) return result("EPAY", { verified: false, orderNo, paymentOrderNo, status: "FAILED", message: "EPAY_CALLBACK_PID_MISMATCH" });
  const signType = (payload.sign_type || "MD5").toUpperCase();
  if (signType !== config.signType) return result("EPAY", { verified: false, orderNo, paymentOrderNo, status: "FAILED", message: "EPAY_CALLBACK_VERIFY_FAILED" });
  const signature = payload.sign ?? "";
  const values = { ...payload };
  delete values.sign;
  delete values.sign_type;
  const verified = config.signType === "RSA"
    ? await rsaVerify(canonical(values), signature, config.platformPublicKey)
    : Boolean(config.key) && timingSafeStringEqual(signature, legacySign(values, config.key));
  if (!verified) return result("EPAY", { verified: false, orderNo, paymentOrderNo, status: "FAILED", message: "EPAY_CALLBACK_VERIFY_FAILED" });
  const tradeStatus = config.signType === "RSA"
    ? payload.trade_status || ""
    : payload.trade_status || payload.status || "";
  const status = config.signType === "RSA"
    ? tradeStatus === "TRADE_SUCCESS" ? "PAID" : tradeStatus ? "FAILED" : "PENDING"
    : tradeStatus === "TRADE_SUCCESS" || tradeStatus === "success" ? "PAID" : tradeStatus ? "FAILED" : "PENDING";
  return result("EPAY", { verified: true, orderNo, paymentOrderNo, amount: amount(payload.money), status, message: "EPAY_CALLBACK" });
}

function queryFailure(orderNo: string, paymentOrderNo: string | undefined, message: string): PaymentQueryResult {
  return { provider: "EPAY", verified: false, orderNo, paymentOrderNo, status: "PENDING", message };
}

async function queryOrder(config: EpayConfig, input: { orderNo: string; paymentOrderNo?: string; amount: number }): Promise<PaymentQueryResult> {
  try {
    // Querying by the signed merchant order number keeps ownership verification
    // on our side and works even when the attempt lacks a platform trade number.
    const values: Values = { pid: config.pid, out_trade_no: input.orderNo, timestamp: String(Math.floor(Date.now() / 1000)), sign_type: "RSA" };
    values.sign = await rsaSign(canonical(values), config.merchantPrivateKey);
    const response = await fetch(endpoint(config, "/api/pay/query"), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(values).toString(),
    });
    const body = await readObject(response);
    if (!response.ok || !body) return queryFailure(input.orderNo, input.paymentOrderNo, "EPAY_QUERY_FAILED");
    if (!await verifyResponseSignature(body, config.platformPublicKey)) return queryFailure(input.orderNo, input.paymentOrderNo, "EPAY_QUERY_FAILED");
    if (!isSuccessCode(body.code) || body.out_trade_no !== input.orderNo) return queryFailure(input.orderNo, input.paymentOrderNo, "EPAY_QUERY_FAILED");
    const tradeNo = typeof body.trade_no === "string" && body.trade_no ? body.trade_no : input.paymentOrderNo;
    return {
      provider: "EPAY",
      verified: true,
      orderNo: input.orderNo,
      paymentOrderNo: tradeNo,
      amount: amount(typeof body.money === "number" ? String(body.money) : typeof body.money === "string" ? body.money : undefined),
      status: body.status === 1 || body.status === "1" ? "PAID" : "PENDING",
      message: "EPAY_QUERY",
    };
  } catch {
    return queryFailure(input.orderNo, input.paymentOrderNo, "EPAY_QUERY_FAILED");
  }
}

export function createEpayAdapter(config: EpayConfig): PaymentAdapter {
  if (config.signType === "RSA") {
    return {
      create: (input) => createRsa(config, input),
      verify: ({ payload }) => verifyNotification(config, payload),
      query: (input) => queryOrder(config, input),
    };
  }
  return {
    create: async (input) => legacyCreate(config, input),
    verify: ({ payload }) => verifyNotification(config, payload),
  };
}
