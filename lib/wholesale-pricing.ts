import { appError } from "@/lib/app-error";
import { formatCentsAsYuan, parseAmountToCents } from "@/lib/payment-utils";

export type WholesaleTier = {
  minQuantity: number;
  price: number;
};

export type WholesaleTierInput = {
  minQuantity: number;
  price: string;
};

export type PublicWholesaleTier = {
  minQuantity: number;
  price: string;
  priceMinor: number;
  basePriceMinor: number;
};

export const MAX_WHOLESALE_TIERS = 20;

export function parseWholesaleTiers(json: string | null | undefined): WholesaleTier[] {
  if (!json) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const byMinQuantity = new Map<number, WholesaleTier>();
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const { minQuantity, price } = entry as Record<string, unknown>;
    if (typeof minQuantity !== "number" || !Number.isSafeInteger(minQuantity) || minQuantity < 2) continue;
    if (typeof price !== "number" || !Number.isSafeInteger(price) || price < 1) continue;
    if (!byMinQuantity.has(minQuantity)) {
      byMinQuantity.set(minQuantity, { minQuantity, price });
    }
  }
  return [...byMinQuantity.values()].sort((a, b) => a.minQuantity - b.minQuantity);
}

export function normalizeWholesaleTiersInput(input: unknown): WholesaleTier[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) appError("PRODUCT_WHOLESALE_PRICING_INVALID");
  if (input.length > MAX_WHOLESALE_TIERS) appError("PRODUCT_WHOLESALE_PRICING_LIMIT_EXCEEDED");

  const seen = new Set<number>();
  const normalized: WholesaleTier[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object") appError("PRODUCT_WHOLESALE_PRICING_INVALID");
    const { minQuantity, price } = entry as Record<string, unknown>;
    if (typeof minQuantity !== "number" || !Number.isSafeInteger(minQuantity) || minQuantity < 2) {
      appError("PRODUCT_WHOLESALE_PRICING_INVALID");
    }
    if (seen.has(minQuantity)) appError("PRODUCT_WHOLESALE_QUANTITY_DUPLICATE");
    if (typeof price !== "string") appError("PRODUCT_WHOLESALE_PRICE_INVALID");
    const cents = parseAmountToCents(price.trim());
    if (!cents || cents < 1) appError("PRODUCT_WHOLESALE_PRICE_INVALID");
    seen.add(minQuantity);
    normalized.push({ minQuantity, price: cents });
  }
  return normalized.sort((a, b) => a.minQuantity - b.minQuantity);
}

export function serializeWholesaleTiers(tiers: readonly WholesaleTier[]): string | null {
  if (!tiers.length) return null;
  const sorted = [...tiers].sort((a, b) => a.minQuantity - b.minQuantity);
  return JSON.stringify(sorted);
}

export function formatWholesaleTiersForAdmin(tiers: readonly WholesaleTier[]): WholesaleTierInput[] {
  return tiers.map((tier) => ({
    minQuantity: tier.minQuantity,
    price: formatCentsAsYuan(tier.price),
  }));
}

export function resolveMatchedWholesaleTier<T extends { minQuantity: number }>(
  tiers: readonly T[],
  quantity: number,
): T | null {
  if (!tiers.length || !Number.isSafeInteger(quantity) || quantity < 1) return null;
  let matched: T | null = null;
  for (const tier of tiers) {
    if (tier.minQuantity <= quantity && (matched === null || tier.minQuantity > matched.minQuantity)) {
      matched = tier;
    }
  }
  return matched;
}

export function resolveSkuOrderPricing(
  basePriceMinor: number,
  tiers: readonly WholesaleTier[],
  quantity: number,
) {
  const safeQuantity = Number.isSafeInteger(quantity) && quantity >= 1 ? quantity : 1;
  const appliedTier = resolveMatchedWholesaleTier(tiers, safeQuantity);
  const isWholesale = appliedTier !== null;
  const baseUnitPriceMinor = appliedTier ? appliedTier.price : basePriceMinor;
  return {
    appliedTier,
    isWholesale,
    baseUnitPriceMinor,
    baseSubtotalMinor: baseUnitPriceMinor * safeQuantity,
  };
}
