import { audit, notFound, WorkError, type Actor, type WorkDb } from "@/server/services/work/common";
import { accessToken, type GoogleConfig } from "./oauth";

const API = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const LIMIT = 25;

type Metadata = { internalDate?: string; payload?: { headers?: { name: string; value: string }[] } };

/** Keeps the address list safe to place inside a Gmail search query. */
const SAFE_ADDRESS = /^[^\s"(){}<>:]+@[^\s"(){}<>:]+$/;

/**
 * Logs messages exchanged with this client's contacts. Only the date, subject
 * and sender are stored; bodies and attachments are never requested.
 */
export async function logGmail(db: WorkDb, config: GoogleConfig, actor: Actor, clientId: string) {
  const client = await db.client.findFirst({
    where: { id: clientId, deletedAt: null },
    include: { contacts: { where: { deletedAt: null }, select: { email: true } } },
  });
  if (!client) throw notFound("Client");
  const addresses: string[] = client.contacts
    .map((contact: { email: string | null }) => contact.email?.trim())
    .filter((email: string | undefined): email is string => Boolean(email && SAFE_ADDRESS.test(email)))
    .slice(0, 10);
  if (addresses.length === 0) throw new WorkError(400, "NO_CONTACT_EMAIL", "Add a contact email address first.");

  const headers = { Authorization: `Bearer ${await accessToken(db, config, actor.userId, "gmail")}` };
  const get = async <T,>(url: URL): Promise<T> => {
    const response = await config.fetch(url.toString(), { headers });
    if (!response.ok) throw new WorkError(502, "PROVIDER_ERROR", "Google is not available right now.");
    return (await response.json()) as T;
  };

  const listUrl = new URL(API);
  listUrl.searchParams.set("q", addresses.map((a) => `from:${a} OR to:${a}`).join(" OR "));
  listUrl.searchParams.set("maxResults", String(LIMIT));
  const list = await get<{ messages?: { id: string }[] }>(listUrl);

  const ids = (list.messages ?? []).map((message) => message.id);
  const known = new Set(
    (await db.clientEmail.findMany({ where: { clientId, externalId: { in: ids } }, select: { externalId: true } })).map(
      (row: { externalId: string }) => row.externalId,
    ),
  );
  let added = 0;
  for (const id of ids.filter((value) => !known.has(value))) {
    const url = new URL(`${API}/${encodeURIComponent(id)}`);
    url.searchParams.set("format", "metadata");
    url.searchParams.append("metadataHeaders", "Subject");
    url.searchParams.append("metadataHeaders", "From");
    const message = await get<Metadata>(url);
    const header = (name: string) =>
      message.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
    const sentAt = new Date(Number(message.internalDate));
    const result = await db.clientEmail.createMany({
      data: [
        {
          clientId,
          externalId: id,
          subject: (header("subject") || "(no subject)").slice(0, 300),
          fromAddr: header("from").slice(0, 320),
          sentAt: Number.isNaN(sentAt.getTime()) ? new Date() : sentAt,
          loggedById: actor.userId,
        },
      ],
      skipDuplicates: true,
    });
    added += result.count;
  }
  await audit(db, actor.userId, "Client", clientId, "gmail.logged", { added });
  return { added };
}
