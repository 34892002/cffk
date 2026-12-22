import type { PageContextServer } from "vike/types";
import { shouldInjectSiteCustomCode } from "@/lib/validators/custom-code";
import { env } from "@/server/env";
import { getSiteCustomCode } from "@/server/site/public-settings";

export default async function onBeforeRenderHtml(pageContext: PageContextServer) {
  if (!shouldInjectSiteCustomCode(pageContext, env.ADMIN_PATH)) {
    pageContext.siteCustomCode = undefined;
    return;
  }

  try {
    const database = pageContext.env?.DB ?? env.DB;
    if (!database) {
      pageContext.siteCustomCode = undefined;
      return;
    }
    pageContext.siteCustomCode = await getSiteCustomCode(database);
  } catch {
    pageContext.siteCustomCode = undefined;
  }
}
