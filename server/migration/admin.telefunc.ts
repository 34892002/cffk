import { appError } from "@/lib/app-error";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdmin } from "@/server/telefunc-context";
import { exportMigrationData, getMigrationSummary, importMigrationData, previewMigrationImport } from "./service";

type ExportScopesInput = {
  siteSettings: boolean;
  templatesAndPolicies: boolean;
  categories: boolean;
  products: boolean;
  discountCodes: boolean;
  paymentProviders: boolean;
  pushChannels: boolean;
  s3Config: boolean;
  suppliers: boolean;
  cards: boolean;
};

async function internalOnGetMigrationSummary() {
  const { database } = requireAdmin();
  return getMigrationSummary(database);
}

async function internalOnExportMigrationData(input: { scopes: ExportScopesInput; password: string }) {
  const { database, adminUserId } = requireAdmin();
  if (!input || typeof input !== "object" || !input.scopes || typeof input.scopes !== "object") {
    appError("MIGRATION_SCOPE_REQUIRED");
  }
  if (typeof input.password !== "string") {
    appError("MIGRATION_PASSWORD_REQUIRED");
  }
  return exportMigrationData(database, {
    scopes: {
      siteSettings: input.scopes.siteSettings === true,
      templatesAndPolicies: input.scopes.templatesAndPolicies === true,
      categories: input.scopes.categories === true,
      products: input.scopes.products === true,
      discountCodes: input.scopes.discountCodes === true,
      paymentProviders: input.scopes.paymentProviders === true,
      pushChannels: input.scopes.pushChannels === true,
      s3Config: input.scopes.s3Config === true,
      suppliers: input.scopes.suppliers === true,
      cards: input.scopes.cards === true,
    },
    password: input.password,
    adminUserId,
  });
}

async function internalOnPreviewMigrationImport(input: { json: string; conflictMode: "skip" | "overwrite" }) {
  const { database } = requireAdmin();
  if (!input || typeof input !== "object" || typeof input.json !== "string") appError("MIGRATION_JSON_INVALID");
  if (input.conflictMode !== "skip" && input.conflictMode !== "overwrite") appError("MIGRATION_CONFLICT_MODE_INVALID");
  return previewMigrationImport(database, {
    json: input.json,
    conflictMode: input.conflictMode,
  });
}

async function internalOnImportMigrationData(input: { json: string; conflictMode: "skip" | "overwrite" }) {
  const { database } = requireAdmin();
  if (!input || typeof input !== "object" || typeof input.json !== "string") appError("MIGRATION_JSON_INVALID");
  if (input.conflictMode !== "skip" && input.conflictMode !== "overwrite") appError("MIGRATION_CONFLICT_MODE_INVALID");
  return importMigrationData(database, {
    json: input.json,
    conflictMode: input.conflictMode,
  });
}

export const onGetMigrationSummary = telefuncAction(internalOnGetMigrationSummary);
export const onExportMigrationData = telefuncAction(internalOnExportMigrationData);
export const onPreviewMigrationImport = telefuncAction(internalOnPreviewMigrationImport);
export const onImportMigrationData = telefuncAction(internalOnImportMigrationData);
