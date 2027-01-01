/**
 * Nano (XNO) helpers shared by the server and the checkout page.
 *
 * 1 XNO = 10^30 raw. Amounts are kept as raw integer strings and BigInt, never
 * as floating point numbers.
 */

export const NANO_RAW_PER_XNO = 10n ** 30n;

const NANO_ADDRESS_PATTERN = /^(?:nano|xrb)_[13][13456789abcdefghijkmnopqrstuwxyz]{59}$/;
const RAW_PATTERN = /^[1-9][0-9]{0,38}$/;

/** Checks the shape of an address. The checksum is checked on the server (see server/payment/nano.ts). */
export function hasNanoAddressShape(value: string) {
  return NANO_ADDRESS_PATTERN.test(value);
}

export function isRawAmount(value: string) {
  return RAW_PATTERN.test(value);
}

/** Formats a raw amount as an exact XNO decimal string, e.g. "12.000000000000000000000000123456". */
export function rawToXno(raw: bigint | string) {
  const value = typeof raw === "bigint" ? raw : BigInt(raw);
  const whole = value / NANO_RAW_PER_XNO;
  const fraction = (value % NANO_RAW_PER_XNO).toString().padStart(30, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/** Reads `nano:<address>?amount=<raw>`, the payment URI the checkout QR code carries. */
export function parseNanoPaymentUri(value: string): { address: string; raw: string; xno: string } | null {
  const match = /^nano:([a-z0-9_]+)\?amount=([0-9]+)$/.exec(value.trim());
  if (!match || !hasNanoAddressShape(match[1]!) || !isRawAmount(match[2]!)) return null;
  return { address: match[1]!, raw: match[2]!, xno: rawToXno(match[2]!) };
}

/** A decimal price of one XNO in the store currency, such as "5.20". */
export function parseXnoPrice(value: string) {
  const match = /^([0-9]{1,12})(?:\.([0-9]{1,12}))?$/.exec(value.trim());
  if (!match) return null;
  const units = BigInt(`${match[1]}${match[2] ?? ""}`);
  if (units === 0n) return null;
  return { units, scale: 10n ** BigInt((match[2] ?? "").length) };
}
