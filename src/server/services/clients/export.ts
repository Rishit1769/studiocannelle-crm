import { serializeCsv } from "@/lib/csv";
import {
  MAX_EXPORT_ROWS,
  type ExportClientsQuery,
} from "@/lib/validation/clients";
import { ClientServiceError } from "./errors";
import {
  buildClientListWhere,
  type ClientActor,
  type ClientsDb,
} from "./index";

type ExportRow = {
  id: string;
  clientCode: string;
  externalLeadId: string | null;
  importedDetails: unknown;
  brandName: string;
  website: string | null;
  socialLinks: unknown;
  industry: string | null;
  city: string | null;
  source: string | null;
  stage: string;
  priority: string;
  estimatedValue: unknown;
  currency: string;
  expectedCloseMonth: string | null;
  nextAction: string | null;
  nextActionAt: Date | null;
  lastContactedAt: Date | null;
  lostReason: string | null;
  lostReasonDetail: string | null;
  doNotContact: boolean;
  doNotContactReason: string | null;
  primaryContactId: string | null;
  createdAt: Date;
  updatedAt: Date;
  owner: { id: string; name: string; email: string };
  contacts: Array<{
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
  }>;
  clientServices: Array<{
    service: { key: string; name: string };
  }>;
};

const EXPORT_HEADERS = [
  "Client ID",
  "Brand Name",
  "Website",
  "Social Links",
  "Industry",
  "City",
  "Source",
  "Stage",
  "Priority",
  "Owner",
  "Owner Email",
  "Primary Contact",
  "Primary Contact Email",
  "Primary Contact Phone",
  "Services",
  "Estimated Value",
  "Currency",
  "Expected Close Month",
  "Next Action",
  "Next Action At",
  "Last Contacted At",
  "Lost Reason",
  "Lost Reason Detail",
  "Do Not Contact",
  "Do Not Contact Reason",
  "Created At",
  "Updated At",
  "External Lead ID",
  "Imported Details",
];

const EXPORT_BATCH_SIZE = 100;

function iso(value: Date | string | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function decimal(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function parseSelectedIds(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((id) => id.trim()).filter(Boolean))];
}

function rowToCells(row: ExportRow): string[] {
  const primary =
    row.contacts.find((contact) => contact.id === row.primaryContactId) ?? null;
  return [
    row.clientCode,
    row.brandName,
    row.website ?? "",
    row.socialLinks ? JSON.stringify(row.socialLinks) : "",
    row.industry ?? "",
    row.city ?? "",
    row.source ?? "",
    row.stage,
    row.priority,
    row.owner.name,
    row.owner.email,
    primary?.name ?? "",
    primary?.email ?? "",
    primary?.phone ?? "",
    [...row.clientServices]
      .map((entry) => entry.service.key)
      .sort()
      .join("|"),
    decimal(row.estimatedValue),
    row.currency,
    row.expectedCloseMonth ?? "",
    row.nextAction ?? "",
    iso(row.nextActionAt),
    iso(row.lastContactedAt),
    row.lostReason ?? "",
    row.lostReasonDetail ?? "",
    row.doNotContact ? "true" : "false",
    row.doNotContactReason ?? "",
    iso(row.createdAt),
    iso(row.updatedAt),
    row.externalLeadId ?? "",
    row.importedDetails ? JSON.stringify(row.importedDetails) : "",
  ];
}

export async function exportClientsCsv(
  db: ClientsDb,
  actor: ClientActor,
  query: ExportClientsQuery,
  options: { now?: Date } = {},
): Promise<{ csv: string; rowCount: number; filename: string }> {
  const now = options.now ?? new Date();
  let where: Record<string, unknown>;
  let orderBy: Array<Record<string, string>>;

  if (query.scope === "workspace") {
    where = { deletedAt: null };
    orderBy = [{ [query.sort]: query.order }, { id: "asc" }];
  } else if (query.scope === "selected") {
    const ids = parseSelectedIds(query.ids);
    if (ids.length === 0) {
      throw new ClientServiceError(
        400,
        "INVALID_INPUT",
        "Selected export requires at least one client id.",
      );
    }
    where = { deletedAt: null, id: { in: ids } };
    orderBy = [{ [query.sort]: query.order }, { id: "asc" }];
  } else {
    ({ where, orderBy } = await buildClientListWhere(db, actor, query, now));
  }

  const total = Number(await db.client.count({ where }));
  if (total > MAX_EXPORT_ROWS) {
    throw new ClientServiceError(
      400,
      "EXPORT_TOO_LARGE",
      `Export is limited to ${MAX_EXPORT_ROWS} clients. Narrow the filters and try again.`,
    );
  }

  const rows: string[][] = [EXPORT_HEADERS];
  let fetched = 0;
  let page = 1;
  while (fetched < total) {
    const batch = (await db.client.findMany({
      where,
      orderBy,
      skip: (page - 1) * EXPORT_BATCH_SIZE,
      take: EXPORT_BATCH_SIZE,
      include: {
        owner: { select: { id: true, name: true, email: true } },
        contacts: {
          where: { deletedAt: null },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, name: true, phone: true, email: true },
        },
        clientServices: {
          include: {
            service: { select: { key: true, name: true, position: true } },
          },
        },
      },
    })) as ExportRow[];
    if (batch.length === 0) break;
    for (const row of batch) {
      rows.push(rowToCells(row));
    }
    fetched += batch.length;
    page += 1;
  }

  await db.activityLog.create({
    data: {
      actorId: actor.userId,
      entityType: "Export",
      entityId: "clients",
      action: "clients.exported",
      metadata: {
        scope: query.scope,
        rowCount: fetched,
        sort: query.sort,
        order: query.order,
      },
    },
  });

  const filename = `clients-export-${query.scope}-${now.toISOString().slice(0, 10)}.csv`;
  return {
    csv: serializeCsv(rows, { neutralizeFormulas: true }),
    rowCount: fetched,
    filename,
  };
}
