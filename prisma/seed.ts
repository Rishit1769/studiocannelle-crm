/**
 * Fake demo data for local development only.
 *
 *   DIRECT_DATABASE_URL=mysql://...@127.0.0.1:3306/<db> pnpm db:seed
 *
 * Creates no accounts, passwords or invitations and sends nothing. Records are
 * owned by an administrator that already exists (see `pnpm auth:admin`).
 */
import "dotenv/config";
import { createNodePrismaClient } from "@/server/db/node-client";
import { createClient } from "@/server/services/clients";
import { createEvent } from "@/server/services/work/events";
import { createTask } from "@/server/services/work/tasks";

const DAY = 86_400_000;
const LEADS = [
  { brandName: "Demo Marigold Bakery", stage: "NEW", priority: "WARM", city: "Pune", days: 0 },
  { brandName: "Demo Northwind Yoga", stage: "CONTACTED", priority: "COLD", city: "Delhi", days: 2 },
  { brandName: "Demo Copper Kettle Cafe", stage: "INTERESTED", priority: "HOT", city: "Mumbai", days: -1 },
  { brandName: "Demo Fern & Field", stage: "PROPOSAL_SENT", priority: "HOT", city: "Bengaluru", days: 4 },
  { brandName: "Demo Harbour Clinic", stage: "NEGOTIATION", priority: "WARM", city: "Chennai", days: 6 },
] as const;

async function main() {
  const url = process.env.DIRECT_DATABASE_URL?.trim();
  if (!url) throw new Error("DIRECT_DATABASE_URL is required.");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
    throw new Error("The demo seed only runs against a database on this machine.");
  }
  const db = createNodePrismaClient(url);
  try {
    const owner = await db.user.findFirst({ where: { state: "ACTIVE" }, orderBy: { createdAt: "asc" } });
    if (!owner) throw new Error("Activate an administrator first (docs/runbooks/auth-setup.md).");
    if (await db.client.findFirst({ where: { brandName: { startsWith: "Demo " } } })) {
      console.log("Demo data is already present; nothing changed.");
      return;
    }
    const actor = { userId: owner.id };
    const now = Date.now();
    let firstClientId = "";
    for (const [index, lead] of LEADS.entries()) {
      const { days, ...fields } = lead;
      const { client } = await createClient(db, actor, {
        ...fields,
        ownerId: owner.id,
        estimatedValue: String(50_000 + index * 25_000),
        nextAction: "Follow up (demo)",
        nextActionAt: new Date(now + days * DAY),
      });
      firstClientId ||= client.id;
    }
    const column = await db.taskColumn.findFirst({ orderBy: { position: "asc" } });
    if (column) {
      await createTask(db, actor, { title: "Demo: prepare moodboard", columnId: column.id, clientId: firstClientId });
    }
    await createEvent(db, actor, {
      title: "Demo: discovery call",
      type: "MEETING",
      clientId: firstClientId,
      startsAt: new Date(now + DAY),
      endsAt: new Date(now + DAY + 3_600_000),
      attendeeIds: [owner.id],
    });
    console.log(`Created ${LEADS.length} demo leads, a task and a meeting for ${owner.name}.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Seed failed.");
  process.exitCode = 1;
});
