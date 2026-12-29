import "dotenv/config";
import { createNodePrismaClient } from "@/server/db/node-client";
import { resendTransport, runScheduler, webPushTransport } from "@/server/services/work/scheduler";
import { webPushConfig } from "@/server/services/work/push";
import { syncAllCalendars } from "@/server/services/integrations/calendar";
import { syncAllTasks } from "@/server/services/integrations/google-tasks";
import { googleConfig } from "@/server/services/integrations/oauth";

/** One scheduler pass for local development: `pnpm jobs:run`. */
async function main() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is required.");
  const prisma = createNodePrismaClient(url);
  try {
    console.log(await runScheduler(prisma, { transport: resendTransport(process.env as Record<string, string>), pushTransport: webPushTransport(webPushConfig()), appUrl: process.env.APP_BASE_URL }));
    const google = googleConfig();
    if (google) {
      console.log(await syncAllCalendars(prisma, google));
      console.log(await syncAllTasks(prisma, google));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Scheduler failed.");
  process.exitCode = 1;
});
