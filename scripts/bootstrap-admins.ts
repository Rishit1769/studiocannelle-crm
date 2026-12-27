import "dotenv/config";
import { ALLOWED_ADMIN_IDENTITIES } from "@/server/auth/constants";
import { bootstrapAdmins } from "@/server/auth/service";
import { createNodePrismaClient } from "@/server/db/node-client";

/**
 * Controlled production provisioning command for the four approved admin
 * identities. Requires the explicit --confirm-bootstrap flag and a direct
 * Node-runner database URL (DIRECT_DATABASE_URL). Idempotent: existing rows
 * (including ACTIVE accounts, passwords and state) are never modified.
 */
async function main() {
  if (!process.argv.includes("--confirm-bootstrap")) {
    console.error(
      "Refusing to run without explicit intent. Usage: pnpm auth:bootstrap --confirm-bootstrap",
    );
    process.exitCode = 1;
    return;
  }
  const url = process.env.DIRECT_DATABASE_URL?.trim();
  if (!url) {
    console.error("DIRECT_DATABASE_URL is required for the controlled bootstrap runner.");
    process.exitCode = 1;
    return;
  }
  const prisma = createNodePrismaClient(url);
  try {
    const result = await bootstrapAdmins(prisma, ALLOWED_ADMIN_IDENTITIES);
    console.log(
      JSON.stringify({
        created: result.created,
        existing: result.existing,
        identities: result.emails,
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    `Bootstrap failed: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  process.exitCode = 1;
});
