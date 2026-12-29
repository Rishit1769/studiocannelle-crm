import type { AuthDb } from "@/server/auth/session";
import {
  CLIENT_SORTS,
  DEFAULT_CURRENCY,
  DEFAULT_OWNER_EMAIL,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  SERVICE_CATALOG,
  getCalendarDayBounds,
  getStageInvariantIssues,
  isOpenStage,
  normalizeBrandName,
  normalizeEmail,
  normalizePhone,
  phoneDuplicateVariants,
  resolveTimeZone,
  type ContactCreateInput,
  type ContactDeleteInput,
  type ContactUpdateInput,
  type CreateClientInput,
  type ClientStageValue,
  type ListClientsQuery,
  type LostReasonValue,
  type ServiceKey,
  type UpdateClientInput,
} from "@/lib/validation/clients";

import { ClientServiceError } from "./errors";
import { onStageChanged } from "@/server/services/work/automation";
import { notify, notifyEveryone } from "@/server/services/work/notifications";
export { ClientServiceError } from "./errors";

// Runtime (Cloudflare) and Node runner Prisma clients share the schema but
// have nominally different generated types. Services accept both, just like
// the auth service boundary.
export type ClientsDb = AuthDb;

export type ClientActor = { userId: string };

export type DuplicateWarning = {
  type: "brand" | "phone" | "email";
  normalizedValue: string;
  clientId: string;
  clientCode: string;
  brandName: string;
  sourceRowNumber?: number;
};

export type OwnerSummary = { id: string; name: string; email: string };

export type ClientServiceSummary = {
  serviceId: string;
  key: string;
  name: string;
  otherDetail: string | null;
};

export type ContactResponse = {
  id: string;
  clientId: string;
  name: string;
  title: string | null;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type ClientSummary = {
  id: string;
  clientCode: string;
  brandName: string;
  stage: string;
  priority: string;
  owner: OwnerSummary;
  primaryContact: { id: string; name: string; phone: string | null; email: string | null } | null;
  services: ClientServiceSummary[];
  nextAction: string | null;
  nextActionAt: string | null;
  lastContactedAt: string | null;
  estimatedValue: string | null;
  currency: string;
  expectedCloseMonth: string | null;
  doNotContact: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  needsTeamInput: boolean;
};

export type ClientDetail = ClientSummary & {
  ownerId: string;
  website: string | null;
  socialLinks: unknown;
  externalLeadId: string | null;
  importedDetails: unknown;
  industry: string | null;
  city: string | null;
  source: string | null;
  lostReason: string | null;
  lostReasonDetail: string | null;
  doNotContactReason: string | null;
  primaryContactId: string | null;
  createdById: string | null;
  updatedById: string | null;
  contacts: ContactResponse[];
  services: ClientServiceSummary[];
  stageHistory: Array<{
    id: string;
    fromStage: string | null;
    toStage: string;
    changedBy: { id: string; name: string };
    changedAt: string;
    reason: string | null;
  }>;
  activity: Array<{
    id: string;
    entityType: string;
    entityId: string;
    action: string;
    actor: { id: string; name: string } | null;
    metadata: unknown;
    createdAt: string;
  }>;
};

export type ClientDetailResponse = { client: ClientDetail };

export type ClientListResponse = {
  items: ClientSummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

type ContactRow = {
  id: string;
  clientId: string;
  name: string;
  title: string | null;
  phone: string | null;
  email: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

type ClientRow = {
  id: string;
  clientCode: string;
  brandName: string;
  normalizedBrandName: string;
  website: string | null;
  socialLinks: unknown;
  externalLeadId: string | null;
  importedDetails: unknown;
  industry: string | null;
  city: string | null;
  source: string | null;
  stage: string;
  priority: string;
  ownerId: string;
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
  createdById: string | null;
  updatedById: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  owner: OwnerSummary;
  primaryContact?: { id: string; name: string; title?: string | null; phone: string | null; email: string | null; deletedAt?: Date | null } | null;
};

type ServiceRow = { id: string; key: string; name: string; position: number };

const STALE_MESSAGE = "This record was changed by someone else. Reload and try again.";

function notFound(message = "Client not found."): ClientServiceError {
  return new ClientServiceError(404, "NOT_FOUND", message);
}

function staleError(currentVersion?: number): ClientServiceError {
  return new ClientServiceError(
    409,
    "STALE_VERSION",
    STALE_MESSAGE,
    currentVersion === undefined ? undefined : { currentVersion },
  );
}

function duplicateError(duplicateWarnings: DuplicateWarning[]): ClientServiceError {
  return new ClientServiceError(
    409,
    "DUPLICATE_WARNING",
    "Possible duplicate client found. Confirm explicitly to continue.",
    { duplicateWarnings },
  );
}

function ruleError(issue: { code: string; field: string; message: string }): ClientServiceError {
  return new ClientServiceError(400, issue.code, issue.message, { field: issue.field });
}

/**
 * Historic stage history keeps the categorical Lost reason (plus Other detail)
 * even after the client later moves to another stage and lostReason is cleared.
 */
export function formatLostHistoryReason(
  lostReason: LostReasonValue | null,
  lostReasonDetail: string | null,
  stageReason: string | null,
): string | null {
  const parts: string[] = [];
  if (lostReason) {
    const detail = lostReasonDetail?.trim();
    parts.push(lostReason === "OTHER" && detail ? `${lostReason}: ${detail}` : lostReason);
  }
  const note = stageReason?.trim();
  if (note) parts.push(note);
  return parts.length > 0 ? parts.join(" — ") : null;
}

function decimalToString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) return String(value);
  if (typeof value === "number") return String(value);
  return null;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

const SENSITIVE_METADATA_KEYS = new Set([
  "body",
  "comment",
  "comments",
  "discussion",
  "businessinfo",
  "needs",
  "budgettimeline",
  "objections",
  "note",
  "notes",
  "password",
  "passwordhash",
  "token",
  "secret",
]);

/**
 * Activity metadata is displayed on client detail. Audit rows should already be
 * redacted; defensively strip note/comment bodies and credential-like keys and
 * bound size so accidental sensitive content is not echoed back.
 */
export function sanitizeActivityMetadata(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 4) return null;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((entry) => sanitizeActivityMetadata(entry, depth + 1));
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_METADATA_KEYS.has(key.toLowerCase())) continue;
      result[key] = sanitizeActivityMetadata(entry, depth + 1);
    }
    return result;
  }
  return null;
}

function mapOwner(owner: { id: string; name: string; email: string }): OwnerSummary {
  return { id: owner.id, name: owner.name, email: owner.email };
}

function mapContact(row: ContactRow, primaryContactId: string | null): ContactResponse {
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    title: row.title,
    phone: row.phone,
    email: row.email,
    isPrimary: primaryContactId === row.id,
    version: row.version,
    createdAt: toIso(row.createdAt) as string,
    updatedAt: toIso(row.updatedAt) as string,
  };
}

async function writeAudit(
  db: ClientsDb,
  input: {
    actorId: string;
    entityType: "Client" | "Contact";
    entityId: string;
    action: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  await db.activityLog.create({
    data: {
      actorId: input.actorId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      metadata: input.metadata,
    },
  });
}

export async function ensureServiceCatalog(db: ClientsDb): Promise<void> {
  for (const service of SERVICE_CATALOG) {
    const id = crypto.randomUUID();
    await db.$executeRaw`
      INSERT INTO Service (id, \`key\`, name, \`active\`, position, createdAt, updatedAt)
      VALUES (${id}, ${service.key}, ${service.name}, true, ${service.position}, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE \`key\` = \`key\`
    `;
  }
}

export async function listServices(db: ClientsDb): Promise<
  Array<{ id: string; key: string; name: string; description: string | null; active: boolean; position: number }>
> {
  await ensureServiceCatalog(db);
  const rows = await db.service.findMany({ orderBy: [{ position: "asc" }, { key: "asc" }] });
  return rows.map((row: Record<string, unknown>) => ({
    id: String(row.id),
    key: String(row.key),
    name: String(row.name),
    description: (row.description as string | null) ?? null,
    active: Boolean(row.active),
    position: Number(row.position ?? 0),
  }));
}

export async function listActiveMembers(db: ClientsDb): Promise<{
  members: Array<{ id: string; name: string; email: string }>;
  defaultOwnerId: string | null;
}> {
  const [rows, defaultOwner] = await Promise.all([
    db.user.findMany({
      where: { state: "ACTIVE", role: "ADMIN" },
      select: { id: true, name: true, email: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 200,
    }),
    db.user.findFirst({
      where: { email: DEFAULT_OWNER_EMAIL, state: "ACTIVE", role: "ADMIN" },
      select: { id: true },
    }),
  ]);
  return {
    members: (rows as Array<{ id: string; name: string; email: string }>).map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
    })),
    defaultOwnerId: (defaultOwner as { id: string } | null)?.id ?? null,
  };
}

async function resolveExplicitOwner(db: ClientsDb, ownerId: string): Promise<string> {
  const owner = await db.user.findUnique({
    where: { id: ownerId },
    select: { id: true, state: true, role: true },
  });
  if (!owner || owner.state !== "ACTIVE" || owner.role !== "ADMIN") {
    throw new ClientServiceError(
      400,
      "INVALID_OWNER",
      "Owner must be an active admin member.",
      { field: "ownerId" },
    );
  }
  return owner.id as string;
}

async function resolveOwnerId(db: ClientsDb, ownerId: string | undefined): Promise<string> {
  if (ownerId !== undefined) return resolveExplicitOwner(db, ownerId);
  const defaultOwner = await db.user.findFirst({
    where: { email: DEFAULT_OWNER_EMAIL, state: "ACTIVE", role: "ADMIN" },
    select: { id: true },
  });
  if (!defaultOwner) {
    throw new ClientServiceError(
      400,
      "ACTIVE_OWNER_REQUIRED",
      "An active owner is required because the default owner is unavailable.",
      { field: "ownerId" },
    );
  }
  return defaultOwner.id as string;
}

async function allocateClientCode(tx: ClientsDb): Promise<string> {
  await tx.$executeRaw`
    INSERT INTO ClientCodeSequence (id, lastValue, updatedAt)
    VALUES ('client', 1, CURRENT_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE
      lastValue = lastValue + 1,
      updatedAt = CURRENT_TIMESTAMP(3)
  `;
  const rows = await tx.$queryRaw`
    SELECT lastValue FROM ClientCodeSequence WHERE id = 'client'
  `;
  const next = Number(
    Array.isArray(rows) ? (rows[0] as { lastValue?: number | bigint } | undefined)?.lastValue ?? 0 : 0,
  );
  if (!Number.isFinite(next) || next < 1) {
    throw new ClientServiceError(500, "CODE_ALLOCATION_FAILED", "Unable to allocate client code.");
  }
  return `CL-${String(next).padStart(4, "0")}`;
}

async function lockActiveClient(tx: ClientsDb, clientId: string): Promise<ClientRow> {
  const rows = await tx.$queryRaw`
    SELECT id FROM Client WHERE id = ${clientId} AND deletedAt IS NULL FOR UPDATE
  `;
  if (!Array.isArray(rows) || rows.length === 0) throw notFound();
  const client = await tx.client.findFirst({ where: { id: clientId, deletedAt: null } });
  if (!client) throw notFound();
  return client as ClientRow;
}

export async function findDuplicateWarnings(
  db: ClientsDb,
  input: {
    brandNormalized?: string;
    phones?: string[];
    emails?: string[];
    excludeClientId?: string;
  },
): Promise<DuplicateWarning[]> {
  const warnings: DuplicateWarning[] = [];
  const seen = new Set<string>();
  const add = (warning: DuplicateWarning) => {
    const key = `${warning.type}::${warning.normalizedValue}::${warning.clientId}`;
    if (seen.has(key)) return;
    seen.add(key);
    warnings.push(warning);
  };

  if (input.brandNormalized) {
    const brandMatches = await db.client.findMany({
      where: {
        normalizedBrandName: input.brandNormalized,
        deletedAt: null,
        ...(input.excludeClientId ? { id: { not: input.excludeClientId } } : {}),
      },
      select: { id: true, clientCode: true, brandName: true },
      take: 10,
      orderBy: [{ createdAt: "asc" }],
    });
    for (const match of brandMatches as Array<{ id: string; clientCode: string; brandName: string }>) {
      add({
        type: "brand",
        normalizedValue: input.brandNormalized,
        clientId: match.id,
        clientCode: match.clientCode,
        brandName: match.brandName,
      });
    }
  }

  const phones = [...new Set((input.phones ?? []).filter(Boolean).flatMap(phoneDuplicateVariants))];
  if (phones.length > 0) {
    const phoneMatches = await db.contact.findMany({
      where: {
        normalizedPhone: { in: phones },
        deletedAt: null,
        client: {
          deletedAt: null,
          ...(input.excludeClientId ? { id: { not: input.excludeClientId } } : {}),
        },
      },
      select: {
        normalizedPhone: true,
        client: { select: { id: true, clientCode: true, brandName: true } },
      },
      take: 20,
    });
    for (const match of phoneMatches as Array<{
      normalizedPhone: string | null;
      client: { id: string; clientCode: string; brandName: string };
    }>) {
      if (!match.normalizedPhone) continue;
      add({
        type: "phone",
        normalizedValue: match.normalizedPhone,
        clientId: match.client.id,
        clientCode: match.client.clientCode,
        brandName: match.client.brandName,
      });
    }
  }

  const emails = [...new Set((input.emails ?? []).filter(Boolean))];
  if (emails.length > 0) {
    const emailMatches = await db.contact.findMany({
      where: {
        normalizedEmail: { in: emails },
        deletedAt: null,
        client: {
          deletedAt: null,
          ...(input.excludeClientId ? { id: { not: input.excludeClientId } } : {}),
        },
      },
      select: {
        normalizedEmail: true,
        client: { select: { id: true, clientCode: true, brandName: true } },
      },
      take: 20,
    });
    for (const match of emailMatches as Array<{
      normalizedEmail: string | null;
      client: { id: string; clientCode: string; brandName: string };
    }>) {
      if (!match.normalizedEmail) continue;
      add({
        type: "email",
        normalizedValue: match.normalizedEmail,
        clientId: match.client.id,
        clientCode: match.client.clientCode,
        brandName: match.client.brandName,
      });
    }
  }

  return warnings;
}

async function resolveServiceSelections(
  tx: ClientsDb,
  selections: Array<{ key: ServiceKey; otherDetail?: string | null }>,
): Promise<Array<{ serviceId: string; otherDetail: string | null }>> {
  if (selections.length === 0) return [];
  const keys = selections.map((selection) => selection.key);
  if (new Set(keys).size !== keys.length) {
    throw new ClientServiceError(400, "DUPLICATE_SERVICE", "Each service may be selected only once.", {
      field: "services",
    });
  }
  const rows = (await tx.service.findMany({
    where: { key: { in: keys } },
    select: { id: true, key: true },
  })) as ServiceRow[];
  const byKey = new Map(rows.map((row) => [row.key, row.id]));
  return selections.map((selection) => {
    const serviceId = byKey.get(selection.key);
    if (!serviceId) {
      throw new ClientServiceError(400, "INVALID_SERVICE_KEY", "Unknown service selection.", {
        field: "services",
      });
    }
    const detail = selection.otherDetail?.trim() ?? null;
    if (selection.key === "other") {
      if (!detail) {
        throw new ClientServiceError(
          400,
          "SERVICE_OTHER_DETAIL_REQUIRED",
          "Other detail is required when Other service is selected.",
          { field: "services" },
        );
      }
      return { serviceId, otherDetail: detail };
    }
    if (detail) {
      throw new ClientServiceError(
        400,
        "SERVICE_OTHER_DETAIL_NOT_ALLOWED",
        "Other detail is only valid for the Other service.",
        { field: "services" },
      );
    }
    return { serviceId, otherDetail: null };
  });
}

async function resolveActorTimeZone(db: ClientsDb, actor: ClientActor): Promise<string> {
  const user = await db.user.findUnique({
    where: { id: actor.userId },
    select: { timezone: true },
  });
  return resolveTimeZone(user?.timezone as string | null | undefined);
}

export type ValidatedCreateClient = {
  brandName: string;
  normalizedBrandName: string;
  stage: ClientStageValue;
  priority: "HOT" | "WARM" | "COLD";
  nextAction: string | null;
  nextActionAt: Date | null;
  lostReason: LostReasonValue | null;
  lostReasonDetail: string | null;
  doNotContact: boolean;
  dncReason: string | null;
  contacts: NonNullable<CreateClientInput["contacts"]>;
  explicitPrimaryCount: number;
};

export type CreateClientRuleIssue = {
  code: string;
  field: string;
  message: string;
};

/**
 * Collect all request-rule violations without throwing, so CSV preview can
 * show every problem on a row at once. createClient keeps throwing the first.
 */
export function getCreateClientRuleIssues(
  input: CreateClientInput,
  now: Date = new Date(),
): CreateClientRuleIssue[] {
  const stage = (input.stage ?? "NEW") as ClientStageValue;
  const nextAction = input.nextAction ?? null;
  const nextActionAt = input.nextActionAt ?? null;
  const lostReason = (input.lostReason ?? null) as LostReasonValue | null;
  const lostReasonDetail = input.lostReasonDetail ?? null;
  const issues: CreateClientRuleIssue[] = [
    ...getStageInvariantIssues(
      { stage, nextAction, nextActionAt, lostReason, lostReasonDetail },
      now,
    ),
  ];

  const doNotContact = input.doNotContact ?? false;
  const dncReason = input.doNotContactReason ?? null;
  if (doNotContact) {
    if (!dncReason) {
      issues.push({
        code: "DNC_REASON_REQUIRED",
        field: "doNotContactReason",
        message: "A reason is required when setting do not contact.",
      });
    }
    if (input.doNotContactConfirmed !== true) {
      issues.push({
        code: "DNC_CONFIRMATION_REQUIRED",
        field: "doNotContactConfirmed",
        message: "Explicit confirmation is required to change do not contact.",
      });
    }
  } else if (dncReason) {
    issues.push({
      code: "DNC_REASON_NOT_ALLOWED",
      field: "doNotContactReason",
      message: "Do-not-contact reason is only valid when the flag is enabled.",
    });
  }

  const contacts = input.contacts ?? [];
  const explicitPrimaryCount = contacts.filter((contact) => contact.isPrimary === true).length;
  if (explicitPrimaryCount > 1) {
    issues.push({
      code: "PRIMARY_CONTACT_INVALID",
      field: "contacts",
      message: "Only one contact may be marked primary.",
    });
  }
  return issues;
}

/**
 * Pure request-rule validation shared by createClient and CSV preview so
 * preview surfaces the same codes/messages without writing anything.
 */
export function validateCreateClientRules(
  input: CreateClientInput,
  now: Date = new Date(),
): ValidatedCreateClient {
  const brandName = input.brandName.trim();
  const normalizedBrandName = normalizeBrandName(brandName);
  const stage = (input.stage ?? "NEW") as ClientStageValue;
  const priority = (input.priority ?? "WARM") as "HOT" | "WARM" | "COLD";
  const nextAction = input.nextAction ?? null;
  const nextActionAt = input.nextActionAt ?? null;
  const lostReason = (input.lostReason ?? null) as LostReasonValue | null;
  const lostReasonDetail = input.lostReasonDetail ?? null;
  const issues = getCreateClientRuleIssues(input, now);
  if (issues.length > 0) throw ruleError(issues[0]!);
  const doNotContact = input.doNotContact ?? false;
  const dncReason = input.doNotContactReason ?? null;
  const contacts = input.contacts ?? [];
  const explicitPrimaryCount = contacts.filter((contact) => contact.isPrimary === true).length;

  return {
    brandName,
    normalizedBrandName,
    stage,
    priority,
    nextAction,
    nextActionAt,
    lostReason,
    lostReasonDetail,
    doNotContact,
    dncReason,
    contacts,
    explicitPrimaryCount,
  };
}

export async function createClientWithinTransaction(
  tx: ClientsDb,
  actor: ClientActor,
  input: CreateClientInput,
  options: { now?: Date } = {},
): Promise<string> {
  const now = options.now ?? new Date();
  const {
    brandName,
    normalizedBrandName,
    stage,
    priority,
    nextAction,
    nextActionAt,
    lostReason,
    lostReasonDetail,
    doNotContact,
    dncReason,
    contacts,
    explicitPrimaryCount,
  } = validateCreateClientRules(input, now);

  const phoneValues = contacts
    .map((contact) => (contact.phone ? normalizePhone(contact.phone) : ""))
    .filter(Boolean);
  const emailValues = contacts
    .map((contact) => (contact.email ? normalizeEmail(contact.email) : ""))
    .filter(Boolean);

  let createdId = "";
  {
    const ownerId = await resolveOwnerId(tx, input.ownerId);
    await ensureServiceCatalog(tx);
    const serviceRows = await resolveServiceSelections(tx, input.services ?? []);
    const duplicateWarnings = await findDuplicateWarnings(tx, {
      brandNormalized: normalizedBrandName,
      phones: phoneValues,
      emails: emailValues,
    });
    if (duplicateWarnings.length > 0 && input.confirmDuplicate !== true) {
      throw duplicateError(duplicateWarnings);
    }

    const clientCode = await allocateClientCode(tx);
    const lastPosition = await tx.client.aggregate({ where: { stage, deletedAt: null }, _max: { pipelinePosition: true } });
    const created = await tx.client.create({
      data: {
        clientCode,
        pipelinePosition: (lastPosition._max.pipelinePosition ?? -1) + 1,
        brandName,
        normalizedBrandName,
        website: input.website ?? null,
        ...(input.socialLinks !== undefined ? { socialLinks: input.socialLinks } : {}),
        industry: input.industry ?? null,
        city: input.city ?? null,
        source: input.source ?? null,
        stage,
        priority,
        ownerId,
        estimatedValue: input.estimatedValue ?? null,
        currency: input.currency ?? DEFAULT_CURRENCY,
        expectedCloseMonth: input.expectedCloseMonth ?? null,
        nextAction,
        nextActionAt,
        lostReason: stage === "LOST" ? lostReason : null,
        lostReasonDetail: stage === "LOST" ? lostReasonDetail : null,
        doNotContact,
        doNotContactReason: doNotContact ? dncReason : null,
        createdById: actor.userId,
        updatedById: actor.userId,
        version: 0,
      },
    });
    createdId = created.id as string;

    let primaryContactId: string | null = null;
    for (let index = 0; index < contacts.length; index += 1) {
      const contactInput = contacts[index]!;
      const isPrimary =
        explicitPrimaryCount === 1
          ? contactInput.isPrimary === true
          : contacts.length > 0 && index === 0;
      const phone = contactInput.phone ?? null;
      const email = contactInput.email ?? null;
      const contact = await tx.contact.create({
        data: {
          clientId: createdId,
          name: contactInput.name,
          title: contactInput.title ?? null,
          phone,
          normalizedPhone: phone ? normalizePhone(phone) : null,
          email,
          normalizedEmail: email ? normalizeEmail(email) : null,
        },
      });
      if (isPrimary) primaryContactId = contact.id as string;
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Contact",
        entityId: contact.id as string,
        action: "contact.created",
        metadata: { clientId: createdId, isPrimary },
      });
    }

    if (primaryContactId) {
      await tx.client.update({
        where: { id: createdId },
        data: { primaryContactId },
      });
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Client",
        entityId: createdId,
        action: "client.primary_contact_changed",
        metadata: { primaryContactId },
      });
    }

    if (serviceRows.length > 0) {
      await tx.clientService.createMany({
        data: serviceRows.map((row) => ({
          clientId: createdId,
          serviceId: row.serviceId,
          otherDetail: row.otherDetail,
        })),
      });
    }

    await tx.stageHistory.create({
      data: {
        clientId: createdId,
        fromStage: null,
        toStage: stage,
        changedById: actor.userId,
        changedAt: now,
        reason: null,
      },
    });
    await onStageChanged(tx, actor.userId, createdId, stage, now);
    if (ownerId !== actor.userId) {
      await notify(tx, {
        recipientIds: [ownerId],
        type: "assignment",
        title: `You own a new lead: ${brandName}`,
        href: `/clients/${createdId}`,
        key: `assign:client:${createdId}:0`,
      }, now);
    }
    await notifyEveryone(tx, {
      type: "client",
      title: `New client: ${brandName}`,
      href: `/clients/${createdId}`,
      key: `client-created:${createdId}`,
    }, now);
    if (nextActionAt && isOpenStage(stage)) {
      await notifyEveryone(tx, {
        type: "followup",
        title: `Follow-up set: ${brandName} — ${nextAction ?? "Follow up"}`,
        href: `/clients/${createdId}`,
        key: `followup:${createdId}:${nextActionAt.toISOString()}:${nextAction ?? ""}:0`,
      }, now);
    }

    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Client",
      entityId: createdId,
      action: "client.created",
      metadata: {
        clientCode,
        stage,
        duplicateOverride: duplicateWarnings.length > 0,
        warningTypes: [...new Set(duplicateWarnings.map((warning) => warning.type))],
      },
    });
    if (doNotContact && dncReason) {
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Client",
        entityId: createdId,
        action: "client.do_not_contact_changed",
        metadata: {
          doNotContact: true,
          previous: false,
          reason: dncReason,
          confirmed: true,
        },
      });
    }
  }
  return createdId;
}

export async function createClient(
  db: ClientsDb,
  actor: ClientActor,
  input: CreateClientInput,
  options: { now?: Date } = {},
): Promise<ClientDetailResponse> {
  let createdId = "";
  await db.$transaction(async (tx: ClientsDb) => {
    createdId = await createClientWithinTransaction(tx, actor, input, options);
  });
  return getClientDetail(db, createdId);
}

export async function updateClient(
  db: ClientsDb,
  actor: ClientActor,
  clientId: string,
  input: UpdateClientInput,
  options: { now?: Date; completeFollowUp?: boolean } = {},
): Promise<ClientDetailResponse> {
  const now = options.now ?? new Date();

  await db.$transaction(async (tx: ClientsDb) => {
    const current = (await tx.client.findFirst({
      where: { id: clientId, deletedAt: null },
    })) as ClientRow | null;
    if (!current) throw notFound();
    if (input.expectedVersion !== current.version) throw staleError(current.version);
    if (options.completeFollowUp && (input.nextAction === undefined || input.nextActionAt === undefined)) throw new ClientServiceError(400, "NEXT_ACTION_REQUIRED", "Provide the next action and date when completing a follow-up.");
    if (options.completeFollowUp && (!current.nextAction || !current.nextActionAt || !isOpenStage(current.stage as ClientStageValue))) {
      throw new ClientServiceError(409, "NO_PENDING_FOLLOWUP", "No pending follow-up to complete.");
    }

    const brandName = input.brandName !== undefined ? input.brandName.trim() : current.brandName;
    const normalizedBrandName = normalizeBrandName(brandName);
    const currentNormalizedBrand = normalizeBrandName(current.brandName);
    const stage = (input.stage ?? current.stage) as ClientStageValue;
    const nextAction = input.nextAction !== undefined ? input.nextAction : current.nextAction;
    const nextActionAt =
      input.nextActionAt !== undefined ? input.nextActionAt : current.nextActionAt;

    let lostReason: LostReasonValue | null;
    let lostReasonDetail: string | null;
    if (stage === "LOST") {
      lostReason = (input.lostReason !== undefined
        ? input.lostReason
        : (current.lostReason as LostReasonValue | null)) as LostReasonValue | null;
      lostReasonDetail =
        input.lostReasonDetail !== undefined ? input.lostReasonDetail : current.lostReasonDetail;
    } else {
      lostReason = input.lostReason !== undefined ? input.lostReason : null;
      lostReasonDetail =
        input.lostReasonDetail !== undefined ? input.lostReasonDetail : null;
    }

    const issues = getStageInvariantIssues(
      { stage, nextAction, nextActionAt, lostReason, lostReasonDetail },
      now,
    );
    if (issues.length > 0) throw ruleError(issues[0]!);

    let ownerId = current.ownerId;
    if (input.ownerId !== undefined) {
      ownerId = await resolveExplicitOwner(tx, input.ownerId);
    }

    const nextDnc = input.doNotContact !== undefined ? input.doNotContact : current.doNotContact;
    const reasonProvided = input.doNotContactReason !== undefined;
    const nextReasonRaw = reasonProvided ? input.doNotContactReason : current.doNotContactReason;
    const nextReason = nextReasonRaw?.trim() ? nextReasonRaw.trim() : null;
    const removingDnc = current.doNotContact && !nextDnc;
    if (removingDnc && (!reasonProvided || !nextReason)) {
      throw new ClientServiceError(
        400,
        "DNC_REASON_REQUIRED",
        "A reason is required to remove do not contact.",
        { field: "doNotContactReason" },
      );
    }
    if (!nextDnc && !current.doNotContact && reasonProvided && nextReason) {
      throw new ClientServiceError(
        400,
        "DNC_REASON_NOT_ALLOWED",
        "Do-not-contact reason is only valid when enabling the flag or recording its removal.",
        { field: "doNotContactReason" },
      );
    }
    if (nextDnc && !nextReason) {
      throw new ClientServiceError(
        400,
        "DNC_REASON_REQUIRED",
        "A reason is required when setting do not contact.",
        { field: "doNotContactReason" },
      );
    }
    const dncFlagChanged = nextDnc !== current.doNotContact;
    const currentReasonNormalized = current.doNotContactReason?.trim() || null;
    const reasonChanged = nextReason !== currentReasonNormalized;
    const dncTouched = input.doNotContact !== undefined || reasonProvided;
    const dncNeedsConfirmation = dncFlagChanged || (dncTouched && reasonChanged);
    let dncAuditReason: string | null = null;
    if (dncNeedsConfirmation) {
      if (!nextReason) {
        throw new ClientServiceError(
          400,
          "DNC_REASON_REQUIRED",
          "A reason is required for any do-not-contact change.",
          { field: "doNotContactReason" },
        );
      }
      if (input.doNotContactConfirmed !== true) {
        throw new ClientServiceError(
          400,
          "DNC_CONFIRMATION_REQUIRED",
          "Explicit confirmation is required to change do not contact.",
          { field: "doNotContactConfirmed" },
        );
      }
      dncAuditReason = nextReason;
    }
    const storedReason = nextDnc ? nextReason : null;

    let duplicateWarnings: DuplicateWarning[] = [];
    const brandChanged = normalizedBrandName !== currentNormalizedBrand;
    if (brandChanged) {
      duplicateWarnings = await findDuplicateWarnings(tx, {
        brandNormalized: normalizedBrandName,
        excludeClientId: clientId,
      });
      if (duplicateWarnings.length > 0 && input.confirmDuplicate !== true) {
        throw duplicateError(duplicateWarnings);
      }
    }

    let serviceRows: Array<{ serviceId: string; otherDetail: string | null }> | null = null;
    if (input.services !== undefined) {
      await ensureServiceCatalog(tx);
      serviceRows = await resolveServiceSelections(tx, input.services);
    }

    const changedFields: string[] = [];
    const updateData: Record<string, unknown> = {
      updatedById: actor.userId,
      version: { increment: 1 },
    };

    if (input.brandName !== undefined) {
      updateData.brandName = brandName;
      updateData.normalizedBrandName = normalizedBrandName;
      changedFields.push("brandName");
    } else if (current.normalizedBrandName !== currentNormalizedBrand) {
      updateData.normalizedBrandName = currentNormalizedBrand;
    }
    if (input.website !== undefined) {
      updateData.website = input.website;
      changedFields.push("website");
    }
    if (input.socialLinks !== undefined) {
      updateData.socialLinks = input.socialLinks;
      changedFields.push("socialLinks");
    }
    if (input.industry !== undefined) {
      updateData.industry = input.industry;
      changedFields.push("industry");
    }
    if (input.city !== undefined) {
      updateData.city = input.city;
      changedFields.push("city");
    }
    if (input.source !== undefined) {
      updateData.source = input.source;
      changedFields.push("source");
    }
    if (input.priority !== undefined) {
      updateData.priority = input.priority;
      changedFields.push("priority");
    }
    if (input.estimatedValue !== undefined) {
      updateData.estimatedValue = input.estimatedValue;
      changedFields.push("estimatedValue");
    }
    if (input.currency !== undefined) {
      updateData.currency = input.currency;
      changedFields.push("currency");
    }
    if (input.expectedCloseMonth !== undefined) {
      updateData.expectedCloseMonth = input.expectedCloseMonth;
      changedFields.push("expectedCloseMonth");
    }
    if (input.nextAction !== undefined) {
      updateData.nextAction = input.nextAction;
      changedFields.push("nextAction");
    }
    if (input.nextActionAt !== undefined) {
      updateData.nextActionAt = input.nextActionAt;
      changedFields.push("nextActionAt");
    }
    if (ownerId !== current.ownerId) {
      updateData.ownerId = ownerId;
      changedFields.push("ownerId");
    }
    if (lostReason !== current.lostReason || lostReasonDetail !== current.lostReasonDetail) {
      updateData.lostReason = lostReason;
      updateData.lostReasonDetail = lostReasonDetail;
      changedFields.push("lostReason");
    }
    if (nextDnc !== current.doNotContact || storedReason !== current.doNotContactReason) {
      updateData.doNotContact = nextDnc;
      updateData.doNotContactReason = storedReason;
      changedFields.push(nextDnc !== current.doNotContact ? "doNotContact" : "doNotContactReason");
    }
    if (stage !== current.stage) {
      updateData.stage = stage;
      changedFields.push("stage");
      const lastPosition = await tx.client.aggregate({ where: { stage, deletedAt: null }, _max: { pipelinePosition: true } });
      updateData.pipelinePosition = (lastPosition._max.pipelinePosition ?? -1) + 1;
    }
    if (serviceRows !== null) changedFields.push("services");

    const result = await tx.client.updateMany({
      where: { id: clientId, deletedAt: null, version: input.expectedVersion },
      data: updateData,
    });
    if (result.count !== 1) throw staleError();
    if (options.completeFollowUp) {
      await tx.followUpCompletion.create({ data: { clientId, actorId: actor.userId, action: current.nextAction!, dueAt: current.nextActionAt!, completedAt: now } });
      await writeAudit(tx, { actorId: actor.userId, entityType: "Client", entityId: clientId, action: "client.followup_completed", metadata: { dueAt: current.nextActionAt!.toISOString() } });
    }

    if (stage !== current.stage) {
      const stageReason = input.stageReason?.trim() || null;
      const historyReason =
        stage === "LOST"
          ? formatLostHistoryReason(lostReason, lostReasonDetail, stageReason)
          : stageReason;
      await tx.stageHistory.create({
        data: {
          clientId,
          fromStage: current.stage,
          toStage: stage,
          changedById: actor.userId,
          changedAt: now,
          reason: historyReason,
        },
      });
    }
    if (serviceRows !== null) {
      await tx.clientService.deleteMany({ where: { clientId } });
      if (serviceRows.length > 0) {
        await tx.clientService.createMany({
          data: serviceRows.map((row) => ({
            clientId,
            serviceId: row.serviceId,
            otherDetail: row.otherDetail,
          })),
        });
      }
    }

    // After services are saved, so onboarding copies the final selection.
    if (stage !== current.stage) await onStageChanged(tx, actor.userId, clientId, stage, now);
    if (ownerId !== current.ownerId && ownerId !== actor.userId) {
      await notify(tx, {
        recipientIds: [ownerId],
        type: "assignment",
        title: `Lead assigned to you: ${brandName}`,
        href: `/clients/${clientId}`,
        key: `assign:client:${clientId}:${current.version + 1}`,
      }, now);
    }
    if (isOpenStage(stage) && nextActionAt && (nextAction !== current.nextAction || nextActionAt.getTime() !== current.nextActionAt?.getTime())) {
      await notifyEveryone(tx, {
        type: "followup",
        title: `Follow-up set: ${brandName} — ${nextAction ?? "Follow up"}`,
        href: `/clients/${clientId}`,
        key: `followup:${clientId}:${nextActionAt.toISOString()}:${nextAction ?? ""}:${current.version + 1}`,
      }, now);
    }

    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Client",
      entityId: clientId,
      action: "client.updated",
      metadata: {
        clientCode: current.clientCode,
        fields: changedFields.length > 0 ? changedFields : ["stage"],
        stageChanged: stage !== current.stage,
        duplicateOverride: duplicateWarnings.length > 0,
        warningTypes: [...new Set(duplicateWarnings.map((warning) => warning.type))],
      },
    });
    if (stage !== current.stage) {
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Client",
        entityId: clientId,
        action: "client.stage_changed",
        metadata: {
          fromStage: current.stage,
          toStage: stage,
          hasReason: Boolean(input.stageReason?.trim()),
        },
      });
    }
    if (dncNeedsConfirmation) {
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Client",
        entityId: clientId,
        action: "client.do_not_contact_changed",
        metadata: {
          doNotContact: nextDnc,
          previous: current.doNotContact,
          reason: dncAuditReason,
          confirmed: true,
        },
      });
    }
  });

  return getClientDetail(db, clientId);
}

export async function getClientDetail(
  db: ClientsDb,
  clientId: string,
): Promise<ClientDetailResponse> {
  const client = (await db.client.findFirst({
    where: { id: clientId, deletedAt: null },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      contacts: {
        where: { deletedAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
      clientServices: { include: { service: true } },
      stageHistory: {
        orderBy: [{ changedAt: "desc" }, { id: "desc" }],
        include: { changedBy: { select: { id: true, name: true } } },
      },
    },
  })) as
    | (ClientRow & {
        contacts: ContactRow[];
        clientServices: Array<{
          serviceId: string;
          otherDetail: string | null;
          service: { id: string; key: string; name: string; position: number };
        }>;
        stageHistory: Array<{
          id: string;
          fromStage: string | null;
          toStage: string;
          changedAt: Date;
          reason: string | null;
          changedBy: { id: string; name: string };
        }>;
      })
    | null;
  if (!client) throw notFound();

  const allowPrimaryId =
    client.primaryContactId && client.contacts.some((contact) => contact.id === client.primaryContactId)
      ? client.primaryContactId
      : null;
  const activityContactIds = client.contacts.map((contact) => contact.id);
  const [allContacts, callLogs, notes, teamInputCall] = await Promise.all([
    db.contact.findMany({ where: { clientId }, select: { id: true } }),
    db.callLog.findMany({ where: { clientId }, select: { id: true } }),
    db.generalNote.findMany({ where: { clientId }, select: { id: true } }),
    db.callLog.findFirst({
      where: { clientId, deletedAt: null, needsTeamInput: true },
      select: { id: true },
    }),
  ]);
  const contactIds = [
    ...new Set([
      ...activityContactIds,
      ...(allContacts as Array<{ id: string }>).map((contact) => contact.id),
    ]),
  ];
  const callLogIds = (callLogs as Array<{ id: string }>).map((row) => row.id);
  const commentIds =
    callLogIds.length > 0
      ? ((await db.comment.findMany({
          where: { callLogId: { in: callLogIds } },
          select: { id: true },
        })) as Array<{ id: string }>).map((row) => row.id)
      : [];

  const activityOr: Record<string, unknown>[] = [
    { entityType: "Client", entityId: clientId },
    { entityType: "GeneralNote", entityId: { in: notes.map((note: { id: string }) => note.id) } },
  ];
  if (contactIds.length > 0) {
    activityOr.push({ entityType: "Contact", entityId: { in: contactIds } });
  }
  if (callLogIds.length > 0) {
    activityOr.push({ entityType: "CallLog", entityId: { in: callLogIds } });
  }
  if (commentIds.length > 0) {
    activityOr.push({ entityType: "Comment", entityId: { in: commentIds } });
  }

  const activityRows = await db.activityLog.findMany({
    where: { OR: activityOr },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    select: {
      id: true,
      entityType: true,
      entityId: true,
      action: true,
      metadata: true,
      createdAt: true,
      actor: { select: { id: true, name: true } },
    },
  });

  const contacts = client.contacts.map((contact) => mapContact(contact, allowPrimaryId));
  const services = [...client.clientServices]
    .sort((a, b) => (a.service.position ?? 0) - (b.service.position ?? 0))
    .map((row) => ({
      serviceId: row.serviceId,
      key: row.service.key,
      name: row.service.name,
      otherDetail: row.otherDetail,
    }));

  const primaryContact =
    allowPrimaryId === null
      ? null
      : (() => {
          const match = client.contacts.find((contact) => contact.id === allowPrimaryId);
          return match
            ? { id: match.id, name: match.name, phone: match.phone, email: match.email }
            : null;
        })();

  const detail: ClientDetail = {
    id: client.id,
    clientCode: client.clientCode,
    brandName: client.brandName,
    stage: client.stage,
    priority: client.priority,
    ownerId: client.ownerId,
    owner: mapOwner(client.owner),
    primaryContactId: allowPrimaryId,
    primaryContact,
    website: client.website,
    socialLinks: client.socialLinks ?? null,
    externalLeadId: client.externalLeadId ?? null,
    importedDetails: client.importedDetails ?? null,
    industry: client.industry,
    city: client.city,
    source: client.source,
    estimatedValue: decimalToString(client.estimatedValue),
    currency: client.currency,
    expectedCloseMonth: client.expectedCloseMonth,
    nextAction: client.nextAction,
    nextActionAt: toIso(client.nextActionAt),
    lastContactedAt: toIso(client.lastContactedAt),
    lostReason: client.lostReason,
    lostReasonDetail: client.lostReasonDetail,
    doNotContact: client.doNotContact,
    doNotContactReason: client.doNotContactReason,
    version: client.version,
    createdById: client.createdById,
    updatedById: client.updatedById,
    createdAt: toIso(client.createdAt) as string,
    updatedAt: toIso(client.updatedAt) as string,
    needsTeamInput: Boolean(teamInputCall),
    contacts,
    services,
    stageHistory: client.stageHistory.map((entry) => ({
      id: entry.id,
      fromStage: entry.fromStage,
      toStage: entry.toStage,
      changedBy: { id: entry.changedBy.id, name: entry.changedBy.name },
      changedAt: toIso(entry.changedAt) as string,
      reason: entry.reason,
    })),
    activity: (activityRows as Array<{
      id: string;
      entityType: string;
      entityId: string;
      action: string;
      metadata: unknown;
      createdAt: Date;
      actor: { id: string; name: string } | null;
    }>).map((row) => ({
      id: row.id,
      entityType: row.entityType,
      entityId: row.entityId,
      action: row.action,
      actor: row.actor ? { id: row.actor.id, name: row.actor.name } : null,
      metadata: sanitizeActivityMetadata(row.metadata ?? null),
      createdAt: toIso(row.createdAt) as string,
    })),
  };

  return { client: detail };
}

export type ClientListFilterInput = {
  search?: string;
  stage?: string;
  ownerId?: string;
  priority?: string;
  view?: string;
  sort?: string;
  order?: "asc" | "desc";
  nextActionFrom?: Date;
  nextActionTo?: Date;
  createdFrom?: Date;
  createdTo?: Date;
};

export async function buildClientListWhere(
  db: ClientsDb,
  actor: ClientActor,
  query: ClientListFilterInput,
  now: Date,
): Promise<{ where: Record<string, unknown>; orderBy: Array<Record<string, string>> }> {
  const sort = query.sort ?? "createdAt";
  if (!CLIENT_SORTS.includes(sort as (typeof CLIENT_SORTS)[number])) {
    throw new ClientServiceError(400, "INVALID_SORT", "Unsupported sort field.");
  }
  const order = query.order ?? "desc";
  const view = query.view ?? "all";
  const timeZone = await resolveActorTimeZone(db, actor);
  const { start: todayStart, end: todayEnd } = getCalendarDayBounds(now, timeZone);

  const and: Record<string, unknown>[] = [];
  if (query.stage) and.push({ stage: query.stage });
  if (query.ownerId) and.push({ ownerId: query.ownerId });
  if (query.priority) and.push({ priority: query.priority });

  if (view === "open") {
    and.push({ stage: { notIn: ["WON", "LOST"] } });
  } else if (view === "today") {
    and.push({
      stage: { notIn: ["WON", "LOST"] },
      nextActionAt: { gte: todayStart, lt: todayEnd },
    });
  } else if (view === "overdue") {
    and.push({
      stage: { notIn: ["WON", "LOST"] },
      nextActionAt: { lt: todayStart },
    });
  } else if (view === "upcoming") {
    and.push({ stage: { notIn: ["WON", "LOST"] }, nextActionAt: { gte: todayEnd } });
  } else if (view === "pending") {
    and.push({ stage: { notIn: ["WON", "LOST"] }, nextActionAt: { not: null } });
  } else if (view === "contacted") {
    and.push({ callLogs: { some: { deletedAt: null } } });
  } else if (view === "uncontacted") {
    and.push({ callLogs: { none: { deletedAt: null } } });
  } else if (view === "hot") {
    and.push({ priority: "HOT" });
  } else if (view === "team-input") {
    and.push({ callLogs: { some: { deletedAt: null, needsTeamInput: true } } });
  }

  if (query.search) {
    const search = query.search;
    const digits = normalizePhone(search);
    const contactOr: Record<string, unknown>[] = [
      { name: { contains: search } },
      { email: { contains: search } },
      { normalizedEmail: { contains: normalizeEmail(search) } },
      { phone: { contains: search } },
    ];
    if (digits) contactOr.push({ normalizedPhone: { contains: digits } });
    and.push({
      OR: [
        { brandName: { contains: search } },
        { clientCode: { contains: search } },
        { contacts: { some: { deletedAt: null, OR: contactOr } } },
      ],
    });
  }

  if (query.nextActionFrom || query.nextActionTo) {
    const range: Record<string, Date> = {};
    if (query.nextActionFrom) range.gte = query.nextActionFrom;
    if (query.nextActionTo) range.lte = query.nextActionTo;
    and.push({ nextActionAt: range });
  }
  if (query.createdFrom || query.createdTo) {
    const range: Record<string, Date> = {};
    if (query.createdFrom) range.gte = query.createdFrom;
    if (query.createdTo) range.lte = query.createdTo;
    and.push({ createdAt: range });
  }

  const where: Record<string, unknown> = { deletedAt: null };
  if (and.length > 0) where.AND = and;
  const orderBy = [{ [sort]: order }, { id: "asc" }];
  return { where, orderBy };
}

export async function listClients(
  db: ClientsDb,
  actor: ClientActor,
  query: ListClientsQuery,
  options: { now?: Date } = {},
): Promise<ClientListResponse> {
  const now = options.now ?? new Date();
  if (!CLIENT_SORTS.includes(query.sort)) {
    throw new ClientServiceError(400, "INVALID_SORT", "Unsupported sort field.");
  }
  const page = Math.max(1, query.page);
  const pageSize = Math.min(Math.max(1, query.pageSize), MAX_PAGE_SIZE);
  const { where, orderBy } = await buildClientListWhere(db, actor, query, now);
  const [total, rows] = await Promise.all([
    db.client.count({ where }),
    db.client.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        owner: { select: { id: true, name: true, email: true } },
        primaryContact: {
          select: { id: true, name: true, phone: true, email: true, deletedAt: true },
        },
      },
    }),
  ]);

  const clientRows = rows as ClientRow[];
  const ids = clientRows.map((row) => row.id);
  let teamInputIds = new Set<string>();
  const servicesByClient = new Map<string, ClientServiceSummary[]>();
  if (ids.length > 0) {
    const [teamRows, serviceRows] = await Promise.all([
      db.callLog.findMany({
        where: { clientId: { in: ids }, deletedAt: null, needsTeamInput: true },
        select: { clientId: true },
        distinct: ["clientId"],
      }) as Promise<Array<{ clientId: string }>>,
      db.clientService.findMany({
        where: { clientId: { in: ids } },
        include: {
          service: { select: { id: true, key: true, name: true, position: true } },
        },
      }) as Promise<
        Array<{
          clientId: string;
          serviceId: string;
          otherDetail: string | null;
          service: { id: string; key: string; name: string; position: number };
        }>
      >,
    ]);
    teamInputIds = new Set(teamRows.map((row) => row.clientId));
    for (const row of serviceRows) {
      const list = servicesByClient.get(row.clientId) ?? [];
      list.push({
        serviceId: row.serviceId,
        key: row.service.key,
        name: row.service.name,
        otherDetail: row.otherDetail,
      });
      servicesByClient.set(row.clientId, list);
    }
    for (const list of servicesByClient.values()) {
      list.sort((a, b) => a.key.localeCompare(b.key));
    }
  }

  const items: ClientSummary[] = clientRows.map((row) => {
    const primary =
      row.primaryContact && !row.primaryContact.deletedAt
        ? {
            id: row.primaryContact.id,
            name: row.primaryContact.name,
            phone: row.primaryContact.phone,
            email: row.primaryContact.email,
          }
        : null;
    return {
      id: row.id,
      clientCode: row.clientCode,
      brandName: row.brandName,
      stage: row.stage,
      priority: row.priority,
      owner: mapOwner(row.owner),
      primaryContact: primary,
      services: servicesByClient.get(row.id) ?? [],
      nextAction: row.nextAction,
      nextActionAt: toIso(row.nextActionAt),
      lastContactedAt: toIso(row.lastContactedAt),
      estimatedValue: decimalToString(row.estimatedValue),
      currency: row.currency,
      expectedCloseMonth: row.expectedCloseMonth,
      doNotContact: row.doNotContact,
      version: row.version,
      createdAt: toIso(row.createdAt) as string,
      updatedAt: toIso(row.updatedAt) as string,
      needsTeamInput: teamInputIds.has(row.id),
    };
  });

  return {
    items,
    page,
    pageSize: pageSize || DEFAULT_PAGE_SIZE,
    total: Number(total ?? 0),
    totalPages: Math.ceil(Number(total ?? 0) / pageSize),
  };
}

export async function createContact(
  db: ClientsDb,
  actor: ClientActor,
  clientId: string,
  input: ContactCreateInput,
): Promise<{ contact: ContactResponse; clientVersion: number; primaryContactId: string | null }> {
  const phone = input.phone ?? null;
  const email = input.email ?? null;
  const normalizedPhone = phone ? normalizePhone(phone) : null;
  const normalizedEmail = email ? normalizeEmail(email) : null;

  const result = await db.$transaction(async (tx: ClientsDb) => {
    const client = await lockActiveClient(tx, clientId);
    const duplicateWarnings = await findDuplicateWarnings(tx, {
      phones: normalizedPhone ? [normalizedPhone] : [],
      emails: normalizedEmail ? [normalizedEmail] : [],
      excludeClientId: clientId,
    });
    if (duplicateWarnings.length > 0 && input.confirmDuplicate !== true) {
      throw duplicateError(duplicateWarnings);
    }
    const activeCount = Number(
      await tx.contact.count({ where: { clientId, deletedAt: null } }),
    );
    const makePrimary = input.isPrimary === true || activeCount === 0;
    const created = await tx.contact.create({
      data: {
        clientId,
        name: input.name,
        title: input.title ?? null,
        phone,
        normalizedPhone,
        email,
        normalizedEmail,
      },
    });
    let clientVersion = client.version;
    let primaryContactId = client.primaryContactId;
    if (makePrimary) {
      primaryContactId = created.id as string;
      const updatedClient = await tx.client.update({
        where: { id: clientId },
        data: {
          primaryContactId,
          updatedById: actor.userId,
          version: { increment: 1 },
        },
      });
      clientVersion = updatedClient.version as number;
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Client",
        entityId: clientId,
        action: "client.primary_contact_changed",
        metadata: { primaryContactId },
      });
    }
    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Contact",
      entityId: created.id as string,
      action: "contact.created",
      metadata: { clientId, isPrimary: makePrimary },
    });
    return {
      contact: created as ContactRow,
      clientVersion,
      primaryContactId,
    };
  });

  return {
    contact: mapContact(result.contact, result.primaryContactId),
    clientVersion: result.clientVersion,
    primaryContactId: result.primaryContactId,
  };
}

export async function updateContact(
  db: ClientsDb,
  actor: ClientActor,
  clientId: string,
  contactId: string,
  input: ContactUpdateInput,
): Promise<{ contact: ContactResponse; clientVersion: number; primaryContactId: string | null }> {
  const result = await db.$transaction(async (tx: ClientsDb) => {
    const client = await lockActiveClient(tx, clientId);
    const current = (await tx.contact.findFirst({
      where: { id: contactId, clientId, deletedAt: null },
    })) as ContactRow | null;
    if (!current) throw notFound("Contact not found.");
    if (input.expectedVersion !== current.version) throw staleError(current.version);

    const phone = input.phone !== undefined ? input.phone : current.phone;
    const email = input.email !== undefined ? input.email : current.email;
    const normalizedPhone = phone ? normalizePhone(phone) : null;
    const normalizedEmail = email ? normalizeEmail(email) : null;
    const currentPhoneNormalized = current.phone ? normalizePhone(current.phone) : null;
    const currentEmailNormalized = current.email ? normalizeEmail(current.email) : null;

    const changedPhone = input.phone !== undefined && normalizedPhone !== currentPhoneNormalized;
    const changedEmail = input.email !== undefined && normalizedEmail !== currentEmailNormalized;
    if (changedPhone || changedEmail) {
      const duplicateWarnings = await findDuplicateWarnings(tx, {
        phones: changedPhone && normalizedPhone ? [normalizedPhone] : [],
        emails: changedEmail && normalizedEmail ? [normalizedEmail] : [],
        excludeClientId: clientId,
      });
      if (duplicateWarnings.length > 0 && input.confirmDuplicate !== true) {
        throw duplicateError(duplicateWarnings);
      }
    }

    if (input.isPrimary === false && client.primaryContactId === contactId) {
      throw new ClientServiceError(
        400,
        "PRIMARY_CONTACT_REQUIRED",
        "A primary contact is required while active contacts exist. Set another contact as primary instead.",
        { field: "isPrimary" },
      );
    }

    const changedFields: string[] = [];
    const data: Record<string, unknown> = { version: { increment: 1 } };
    if (input.name !== undefined) {
      data.name = input.name;
      changedFields.push("name");
    }
    if (input.title !== undefined) {
      data.title = input.title;
      changedFields.push("title");
    }
    if (input.phone !== undefined) {
      data.phone = phone;
      data.normalizedPhone = normalizedPhone;
      changedFields.push("phone");
    }
    if (input.email !== undefined) {
      data.email = email;
      data.normalizedEmail = normalizedEmail;
      changedFields.push("email");
    }
    if (changedFields.length === 0 && input.isPrimary === undefined) {
      throw new ClientServiceError(400, "NO_CHANGES", "No contact fields were provided.");
    }

    const updated = await tx.contact.updateMany({
      where: { id: contactId, clientId, deletedAt: null, version: input.expectedVersion },
      data,
    });
    if (updated.count !== 1) throw staleError();

    let primaryContactId = client.primaryContactId;
    let clientVersion = client.version;
    let primaryChanged = false;
    if (input.isPrimary === true && primaryContactId !== contactId) {
      primaryContactId = contactId;
      const updatedClient = await tx.client.update({
        where: { id: clientId },
        data: {
          primaryContactId,
          updatedById: actor.userId,
          version: { increment: 1 },
        },
      });
      clientVersion = updatedClient.version as number;
      primaryChanged = true;
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Client",
        entityId: clientId,
        action: "client.primary_contact_changed",
        metadata: { primaryContactId },
      });
    } else if (input.isPrimary === true) {
      changedFields.push("isPrimary");
    }

    const updatedRow = (await tx.contact.findUnique({ where: { id: contactId } })) as ContactRow;
    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Contact",
      entityId: contactId,
      action: "contact.updated",
      metadata: {
        clientId,
        fields: changedFields.length > 0 ? changedFields : ["isPrimary"],
        primaryChanged,
      },
    });
    return { contact: updatedRow, clientVersion, primaryContactId };
  });

  return {
    contact: mapContact(result.contact, result.primaryContactId),
    clientVersion: result.clientVersion,
    primaryContactId: result.primaryContactId,
  };
}

export async function deleteContact(
  db: ClientsDb,
  actor: ClientActor,
  clientId: string,
  contactId: string,
  input: ContactDeleteInput,
): Promise<{ ok: true; primaryContactId: string | null; clientVersion: number }> {
  return db.$transaction(async (tx: ClientsDb) => {
    const client = await lockActiveClient(tx, clientId);
    const contact = (await tx.contact.findFirst({
      where: { id: contactId, clientId, deletedAt: null },
    })) as ContactRow | null;
    if (!contact) throw notFound("Contact not found.");
    if (input.expectedVersion !== contact.version) throw staleError(contact.version);

    const deleted = await tx.contact.updateMany({
      where: { id: contactId, clientId, deletedAt: null, version: input.expectedVersion },
      data: {
        deletedAt: new Date(),
        deletedById: actor.userId,
        version: { increment: 1 },
      },
    });
    if (deleted.count !== 1) throw staleError();

    let primaryContactId = client.primaryContactId;
    let clientVersion = client.version;
    const wasPrimary = client.primaryContactId === contactId;
    if (wasPrimary) {
      const next = (await tx.contact.findFirst({
        where: { clientId, deletedAt: null, id: { not: contactId } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      })) as { id: string } | null;
      primaryContactId = next?.id ?? null;
      const updatedClient = await tx.client.update({
        where: { id: clientId },
        data: {
          primaryContactId,
          updatedById: actor.userId,
          version: { increment: 1 },
        },
      });
      clientVersion = updatedClient.version as number;
      await writeAudit(tx, {
        actorId: actor.userId,
        entityType: "Client",
        entityId: clientId,
        action: "client.primary_contact_changed",
        metadata: { primaryContactId },
      });
    }

    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Contact",
      entityId: contactId,
      action: "contact.deleted",
      metadata: { clientId, wasPrimary },
    });
    return { ok: true as const, primaryContactId, clientVersion };
  });
}

export * from "./saved-views";
