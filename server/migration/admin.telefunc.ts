import { appError } from "@/lib/app-error";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdmin } from "@/server/telefunc-context";
import { exportMigrationData, getMigrationSummary, importMigrationData, previewMigrationImport } from "./service";

async function internalOnGetMigrationSummary() {
  const { database } = requireAdmin();
  return getMigrationSummary(database);
}

async function internalOnExportMigrationData(input: { categories: boolean; products: boolean; discountCodes: boolean }) {
  const { database } = requireAdmin();
  if (!input || typeof input !== "object") appError("MIGRATION_SCOPE_REQUIRED");
  return exportMigrationData(database, {
    categories: input.categories === true,
    products: input.products === true,
    discountCodes: input.discountCodes === true,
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
