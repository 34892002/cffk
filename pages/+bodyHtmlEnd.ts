import type { PageContextServer } from "vike/types";

export default function bodyHtmlEnd(pageContext: PageContextServer) {
  return pageContext.siteCustomCode?.footerCode ?? "";
}
