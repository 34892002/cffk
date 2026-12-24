const UNVERIFIED_ALLOWED_PATHS = new Set([
  "/verify-email",
  "/payment-result",
  "/setup",
]);

function normalizePathname(pathname: string) {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed || "/";
}

export function shouldRedirectUnverifiedUser(input: {
  urlPathname: string;
  unverifiedUser?: unknown;
  isAdmin?: boolean;
  adminPath?: string | null;
}): boolean {
  if (!input.unverifiedUser || input.isAdmin) return false;
  const pathname = normalizePathname(input.urlPathname);
  if (UNVERIFIED_ALLOWED_PATHS.has(pathname)) return false;
  const adminPath = input.adminPath?.trim().replace(/^\/+|\/+$/g, "");
  if (adminPath && (pathname === `/${adminPath}` || pathname.startsWith(`/${adminPath}/`))) {
    return false;
  }
  return true;
}
