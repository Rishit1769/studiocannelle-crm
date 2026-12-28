import { assertVisibleClient, audit, notFound, stale, WorkError, type Actor, type WorkDb } from "@/server/services/work/common";

type TemplateInput = { name: string; subject: string; body: string };

export const listEmailTemplates = async (db: WorkDb) => ({
  items: await db.emailTemplate.findMany({ orderBy: { name: "asc" }, take: 200 }),
});

export async function saveEmailTemplate(db: WorkDb, actor: Actor, id: string | null, input: TemplateInput & { expectedVersion?: number }) {
  const { expectedVersion, ...data } = input;
  const clash = await db.emailTemplate.findUnique({ where: { name: data.name } });
  if (clash && clash.id !== id) throw new WorkError(409, "DUPLICATE_NAME", "A template with this name already exists.");
  if (!id) {
    const created = await db.emailTemplate.create({ data });
    await audit(db, actor.userId, "EmailTemplate", created.id, "email_template.created");
    return created;
  }
  const result = await db.emailTemplate.updateMany({
    where: { id, version: expectedVersion ?? -1 },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count !== 1) throw stale();
  await audit(db, actor.userId, "EmailTemplate", id, "email_template.updated");
  return db.emailTemplate.findUnique({ where: { id } });
}

export async function removeEmailTemplate(db: WorkDb, actor: Actor, id: string) {
  const result = await db.emailTemplate.deleteMany({ where: { id } });
  if (result.count !== 1) throw notFound("Template");
  await audit(db, actor.userId, "EmailTemplate", id, "email_template.removed");
}

export const fillTemplate = (text: string, values: Record<string, string>) =>
  text.replace(/\{\{\s*(brand|contact|sender)\s*\}\}/g, (_, key: string) => values[key] ?? "");

/** wa.me wants digits with a country code and no leading plus or zeros. */
export function whatsappUrl(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "").replace(/^0+/, "");
  const withCountry = digits.length === 10 ? `91${digits}` : digits;
  return withCountry.length >= 11 && withCountry.length <= 15 ? `https://wa.me/${withCountry}` : null;
}

/**
 * Everything the client's Connect tab shows. Outreach links are built on the
 * server so a do-not-contact client never receives any. Nothing is sent here:
 * the links open the member's own mail or WhatsApp app.
 */
export async function getOutreach(db: WorkDb, actor: Actor, clientId: string) {
  const client = await db.client.findFirst({
    where: { id: clientId, deletedAt: null },
    include: { contacts: { where: { deletedAt: null }, orderBy: { createdAt: "asc" } } },
  });
  if (!client) throw notFound("Client");
  const [sender, templates, links, emails] = await Promise.all([
    db.user.findUnique({ where: { id: actor.userId }, select: { name: true } }),
    db.emailTemplate.findMany({ orderBy: { name: "asc" }, take: 200 }),
    db.clientLink.findMany({ where: { clientId }, orderBy: { createdAt: "desc" }, take: 200 }),
    db.clientEmail.findMany({ where: { clientId }, orderBy: { sentAt: "desc" }, take: 100 }),
  ]);
  const contacts = client.doNotContact
    ? []
    : client.contacts.map((contact: { id: string; name: string; email: string | null; phone: string | null }) => {
        const values = { brand: client.brandName, contact: contact.name, sender: sender?.name ?? "" };
        return {
          id: contact.id,
          name: contact.name,
          whatsapp: whatsappUrl(contact.phone),
          emails: contact.email
            ? templates.map((template: TemplateInput & { id: string }) => ({
                templateId: template.id,
                name: template.name,
                href: `mailto:${encodeURIComponent(contact.email!).replaceAll("%40", "@")}?subject=${encodeURIComponent(
                  fillTemplate(template.subject, values),
                )}&body=${encodeURIComponent(fillTemplate(template.body, values))}`,
              }))
            : [],
        };
      });
  return { doNotContact: client.doNotContact as boolean, contacts, links, emails };
}

export async function addClientLink(db: WorkDb, actor: Actor, clientId: string, input: { label: string; url: string }) {
  await assertVisibleClient(db, clientId);
  const link = await db.clientLink.create({ data: { clientId, ...input } });
  await audit(db, actor.userId, "Client", clientId, "link.added", { linkId: link.id });
  return link;
}

export async function removeClientLink(db: WorkDb, actor: Actor, id: string) {
  const link = await db.clientLink.findFirst({ where: { id, client: { deletedAt: null } } });
  if (!link) throw notFound("Link");
  await db.clientLink.delete({ where: { id } });
  await audit(db, actor.userId, "Client", link.clientId, "link.removed", { linkId: id });
}
