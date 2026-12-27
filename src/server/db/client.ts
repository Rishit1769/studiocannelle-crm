import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@/generated/prisma/client";
import { normalizeMariaDbUrl } from "./url";

/**
 * Create a Prisma client backed by the MariaDB driver adapter.
 *
 * `useTextProtocol: true` is required under Cloudflare Hyperdrive because
 * Hyperdrive does not support MySQL prepared-statement (`COM_STMT_PREPARE`)
 * messages; see docs/phases/phase-0-compatibility-evidence.md.
 */
export function createPrismaClient(connectionString: string): PrismaClient {
  const adapter = new PrismaMariaDb(normalizeMariaDbUrl(connectionString), {
    useTextProtocol: true,
  });
  return new PrismaClient({ adapter });
}

export type { PrismaClient };
