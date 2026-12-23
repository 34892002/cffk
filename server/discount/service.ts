import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { AppError, appError } from "@/lib/app-error";
import { convertFromBaseMinor, formatMinor } from "@/lib/money";
import { parseWholesaleTiers, resolveSkuOrderPricing } from "@/lib/wholesale-pricing";
import { getSiteSettings, storeCurrency, storeExchangeRate } from "@/server/site/public-settings";
import { discountCode, productSku, productV2 } from "@/database/drizzle/schema";

type DiscountCandidate = {
  id: number;
  code: string;
  type: "FIXED" | "PERCENT";
  value: number;
  minAmount: number | null;
  maxUses: number | null;
  usedCount: number;
  reservedCount: number;
  productIds: string | null;
  expiresAt: Date | null;
  isActive: boolean;
};

type PurchasableProduct = {
  productId: number;
  price: number;
  minBuy: number;
  maxBuy: number;
  fulfillmentSource?: string;
  deliveryType?: string;
  wholesalePricingJson?: string | null;
};

export type ValidatedDiscount = {
  id: number;
  code: string;
  discountAmount: number;
  finalAmount: number;
};

export function positiveInteger(value: number, field: string) {
  if (!Number.isFinite(value) || value < 1) appError(`${field}_INVALID`);
  return Math.floor(value);
}

export function calculateDiscount(type: "FIXED" | "PERCENT", value: number, amount: number) {
  return type === "FIXED" ? Math.min(value, amount) : Math.floor(amount * value / 100);
}

const DISCOUNT_CODE_PATTERN = /^[A-Z0-9_-]{2,64}$/;

const publicDiscountErrorCodes = new Set([
  "DISCOUNT_CODE_NOT_FOUND",
  "DISCOUNT_CODE_DISABLED",
  "DISCOUNT_CODE_EXPIRED",
  "DISCOUNT_CODE_EXHAUSTED",
  "DISCOUNT_CODE_MIN_AMOUNT",
  "DISCOUNT_CODE_PRODUCT_NOT_ALLOWED",
]);

/**
 * Collapses coupon validation failures into one code on public endpoints.
 * Distinct codes would tell a guessed code apart from a missing one and turn
 * the endpoint into an enumeration oracle.
 */
export function maskDiscountError(cause: unknown): never {
  if (cause instanceof AppError && publicDiscountErrorCodes.has(cause.code)) appError("DISCOUNT_CODE_UNAVAILABLE");
  throw cause;
}

export function discountAllowsProduct(productIds: string | null, productId: number) {
  if (!productIds?.trim()) return true;
  const allowed = productIds.split(",").map((value) => Number.parseInt(value.trim(), 10)).filter(Number.isInteger);
  return allowed.length === 0 || allowed.includes(productId);
}

export function validateDiscountCandidate(candidate: DiscountCandidate, productId: number, amount: number, now = Date.now()): ValidatedDiscount {
  if (!candidate.isActive) appError("DISCOUNT_CODE_DISABLED");
  if (candidate.expiresAt && candidate.expiresAt.getTime() <= now) appError("DISCOUNT_CODE_EXPIRED");
  if (candidate.maxUses !== null && candidate.usedCount + candidate.reservedCount >= candidate.maxUses) appError("DISCOUNT_CODE_EXHAUSTED");
  if (candidate.minAmount !== null && amount < candidate.minAmount) appError("DISCOUNT_CODE_MIN_AMOUNT");
  if (!discountAllowsProduct(candidate.productIds, productId)) appError("DISCOUNT_CODE_PRODUCT_NOT_ALLOWED");

  const discountAmount = calculateDiscount(candidate.type, candidate.value, amount);
  return { id: candidate.id, code: candidate.code, discountAmount, finalAmount: Math.max(0, amount - discountAmount) };
}


export async function validateDiscountForItem(database: ReturnType<typeof createDrizzleDb>, item: PurchasableProduct, quantity: number, rawCode: string) {
  const canUseWholesale = item.fulfillmentSource !== "SUPPLIER" && item.deliveryType !== "SUPPLIER" && item.deliveryType !== "FIXED_CARD";
  const pricing = resolveSkuOrderPricing(item.price, canUseWholesale ? parseWholesaleTiers(item.wholesalePricingJson) : [], quantity);
  if (pricing.isWholesale) appError("DISCOUNT_CODE_NOT_STACKABLE_WITH_WHOLESALE");
  const code = typeof rawCode === "string" ? rawCode.trim().toUpperCase() : "";
  // Reject malformed input before querying D1; it cannot match a stored code.
  if (!DISCOUNT_CODE_PATTERN.test(code)) appError("DISCOUNT_CODE_NOT_FOUND");
  const originalAmount = pricing.baseSubtotalMinor;
  const [candidate] = await database.select().from(discountCode).where(eq(discountCode.code, code)).limit(1);
  if (!candidate) appError("DISCOUNT_CODE_NOT_FOUND");
  return { originalAmount, ...validateDiscountCandidate(candidate, item.productId, originalAmount) };
}

export async function previewDiscount(database: D1Database, input: { productId: number; productSkuId: number; quantity: number; discountCode: string }) {
  const productId = positiveInteger(input.productId, "PRODUCT_ID");
  const productSkuId = positiveInteger(input.productSkuId, "PRODUCT_SKU_ID");
  const requestedQuantity = positiveInteger(input.quantity, "QUANTITY");
  const db = createDrizzleDb(database);
  const [item] = await db.select({ productId: productSku.productId, price: productSku.price, minBuy: productSku.minBuy, maxBuy: productSku.maxBuy, fulfillmentSource: productSku.fulfillmentSource, deliveryType: productSku.deliveryType, wholesalePricingJson: productSku.wholesalePricingJson }).from(productSku).innerJoin(productV2, eq(productSku.productId, productV2.id)).where(and(eq(productSku.id, productSkuId), eq(productSku.productId, productId), eq(productSku.status, "ACTIVE"), eq(productV2.status, "ACTIVE"))).limit(1);
  if (!item) appError("PRODUCT_NOT_AVAILABLE");

  const quantity = Math.max(item.minBuy, Math.min(item.maxBuy, requestedQuantity));
  const result = await validateDiscountForItem(db, item, quantity, input.discountCode);
  const site = await getSiteSettings(database);
  const currency = storeCurrency(site);
  const rate = storeExchangeRate(site);
  const format = (baseMinor: number) => formatMinor(convertFromBaseMinor(baseMinor, currency, rate), currency);
  return {
    code: result.code,
    currency,
    originalAmount: format(result.originalAmount),
    discountAmount: format(result.discountAmount),
    finalAmount: format(result.finalAmount),
  };
}
