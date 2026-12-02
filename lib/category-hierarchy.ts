/**
 * Category hierarchy is intentionally limited to two levels: top-level rows
 * have `parentId === null` and children point at a top-level row. These helpers
 * keep ordering and scope logic in one place for the admin and storefront.
 */
export type CategoryHierarchyRow = { id: number; parentId: number | null; sort: number };

/** Depth-first ordering: each top-level category followed by its children. */
export function orderCategoryHierarchy<T extends CategoryHierarchyRow>(rows: readonly T[]): T[] {
  const byParent = new Map<number | null, T[]>();
  for (const row of rows) {
    const key = row.parentId ?? null;
    const list = byParent.get(key);
    if (list) list.push(row);
    else byParent.set(key, [row]);
  }
  const sortRows = (list: T[]) => [...list].sort((a, b) => a.sort - b.sort || a.id - b.id);

  const ordered: T[] = [];
  for (const parent of sortRows(byParent.get(null) ?? [])) {
    ordered.push(parent);
    ordered.push(...sortRows(byParent.get(parent.id) ?? []));
  }
  // Rows whose parent is missing (legacy/inconsistent data) stay visible at the end.
  const placed = new Set(ordered.map((row) => row.id));
  for (const row of rows) if (!placed.has(row.id)) ordered.push(row);
  return ordered;
}

/** The category itself plus its direct children, used for filtering products. */
export function categoryScopeIds(rows: readonly { id: number; parentId: number | null }[], categoryId: number) {
  return [categoryId, ...rows.filter((row) => row.parentId === categoryId).map((row) => row.id)];
}