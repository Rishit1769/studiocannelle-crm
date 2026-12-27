import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createPrismaClient, type PrismaClient } from "./client";

type HyperdriveBinding = { connectionString?: string };

export type RuntimeDatabaseConnection = {
  url: string;
  /**
   * True when resolved inside a Cloudflare/OpenNext Worker context. Worker
   * instances must be created per request and never cached at module scope.
   */
  requestScoped: boolean;
};

/**
 * Resolve the runtime database connection.
 *
 * In Cloudflare Workers/OpenNext the connection comes from the Hyperdrive
 * binding (scheme normalized later in `createPrismaClient`). Outside the
 * Worker context (local scripts/tests) `DATABASE_URL` is used. Never fall back
 * to a migration credential: migrations use `DIRECT_DATABASE_URL` separately.
 */
export async function resolveRuntimeDatabaseConnection(): Promise<RuntimeDatabaseConnection> {
  let context: Awaited<ReturnType<typeof getCloudflareContext<Record<string, unknown>, unknown>>> | undefined;
  try {
    context = await getCloudflareContext({ async: true });
  } catch {
    // Not running inside a Cloudflare/OpenNext context.
  }

  if (context) {
    const hyperdrive = (context.env as { HYPERDRIVE?: HyperdriveBinding }).HYPERDRIVE;
    if (hyperdrive?.connectionString) {
      return { url: hyperdrive.connectionString, requestScoped: true };
    }
    const configured = process.env.DATABASE_URL;
    if (configured) {
      return { url: configured, requestScoped: true };
    }
    throw new Error(
      "No database connection configured in Cloudflare context (HYPERDRIVE binding or DATABASE_URL)",
    );
  }

  const configured = process.env.DATABASE_URL;
  if (configured) {
    return { url: configured, requestScoped: false };
  }

  throw new Error("No database connection configured (HYPERDRIVE binding or DATABASE_URL)");
}

export async function resolveRuntimeDatabaseUrl(): Promise<string> {
  const connection = await resolveRuntimeDatabaseConnection();
  return connection.url;
}

let nodeCached: PrismaClient | undefined;
let nodeCachedUrl: string | undefined;

/**
 * Return a Prisma client for the current runtime.
 *
 * Worker-context clients are request-scoped: a new instance is returned on
 * every call so connections/adapters are never shared across requests. Node
 * local usage (scripts/dev outside Workers) may reuse a cached instance for the
 * same connection string.
 */
export async function getPrismaClient(): Promise<PrismaClient> {
  const connection = await resolveRuntimeDatabaseConnection();
  if (connection.requestScoped) {
    return createPrismaClient(connection.url);
  }

  if (!nodeCached || nodeCachedUrl !== connection.url) {
    nodeCached = createPrismaClient(connection.url);
    nodeCachedUrl = connection.url;
  }
  return nodeCached;
}
