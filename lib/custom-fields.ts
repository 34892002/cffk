import { appError } from "@/lib/app-error";
import { localizeContentText, normalizeContentTranslations, type ContentTranslations } from "@/lib/content-translations";
import { buildLocalizedText, type LocalizedText } from "@/lib/i18n/localized-text";

/** Upper bounds shared by the admin editor, the storefront and the order write path. */
export const CUSTOM_FIELD_LIMITS = {
  fields: 10,
  label: 50,
  placeholder: 100,
  value: 500,
  totalValue: 5_000,
  options: 20,
} as const;

export const CUSTOM_FIELD_TYPES = ["text", "number", "select"] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

const customFieldIdPattern = /^[A-Za-z0-9_-]{1,32}$/;
const numericValuePattern = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

export const CUSTOM_FIELD_TRANSLATION_FIELDS = ["label", "placeholder"] as const;

export type CustomFieldOption = {
  id: string;
  label: string;
};

export type CustomFieldConfig = {
  id: string;
  type: CustomFieldType;
  label: string;
  placeholder?: string;
  pattern?: string;
  required: boolean;
  options?: CustomFieldOption[];
  translations?: ContentTranslations;
};

/** Storefront-facing shape: every display string is resolved for all locales. */
export type PublicCustomFieldOption = {
  id: string;
  label: LocalizedText;
};

export type PublicCustomField = {
  id: string;
  type: CustomFieldType;
  required: boolean;
  label: LocalizedText;
  placeholder: LocalizedText;
  pattern?: string;
  options: PublicCustomFieldOption[];
};

export type CustomFieldValueInput = {
  id: string;
  value: string;
};

export type CustomFieldSnapshot = {
  id: string;
  label: string;
  value: string;
  displayValue?: string;
};

/**
 * Input components may emit numbers for `type="number"`; the order contract and
 * `.trim()`-based validation require strings, so every value crosses this boundary.
 */
export function customFieldInputText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : String(value);
}

function normalizeCustomFieldOptions(input: unknown): CustomFieldOption[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
  if (input.length > CUSTOM_FIELD_LIMITS.options) appError("PRODUCT_CUSTOM_FIELD_INVALID");

  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  return input.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!customFieldIdPattern.test(id) || seenIds.has(id)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
    seenIds.add(id);

    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (!label || label.length > CUSTOM_FIELD_LIMITS.label || seenLabels.has(label)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
    seenLabels.add(label);

    return { id, label };
  });
}

/**
 * Validates and normalizes an admin-submitted custom field configuration.
 * Throws a stable business error so the product save endpoint can reject
 * malformed configurations before writing them to D1.
 */
export function normalizeCustomFieldConfig(input: unknown): CustomFieldConfig[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
  if (input.length > CUSTOM_FIELD_LIMITS.fields) appError("PRODUCT_CUSTOM_FIELD_LIMIT_EXCEEDED");

  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  return input.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!customFieldIdPattern.test(id) || seenIds.has(id)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
    seenIds.add(id);

    const type = record.type === undefined || record.type === null || record.type === "" ? "text" : record.type;
    if (!CUSTOM_FIELD_TYPES.includes(type as CustomFieldType)) appError("PRODUCT_CUSTOM_FIELD_INVALID");

    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (!label || label.length > CUSTOM_FIELD_LIMITS.label || seenLabels.has(label)) appError("PRODUCT_CUSTOM_FIELD_INVALID");
    seenLabels.add(label);

    const placeholder = typeof record.placeholder === "string" ? record.placeholder.trim() : "";
    if (placeholder.length > CUSTOM_FIELD_LIMITS.placeholder) appError("PRODUCT_CUSTOM_FIELD_INVALID");

    if (record.required !== undefined && typeof record.required !== "boolean") appError("PRODUCT_CUSTOM_FIELD_INVALID");

    const options = type === "select" ? normalizeCustomFieldOptions(record.options) : [];
    if (type === "select" && options.length === 0) appError("PRODUCT_CUSTOM_FIELD_INVALID");

    const pattern = type === "select" ? "" : typeof record.pattern === "string" ? record.pattern.trim() : "";
    if (pattern.length > 200) appError("PRODUCT_CUSTOM_FIELD_INVALID");
    if (pattern) {
      try {
        new RegExp(pattern);
      } catch {
        appError("PRODUCT_CUSTOM_FIELD_INVALID");
      }
    }

    const translationFields = [
      ...CUSTOM_FIELD_TRANSLATION_FIELDS,
      ...options.map((option) => `option.${option.id}`),
    ];
    const translations = normalizeContentTranslations(record.translations, translationFields);
    for (const content of Object.values(translations)) {
      if (!content) continue;
      if (content.label && content.label.length > CUSTOM_FIELD_LIMITS.label) appError("PRODUCT_CUSTOM_FIELD_INVALID");
      if (content.placeholder && content.placeholder.length > CUSTOM_FIELD_LIMITS.placeholder) appError("PRODUCT_CUSTOM_FIELD_INVALID");
      for (const [key, value] of Object.entries(content)) {
        if (!value) continue;
        if (key.startsWith("option.") && value.length > CUSTOM_FIELD_LIMITS.label) appError("PRODUCT_CUSTOM_FIELD_INVALID");
      }
    }

    return {
      id,
      type: type as CustomFieldType,
      label,
      ...(placeholder ? { placeholder } : {}),
      ...(pattern ? { pattern } : {}),
      required: record.required === true,
      ...(options.length ? { options } : {}),
      ...(Object.keys(translations).length ? { translations } : {}),
    };
  });
}

/** Reads a stored configuration without throwing; corrupt rows degrade to "no fields". */
export function parseCustomFieldConfig(json: string | null | undefined): CustomFieldConfig[] {
  if (!json) return [];
  try {
    return normalizeCustomFieldConfig(JSON.parse(json));
  } catch {
    return [];
  }
}

export function serializeCustomFieldConfig(fields: CustomFieldConfig[]) {
  return fields.length ? JSON.stringify(fields) : null;
}

/** Resolves the base label/placeholder/options plus zh-TW/en-US translations for the storefront. */
export function buildPublicCustomFields(fields: CustomFieldConfig[]): PublicCustomField[] {
  return fields.map((field) => ({
    id: field.id,
    type: field.type ?? "text",
    required: field.required,
    label: buildLocalizedText(field.label, field.translations, "label"),
    placeholder: buildLocalizedText(field.placeholder ?? "", field.translations, "placeholder"),
    ...(field.pattern ? { pattern: field.pattern } : {}),
    options: (field.options ?? []).map((option) => ({
      id: option.id,
      label: buildLocalizedText(option.label, field.translations, `option.${option.id}`),
    })),
  }));
}

/**
 * Stable fingerprint of the current configuration. The storefront sends it
 * back when placing an order so a changed form can be detected without
 * comparing untrusted field data.
 */
export function customFieldsFingerprint(fields: CustomFieldConfig[]) {
  if (!fields.length) return "";
  const text = JSON.stringify(fields);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Validates buyer input against the current product configuration and returns
 * the snapshot that is stored on the order. Labels are snapshotted so history
 * stays readable after the product is edited or deleted.
 */
export function validateCustomFieldValues(
  config: CustomFieldConfig[],
  input: unknown,
  version: string | null | undefined,
  locale?: string | null,
): CustomFieldSnapshot[] | null {
  if (!config.length) return null;
  if (version !== customFieldsFingerprint(config)) appError("PRODUCT_CUSTOM_FIELDS_CHANGED");

  const provided = new Map<string, string>();
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id.trim() : "";
      const value = typeof record.value === "string" ? record.value.trim() : "";
      if (!customFieldIdPattern.test(id)) continue;
      provided.set(id, value);
    }
  }

  const snapshot: CustomFieldSnapshot[] = [];
  let totalLength = 0;
  for (const field of config) {
    const value = provided.get(field.id) ?? "";
    if (!value) {
      if (field.required) appError("CUSTOM_FIELD_REQUIRED");
      continue;
    }

    let displayValue: string | undefined;
    if (field.type === "select") {
      const option = (field.options ?? []).find((item) => item.id === value);
      if (!option) appError("CUSTOM_FIELD_INVALID_VALUE");
      displayValue = localizeContentText(option.label, field.translations, locale, `option.${option.id}`) ?? option.label;
    } else {
      if (field.pattern) {
        try {
          if (!new RegExp(field.pattern).test(value)) appError("CUSTOM_FIELD_PATTERN_MISMATCH");
        } catch {
          appError("CUSTOM_FIELD_PATTERN_MISMATCH");
        }
      }
      if (field.type === "number" && (!numericValuePattern.test(value) || !Number.isFinite(Number(value)))) appError("CUSTOM_FIELD_INVALID_VALUE");
    }

    if (value.length > CUSTOM_FIELD_LIMITS.value) appError("CUSTOM_FIELD_TOO_LONG");
    totalLength += (displayValue ?? value).length;
    if (totalLength > CUSTOM_FIELD_LIMITS.totalValue) appError("CUSTOM_FIELD_TOO_LONG");

    snapshot.push({
      id: field.id,
      label: localizeContentText(field.label, field.translations, locale, "label") ?? field.label,
      value,
      ...(displayValue ? { displayValue } : {}),
    });
  }
  return snapshot.length ? snapshot : null;
}

export function serializeCustomFieldSnapshot(snapshot: CustomFieldSnapshot[] | null) {
  return snapshot?.length ? JSON.stringify(snapshot) : null;
}

/** Reads an order snapshot without throwing. */
export function parseCustomFieldSnapshot(json: string | null | undefined): CustomFieldSnapshot[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const record = item as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id.trim() : "";
      const label = typeof record.label === "string" ? record.label.trim() : "";
      const fieldValue = typeof record.value === "string" ? record.value : "";
      const displayValue = typeof record.displayValue === "string" ? record.displayValue : "";
      if (!customFieldIdPattern.test(id) || !label || !fieldValue) return [];
      return [{
        id,
        label: label.slice(0, CUSTOM_FIELD_LIMITS.label),
        value: fieldValue.slice(0, CUSTOM_FIELD_LIMITS.value),
        ...(displayValue ? { displayValue: displayValue.slice(0, CUSTOM_FIELD_LIMITS.value) } : {}),
      }];
    });
  } catch {
    return [];
  }
}

/** Plain-text rendering shared by push notifications and order detail pages. */
export function formatCustomFieldsText(
  snapshot: CustomFieldSnapshot[],
  none: string,
  locale: string | null | undefined,
) {
  if (!snapshot.length) return none;
  const separator = locale === "en-US" ? ": " : "：";
  return snapshot.map((field) => `${field.label}${separator}${field.displayValue ?? field.value}`).join("\n");
}