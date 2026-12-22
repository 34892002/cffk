export const CUSTOM_CODE_MAX_LENGTH = 20_000;

export type CustomCodeSlot = "head" | "footer";

export type CustomCodeErrorCode =
  | "SITE_HEAD_CODE_UNCLOSED"
  | "SITE_HEAD_CODE_INVALID_TAG"
  | "SITE_FOOTER_CODE_UNCLOSED"
  | "SITE_FOOTER_CODE_FORBIDDEN_TAG";

export type CustomCodeValidationResult =
  | { ok: true }
  | { ok: false; code: CustomCodeErrorCode };

export type CustomCodeRouteContext = {
  urlPathname?: string | null;
  routeParams?: { adminPath?: string } | null;
  isErrorPage?: boolean;
  is404?: boolean | null;
};

const HEAD_VOID_TAGS = new Set(["meta", "link"]);
const RAW_CONTAINER_TAGS = new Set(["script", "style", "noscript"]);
const FORBIDDEN_SHELL_TAGS = new Set(["html", "head", "body"]);

function unclosedError(slot: CustomCodeSlot): CustomCodeValidationResult {
  return {
    ok: false,
    code: slot === "head" ? "SITE_HEAD_CODE_UNCLOSED" : "SITE_FOOTER_CODE_UNCLOSED",
  };
}

function forbiddenTagError(slot: CustomCodeSlot): CustomCodeValidationResult {
  return {
    ok: false,
    code: slot === "head" ? "SITE_HEAD_CODE_INVALID_TAG" : "SITE_FOOTER_CODE_FORBIDDEN_TAG",
  };
}

function findTagEnd(input: string, start: number): number {
  let quote: "'" | '"' | null = null;
  for (let i = start + 1; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ">") return i;
  }
  return -1;
}

function findClosingTag(input: string, from: number, tagName: string): number {
  const closingTagRe = new RegExp(`</${tagName}(?:\\s[^>]*)?>`, "gi");
  closingTagRe.lastIndex = from;
  const match = closingTagRe.exec(input);
  return match ? match.index + match[0].length : -1;
}

export function validateCustomCode(raw: string, slot: CustomCodeSlot): CustomCodeValidationResult {
  if (/<\/body(?:\s|>)/i.test(raw)) {
    return forbiddenTagError(slot);
  }

  let i = 0;
  while (i < raw.length) {
    if (raw[i] !== "<") {
      if (slot === "head" && !/\s/.test(raw[i])) {
        return { ok: false, code: "SITE_HEAD_CODE_INVALID_TAG" };
      }
      i++;
      continue;
    }

    if (raw.startsWith("<!--", i)) {
      const end = raw.indexOf("-->", i + 4);
      if (end === -1) return unclosedError(slot);
      i = end + 3;
      continue;
    }

    if (raw.startsWith("<!", i) || raw.startsWith("<?", i)) {
      return forbiddenTagError(slot);
    }

    if (raw.startsWith("</", i)) {
      const tagEnd = findTagEnd(raw, i);
      if (tagEnd === -1) return unclosedError(slot);
      const closeMatch = /^<\/\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(raw.slice(i, tagEnd + 1));
      if (closeMatch) {
        const tagName = closeMatch[1].toLowerCase();
        if (FORBIDDEN_SHELL_TAGS.has(tagName)) return forbiddenTagError(slot);
        if (RAW_CONTAINER_TAGS.has(tagName)) return unclosedError(slot);
      }
      if (slot === "head") return { ok: false, code: "SITE_HEAD_CODE_INVALID_TAG" };
      i = tagEnd + 1;
      continue;
    }

    const openMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>]|$)/.exec(raw.slice(i));
    if (!openMatch) {
      if (slot === "head") return { ok: false, code: "SITE_HEAD_CODE_INVALID_TAG" };
      i++;
      continue;
    }

    const tagEnd = findTagEnd(raw, i);
    if (tagEnd === -1) return unclosedError(slot);

    const tagName = openMatch[1].toLowerCase();
    const tagSource = raw.slice(i, tagEnd + 1);

    if (FORBIDDEN_SHELL_TAGS.has(tagName)) {
      return forbiddenTagError(slot);
    }

    if (RAW_CONTAINER_TAGS.has(tagName)) {
      if (/\/>\s*$/.test(tagSource)) return unclosedError(slot);
      const closeEnd = findClosingTag(raw, tagEnd + 1, tagName);
      if (closeEnd === -1) return unclosedError(slot);
      i = closeEnd;
      continue;
    }

    if (slot === "head" && !HEAD_VOID_TAGS.has(tagName)) {
      return { ok: false, code: "SITE_HEAD_CODE_INVALID_TAG" };
    }

    i = tagEnd + 1;
  }

  return { ok: true };
}

export function sanitizeCustomCodeForInjection(code: string | null | undefined, slot: CustomCodeSlot): string {
  const normalized = typeof code === "string" ? code.trim() : "";
  if (!normalized || normalized.length > CUSTOM_CODE_MAX_LENGTH) return "";
  return validateCustomCode(normalized, slot).ok ? normalized : "";
}

export function shouldInjectSiteCustomCode(context: CustomCodeRouteContext, adminPath?: string | null): boolean {
  if (context.isErrorPage || context.is404) return false;
  if (context.routeParams?.adminPath) return false;

  const rawPathname = (context.urlPathname ?? "/").trim();
  const pathname = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, "") || "/" : rawPathname || "/";

  if (pathname === "/setup" || pathname.startsWith("/setup/")) return false;
  if (pathname === "/_error" || pathname.startsWith("/_error/")) return false;

  if (adminPath) {
    const normalizedAdminPath = adminPath.trim().replace(/^\/+|\/+$/g, "");
    if (normalizedAdminPath && (pathname === `/${normalizedAdminPath}` || pathname.startsWith(`/${normalizedAdminPath}/`))) {
      return false;
    }
  }

  return true;
}
