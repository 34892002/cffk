import { AppError, errorCode as readErrorCode } from "../../lib/app-error";

/**
 * Resolves to the thrown value (or `null` when the operation succeeds), so a
 * test can assert on the raw cause without a try/catch dance.
 */
export function failure(operation: () => unknown | Promise<unknown>): Promise<unknown> {
  return Promise.resolve().then(operation).then(() => null, (cause) => cause);
}

/**
 * Normalizes any thrown value to an error code. Mirrors the project convention
 * that each diagnostic error carries a stable code, while still surfacing the
 * string form of unexpected errors (e.g. `Error: boom`).
 */
export function extractErrorCode(cause: unknown): string {
  if (cause instanceof AppError) return cause.code;
  const code = readErrorCode(cause);
  return code === "REQUEST_FAILED" ? String(cause) : code;
}

/** Sync variant: returns `null` when the operation does not throw. */
export function captureErrorCode(operation: () => unknown): string | null {
  try {
    operation();
    return null;
  } catch (cause) {
    return extractErrorCode(cause);
  }
}

/** Async variant: returns `null` when the operation resolves. */
export async function captureRejectionCode(operation: () => Promise<unknown>): Promise<string | null> {
  try {
    await operation();
    return null;
  } catch (cause) {
    return extractErrorCode(cause);
  }
}