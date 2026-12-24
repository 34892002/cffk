import type { User } from "better-auth";

declare global {
  const __APP_VERSION__: string;

  namespace Vike {
    interface PageContextServer {
      env: Env;
      // Server-only custom code for SSR injection; never add to passToClient.
      siteCustomCode?: { headCode: string; footerCode: string };
    }
    interface PageContext {
      // Set by `betterAuthSessionMiddleware`; only `user` is passed to public clients.
      user?: User | null;
      unverifiedUser?: {
        id: string;
        name: string;
        email: string;
        pendingEmail: string | null;
      } | null;
      // Server-side authorization state. Never include this in global `passToClient`.
      isAdmin?: boolean;
      rootInitialized?: boolean;
    }
  }
}

export {};
