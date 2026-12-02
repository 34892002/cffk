// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";

import { errorCode } from "../../lib/app-error.ts";
import { onGetCatalogAdminData, onSaveCategory, onSetCategoryFeatured, onSetCategoryStatus } from "../../server/catalog/admin.telefunc.ts";
import { getPublicCatalog } from "../../server/catalog/public.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

describe("featured category", () => {
  test("keeps a single featured category and exposes it publicly", async () => {
    const context = createTestDatabase();
    try {
      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });
      const games = await onSaveCategory({ name: "游戏", slug: "games", sort: 0 });
      const tools = await onSaveCategory({ name: "软件", slug: "software", sort: 1 });
      const now = Date.now();
      context.sqlite.query("INSERT INTO product_v2 (categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (?, '软件商品', 'software-product', 'ACTIVE', 0, ?, ?)").run(tools.id, now, now);
      const product = context.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'software-product'").get() as { id: number };
      context.sqlite.query("INSERT INTO productSku (productId, name, price, status, deliveryType, fixedDeliveryContent, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, 'Default', 100, 'ACTIVE', 'FIXED_CARD', 'X', 1, 1, 0, ?, ?)").run(product.id, now, now);

      await onSetCategoryFeatured({ id: games.id, featured: true });
      let categories = (await onGetCatalogAdminData()).categories;
      expect(categories.filter((item) => item.isFeatured).map((item) => item.id)).toEqual([games.id]);

      await onSetCategoryFeatured({ id: tools.id, featured: true });
      categories = (await onGetCatalogAdminData()).categories;
      expect(categories.filter((item) => item.isFeatured).map((item) => item.id)).toEqual([tools.id]);

      const publicCatalog = await getPublicCatalog(context.database);
      expect(publicCatalog.categories.filter((item) => item.featured).map((item) => item.id)).toEqual([tools.id]);

      context.sqlite.query("UPDATE product_v2 SET status = 'INACTIVE' WHERE id = ?").run(product.id);
      await onSetCategoryStatus({ id: tools.id, status: "DISABLED" });
      categories = (await onGetCatalogAdminData()).categories;
      expect(categories.find((item) => item.id === tools.id)?.isFeatured).toBe(false);
      expect((await getPublicCatalog(context.database)).categories.some((item) => item.id === tools.id)).toBe(false);

      const disabled = await onSetCategoryFeatured({ id: tools.id, featured: true }).then(() => null, (cause: unknown) => cause);
      expect(errorCode(disabled)).toBe("CATEGORY_FEATURED_REQUIRES_ACTIVE");
    } finally {
      context.close();
    }
  });
});