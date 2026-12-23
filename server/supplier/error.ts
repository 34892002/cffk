export type SupplierFailureKind = "rejected" | "uncertain" | "duplicate";

export class SupplierDomainError extends Error {
  readonly code: string;
  readonly status: number;
  readonly failureKind: SupplierFailureKind;

  constructor(code: string, status: number, message: string, failureKind: SupplierFailureKind = "uncertain") {
    super(message);
    this.name = "SupplierDomainError";
    this.code = code;
    this.status = status;
    this.failureKind = failureKind;
  }
}

export function supplierError(
  code: string,
  status: number,
  message: string,
  failureKind: SupplierFailureKind = "uncertain",
): SupplierDomainError {
  return new SupplierDomainError(code, status, message, failureKind);
}

export function isDefinitiveSupplierRejection(cause: unknown): boolean {
  return cause instanceof SupplierDomainError && cause.failureKind === "rejected";
}

export function sanitizeSupplierErrorMessage(cause: unknown, fallbackCode: string): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : fallbackCode;
  const cleaned = raw
    .replace(/<[^>]*>/g, "")
    .replace(/(?:https?:)?\/\/[^\s"'<>()[\]\\]+/gi, "[url]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "[host]")
    .replace(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?\b/gi, "[host]")
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, "[token]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 255);
  return cleaned || fallbackCode;
}

/**
 * Only errors that prove the configured account credentials are rejected may
 * quarantine the account. Product, stock, pricing, transport, and response
 * errors are not account failures and must remain retryable.
 */
const ACCOUNT_FAILURE_CODES = new Set([
  "supplier_account_auth_failed",
  "supplier_credentials_invalid",
  "invalid_api_key",
  "invalid_api_secret",
  "invalid_credentials",
  "authentication_failed",
]);

export function isSupplierAccountFailureCode(code: string) {
  // ACG currently exposes all upstream application failures through the
  // generic `acg_request_failed` code. Its human-readable message is not a
  // stable authentication signal, so never quarantine an account from it.
  return ACCOUNT_FAILURE_CODES.has(code);
}

export function isSupplierAccountFailure(cause: unknown) {
  if (!cause || typeof cause !== "object" || !("code" in cause) || typeof cause.code !== "string") return false;
  return isSupplierAccountFailureCode(cause.code);
}
