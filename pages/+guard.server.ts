import { redirect } from "vike/abort";
import type { PageContextServer } from "vike/types";
import { env } from "@/server/env";
import { shouldRedirectUnverifiedUser } from "@/server/auth/unverified-guard";

export function guard(pageContext: PageContextServer) {
  if (
    shouldRedirectUnverifiedUser({
      urlPathname: pageContext.urlPathname,
      unverifiedUser: pageContext.unverifiedUser,
      isAdmin: pageContext.isAdmin,
      adminPath: env.ADMIN_PATH,
    })
  ) {
    throw redirect("/verify-email");
  }
}
