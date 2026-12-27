import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@/generated/prisma-node/client";
import { normalizeMariaDbUrl } from "./url";

/**
 * Node-only Prisma client for controlled runners (integration tests and
 * scripts). Never import this from request/runtime code — the Cloudflare
 * Worker uses `client.ts`, which is generated with `runtime = "cloudflare"`.
 */
export function createNodePrismaClient(connectionString: string): PrismaClient {
  const adapter = new PrismaMariaDb(normalizeMariaDbUrl(connectionString), {
    useTextProtocol: true,
  });
  return new PrismaClient({ adapter });
}

export type NodePrismaClient = PrismaClient;
