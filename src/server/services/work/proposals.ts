import { actorTimeZone, assertVisibleClient, audit, notFound, stale, WorkError, type Actor, type WorkDb } from "./common";
import { scheduleProposalFollowUp } from "./automation";

const include = {
  client: { select: { id: true, brandName: true } },
  services: { select: { serviceId: true, service: { select: { name: true } } } },
  files: { select: { id: true, name: true, sizeBytes: true }, orderBy: { createdAt: "desc" as const } },
};

const present = <T extends { amount: unknown }>(row: T) => ({ ...row, amount: String(row.amount) });

export async function listProposals(db: WorkDb, actor: Actor, clientId?: string) {
  const rows = await db.proposal.findMany({
    where: { deletedAt: null, client: { deletedAt: null }, ...(clientId ? { clientId } : {}) },
    include,
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
    take: 500,
  });
  return { items: rows.map(present), timeZone: await actorTimeZone(db, actor.userId) };
}

type Content = {
  scope?: string; amount?: string; currency?: string; serviceIds?: string[]; validUntil?: Date | null;
};

/** Each new version is its own row, so an earlier one is never overwritten. */
export async function createProposal(db: WorkDb, actor: Actor, input: Content & { clientId: string; scope: string; amount: string }) {
  const { serviceIds = [], clientId, ...data } = input;
  return db.$transaction(async (tx: WorkDb) => {
    await tx.$queryRaw`SELECT id FROM Client WHERE id = ${clientId} FOR UPDATE`;
    await assertVisibleClient(tx, clientId);
    const last = await tx.proposal.aggregate({ where: { clientId }, _max: { number: true } });
    const row = await tx.proposal.create({
      data: {
        ...data,
        clientId,
        number: (last._max.number ?? 0) + 1,
        createdById: actor.userId,
        services: { create: [...new Set(serviceIds)].map((serviceId) => ({ serviceId })) },
      },
      include,
    });
    await audit(tx, actor.userId, "Proposal", row.id, "proposal.created", { clientId, number: row.number });
    return present(row);
  });
}

const TRANSITIONS: Record<string, string[]> = {
  DRAFT: ["SENT"],
  SENT: ["ACCEPTED", "DECLINED", "EXPIRED"],
  ACCEPTED: [],
  DECLINED: [],
  EXPIRED: [],
};

export async function updateProposal(
  db: WorkDb,
  actor: Actor,
  id: string,
  input: Content & { expectedVersion: number; status?: string },
  now = new Date(),
) {
  const { expectedVersion, status, serviceIds, ...content } = input;
  return db.$transaction(async (tx: WorkDb) => {
    const current = await tx.proposal.findFirst({ where: { id, deletedAt: null, client: { deletedAt: null } }, include: { client: true } });
    if (!current) throw notFound("Proposal");
    if (current.version !== expectedVersion) throw stale();
    const editsContent = serviceIds !== undefined || Object.keys(content).length > 0;
    if (editsContent && current.status !== "DRAFT") {
      throw new WorkError(409, "PROPOSAL_LOCKED", "Only drafts can be edited. Create a new version instead.");
    }
    const changesStatus = status !== undefined && status !== current.status;
    if (changesStatus && !TRANSITIONS[current.status]!.includes(status)) {
      throw new WorkError(400, "INVALID_STATUS", `A ${current.status.toLowerCase()} proposal cannot become ${status.toLowerCase()}.`);
    }
    if (changesStatus && status === "SENT" && current.client.doNotContact) {
      throw new WorkError(409, "DO_NOT_CONTACT", "This client is marked do-not-contact.");
    }
    const result = await tx.proposal.updateMany({
      where: { id, version: expectedVersion, deletedAt: null },
      data: {
        ...content,
        ...(changesStatus ? { status } : {}),
        ...(changesStatus && status === "SENT" ? { sentAt: now } : {}),
        version: { increment: 1 },
      },
    });
    if (result.count !== 1) throw stale();
    if (serviceIds) {
      await tx.proposalService.deleteMany({ where: { proposalId: id } });
      await tx.proposalService.createMany({ data: [...new Set(serviceIds)].map((serviceId) => ({ proposalId: id, serviceId })) });
    }
    if (changesStatus && status === "SENT") await scheduleProposalFollowUp(tx, actor.userId, current.client, now);
    await audit(tx, actor.userId, "Proposal", id, changesStatus ? "proposal.status_changed" : "proposal.updated", {
      number: current.number,
      ...(changesStatus ? { from: current.status, to: status } : {}),
    });
    return present(await tx.proposal.findUnique({ where: { id }, include }));
  });
}

type TemplateInput = {
  serviceId: string; title: string; scope: string; priceMin: string; priceMax: string; currency: string; expectedVersion?: number;
};

export async function listTemplates(db: WorkDb) {
  const rows = await db.serviceTemplate.findMany({
    where: { deletedAt: null },
    include: { service: { select: { name: true } } },
    orderBy: { title: "asc" },
  });
  return rows.map((row: { priceMin: unknown; priceMax: unknown }) => ({ ...row, priceMin: String(row.priceMin), priceMax: String(row.priceMax) }));
}

export async function saveTemplate(db: WorkDb, actor: Actor, id: string | null, input: TemplateInput) {
  const { expectedVersion, ...data } = input;
  if (id) {
    const result = await db.serviceTemplate.updateMany({
      where: { id, version: expectedVersion ?? -1, deletedAt: null },
      data: { ...data, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
  } else {
    id = (await db.serviceTemplate.create({ data })).id as string;
  }
  await audit(db, actor.userId, "ServiceTemplate", id, "template.saved");
  return { id };
}

export async function removeTemplate(db: WorkDb, actor: Actor, id: string) {
  const result = await db.serviceTemplate.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });
  if (result.count !== 1) throw notFound("Template");
  await audit(db, actor.userId, "ServiceTemplate", id, "template.removed");
}
