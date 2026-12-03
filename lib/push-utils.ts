export const PUSH_MAX_ATTEMPTS = 3;

export type PushTemplateFormat = "text" | "html";

/** HTML-escape a value before it is interpolated into an HTML template. */
export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * `text` templates interpolate values verbatim. `html` templates escape the
 * substituted values and keep line breaks, so buyer input can never inject markup.
 */
export function renderPushTemplate(template: string, variables: Record<string, string | number>, format: PushTemplateFormat = "text") {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const value = String(variables[key] ?? "");
    return format === "html" ? escapeHtml(value).replace(/\r?\n/g, "<br>") : value;
  });
}

/** Plain-text fallback for HTML templates (mail text part and non-email channels). */
export function htmlToText(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\s*(br|hr)\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*(td|th)\s*>/gi, " ")
    .replace(/<\s*\/\s*(p|div|tr|li|h[1-6]|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#0*39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function pushRetryDelayMs(attemptCount: number) {
  return Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** Math.max(0, attemptCount - 1));
}

export function buildSmtpTransport(input: { host: string; port: number; secure: boolean; username?: string; password?: string; authType?: "plain" | "login" | "cram-md5" }) {
  return {
    host: input.host,
    port: input.port,
    secure: input.secure,
    credentials: input.username ? { username: input.username, password: input.password ?? "" } : undefined,
    authType: input.authType ?? "plain",
  };
}

export function buildSmtpMessage(input: { from: string; fromName?: string; to: string; replyTo?: string; subject: string; text?: string; html?: string }) {
  return {
    from: { email: input.from, ...(input.fromName ? { name: input.fromName } : {}) },
    to: input.to,
    reply: input.replyTo || undefined,
    subject: input.subject,
    ...(input.text !== undefined ? { text: input.text } : {}),
    ...(input.html !== undefined ? { html: input.html } : {}),
  };
}

export function smtpSendError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/Specified address is empty string, contains unsupported characters or is too long/i.test(message)) return "EMAIL_SMTP_HOST_INVALID";
  return /network|timeout|temporar|connection|socket/i.test(message) ? "EMAIL_SEND_RETRYABLE" : "EMAIL_SEND_FAILED";
}

export function parseEmailApiSuccessResponse(body: string, maxLength = 64 * 1024) {
  if (body.length > maxLength) throw new Error("EMAIL_SEND_FAILED");
  if (!body.trim()) return {};
  try {
    const value: unknown = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const payload = value as Record<string, unknown>;
    const messageId = typeof payload.id === "string" ? payload.id : typeof payload.messageId === "string" ? payload.messageId : undefined;
    return messageId ? { messageId } : {};
  } catch {
    return {};
  }
}
