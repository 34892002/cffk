import { blake2b } from "@noble/hashes/blake2.js";
import { hasNanoAddressShape } from "./nano";

const ALPHABET = "13456789abcdefghijkmnopqrstuwxyz";

/** Checks a Nano address's shape and its Blake2b checksum. */
export function isNanoAddress(value: string) {
  if (!hasNanoAddressShape(value)) return false;
  const encoded = value.slice(value.indexOf("_") + 1);
  let bits = 0n;
  for (const character of encoded) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(character));
  // 4 padding bits, a 256-bit public key, then a 40-bit checksum.
  const bytes = new Uint8Array(38);
  for (let index = 37; index >= 0; index -= 1) { bytes[index] = Number(bits & 0xffn); bits >>= 8n; }
  if (bits !== 0n || bytes[0]! > 0x0f) return false;
  const checksum = blake2b(bytes.subarray(1, 33), { dkLen: 5 }).reverse();
  return checksum.every((byte, index) => byte === bytes[33 + index]);
}

