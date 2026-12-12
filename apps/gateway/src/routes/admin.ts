import type { Env, RequestContext } from "../env";
import { handleAuthRoutes } from "./admin-auth";
import { handleProviderRoutes } from "./admin-providers";
import { handleCredentialRoutes } from "./admin-credentials";
import { handleKeyRoutes } from "./admin-keys";
import { handleCatalogRoutes } from "./admin-catalog";
import { handleCriticRoutes } from "./admin-critic";
import { handleDataRoutes } from "./admin-data";
import { handlePlaygroundRoutes } from "./playground";
import { handleWorkflowRoutes } from "./workflows";
import { unknownAdminRoute } from "./admin-data";

/** Dispatches every protected /admin/api endpoint. */
export async function handleAdminRoutes(env: Env, ctx: RequestContext, path: string): Promise<Response> {
  const handlers = [
    () => handleAuthRoutes(env, ctx, path),
    () => handleKeyRoutes(env, ctx, path),
    () => handleProviderRoutes(env, ctx, path),
    () => handleCredentialRoutes(env, ctx, path),
    () => handleCatalogRoutes(env, ctx, path),
    () => handleCriticRoutes(env, ctx, path),
    () => handleDataRoutes(env, ctx, path),
    () => handlePlaygroundRoutes(env, ctx, path),
    () => handleWorkflowRoutes(env, ctx, path),
  ];
  for (const handler of handlers) {
    const response = await handler();
    if (response) return response;
  }
  throw unknownAdminRoute(path);
}
