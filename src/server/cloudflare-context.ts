import { getCloudflareContext } from "@opennextjs/cloudflare";

export type RuntimeCloudflareContext = {
  env?: Record<string, unknown>;
  cf?: unknown;
  ctx?: unknown;
};

/**
 * Return the OpenNext/Cloudflare context when one is genuinely available.
 *
 * Self-hosted Node (`next start`) sets SELF_HOSTED=true in its environment.
 * There, calling getCloudflareContext starts a Wrangler platform proxy on every
 * request and makes each request build a request-scoped Prisma pool, which
 * leaks MySQL connections until the server exhausts max_connections. Workers
 * leave the flag unset and keep using the Cloudflare context.
 */
export async function getRuntimeCloudflareContext(): Promise<
  RuntimeCloudflareContext | undefined
> {
  if (process.env.SELF_HOSTED === "true") return undefined;
  try {
    return (await getCloudflareContext({ async: true })) as RuntimeCloudflareContext;
  } catch {
    return undefined;
  }
}
