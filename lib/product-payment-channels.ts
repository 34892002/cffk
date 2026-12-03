import { appError } from "@/lib/app-error";

const MAX_PRODUCT_PAYMENT_PROVIDERS = 100;

/**
 * `null` means the product inherits every enabled payment provider.
 * Stored malformed or empty lists degrade to `null` so a bad row cannot make a
 * product page fail; the admin dialog still surfaces the missing selection.
 */
export function parseProductPaymentProviderIds(json: string | null | undefined): number[] | null {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return null;
    const ids = [...new Set(value.filter((id): id is number => Number.isInteger(id) && id > 0))];
    return ids.length ? ids : null;
  } catch {
    return null;
  }
}

export function isPaymentProviderAllowedForProduct(ids: number[] | null, providerId: number) {
  return ids === null || ids.includes(providerId);
}

/** Admin input is strict: `null` = inherit all, otherwise at least one provider instance. */
export function normalizeProductPaymentProviderIds(input: unknown): number[] | null {
  if (input === null || input === undefined) return null;
  if (!Array.isArray(input)) appError("PRODUCT_PAYMENT_PROVIDER_INVALID");
  const ids = [...new Set(input.filter((id): id is number => Number.isInteger(id) && id > 0))];
  if (!ids.length) appError("PRODUCT_PAYMENT_PROVIDER_REQUIRED");
  if (ids.length > MAX_PRODUCT_PAYMENT_PROVIDERS) appError("PRODUCT_PAYMENT_PROVIDER_INVALID");
  return ids;
}

export function serializeProductPaymentProviderIds(ids: number[] | null) {
  return ids?.length ? JSON.stringify(ids) : null;
}