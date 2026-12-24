import { redirect } from "vike/abort";
import type { PageContextServer } from "vike/types";

export function guard(pageContext: PageContextServer) {
  if (pageContext.unverifiedUser) throw redirect("/verify-email");
  if (!pageContext.user) throw redirect("/login");
}
