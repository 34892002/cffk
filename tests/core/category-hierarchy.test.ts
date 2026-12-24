// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";

import { onGetCatalogAdminData, onSaveCategory, onSetCategoryFeatured, onSetCategoryStatus } from "../../server/catalog/admin.telefunc.ts";
import { getPublicCatalog } from "../../server/catalog/public.ts";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { seedProduct } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

function addProduct(context: ReturnType<typeof createTestDatabase>, categoryId: number, slug: string) {
  return seedProduct(context.sqlite, { categoryId, slug, name: slug, sku: { fixedDeliveryContent: "X" } }).productId;
}

describe("two-level category hierarchy", () => {
  test("hides the default category from the storefront", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('默认分类', 'default', 'ACTIVE', 0, ?, ?)").run(now, now);
      const fallback = context.sqlite.query("SELECT id FROM category WHERE slug = 'default'").get() as { id: number };
      addProduct(context, fallback.id, "fallback-product");

      const catalog = await getPublicCatalog(context.database);
      expect(catalog.categories.some((item) => item.slug === "default")).toBe(false);
      const product = catalog.products.find((item) => item.slug === "fallback-product");
      expect(product?.categoryId).toBe(fallback.id);
      expect(product?.categoryName).toBeNull();
    } finally {
      context.close();
    }
  });

  test("rejects third level, keeps hierarchy order, and scopes products by parent", async () => {
    const context = createTestDatabase();
    try {
      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });
      const parent = await onSaveCategory({ name: "游戏", slug: "games", sort: 0 });
      const child = await onSaveCategory({ name: "原神", slug: "genshin", parentId: parent.id, sort: 0 });
      const other = await onSaveCategory({ name: "软件", slug: "software", sort: 1 });
      addProduct(context, child.id, "genshin-top-up");

      expect(await captureRejectionCode(() => onSaveCategory({ name: "深链", slug: "deep", parentId: child.id, sort: 0 }))).toBe("CATEGORY_PARENT_INVALID");
      expect(await captureRejectionCode(() => onSaveCategory({ id: parent.id, name: "游戏", slug: "games", parentId: other.id, sort: 0 }))).toBe("CATEGORY_HAS_CHILDREN");

      // Older admin clients omit parentId when editing; the child must stay nested.
      await onSaveCategory({ id: child.id, name: "原神", slug: "genshin", sort: 0 });
      expect((await onGetCatalogAdminData()).categories.find((item) => item.id === child.id)?.parentId).toBe(parent.id);
      expect(await captureRejectionCode(() => onSetCategoryFeatured({ id: child.id, featured: true }))).toBe("CATEGORY_FEATURED_REQUIRES_TOP_LEVEL");

      const categories = (await onGetCatalogAdminData()).categories;
      expect(categories.map((item) => item.id)).toEqual([parent.id, child.id, other.id]);
      expect(categories.find((item) => item.id === child.id)?.parentId).toBe(parent.id);

      const byParent = await onGetCatalogAdminData({ categoryId: parent.id });
      expect(byParent.items.map((item) => item.name)).toEqual(["genshin-top-up"]);
      const byChild = await onGetCatalogAdminData({ categoryId: child.id });
      expect(byChild.items.map((item) => item.name)).toEqual(["genshin-top-up"]);

      const publicCategories = (await getPublicCatalog(context.database)).categories;
      expect(publicCategories.find((item) => item.id === parent.id)).toMatchObject({ parentId: null });
      expect(publicCategories.find((item) => item.id === child.id)).toMatchObject({ parentId: parent.id });

      const now = Date.now();
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('默认分类', 'default', 'ACTIVE', 99, ?, ?)").run(now, now);
      const fallback = context.sqlite.query("SELECT id FROM category WHERE slug = 'default'").get() as { id: number };
      expect(await captureRejectionCode(() => onSaveCategory({ name: "子分类", slug: "child-of-default", parentId: fallback.id, sort: 0 }))).toBe("CATEGORY_PARENT_INVALID");

      expect(await captureRejectionCode(() => onSetCategoryStatus({ id: parent.id, status: "DISABLED" }))).toBe("CATEGORY_HAS_ACTIVE_PRODUCTS");
    } finally {
      context.close();
    }
  });

  test("orders storefront and admin categories by sort ASC then newest id DESC", async () => {
    const context = createTestDatabase();
    try {
      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });
      const topLater = await onSaveCategory({ name: "二级后排", slug: "top-later", sort: 10 });
      const topOldZero = await onSaveCategory({ name: "旧零排序", slug: "top-old-zero", sort: 0 });
      const topNewZero = await onSaveCategory({ name: "宗门圣物", slug: "top-new-zero", sort: 0 });
      const childLater = await onSaveCategory({ name: "基尼", slug: "ji-ni", parentId: topNewZero.id, sort: 3 });
      const childFirstOld = await onSaveCategory({ name: "太美-旧", slug: "tai-mei-old", parentId: topNewZero.id, sort: 2 });
      const childFirstNew = await onSaveCategory({ name: "太美-新", slug: "tai-mei-new", parentId: topNewZero.id, sort: 2 });

      addProduct(context, topLater.id, "p-top-later");
      addProduct(context, topOldZero.id, "p-top-old-zero");
      addProduct(context, childLater.id, "p-child-later");
      addProduct(context, childFirstOld.id, "p-child-first-old");
      addProduct(context, childFirstNew.id, "p-child-first-new");

      const expectedIds = [
        topNewZero.id,
        childFirstNew.id,
        childFirstOld.id,
        childLater.id,
        topOldZero.id,
        topLater.id,
      ];
      expect((await onGetCatalogAdminData()).categories.map((item) => item.id)).toEqual(expectedIds);
      expect((await getPublicCatalog(context.database)).categories.map((item) => item.id)).toEqual(expectedIds);
    } finally {
      context.close();
    }
  });

  test("orders storefront products by category hierarchy then product sort ASC and newest id DESC", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO category (name, slug, status, sort, createdAt, updatedAt) VALUES ('默认分类', 'default', 'ACTIVE', 0, ?, ?)").run(now, now);
      const fallback = context.sqlite.query("SELECT id FROM category WHERE slug = 'default'").get() as { id: number };

      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });
      const topLater = await onSaveCategory({ name: "二级后排", slug: "top-later", sort: 10 });
      const topFirst = await onSaveCategory({ name: "宗门圣物", slug: "top-first", sort: 0 });
      const childLater = await onSaveCategory({ name: "基尼", slug: "ji-ni", parentId: topFirst.id, sort: 3 });
      const childFirst = await onSaveCategory({ name: "太美", slug: "tai-mei", parentId: topFirst.id, sort: 2 });

      const add = (categoryId: number, slug: string, sort: number) =>
        seedProduct(context.sqlite, { categoryId, slug, name: slug, sort, sku: { fixedDeliveryContent: "X" } }).productId;

      add(fallback.id, "p-default", 0);
      add(topLater.id, "p-top-later", 0);
      add(childLater.id, "p-child-later", 0);
      add(childFirst.id, "p-child-first-old-zero", 0);
      add(childFirst.id, "p-child-first-new-zero", 0);
      add(childFirst.id, "p-child-first-sort-5", 5);
      add(topFirst.id, "p-top-first", 10);

      const catalog = await getPublicCatalog(context.database);
      expect(catalog.products.map((item) => item.slug)).toEqual([
        "p-top-first",
        "p-child-first-new-zero",
        "p-child-first-old-zero",
        "p-child-first-sort-5",
        "p-child-later",
        "p-top-later",
        "p-default",
      ]);
    } finally {
      context.close();
    }
  });
});