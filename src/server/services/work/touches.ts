import { WorkError, audit, notFound, type Actor, type WorkDb } from "./common";

export const CLIENT_TOUCH_KINDS = ["MAIL", "DM", "CALL", "PORTFOLIO_SENT"] as const;
export type ClientTouchKind = (typeof CLIENT_TOUCH_KINDS)[number];

export async function setClientTouch(
  db: WorkDb,
  actor: Actor,
  clientId: string,
  input: { kind: ClientTouchKind; checked: boolean },
  now = new Date(),
) {
  return db.$transaction(async (tx: WorkDb) => {
    const client = await tx.client.findFirst({ where: { id: clientId, deletedAt: null } });
    if (!client) throw notFound("Client");
    if (!CLIENT_TOUCH_KINDS.includes(input.kind)) {
      throw new WorkError(400, "INVALID_TOUCH_KIND", "Unknown checklist item.");
    }
    const data = {
      ticked: input.checked,
      tickedById: input.checked ? actor.userId : null,
      tickedAt: input.checked ? now : null,
    };
    const touch = await tx.clientTouch.upsert({
      where: { clientId_kind: { clientId, kind: input.kind } },
      create: { clientId, kind: input.kind, ...data },
      update: data,
      include: { tickedBy: { select: { id: true, name: true } } },
    });
    await audit(tx, actor.userId, "Client", clientId, "client.touch_changed", {
      kind: input.kind,
      ticked: input.checked,
    });
    return touch;
  });
}
