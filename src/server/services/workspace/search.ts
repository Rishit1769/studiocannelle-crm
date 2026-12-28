import { getGeneral } from "./general";
import { normalizeEmail, normalizePhone } from "@/lib/validation/clients";
import {
  SEARCH_CALL_LIMIT,
  SEARCH_CLIENT_LIMIT,
  SEARCH_MAX_RESULTS,
  buildSnippet,
  callOutcomeLabel,
  clientStageLabel,
  searchQuerySchema,
  toIso,
  type SearchQuery,
  type WorkspaceActor,
  type WorkspaceDb,
} from "./shared";

export type WorkspaceSearchResult = {
  type: "client" | "call";
  id: string;
  title: string;
  subtitle: string | null;
  snippet: string | null;
  href: string;
};

export type WorkspaceSearchResponse = {
  query: string;
  results: WorkspaceSearchResult[];
  counts: { clients: number; calls: number; total: number };
  truncated: boolean;
  limits: { clients: number; calls: number; total: number };
};

type ClientSearchRow = {
  id: string;
  clientCode: string;
  brandName: string;
  stage: string;
  owner: { name: string };
  contacts: Array<{ name: string; email: string | null; phone: string | null }>;
};

type CallSearchRow = {
  id: string;
  clientId: string;
  calledAt: Date;
  outcome: string;
  businessInfo: string | null;
  discussion: string | null;
  needs: string | null;
  budgetTimeline: string | null;
  objections: string | null;
  nextAction: string | null;
  client: { id: string; clientCode: string; brandName: string };
  contact: { name: string; deletedAt: Date | null } | null;
};

function normalizeQuery(input: string | SearchQuery): SearchQuery {
  const raw = typeof input === "string" ? { q: input } : input;
  return searchQuerySchema.parse(raw);
}

function contactMatchesQuery(
  contact: { name: string; email: string | null; phone: string | null },
  query: { lower: string; digits: string; email: string },
): boolean {
  const name = contact.name.toLowerCase();
  if (name.includes(query.lower)) return true;
  if (contact.email) {
    const email = contact.email.toLowerCase();
    if (email.includes(query.lower) || (query.email && email.includes(query.email))) return true;
  }
  if (contact.phone) {
    const phone = contact.phone.toLowerCase();
    const digits = normalizePhone(contact.phone);
    if (phone.includes(query.lower)) return true;
    if (query.digits.length >= 2 && digits.includes(query.digits)) return true;
  }
  return false;
}

/**
 * Global authenticated search across non-deleted clients, contacts and
 * committed call notes. Drafts and soft-deleted records are never queried.
 */
export async function searchWorkspace(
  db: WorkspaceDb,
  actor: WorkspaceActor,
  input: string | SearchQuery,
): Promise<WorkspaceSearchResponse> {
  void actor;
  const { q } = normalizeQuery(input);
  const lower = q.toLowerCase();
  const digits = normalizePhone(q);
  const email = normalizeEmail(q);

  const contactOr: Array<Record<string, unknown>> = [
    { name: { contains: q } },
    { email: { contains: q } },
    { normalizedEmail: { contains: email } },
    { phone: { contains: q } },
  ];
  if (digits.length >= 2) contactOr.push({ normalizedPhone: { contains: digits } });

  const clientWhere = {
    deletedAt: null,
    OR: [
      { brandName: { contains: q } },
      { clientCode: { contains: q } },
      { contacts: { some: { deletedAt: null, OR: contactOr } } },
    ],
  };

  const callTextFields = ["discussion", "businessInfo", "needs", "budgetTimeline", "objections", "nextAction"];
  const callWhere = {
    deletedAt: null,
    client: { deletedAt: null },
    OR: callTextFields.map((field) => ({ [field]: { contains: q } })),
  };

  const [clientRows, callRows] = await Promise.all([
    db.client.findMany({
      where: clientWhere,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: SEARCH_CLIENT_LIMIT + 1,
      select: {
        id: true,
        clientCode: true,
        brandName: true,
        stage: true,
        owner: { select: { name: true } },
        contacts: {
          where: { deletedAt: null },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 10,
          select: { name: true, email: true, phone: true },
        },
      },
    }) as Promise<ClientSearchRow[]>,
    db.callLog.findMany({
      where: callWhere,
      orderBy: [{ calledAt: "desc" }, { createdAt: "desc" }, { id: "asc" }],
      take: SEARCH_CALL_LIMIT + 1,
      select: {
        id: true,
        clientId: true,
        calledAt: true,
        outcome: true,
        businessInfo: true,
        discussion: true,
        needs: true,
        budgetTimeline: true,
        objections: true,
        nextAction: true,
        client: { select: { id: true, clientCode: true, brandName: true } },
        contact: { select: { name: true, deletedAt: true } },
      },
    }) as Promise<CallSearchRow[]>,
  ]);

  const clientTruncated = clientRows.length > SEARCH_CLIENT_LIMIT;
  const callTruncated = callRows.length > SEARCH_CALL_LIMIT;
  const limitedClients = clientRows.slice(0, SEARCH_CLIENT_LIMIT);
  const limitedCalls = callRows.slice(0, SEARCH_CALL_LIMIT);

  const { stageLabels } = await getGeneral(db as never);
  const clientResults: WorkspaceSearchResult[] = limitedClients.map((row) => {
    const queryParts = { lower, digits, email };
    const matchedContact = row.contacts.find((contact) => contactMatchesQuery(contact, queryParts));
    let snippet: string | null = null;
    if (matchedContact) {
      const details = [matchedContact.name, matchedContact.email, matchedContact.phone]
        .filter((value): value is string => Boolean(value && value.trim()))
        .join(" · ");
      snippet = buildSnippet(details, q);
    }
    return {
      type: "client",
      id: row.id,
      title: row.brandName,
      subtitle: `${row.clientCode} · ${clientStageLabel(row.stage, stageLabels)} · ${row.owner.name}`,
      snippet,
      href: `/clients/${row.id}`,
    };
  });

  const callResults: WorkspaceSearchResult[] = limitedCalls.map((row) => {
    const candidates = [
      row.discussion,
      row.businessInfo,
      row.needs,
      row.budgetTimeline,
      row.objections,
      row.nextAction,
    ];
    const matchingText =
      candidates.find((value) => typeof value === "string" && value.toLowerCase().includes(lower)) ??
      row.discussion ??
      row.nextAction ??
      row.businessInfo;
    const contactName =
      row.contact && !row.contact.deletedAt ? row.contact.name : "Contact unavailable";
    const calledDate = toIso(row.calledAt);
    return {
      type: "call",
      id: row.id,
      title: row.client.brandName,
      subtitle: `Call note · ${callOutcomeLabel(row.outcome)} · ${contactName} · ${calledDate ? calledDate.slice(0, 10) : "—"}`,
      snippet: buildSnippet(matchingText, q),
      href: `/calls/${row.id}`,
    };
  });

  const results = [...clientResults, ...callResults].slice(0, SEARCH_MAX_RESULTS);
  return {
    query: q,
    results,
    counts: {
      clients: clientResults.length,
      calls: callResults.length,
      total: results.length,
    },
    truncated: clientTruncated || callTruncated,
    limits: {
      clients: SEARCH_CLIENT_LIMIT,
      calls: SEARCH_CALL_LIMIT,
      total: SEARCH_MAX_RESULTS,
    },
  };
}
