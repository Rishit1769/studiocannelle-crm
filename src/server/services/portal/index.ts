/**
 * Client portal access model. A link is not an account: it grants read access
 * to one project's progress, expires, can be revoked and only its hash is
 * stored. Nothing here reaches notes, money, files, tasks or people.
 */
import type { z } from "zod";
import type { portalLinkSchema } from "@/lib/validation/extras";
import { getAppBaseUrl } from "@/server/auth/config";
import { generateOpaqueToken, hashAuthToken } from "@/server/auth/tokens";
import { audit, notFound, type Actor, type WorkDb } from "@/server/services/work/common";

const visibleProject = { deletedAt: null, client: { deletedAt: null } };

export async function listPortalLinks(db: WorkDb, projectId: string) {
  if (!(await db.project.findFirst({ where: { id: projectId, ...visibleProject } }))) throw notFound("Project");
  return {
    items: await db.portalLink.findMany({
      where: { projectId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, label: true, expiresAt: true, lastViewedAt: true },
    }),
  };
}

export async function createPortalLink(db: WorkDb, actor: Actor, projectId: string, input: z.infer<typeof portalLinkSchema>) {
  if (!(await db.project.findFirst({ where: { id: projectId, ...visibleProject } }))) throw notFound("Project");
  const token = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + input.days * 86_400_000);
  const link = await db.portalLink.create({
    data: { projectId, label: input.label, tokenHash: await hashAuthToken(token), expiresAt, createdById: actor.userId },
  });
  await audit(db, actor.userId, "PortalLink", link.id, "portal_link.created", { projectId });
  // The only time the token exists outside the recipient's browser.
  return { link: `${getAppBaseUrl()}/portal/${encodeURIComponent(token)}`, expiresAt };
}

export async function revokePortalLink(db: WorkDb, actor: Actor, id: string) {
  const result = await db.portalLink.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (result.count !== 1) throw notFound("Portal link");
  await audit(db, actor.userId, "PortalLink", id, "portal_link.revoked");
}

/** Returns only the fields an outside client may see, or null. */
export async function getPortalView(db: WorkDb, token: string, now = new Date()) {
  if (!token || token.length > 200) return null;
  const link = await db.portalLink.findFirst({
    where: { tokenHash: await hashAuthToken(token), revokedAt: null, expiresAt: { gt: now }, project: visibleProject },
    select: {
      id: true,
      project: {
        select: {
          name: true,
          status: true,
          deliveryStatus: true,
          deadline: true,
          client: { select: { brandName: true } },
          milestones: { orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }], select: { title: true, state: true, dueAt: true } },
        },
      },
    },
  });
  if (!link) return null;
  await db.portalLink.update({ where: { id: link.id }, data: { lastViewedAt: now } });
  return link.project as {
    name: string;
    status: string;
    deliveryStatus: string;
    deadline: Date | null;
    client: { brandName: string };
    milestones: { title: string; state: string; dueAt: Date | null }[];
  };
}
