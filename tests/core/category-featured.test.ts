// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";

import { onGetCatalogAdminData, onSaveCategory, onSetCategoryFeatured, onSetCategoryStatus } from "../../server/catalog/admin.telefunc.ts";
import { getPublicCatalog } from "../../server/catalog/public.ts";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { seedProduct } from "../helpers/fixtures.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

describe("featured category", () => {
  test("keeps a single featured category and exposes it publicly", async () => {
    const context = createTestDatabase();
    try {
      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });
      const games = await onSaveCategory({ name: "游戏", slug: "games", sort: 0 });
      const tools = await onSaveCategory({ name: "软件", slug: "software", sort: 1 });
      const { productId } = seedProduct(context.sqlite, { categoryId: tools.id, name: "软件商品", slug: "software-product", sku: { fixedDeliveryContent: "X" } });

      await onSetCategoryFeatured({ id: games.id, featured: true });
      let categories = (await onGetCatalogAdminData()).categories;
      expect(categories.filter((item) => item.isFeatured).map((item) => item.id)).toEqual([games.id]);

      await onSetCategoryFeatured({ id: tools.id, featured: true });
      categories = (await onGetCatalogAdminData()).categories;
      expect(categories.filter((item) => item.isFeatured).map((item) => item.id)).toEqual([tools.id]);

      const publicCatalog = await getPublicCatalog(context.database);
      expect(publicCatalog.categories.filter((item) => item.featured).map((item) => item.id)).toEqual([tools.id]);

      context.sqlite.query("UPDATE product_v2 SET status = 'INACTIVE' WHERE id = ?").run(productId);
      await onSetCategoryStatus({ id: tools.id, status: "DISABLED" });
      categories = (await onGetCatalogAdminData()).categories;
      expect(categories.find((item) => item.id === tools.id)?.isFeatured).toBe(false);
      expect((await getPublicCatalog(context.database)).categories.some((item) => item.id === tools.id)).toBe(false);

      expect(await captureRejectionCode(() => onSetCategoryFeatured({ id: tools.id, featured: true }))).toBe("CATEGORY_FEATURED_REQUIRES_ACTIVE");
    } finally {
      context.close();
    }
  });
});